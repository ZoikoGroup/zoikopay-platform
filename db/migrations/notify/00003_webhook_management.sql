-- +goose Up
-- BC-09 merchant webhooks, phase 2A (OPEN_QUESTIONS Q45; docs/plans/webhooks.md):
-- what endpoint management needs. Endpoint description and failure counters
-- (auto-suspend, 45.L3); subscriptions by stable catalog key (45.L1); resend
-- deliveries; a TEST delivery that confirms a key roll is signed with the NEXT
-- key; a held delivery can be queued again (45.16).
--
-- zp:contract widens webhook_deliveries.kind to RESEND and narrows "one
-- delivery per (endpoint, event)" to non-resend deliveries. Only BC-09 reads
-- these tables, webhooks run in TEST only and phase 1 was never released, so
-- no older application version depends on the old shape.
-- +goose StatementBegin

-- ---------------------------------------------------------------------------
-- webhook_endpoints: a merchant's label, and the failure run that auto-suspend
-- reads (both thresholds are configuration placeholders until 45.L3).
ALTER TABLE notify.webhook_endpoints
    ADD COLUMN description          text        NULL
        CHECK (description IS NULL OR (length(description) BETWEEN 1 AND 200 AND description !~ '[[:cntrl:]]')),
    ADD COLUMN consecutive_failures integer     NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    ADD COLUMN failing_since_utc    timestamptz NULL,
    ADD CONSTRAINT webhook_endpoints_failure_run CHECK ((consecutive_failures = 0) = (failing_since_utc IS NULL));

-- The endpoint guard, now letting the dispatcher record a failure run without
-- touching row_version, so it never conflicts with a merchant's edit. Every
-- other change still advances row_version by one.
CREATE OR REPLACE FUNCTION notify.zp_endpoint_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'webhook endpoints are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status = 'REVOKED' THEN
        RAISE EXCEPTION 'a revoked endpoint cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    IF to_jsonb(NEW) - 'consecutive_failures' - 'failing_since_utc'
       = to_jsonb(OLD) - 'consecutive_failures' - 'failing_since_utc' THEN
        RETURN NEW; -- the failure run only
    END IF;
    IF (NEW.endpoint_id, NEW.public_id, NEW.environment, NEW.tenant_id, NEW.merchant_id, NEW.cell_id,
        NEW.legal_entity_id, NEW.created_at_utc)
       IS DISTINCT FROM
       (OLD.endpoint_id, OLD.public_id, OLD.environment, OLD.tenant_id, OLD.merchant_id, OLD.cell_id,
        OLD.legal_entity_id, OLD.created_at_utc) THEN
        RAISE EXCEPTION 'webhook endpoint identity is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.row_version <> OLD.row_version + 1 THEN
        RAISE EXCEPTION 'row_version must advance by exactly one' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'SUSPENDED' AND OLD.status NOT IN ('ACTIVE','SUSPENDED') THEN
        RAISE EXCEPTION 'only an active endpoint can be suspended' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.url_sha256 IS DISTINCT FROM OLD.url_sha256 AND NEW.verified_at_utc IS NOT NULL THEN
        RAISE EXCEPTION 'a new URL must be verified again' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- webhook_subscriptions: the catalog entries an endpoint listens to, by the
-- catalog's stable key, never its public name, so a rename (45.L1) needs no
-- data change. Unsubscribing sets removed_at_utc; rows are never deleted.
CREATE TABLE notify.webhook_subscriptions (
    subscription_id uuid        PRIMARY KEY CHECK (uuid_extract_version(subscription_id) = 7),
    endpoint_id     uuid        NOT NULL,
    tenant_id       text        NOT NULL,
    catalog_key     text        NOT NULL CHECK (catalog_key ~ '^[a-z][a-z0-9_]{0,47}(\.[a-z][a-z0-9_]{0,47}){1,4}$'),
    created_at_utc  timestamptz NOT NULL,
    removed_at_utc  timestamptz NULL,
    CHECK (removed_at_utc IS NULL OR removed_at_utc >= created_at_utc),
    FOREIGN KEY (endpoint_id, tenant_id) REFERENCES notify.webhook_endpoints (endpoint_id, tenant_id)
);
CREATE UNIQUE INDEX webhook_subscriptions_live ON notify.webhook_subscriptions (endpoint_id, catalog_key)
    WHERE removed_at_utc IS NULL;
CREATE INDEX webhook_subscriptions_by_key ON notify.webhook_subscriptions (tenant_id, catalog_key)
    WHERE removed_at_utc IS NULL;

CREATE FUNCTION notify.zp_subscription_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'webhook subscriptions are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.subscription_id, NEW.endpoint_id, NEW.tenant_id, NEW.catalog_key, NEW.created_at_utc)
       IS DISTINCT FROM (OLD.subscription_id, OLD.endpoint_id, OLD.tenant_id, OLD.catalog_key, OLD.created_at_utc) THEN
        RAISE EXCEPTION 'a subscription is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.removed_at_utc IS NOT NULL THEN
        RAISE EXCEPTION 'a removed subscription cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER webhook_subscriptions_guard BEFORE UPDATE OR DELETE ON notify.webhook_subscriptions
    FOR EACH ROW EXECUTE FUNCTION notify.zp_subscription_guard();
CREATE TRIGGER webhook_subscriptions_guard_truncate BEFORE TRUNCATE ON notify.webhook_subscriptions
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

ALTER TABLE notify.webhook_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.webhook_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.webhook_subscriptions
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

-- ---------------------------------------------------------------------------
-- webhook_deliveries: RESEND deliveries and the roll-confirmation key.
-- The two DROP CONSTRAINT statements are the contract change named in the header.
ALTER TABLE notify.webhook_deliveries DROP CONSTRAINT webhook_deliveries_kind_check;
ALTER TABLE notify.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_kind_check CHECK (kind IN ('EVENT','TEST','RESEND')),
    -- The delivery a RESEND repeats (same endpoint and event; checked below).
    ADD COLUMN resend_of        uuid NULL,
    -- A TEST delivery that confirms a key roll is signed with this NEXT key.
    ADD COLUMN sign_with_key_id uuid NULL,
    ADD CONSTRAINT webhook_deliveries_resend_of CHECK ((kind = 'RESEND') = (resend_of IS NOT NULL)),
    ADD CONSTRAINT webhook_deliveries_sign_with CHECK (sign_with_key_id IS NULL OR kind = 'TEST'),
    ADD FOREIGN KEY (resend_of, tenant_id) REFERENCES notify.webhook_deliveries (delivery_id, tenant_id),
    ADD FOREIGN KEY (sign_with_key_id, tenant_id) REFERENCES notify.webhook_signing_keys (key_id, tenant_id);
ALTER TABLE notify.webhook_deliveries DROP CONSTRAINT webhook_deliveries_endpoint_id_event_id_key;
CREATE UNIQUE INDEX webhook_deliveries_one_per_event ON notify.webhook_deliveries (endpoint_id, event_id)
    WHERE kind <> 'RESEND';
CREATE INDEX webhook_deliveries_resends ON notify.webhook_deliveries (endpoint_id, event_id) WHERE kind = 'RESEND';
CREATE INDEX webhook_deliveries_held ON notify.webhook_deliveries (endpoint_id, created_at_utc) WHERE status = 'HELD';

-- A new delivery's references must stay inside its own endpoint: a RESEND
-- repeats a delivery of the same endpoint and event, and a roll confirmation
-- is signed with a NEXT key of the same endpoint. Runs as the inserting role,
-- inside the tenant's row-level security.
CREATE FUNCTION notify.zp_delivery_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.resend_of IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM notify.webhook_deliveries o
        WHERE o.delivery_id = NEW.resend_of AND o.endpoint_id = NEW.endpoint_id AND o.event_id = NEW.event_id) THEN
        RAISE EXCEPTION 'a resend repeats a delivery of the same endpoint and event' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.sign_with_key_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM notify.webhook_signing_keys k
        WHERE k.key_id = NEW.sign_with_key_id AND k.endpoint_id = NEW.endpoint_id AND k.state = 'NEXT') THEN
        RAISE EXCEPTION 'a roll confirmation is signed with a NEXT key of the same endpoint' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER webhook_deliveries_insert_guard BEFORE INSERT ON notify.webhook_deliveries
    FOR EACH ROW EXECUTE FUNCTION notify.zp_delivery_insert_guard();

-- The delivery guard, now also keeping resend_of and sign_with_key_id fixed.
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
-- delivery_schedule: a held delivery's row is finished; queuing the delivery
-- again (45.16) reopens it. Reopening is allowed only while the delivery is
-- QUEUED, which the caller sets first in the same tenant transaction.
CREATE OR REPLACE FUNCTION notify.zp_schedule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'delivery schedule rows are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.delivery_id, NEW.environment, NEW.tenant_id, NEW.cell_id, NEW.legal_entity_id)
       IS DISTINCT FROM (OLD.delivery_id, OLD.environment, OLD.tenant_id, OLD.cell_id, OLD.legal_entity_id) THEN
        RAISE EXCEPTION 'schedule identity is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.done_at_utc IS NOT NULL THEN
        IF NEW.done_at_utc IS NULL AND EXISTS (
            SELECT 1 FROM notify.webhook_deliveries d WHERE d.delivery_id = NEW.delivery_id AND d.status = 'QUEUED') THEN
            RETURN NEW; -- queued again
        END IF;
        RAISE EXCEPTION 'finished schedule rows cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Least privilege for zp_governance: the new columns it changes, and the
-- subscriptions it keeps. Still no DELETE anywhere.
GRANT UPDATE (description, consecutive_failures, failing_since_utc) ON notify.webhook_endpoints TO zp_governance;
GRANT SELECT, INSERT ON notify.webhook_subscriptions TO zp_governance;
GRANT UPDATE (removed_at_utc) ON notify.webhook_subscriptions TO zp_governance;
-- +goose StatementEnd
