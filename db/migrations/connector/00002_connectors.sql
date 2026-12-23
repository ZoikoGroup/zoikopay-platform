-- +goose Up
-- BC-04 Acquiring-bank connector profiles, provider attempt dispatches, and
-- signed webhook intake log (ADR 0009 §2.6).
-- +goose StatementBegin

CREATE FUNCTION connector.zp_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TABLE connector.acquirer_profiles (
    connector_id         text        PRIMARY KEY CHECK (connector_id ~ '^[a-z0-9_-]{3,64}$'),
    display_name         text        NOT NULL,
    rail_type            text        NOT NULL CHECK (rail_type IN ('direct_acquirer','card_scheme','upi_switch','domestic_bank','sandbox_mock')),
    environment          text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    provider_account_id  text        NOT NULL,
    supported_currencies text[]      NOT NULL,
    supported_methods    text[]      NOT NULL,
    enabled              boolean     NOT NULL DEFAULT true,
    live_enabled         boolean     NOT NULL DEFAULT false CHECK (live_enabled = false),
    created_at_utc       timestamptz NOT NULL
);

CREATE TABLE connector.provider_attempts (
    attempt_id               uuid        PRIMARY KEY CHECK (uuid_extract_version(attempt_id) = 7),
    tenant_id                text        NOT NULL,
    merchant_id              text        NOT NULL,
    environment              text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    operation_id             text        NOT NULL,
    operation_kind           text        NOT NULL CHECK (operation_kind IN ('CONFIRM','CAPTURE','VOID','REFUND')),
    provider_instruction_key uuid        NOT NULL UNIQUE,
    connector_id             text        NOT NULL REFERENCES connector.acquirer_profiles (connector_id),
    provider_account_id      text        NOT NULL,
    provider_reference       text        NULL,
    amount_minor             bigint      NOT NULL CHECK (amount_minor > 0),
    currency                 text        NOT NULL CHECK (currency IN ('EUR','GBP','INR','USD')),
    normalized_outcome       text        NULL,
    attempt_status           text        NOT NULL,
    raw_status               text        NULL,
    idempotency_digest       text        NOT NULL CHECK (idempotency_digest ~ '^[0-9a-f]{64}$'),
    created_at_utc           timestamptz NOT NULL,
    updated_at_utc           timestamptz NOT NULL
);

CREATE INDEX provider_attempts_op ON connector.provider_attempts (operation_id);
CREATE TRIGGER provider_attempts_no_delete BEFORE DELETE ON connector.provider_attempts
    FOR EACH ROW EXECUTE FUNCTION connector.zp_no_delete();
CREATE TRIGGER provider_attempts_no_truncate BEFORE TRUNCATE ON connector.provider_attempts
    FOR EACH STATEMENT EXECUTE FUNCTION connector.zp_no_delete();

CREATE TABLE connector.provider_webhook_events (
    webhook_event_id         uuid        PRIMARY KEY CHECK (uuid_extract_version(webhook_event_id) = 7),
    connector_id             text        NOT NULL,
    provider_event_id        text        NOT NULL,
    provider_instruction_key uuid        NULL,
    signature_verified       boolean     NOT NULL,
    payload_sha256           text        NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    normalized_outcome       text        NULL,
    received_at_utc          timestamptz NOT NULL,
    UNIQUE (connector_id, provider_event_id)
);

CREATE TRIGGER provider_webhooks_append_only BEFORE UPDATE OR DELETE ON connector.provider_webhook_events
    FOR EACH ROW EXECUTE FUNCTION connector.zp_no_delete();
CREATE TRIGGER provider_webhooks_no_truncate BEFORE TRUNCATE ON connector.provider_webhook_events
    FOR EACH STATEMENT EXECUTE FUNCTION connector.zp_no_delete();

ALTER TABLE connector.provider_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE connector.provider_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connector.provider_attempts
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

GRANT SELECT, INSERT, UPDATE (provider_account_id, provider_reference, normalized_outcome, attempt_status, raw_status, updated_at_utc)
    ON connector.provider_attempts TO zp_execution;
GRANT SELECT, INSERT, UPDATE (display_name, rail_type, provider_account_id, supported_currencies, supported_methods, enabled) ON connector.acquirer_profiles TO zp_execution;
GRANT SELECT, INSERT ON connector.provider_webhook_events TO zp_execution;
-- +goose StatementEnd
