-- +goose Up
-- BC-09 merchant webhooks, phase 1 (OPEN_QUESTIONS Q45; 04-07; docs/plans/webhooks.md).
-- Writer: zp_governance (deployable D4). Every tenant table has forced
-- row-level security; nothing is ever deleted; events and attempts are
-- append-only. Secrets and URLs are stored only as AES-256-GCM ciphertext
-- (45.12); the database never sees them in the clear. No subscriptions table
-- yet: it waits for the event catalog (45.L1).
-- +goose StatementBegin

CREATE FUNCTION notify.zp_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE FUNCTION notify.zp_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

-- ---------------------------------------------------------------------------
-- webhook_endpoints (04-07 §8, 45.6). The URL is ciphertext; url_host is the
-- display host only (no path, query or credentials) and url_sha256 lets the
-- module find a duplicate without decrypting.
CREATE TABLE notify.webhook_endpoints (
    endpoint_id      uuid        PRIMARY KEY CHECK (uuid_extract_version(endpoint_id) = 7),
    public_id        text        NOT NULL UNIQUE
                                 CHECK (public_id ~ '^we_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment      text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id        text        NOT NULL CHECK (tenant_id ~ '^ten_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    merchant_id      text        NOT NULL CHECK (merchant_id ~ '^mer_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    cell_id          text        NOT NULL CHECK (length(cell_id) BETWEEN 1 AND 64),
    legal_entity_id  text        NOT NULL CHECK (length(legal_entity_id) BETWEEN 1 AND 64),
    url_ciphertext   bytea       NOT NULL CHECK (octet_length(url_ciphertext) BETWEEN 12 + 16 + 10 AND 12 + 16 + 2048),
    url_kek_id       text        NOT NULL CHECK (url_kek_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
    url_host         text        NOT NULL CHECK (url_host ~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'),
    url_sha256       text        NOT NULL CHECK (url_sha256 ~ '^[0-9a-f]{64}$'),
    -- Accepted only by the local-only TEST flag (45.7, D8): never in LIVE.
    local_test       boolean     NOT NULL DEFAULT false,
    status           text        NOT NULL CHECK (status IN ('PENDING_VERIFICATION','ACTIVE','DISABLED','SUSPENDED','REVOKED')),
    verified_at_utc  timestamptz NULL,
    api_version      text        NOT NULL CHECK (api_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
    row_version      bigint      NOT NULL CHECK (row_version > 0),
    created_at_utc   timestamptz NOT NULL,
    updated_at_utc   timestamptz NOT NULL,
    revoked_at_utc   timestamptz NULL,
    CHECK (NOT local_test OR environment = 'TEST'),
    CHECK (status <> 'ACTIVE' OR verified_at_utc IS NOT NULL),
    CHECK (status NOT IN ('PENDING_VERIFICATION','SUSPENDED') OR verified_at_utc IS NULL),
    CHECK ((status = 'REVOKED') = (revoked_at_utc IS NOT NULL)),
    UNIQUE (endpoint_id, tenant_id) -- target of the tenant-matching foreign keys below
);
CREATE INDEX webhook_endpoints_list ON notify.webhook_endpoints (tenant_id, merchant_id, environment, public_id);
CREATE INDEX webhook_endpoints_url ON notify.webhook_endpoints (tenant_id, merchant_id, environment, url_sha256)
    WHERE status <> 'REVOKED';

-- The lifecycle rules of internal/notify/domain, enforced again here.
CREATE FUNCTION notify.zp_endpoint_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'webhook endpoints are never deleted' USING ERRCODE = 'restrict_violation';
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
    IF OLD.status = 'REVOKED' THEN
        RAISE EXCEPTION 'a revoked endpoint cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.status = 'SUSPENDED' AND OLD.status NOT IN ('ACTIVE','SUSPENDED') THEN
        RAISE EXCEPTION 'only an active endpoint can be suspended' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.url_sha256 IS DISTINCT FROM OLD.url_sha256 AND NEW.verified_at_utc IS NOT NULL THEN
        RAISE EXCEPTION 'a new URL must be verified again' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER webhook_endpoints_guard BEFORE UPDATE OR DELETE ON notify.webhook_endpoints
    FOR EACH ROW EXECUTE FUNCTION notify.zp_endpoint_guard();
CREATE TRIGGER webhook_endpoints_guard_truncate BEFORE TRUNCATE ON notify.webhook_endpoints
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

-- ---------------------------------------------------------------------------
-- webhook_signing_keys (04-07 §6, 45.3). The secret is ciphertext bound to
-- tenant, endpoint and key ID. At most one ACTIVE and one NEXT per endpoint.
CREATE TABLE notify.webhook_signing_keys (
    key_id            uuid        PRIMARY KEY CHECK (uuid_extract_version(key_id) = 7),
    public_id         text        NOT NULL UNIQUE
                                  CHECK (public_id ~ '^kid_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    endpoint_id       uuid        NOT NULL,
    tenant_id         text        NOT NULL,
    secret_ciphertext bytea       NOT NULL CHECK (octet_length(secret_ciphertext) BETWEEN 12 + 16 + 32 AND 12 + 16 + 128),
    kek_id            text        NOT NULL CHECK (kek_id ~ '^[a-z0-9][a-z0-9_-]{0,31}$'),
    state             text        NOT NULL CHECK (state IN ('NEXT','ACTIVE','RETIRED','REVOKED')),
    created_at_utc    timestamptz NOT NULL,
    activated_at_utc  timestamptz NULL,
    retired_at_utc    timestamptz NULL,
    revoked_at_utc    timestamptz NULL,
    CHECK (state <> 'ACTIVE' OR activated_at_utc IS NOT NULL),
    CHECK (state <> 'RETIRED' OR retired_at_utc IS NOT NULL),
    CHECK ((state = 'REVOKED') = (revoked_at_utc IS NOT NULL)),
    UNIQUE (key_id, tenant_id),
    -- Foreign keys are checked without row-level security, so every reference
    -- also carries the tenant: a row can never point at another tenant's row.
    FOREIGN KEY (endpoint_id, tenant_id) REFERENCES notify.webhook_endpoints (endpoint_id, tenant_id)
);
CREATE UNIQUE INDEX webhook_signing_keys_one_active ON notify.webhook_signing_keys (endpoint_id) WHERE state = 'ACTIVE';
CREATE UNIQUE INDEX webhook_signing_keys_one_next ON notify.webhook_signing_keys (endpoint_id) WHERE state = 'NEXT';

-- A key is born ACTIVE or NEXT and only moves forward:
-- NEXT -> ACTIVE | REVOKED; ACTIVE -> RETIRED | REVOKED; RETIRED -> REVOKED.
CREATE FUNCTION notify.zp_signing_key_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'signing keys are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW.state NOT IN ('ACTIVE','NEXT') THEN
            RAISE EXCEPTION 'a new signing key is ACTIVE or NEXT' USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF (NEW.key_id, NEW.public_id, NEW.endpoint_id, NEW.tenant_id, NEW.secret_ciphertext, NEW.kek_id, NEW.created_at_utc)
       IS DISTINCT FROM
       (OLD.key_id, OLD.public_id, OLD.endpoint_id, OLD.tenant_id, OLD.secret_ciphertext, OLD.kek_id, OLD.created_at_utc) THEN
        RAISE EXCEPTION 'a signing key and its secret are immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.state <> OLD.state AND (OLD.state, NEW.state) NOT IN (
        ('NEXT','ACTIVE'), ('NEXT','REVOKED'), ('ACTIVE','RETIRED'), ('ACTIVE','REVOKED'), ('RETIRED','REVOKED')) THEN
        RAISE EXCEPTION 'signing key cannot move from % to %', OLD.state, NEW.state USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER webhook_signing_keys_guard BEFORE INSERT OR UPDATE OR DELETE ON notify.webhook_signing_keys
    FOR EACH ROW EXECUTE FUNCTION notify.zp_signing_key_guard();
CREATE TRIGGER webhook_signing_keys_guard_truncate BEFORE TRUNCATE ON notify.webhook_signing_keys
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

-- ---------------------------------------------------------------------------
-- public_events: the exact bytes merchants receive (04-07 §5). Append-only;
-- the digest is checked against the payload.
CREATE TABLE notify.public_events (
    event_id         uuid        PRIMARY KEY CHECK (uuid_extract_version(event_id) = 7),
    public_id        text        NOT NULL UNIQUE
                                 CHECK (public_id ~ '^evt_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment      text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id        text        NOT NULL,
    merchant_id      text        NOT NULL,
    event_type       text        NOT NULL CHECK (event_type ~ '^[a-z][a-z_]{0,47}(\.[a-z][a-z_]{0,47}){1,3}$'),
    schema_version   text        NOT NULL CHECK (schema_version ~ '^[0-9]{1,3}\.[0-9]{1,3}$'),
    api_version      text        NOT NULL CHECK (api_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
    simulated        boolean     NOT NULL,
    payload          bytea       NOT NULL CHECK (octet_length(payload) BETWEEN 2 AND 65536),
    payload_sha256   text        NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    occurred_at_utc  timestamptz NOT NULL,
    created_at_utc   timestamptz NOT NULL,
    CHECK (payload_sha256 = encode(sha256(payload), 'hex')),
    UNIQUE (event_id, tenant_id)
);
CREATE INDEX public_events_list ON notify.public_events (tenant_id, merchant_id, environment, created_at_utc);
CREATE TRIGGER public_events_append_only BEFORE UPDATE OR DELETE ON notify.public_events
    FOR EACH ROW EXECUTE FUNCTION notify.zp_append_only();
CREATE TRIGGER public_events_append_only_truncate BEFORE TRUNCATE ON notify.public_events
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_append_only();

-- ---------------------------------------------------------------------------
-- webhook_deliveries: one per (endpoint, event) (04-07 §9). The dispatcher
-- leases a delivery by raising fence_epoch; only the holder of the current
-- epoch may record its outcome.
CREATE TABLE notify.webhook_deliveries (
    delivery_id      uuid        PRIMARY KEY CHECK (uuid_extract_version(delivery_id) = 7),
    public_id        text        NOT NULL UNIQUE
                                 CHECK (public_id ~ '^dlv_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    endpoint_id      uuid        NOT NULL,
    event_id         uuid        NOT NULL,
    environment      text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id        text        NOT NULL,
    cell_id          text        NOT NULL,
    legal_entity_id  text        NOT NULL,
    kind             text        NOT NULL CHECK (kind IN ('EVENT','TEST')),
    status           text        NOT NULL CHECK (status IN (
                                     'QUEUED','LEASED','ACKNOWLEDGED','RETRY_SCHEDULED','QUARANTINED','EXHAUSTED','HELD')),
    attempts         integer     NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
    next_due_at_utc  timestamptz NULL,
    expires_at_utc   timestamptz NOT NULL,
    fence_epoch      bigint      NOT NULL DEFAULT 0 CHECK (fence_epoch >= 0),
    lease_owner      text        NULL CHECK (lease_owner ~ '^[A-Za-z0-9_.:-]{1,64}$'),
    lease_until_utc  timestamptz NULL,
    last_class       text        NULL CHECK (last_class IN (
                                     'ACKNOWLEDGED','RETRYABLE','NO_ANSWER','REDIRECT_REFUSED','REJECTED','EGRESS_BLOCKED')),
    created_at_utc   timestamptz NOT NULL,
    updated_at_utc   timestamptz NOT NULL,
    completed_at_utc timestamptz NULL,
    UNIQUE (endpoint_id, event_id),
    CHECK (expires_at_utc > created_at_utc AND expires_at_utc <= created_at_utc + interval '24 hours'),
    CHECK ((status = 'LEASED') = (lease_owner IS NOT NULL AND lease_until_utc IS NOT NULL)),
    CHECK (status = 'LEASED' OR (lease_owner IS NULL AND lease_until_utc IS NULL)),
    CHECK ((status IN ('ACKNOWLEDGED','QUARANTINED','EXHAUSTED')) = (completed_at_utc IS NOT NULL)),
    CHECK (status NOT IN ('QUEUED','RETRY_SCHEDULED') OR next_due_at_utc IS NOT NULL),
    UNIQUE (delivery_id, tenant_id),
    FOREIGN KEY (endpoint_id, tenant_id) REFERENCES notify.webhook_endpoints (endpoint_id, tenant_id),
    FOREIGN KEY (event_id, tenant_id) REFERENCES notify.public_events (event_id, tenant_id)
);
CREATE INDEX webhook_deliveries_by_endpoint ON notify.webhook_deliveries (endpoint_id, created_at_utc);
CREATE INDEX webhook_deliveries_by_event ON notify.webhook_deliveries (event_id);

CREATE FUNCTION notify.zp_delivery_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'webhook deliveries are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.delivery_id, NEW.public_id, NEW.endpoint_id, NEW.event_id, NEW.environment, NEW.tenant_id, NEW.cell_id,
        NEW.legal_entity_id, NEW.kind, NEW.expires_at_utc, NEW.created_at_utc)
       IS DISTINCT FROM
       (OLD.delivery_id, OLD.public_id, OLD.endpoint_id, OLD.event_id, OLD.environment, OLD.tenant_id, OLD.cell_id,
        OLD.legal_entity_id, OLD.kind, OLD.expires_at_utc, OLD.created_at_utc) THEN
        RAISE EXCEPTION 'delivery identity is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('ACKNOWLEDGED','QUARANTINED','EXHAUSTED') THEN
        RAISE EXCEPTION 'a % delivery is final', OLD.status USING ERRCODE = 'restrict_violation';
    END IF;
    -- Taking (or taking over) a lease raises the fence by exactly one; nothing
    -- else changes it.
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
CREATE TRIGGER webhook_deliveries_guard BEFORE UPDATE OR DELETE ON notify.webhook_deliveries
    FOR EACH ROW EXECUTE FUNCTION notify.zp_delivery_guard();
CREATE TRIGGER webhook_deliveries_guard_truncate BEFORE TRUNCATE ON notify.webhook_deliveries
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

-- ---------------------------------------------------------------------------
-- webhook_attempts: one row per send, written once with its outcome. No
-- response body is kept: only its SHA-256.
CREATE TABLE notify.webhook_attempts (
    attempt_id       uuid        PRIMARY KEY CHECK (uuid_extract_version(attempt_id) = 7),
    public_id        text        NOT NULL UNIQUE
                                 CHECK (public_id ~ '^dlat_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    delivery_id      uuid        NOT NULL,
    tenant_id        text        NOT NULL,
    attempt_number   integer     NOT NULL CHECK (attempt_number BETWEEN 1 AND 20),
    fence_epoch      bigint      NOT NULL CHECK (fence_epoch > 0),
    signing_key_id   uuid        NULL,
    signed_at_utc    timestamptz NULL,
    started_at_utc   timestamptz NOT NULL,
    finished_at_utc  timestamptz NOT NULL,
    outcome_class    text        NOT NULL CHECK (outcome_class IN (
                                     'ACKNOWLEDGED','RETRYABLE','NO_ANSWER','REDIRECT_REFUSED','REJECTED','EGRESS_BLOCKED')),
    http_status      integer     NULL CHECK (http_status BETWEEN 100 AND 599),
    transport_error  text        NULL CHECK (transport_error IN ('TIMEOUT','CONNECT','TLS','UNSAFE')),
    response_sha256  text        NULL CHECK (response_sha256 ~ '^[0-9a-f]{64}$'),
    connected_ip     text        NULL CHECK (connected_ip ~ '^[0-9a-f.:]{2,45}$'),
    UNIQUE (delivery_id, attempt_number),
    CHECK (finished_at_utc >= started_at_utc),
    CHECK ((signing_key_id IS NULL) = (signed_at_utc IS NULL)),
    CHECK ((http_status IS NULL) <> (transport_error IS NULL)),
    CHECK (response_sha256 IS NULL OR http_status IS NOT NULL),
    CHECK (outcome_class <> 'ACKNOWLEDGED' OR http_status BETWEEN 200 AND 299),
    CHECK (outcome_class <> 'REDIRECT_REFUSED' OR http_status BETWEEN 300 AND 399),
    FOREIGN KEY (delivery_id, tenant_id) REFERENCES notify.webhook_deliveries (delivery_id, tenant_id),
    FOREIGN KEY (signing_key_id, tenant_id) REFERENCES notify.webhook_signing_keys (key_id, tenant_id)
);

-- An attempt is recorded only by the holder of the delivery's current lease
-- (fencing, 04-07 §9): a stale worker's result is refused.
CREATE FUNCTION notify.zp_attempt_fence() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    current_epoch bigint;
BEGIN
    SELECT d.fence_epoch INTO current_epoch FROM notify.webhook_deliveries d WHERE d.delivery_id = NEW.delivery_id;
    IF current_epoch IS DISTINCT FROM NEW.fence_epoch THEN
        RAISE EXCEPTION 'stale lease: attempt fence % is not the current %', NEW.fence_epoch, current_epoch
            USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER webhook_attempts_fence BEFORE INSERT ON notify.webhook_attempts
    FOR EACH ROW EXECUTE FUNCTION notify.zp_attempt_fence();
CREATE TRIGGER webhook_attempts_append_only BEFORE UPDATE OR DELETE ON notify.webhook_attempts
    FOR EACH ROW EXECUTE FUNCTION notify.zp_append_only();
CREATE TRIGGER webhook_attempts_append_only_truncate BEFORE TRUNCATE ON notify.webhook_attempts
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_append_only();

-- ---------------------------------------------------------------------------
-- delivery_schedule: identifiers and due times only, so one dispatcher can
-- find due deliveries across tenants and then work inside each tenant's own
-- RLS transaction (ADR 0006 §6 pattern). Not tenant-isolated by design; holds
-- nothing a tenant could learn from.
CREATE TABLE notify.delivery_schedule (
    delivery_id     uuid        PRIMARY KEY,
    environment     text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id       text        NOT NULL,
    cell_id         text        NOT NULL,
    legal_entity_id text        NOT NULL,
    due_at_utc      timestamptz NOT NULL,
    done_at_utc     timestamptz NULL,
    FOREIGN KEY (delivery_id, tenant_id) REFERENCES notify.webhook_deliveries (delivery_id, tenant_id)
);
CREATE INDEX delivery_schedule_due ON notify.delivery_schedule (due_at_utc) WHERE done_at_utc IS NULL;
CREATE FUNCTION notify.zp_schedule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'delivery schedule rows are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.delivery_id, NEW.environment, NEW.tenant_id, NEW.cell_id, NEW.legal_entity_id)
       IS DISTINCT FROM (OLD.delivery_id, OLD.environment, OLD.tenant_id, OLD.cell_id, OLD.legal_entity_id) THEN
        RAISE EXCEPTION 'schedule identity is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.done_at_utc IS NOT NULL THEN
        RAISE EXCEPTION 'finished schedule rows cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER delivery_schedule_guard BEFORE UPDATE OR DELETE ON notify.delivery_schedule
    FOR EACH ROW EXECUTE FUNCTION notify.zp_schedule_guard();
CREATE TRIGGER delivery_schedule_guard_truncate BEFORE TRUNCATE ON notify.delivery_schedule
    FOR EACH STATEMENT EXECUTE FUNCTION notify.zp_no_delete();

-- ---------------------------------------------------------------------------
-- Tenant isolation (ADR 0005 §6): forced RLS on every tenant table.
ALTER TABLE notify.webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.webhook_endpoints FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.webhook_endpoints
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
ALTER TABLE notify.webhook_signing_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.webhook_signing_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.webhook_signing_keys
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
ALTER TABLE notify.public_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.public_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.public_events
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
ALTER TABLE notify.webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.webhook_deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.webhook_deliveries
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
ALTER TABLE notify.webhook_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE notify.webhook_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notify.webhook_attempts
    USING (tenant_id = current_setting('zp.tenant_id', true)) WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

-- ---------------------------------------------------------------------------
-- Least privilege for zp_governance: read and insert; update only the columns
-- the use cases change; no DELETE anywhere. zp_relay gets nothing here.
GRANT SELECT, INSERT ON notify.webhook_endpoints, notify.webhook_signing_keys, notify.public_events,
    notify.webhook_deliveries, notify.webhook_attempts, notify.delivery_schedule TO zp_governance;
GRANT UPDATE (url_ciphertext, url_kek_id, url_host, url_sha256, local_test, status, verified_at_utc, api_version,
    row_version, updated_at_utc, revoked_at_utc) ON notify.webhook_endpoints TO zp_governance;
GRANT UPDATE (state, activated_at_utc, retired_at_utc, revoked_at_utc) ON notify.webhook_signing_keys TO zp_governance;
GRANT UPDATE (status, attempts, next_due_at_utc, fence_epoch, lease_owner, lease_until_utc, last_class,
    updated_at_utc, completed_at_utc) ON notify.webhook_deliveries TO zp_governance;
GRANT UPDATE (due_at_utc, done_at_utc) ON notify.delivery_schedule TO zp_governance;
-- +goose StatementEnd
