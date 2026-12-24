-- +goose Up
-- BC-09 merchant webhooks: an attempt is on record before it is sent (04-07 §9
-- IN_FLIGHT: "attempt id and signed timestamp persisted"; WH-SEC-41; OPEN_QUESTIONS
-- Q45 45.G3 and 45.17). The dispatcher signs, writes the attempt's start and moves
-- the delivery from LEASED to IN_FLIGHT in one tenant transaction, then sends
-- outside any transaction, then writes the outcome. A worker that stops after the
-- start and before the outcome leaves an IN_FLIGHT delivery whose lease runs out:
-- the next pass records that attempt as no answer (transport ABANDONED: whether
-- the endpoint got it is unknown) and the delivery retries on its schedule.
--
-- zp:contract widens webhook_deliveries.status (and its two lease checks) to
-- IN_FLIGHT and webhook_attempts.transport_error to ABANDONED. Only BC-09 reads
-- these tables, webhooks run in TEST only and are not released, so no older
-- application version depends on the old shape.
-- +goose StatementBegin

-- ---------------------------------------------------------------------------
-- webhook_attempt_starts: one row per attempt, written before the send and
-- never changed. The outcome row in webhook_attempts has the same attempt_id.
CREATE TABLE notify.webhook_attempt_starts (
    attempt_id      uuid        PRIMARY KEY CHECK (uuid_extract_version(attempt_id) = 7),
    public_id       text        NOT NULL UNIQUE
                                CHECK (public_id ~ '^dlat_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    delivery_id     uuid        NOT NULL,
    tenant_id       text        NOT NULL,
    attempt_number  integer     NOT NULL CHECK (attempt_number BETWEEN 1 AND 20),
    fence_epoch     bigint      NOT NULL CHECK (fence_epoch > 0),
    signing_key_id  uuid        NOT NULL,
    signed_at_utc   timestamptz NOT NULL,
    UNIQUE (delivery_id, attempt_number),
    -- Target of the outcome's foreign key: the outcome repeats these exactly.
    UNIQUE (attempt_id, public_id, delivery_id, tenant_id, attempt_number, fence_epoch),
    FOREIGN KEY (delivery_id, tenant_id) REFERENCES notify.webhook_deliveries (delivery_id, tenant_id),
    FOREIGN KEY (signing_key_id, tenant_id) REFERENCES notify.webhook_signing_keys (key_id, tenant_id)
);
-- Only the holder of the delivery's current lease starts an attempt (the same
-- fence check as an outcome).
CREATE TRIGGER webhook_attempt_starts_fence BEFORE INSERT ON notify.webhook_attempt_starts
    FOR EACH ROW EXECUTE FUNCTION notify.zp_attempt_fence();
CREATE TRIGGER webhook_attempt_starts_append_only BEFORE UPDATE OR DELETE ON notify.webhook_attempt_starts
    FOR EACH ROW EXECUTE FUNCTION notify.zp_append_only();
CREATE TRIGGER webhook_attempt_starts_append_only_truncate BEFORE TRUNCATE ON notify.webhook_attempt_starts
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_append_only();

ALTER TABLE notify.webhook_attempt_starts ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.webhook_attempt_starts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.webhook_attempt_starts
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

-- Every outcome recorded from now on belongs to its start: same attempt, public
-- ID, delivery, number and fence. NOT VALID: outcomes recorded before this
-- migration have no start, and are left as they are.
ALTER TABLE notify.webhook_attempts
    ADD CONSTRAINT webhook_attempts_started
    FOREIGN KEY (attempt_id, public_id, delivery_id, tenant_id, attempt_number, fence_epoch)
    REFERENCES notify.webhook_attempt_starts (attempt_id, public_id, delivery_id, tenant_id, attempt_number, fence_epoch)
    NOT VALID;

-- An attempt whose worker stopped before its outcome was written.
ALTER TABLE notify.webhook_attempts DROP CONSTRAINT webhook_attempts_transport_error_check;
ALTER TABLE notify.webhook_attempts ADD CONSTRAINT webhook_attempts_transport_error_check
    CHECK (transport_error IN ('TIMEOUT','CONNECT','TLS','UNSAFE','ABANDONED'));

-- ---------------------------------------------------------------------------
-- webhook_deliveries: IN_FLIGHT keeps the lease (owner, until, fence) of the
-- LEASED state it comes from, so an abandoned send is found when it runs out.
ALTER TABLE notify.webhook_deliveries DROP CONSTRAINT webhook_deliveries_status_check;
ALTER TABLE notify.webhook_deliveries DROP CONSTRAINT webhook_deliveries_check1;
ALTER TABLE notify.webhook_deliveries DROP CONSTRAINT webhook_deliveries_check2;
ALTER TABLE notify.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_status_check CHECK (status IN (
        'QUEUED','LEASED','IN_FLIGHT','ACKNOWLEDGED','RETRY_SCHEDULED','QUARANTINED','EXHAUSTED','HELD')),
    ADD CONSTRAINT webhook_deliveries_lease CHECK (
        (status IN ('LEASED','IN_FLIGHT')) = (lease_owner IS NOT NULL AND lease_until_utc IS NOT NULL)),
    ADD CONSTRAINT webhook_deliveries_no_lease CHECK (
        status IN ('LEASED','IN_FLIGHT') OR (lease_owner IS NULL AND lease_until_utc IS NULL));

-- The delivery guard (as in 00003), now also: IN_FLIGHT is entered only from
-- LEASED, under the same lease, and only once the attempt's start is written;
-- it is left only with an outcome. Nothing else moves it.
CREATE OR REPLACE FUNCTION notify.zp_delivery_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'webhook deliveries are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.delivery_id, NEW.public_id, NEW.endpoint_id, NEW.event_id, NEW.environment, NEW.tenant_id, NEW.cell_id,
        NEW.legal_entity_id, NEW.kind, NEW.expires_at_utc, NEW.created_at_utc, NEW.resend_of, NEW.sign_with_key_id)
       IS DISTINCT FROM
       (OLD.delivery_id, OLD.public_id, OLD.endpoint_id, OLD.event_id, OLD.environment, OLD.tenant_id, OLD.cell_id,
        OLD.legal_entity_id, OLD.kind, OLD.expires_at_utc, OLD.created_at_utc, OLD.resend_of, OLD.sign_with_key_id) THEN
        RAISE EXCEPTION 'delivery identity is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('ACKNOWLEDGED','QUARANTINED','EXHAUSTED') THEN
        RAISE EXCEPTION 'a % delivery is final', OLD.status USING ERRCODE = 'restrict_violation';
    END IF;
    -- A held delivery leaves HELD only to be queued again or to be given up
    -- (45.16); nothing else moves it.
    IF OLD.status = 'HELD' AND NEW.status NOT IN ('HELD','QUEUED','EXHAUSTED') THEN
        RAISE EXCEPTION 'a held delivery is queued again or given up' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'IN_FLIGHT' AND OLD.status <> 'IN_FLIGHT' THEN
        IF OLD.status <> 'LEASED' OR (NEW.lease_owner, NEW.lease_until_utc) IS DISTINCT FROM (OLD.lease_owner, OLD.lease_until_utc) THEN
            RAISE EXCEPTION 'a delivery goes in flight only from its own lease' USING ERRCODE = 'restrict_violation';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM notify.webhook_attempt_starts s
            WHERE s.delivery_id = NEW.delivery_id AND s.fence_epoch = NEW.fence_epoch AND s.attempt_number = NEW.attempts + 1) THEN
            RAISE EXCEPTION 'a delivery goes in flight only once its attempt start is written' USING ERRCODE = 'restrict_violation';
        END IF;
    END IF;
    IF OLD.status = 'IN_FLIGHT' AND NEW.status <> 'IN_FLIGHT' AND NEW.attempts <> OLD.attempts + 1 THEN
        RAISE EXCEPTION 'a delivery leaves IN_FLIGHT only with its attempt''s outcome' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'LEASED' AND (OLD.status <> 'LEASED' OR NEW.lease_owner IS DISTINCT FROM OLD.lease_owner
                                  OR NEW.lease_until_utc IS DISTINCT FROM OLD.lease_until_utc) THEN
        IF NEW.fence_epoch <> OLD.fence_epoch + 1 THEN
            RAISE EXCEPTION 'a new lease must raise fence_epoch by one' USING ERRCODE = 'restrict_violation';
        END IF;
    ELSIF NEW.fence_epoch <> OLD.fence_epoch THEN
        RAISE EXCEPTION 'fence_epoch changes only with a new lease' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.attempts NOT IN (OLD.attempts, OLD.attempts + 1) THEN
        RAISE EXCEPTION 'attempts advance one at a time' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Least privilege for zp_governance: it writes starts and reads them. Still no
-- DELETE anywhere.
GRANT SELECT, INSERT ON notify.webhook_attempt_starts TO zp_governance;
-- +goose StatementEnd
