-- +goose Up
-- BC-02 Merchant terminal configuration & payment routing policy (Phase 1).
-- Writer: zp_execution. live_enabled remains locked false until licensing &
-- sponsor-bank certifications are approved.
-- +goose StatementBegin

CREATE FUNCTION eligibility.zp_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TABLE eligibility.merchant_terminals (
    terminal_id                 uuid        PRIMARY KEY CHECK (uuid_extract_version(terminal_id) = 7),
    public_id                   text        NOT NULL UNIQUE
                                            CHECK (public_id ~ '^trm_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment                 text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id                   text        NOT NULL,
    merchant_id                 text        NOT NULL,
    cell_id                     text        NOT NULL,
    legal_entity_id             text        NOT NULL,
    display_label               text        NOT NULL CHECK (length(trim(display_label)) BETWEEN 2 AND 120),
    statement_descriptor        text        NOT NULL CHECK (length(trim(statement_descriptor)) BETWEEN 2 AND 32),
    mcc                         text        NOT NULL DEFAULT '5999' CHECK (mcc ~ '^[0-9]{4}$'),
    allowed_currencies          text[]      NOT NULL CHECK (cardinality(allowed_currencies) >= 1 AND allowed_currencies <@ ARRAY['EUR','GBP','INR','USD']::text[]),
    allowed_methods             text[]      NOT NULL CHECK (cardinality(allowed_methods) >= 1 AND allowed_methods <@ ARRAY['card','upi','bank_transfer','wallet','subscription']::text[]),
    default_capture_method      text        NOT NULL CHECK (default_capture_method IN ('AUTOMATIC','MANUAL')),
    preferred_connector_id      text        NOT NULL,
    fallback_connector_ids      text[]      NOT NULL DEFAULT '{}',
    max_retry_attempts          integer     NOT NULL DEFAULT 2 CHECK (max_retry_attempts BETWEEN 0 AND 5),
    resolution_deadline_seconds integer     NOT NULL DEFAULT 300 CHECK (resolution_deadline_seconds BETWEEN 30 AND 86400),
    live_enabled                boolean     NOT NULL DEFAULT false CHECK (live_enabled = false),
    payments_enabled            boolean     NOT NULL DEFAULT false,
    status                      text        NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED','DRAFT')),
    policy_version              text        NOT NULL,
    created_at_utc              timestamptz NOT NULL,
    updated_at_utc              timestamptz NOT NULL,
    UNIQUE (tenant_id, merchant_id, environment)
);

CREATE INDEX merchant_terminals_lookup ON eligibility.merchant_terminals (tenant_id, merchant_id, environment);

CREATE TRIGGER merchant_terminals_no_delete BEFORE DELETE ON eligibility.merchant_terminals
    FOR EACH ROW EXECUTE FUNCTION eligibility.zp_no_delete();
CREATE TRIGGER merchant_terminals_no_truncate BEFORE TRUNCATE ON eligibility.merchant_terminals
    FOR EACH STATEMENT EXECUTE FUNCTION eligibility.zp_no_delete();

ALTER TABLE eligibility.merchant_terminals ENABLE ROW LEVEL SECURITY;
ALTER TABLE eligibility.merchant_terminals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON eligibility.merchant_terminals
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

GRANT SELECT, INSERT ON eligibility.merchant_terminals TO zp_execution;
GRANT UPDATE (display_label, statement_descriptor, mcc, allowed_currencies, allowed_methods,
    default_capture_method, preferred_connector_id, fallback_connector_ids, max_retry_attempts,
    resolution_deadline_seconds, payments_enabled, status, policy_version, updated_at_utc)
    ON eligibility.merchant_terminals TO zp_execution;
-- +goose StatementEnd
