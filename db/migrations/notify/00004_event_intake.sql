-- +goose Up
-- BC-09 event intake (OPEN_QUESTIONS Q45 45.14; docs/plans/webhooks.md phase 2A,
-- commit 8). The outbox relay (zp_relay) writes each internal event it
-- publishes here, exact envelope bytes, in one transaction; governance
-- (zp_governance) processes each row through the notify inbox inside the
-- event's tenant transaction. PostgreSQL stands in for the broker of 03-03
-- "notification-workers: Broker -> D" (ADR 0002 §3).
--
-- Two tables, as with webhook_deliveries and delivery_schedule: event_intake
-- holds the envelope under forced tenant row-level security; intake_queue
-- holds identifiers and times only, so one cross-tenant worker can find work
-- and then read each event inside its own tenant's transaction.
--
-- The relay may only insert: no SELECT, UPDATE or DELETE. A repeated publish
-- of the same event is ignored by its primary key (at least once, deduplicated).
-- +goose StatementBegin

CREATE TABLE notify.event_intake (
    event_id          uuid        PRIMARY KEY CHECK (uuid_extract_version(event_id) = 7),
    source            text        NOT NULL CHECK (length(source) BETWEEN 1 AND 200),
    event_type        text        NOT NULL
                                  CHECK (event_type ~ '^com\.zoiko\.pay\.[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+\.v[1-9][0-9]*$'),
    -- The relay's own environment: the envelope does not carry one.
    environment       text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id         text        NOT NULL CHECK (length(tenant_id) BETWEEN 1 AND 64),
    cell_id           text        NOT NULL CHECK (length(cell_id) BETWEEN 1 AND 64),
    legal_entity_id   text        NOT NULL CHECK (length(legal_entity_id) BETWEEN 1 AND 64),
    aggregate_id      text        NOT NULL CHECK (length(aggregate_id) BETWEEN 1 AND 200),
    aggregate_version bigint      NOT NULL CHECK (aggregate_version > 0),
    envelope          bytea       NOT NULL CHECK (octet_length(envelope) BETWEEN 2 AND 262144),
    envelope_sha256   text        NOT NULL CHECK (envelope_sha256 ~ '^[0-9a-f]{64}$'),
    received_at_utc   timestamptz NOT NULL,
    -- Set by governance (commit 9): processed, or parked for a person (an
    -- event type notify does not know, or an envelope it cannot read).
    processed_at_utc  timestamptz NULL,
    parked_at_utc     timestamptz NULL,
    park_reason       text        NULL CHECK (park_reason IS NULL OR length(park_reason) BETWEEN 1 AND 500),
    CHECK (envelope_sha256 = encode(sha256(envelope), 'hex')),
    CHECK ((parked_at_utc IS NULL) = (park_reason IS NULL)),
    CHECK (processed_at_utc IS NULL OR parked_at_utc IS NULL)
);

CREATE FUNCTION notify.zp_intake_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'event intake rows are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.event_id, NEW.source, NEW.event_type, NEW.environment, NEW.tenant_id, NEW.cell_id, NEW.legal_entity_id,
        NEW.aggregate_id, NEW.aggregate_version, NEW.envelope, NEW.envelope_sha256, NEW.received_at_utc)
       IS DISTINCT FROM
       (OLD.event_id, OLD.source, OLD.event_type, OLD.environment, OLD.tenant_id, OLD.cell_id, OLD.legal_entity_id,
        OLD.aggregate_id, OLD.aggregate_version, OLD.envelope, OLD.envelope_sha256, OLD.received_at_utc) THEN
        RAISE EXCEPTION 'an intake event is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.processed_at_utc IS NOT NULL THEN
        RAISE EXCEPTION 'a processed intake event is final' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER event_intake_guard BEFORE UPDATE OR DELETE ON notify.event_intake
    FOR EACH ROW EXECUTE FUNCTION notify.zp_intake_guard();
CREATE TRIGGER event_intake_guard_truncate BEFORE TRUNCATE ON notify.event_intake
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

ALTER TABLE notify.event_intake ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.event_intake FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.event_intake
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
-- The relay writes every tenant's events and reads none.
CREATE POLICY relay_insert ON notify.event_intake FOR INSERT TO zp_relay WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- intake_queue: identifiers and times only (not tenant-isolated by design).
CREATE TABLE notify.intake_queue (
    event_id        uuid        PRIMARY KEY REFERENCES notify.event_intake (event_id),
    environment     text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id       text        NOT NULL,
    cell_id         text        NOT NULL,
    legal_entity_id text        NOT NULL,
    received_at_utc timestamptz NOT NULL,
    done_at_utc     timestamptz NULL
);
CREATE INDEX intake_queue_due ON notify.intake_queue (received_at_utc, event_id) WHERE done_at_utc IS NULL;

CREATE FUNCTION notify.zp_intake_queue_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'intake queue rows are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.event_id, NEW.environment, NEW.tenant_id, NEW.cell_id, NEW.legal_entity_id, NEW.received_at_utc)
       IS DISTINCT FROM (OLD.event_id, OLD.environment, OLD.tenant_id, OLD.cell_id, OLD.legal_entity_id, OLD.received_at_utc) THEN
        RAISE EXCEPTION 'intake queue identity is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.done_at_utc IS NOT NULL THEN
        RAISE EXCEPTION 'a finished intake queue row cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER intake_queue_guard BEFORE UPDATE OR DELETE ON notify.intake_queue
    FOR EACH ROW EXECUTE FUNCTION notify.zp_intake_queue_guard();
CREATE TRIGGER intake_queue_guard_truncate BEFORE TRUNCATE ON notify.intake_queue
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

-- ---------------------------------------------------------------------------
-- zp_relay: insert only. zp_governance: read, and mark processed or parked.
GRANT INSERT ON notify.event_intake, notify.intake_queue TO zp_relay;
GRANT SELECT ON notify.event_intake, notify.intake_queue TO zp_governance;
GRANT UPDATE (processed_at_utc, parked_at_utc, park_reason) ON notify.event_intake TO zp_governance;
GRANT UPDATE (done_at_utc) ON notify.intake_queue TO zp_governance;
-- +goose StatementEnd
