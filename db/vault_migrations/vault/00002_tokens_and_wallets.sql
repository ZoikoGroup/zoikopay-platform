-- +goose Up
-- BC-06 Isolated Card & Wallet Tokenization Vault (Phase 2).
-- Access restricted exclusively to role zp_vault inside isolated zoikopay_vault DB.
-- Strictly forbids storing CVV/CVC or raw PANs in metadata or display_summary.
-- +goose StatementBegin

CREATE FUNCTION vault.zp_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE FUNCTION vault.zp_assert_no_sensitive_metadata() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    txt text;
BEGIN
    IF TG_TABLE_NAME IN ('payment_methods', 'payment_method_tokens') THEN
        txt := NEW.display_summary::text;
    ELSE
        txt := NEW.metadata::text;
    END IF;
    IF txt ~* '"(pan|card_number|cardNumber|cvv|cvc|security_code|securityCode)"' THEN
        RAISE EXCEPTION 'prohibited sensitive card key in % metadata', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    IF txt ~ '(^|[^0-9a-fA-F_])([0-9][ -]*?){13,19}([^0-9a-fA-F_]|$)' THEN
        RAISE EXCEPTION 'prohibited card-like digit sequence in % metadata', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TABLE vault.kek_registry (
    kek_id         text        PRIMARY KEY CHECK (kek_id ~ '^[a-z0-9_-]{3,64}$'),
    status         text        NOT NULL CHECK (status IN ('ACTIVE','DECRYPT_ONLY','RETIRED')),
    algorithm      text        NOT NULL CHECK (algorithm = 'AES-256-GCM-WRAP'),
    created_at_utc timestamptz NOT NULL,
    rotated_at_utc timestamptz NULL
);
CREATE UNIQUE INDEX kek_registry_one_active ON vault.kek_registry (status) WHERE status = 'ACTIVE';
CREATE TRIGGER kek_no_delete BEFORE DELETE ON vault.kek_registry FOR EACH ROW EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER kek_no_truncate BEFORE TRUNCATE ON vault.kek_registry FOR EACH STATEMENT EXECUTE FUNCTION vault.zp_no_delete();

CREATE TABLE vault.token_sessions (
    session_id          uuid        PRIMARY KEY CHECK (uuid_extract_version(session_id) = 7),
    public_id           text        NOT NULL UNIQUE CHECK (public_id ~ '^tks_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment         text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    checkout_session_id text        NOT NULL,
    allowed_origin      text        NOT NULL CHECK (allowed_origin ~ '^https?://[^[:space:]]+$'),
    csrf_nonce_sha256   text        NOT NULL CHECK (csrf_nonce_sha256 ~ '^[0-9a-f]{64}$'),
    customer_reference  text        NULL,
    method_types        text[]      NOT NULL CHECK (cardinality(method_types) >= 1),
    single_use_only     boolean     NOT NULL DEFAULT false,
    status              text        NOT NULL CHECK (status IN ('OPEN','USED','EXPIRED','REVOKED')),
    expires_at_utc      timestamptz NOT NULL,
    used_at_utc         timestamptz NULL,
    created_at_utc      timestamptz NOT NULL
);
CREATE INDEX token_sessions_lookup ON vault.token_sessions (tenant_id, merchant_id, checkout_session_id);
CREATE TRIGGER token_sessions_no_delete BEFORE DELETE ON vault.token_sessions FOR EACH ROW EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER token_sessions_no_truncate BEFORE TRUNCATE ON vault.token_sessions FOR EACH STATEMENT EXECUTE FUNCTION vault.zp_no_delete();

CREATE TABLE vault.payment_methods (
    method_id               uuid        PRIMARY KEY CHECK (uuid_extract_version(method_id) = 7),
    public_id               text        NOT NULL UNIQUE CHECK (public_id ~ '^pm_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment             text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id               text        NOT NULL,
    merchant_id             text        NOT NULL,
    customer_reference      text        NOT NULL CHECK (length(trim(customer_reference)) BETWEEN 1 AND 128),
    method_type             text        NOT NULL CHECK (method_type IN ('card','apple_pay','google_pay','upi','bank_transfer','wallet','subscription')),
    fingerprint_sha256      text        NULL CHECK (fingerprint_sha256 IS NULL OR fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
    display_summary         jsonb       NOT NULL,
    network_token_ref       text        NULL,
    consent_granted_at_utc  timestamptz NOT NULL,
    consent_purpose         text        NOT NULL CHECK (length(trim(consent_purpose)) BETWEEN 3 AND 160),
    status                  text        NOT NULL CHECK (status IN ('ACTIVE','SUSPENDED','EXPIRED','REVOKED')),
    revoked_at_utc          timestamptz NULL,
    revoked_reason          text        NULL,
    expires_at_utc          timestamptz NOT NULL,
    created_at_utc          timestamptz NOT NULL,
    CHECK (expires_at_utc > created_at_utc)
);
CREATE INDEX payment_methods_customer ON vault.payment_methods (tenant_id, merchant_id, customer_reference, environment) WHERE status = 'ACTIVE';
CREATE INDEX payment_methods_fingerprint ON vault.payment_methods (tenant_id, merchant_id, environment, fingerprint_sha256) WHERE fingerprint_sha256 IS NOT NULL;
CREATE TRIGGER payment_methods_no_delete BEFORE DELETE ON vault.payment_methods FOR EACH ROW EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER payment_methods_no_truncate BEFORE TRUNCATE ON vault.payment_methods FOR EACH STATEMENT EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER payment_methods_no_sensitive BEFORE INSERT OR UPDATE ON vault.payment_methods FOR EACH ROW EXECUTE FUNCTION vault.zp_assert_no_sensitive_metadata();

CREATE TABLE vault.payment_method_tokens (
    token_id           uuid        PRIMARY KEY CHECK (uuid_extract_version(token_id) = 7),
    public_id          text        NOT NULL UNIQUE CHECK (public_id ~ '^pmt_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment        text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id          text        NOT NULL,
    merchant_id        text        NOT NULL,
    payment_method_id  uuid        NULL REFERENCES vault.payment_methods (method_id),
    customer_reference text        NULL,
    token_session_id   text        NULL,
    method_type        text        NOT NULL CHECK (method_type IN ('card','apple_pay','google_pay','upi','bank_transfer','wallet','subscription')),
    usage_mode         text        NOT NULL CHECK (usage_mode IN ('SINGLE_USE','REUSABLE')),
    fingerprint_sha256 text        NULL CHECK (fingerprint_sha256 IS NULL OR fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
    display_summary    jsonb       NOT NULL,
    status             text        NOT NULL CHECK (status IN ('ACTIVE','CONSUMED','EXPIRED','REVOKED')),
    consumed_intent_id text        NULL,
    consumed_at_utc    timestamptz NULL,
    expires_at_utc     timestamptz NOT NULL,
    created_at_utc     timestamptz NOT NULL,
    CHECK (expires_at_utc > created_at_utc),
    CHECK ((usage_mode = 'REUSABLE') OR consumed_at_utc IS NULL OR status = 'CONSUMED')
);
CREATE INDEX payment_method_tokens_lookup ON vault.payment_method_tokens (tenant_id, merchant_id, environment, status);
CREATE TRIGGER tokens_no_delete BEFORE DELETE ON vault.payment_method_tokens FOR EACH ROW EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER tokens_no_truncate BEFORE TRUNCATE ON vault.payment_method_tokens FOR EACH STATEMENT EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER tokens_no_sensitive BEFORE INSERT OR UPDATE ON vault.payment_method_tokens FOR EACH ROW EXECUTE FUNCTION vault.zp_assert_no_sensitive_metadata();

CREATE FUNCTION vault.zp_token_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF OLD.status = 'REVOKED' AND NEW.status IS DISTINCT FROM 'REVOKED' THEN
        RAISE EXCEPTION 'revoked tokens cannot be reactivated' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status = 'CONSUMED' AND NEW.status IS DISTINCT FROM 'CONSUMED' THEN
        RAISE EXCEPTION 'consumed single-use tokens cannot be reused' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.consumed_intent_id IS NOT NULL AND NEW.consumed_intent_id IS DISTINCT FROM OLD.consumed_intent_id THEN
        RAISE EXCEPTION 'consumed intent binding is immutable' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER token_lifecycle_guard BEFORE UPDATE ON vault.payment_method_tokens FOR EACH ROW EXECUTE FUNCTION vault.zp_token_guard();

CREATE TABLE vault.encrypted_instruments (
    token_id        uuid        PRIMARY KEY REFERENCES vault.payment_method_tokens (token_id),
    tenant_id       text        NOT NULL,
    merchant_id     text        NOT NULL,
    kek_id          text        NOT NULL REFERENCES vault.kek_registry (kek_id),
    wrapped_dek     bytea       NOT NULL CHECK (octet_length(wrapped_dek) >= 16),
    dek_nonce       bytea       NOT NULL CHECK (octet_length(dek_nonce) = 12),
    ciphertext      bytea       NOT NULL CHECK (octet_length(ciphertext) >= 16),
    payload_nonce   bytea       NOT NULL CHECK (octet_length(payload_nonce) = 12),
    aad_digest      text        NOT NULL CHECK (aad_digest ~ '^[0-9a-f]{64}$'),
    shredded_at_utc timestamptz NULL,
    rotated_at_utc  timestamptz NULL,
    created_at_utc  timestamptz NOT NULL
);
CREATE TRIGGER encrypted_no_delete BEFORE DELETE ON vault.encrypted_instruments FOR EACH ROW EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER encrypted_no_truncate BEFORE TRUNCATE ON vault.encrypted_instruments FOR EACH STATEMENT EXECUTE FUNCTION vault.zp_no_delete();

CREATE TABLE vault.token_audit_events (
    event_id          uuid        PRIMARY KEY CHECK (uuid_extract_version(event_id) = 7),
    environment       text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id         text        NOT NULL,
    merchant_id       text        NOT NULL,
    subject_public_id text        NOT NULL,
    event_type        text        NOT NULL,
    actor_id          text        NOT NULL,
    kek_id            text        NULL,
    metadata          jsonb       NOT NULL DEFAULT '{}'::jsonb,
    created_at_utc    timestamptz NOT NULL
);
CREATE INDEX token_audit_subject ON vault.token_audit_events (tenant_id, subject_public_id, created_at_utc DESC);
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON vault.token_audit_events FOR EACH ROW EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON vault.token_audit_events FOR EACH STATEMENT EXECUTE FUNCTION vault.zp_no_delete();
CREATE TRIGGER audit_no_sensitive BEFORE INSERT ON vault.token_audit_events FOR EACH ROW EXECUTE FUNCTION vault.zp_assert_no_sensitive_metadata();

ALTER TABLE vault.token_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault.token_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vault.token_sessions
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

ALTER TABLE vault.payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault.payment_methods FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vault.payment_methods
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

ALTER TABLE vault.payment_method_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault.payment_method_tokens FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vault.payment_method_tokens
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

ALTER TABLE vault.encrypted_instruments ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault.encrypted_instruments FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vault.encrypted_instruments
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

ALTER TABLE vault.token_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault.token_audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON vault.token_audit_events
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

GRANT SELECT, INSERT ON vault.kek_registry TO zp_vault;
GRANT UPDATE (status, rotated_at_utc) ON vault.kek_registry TO zp_vault;

GRANT SELECT, INSERT ON vault.token_sessions TO zp_vault;
GRANT UPDATE (status, used_at_utc) ON vault.token_sessions TO zp_vault;

GRANT SELECT, INSERT ON vault.payment_methods TO zp_vault;
GRANT UPDATE (status, revoked_at_utc, revoked_reason, network_token_ref) ON vault.payment_methods TO zp_vault;

GRANT SELECT, INSERT ON vault.payment_method_tokens TO zp_vault;
GRANT UPDATE (status, consumed_intent_id, consumed_at_utc) ON vault.payment_method_tokens TO zp_vault;

GRANT SELECT, INSERT ON vault.encrypted_instruments TO zp_vault;
GRANT UPDATE (kek_id, wrapped_dek, dek_nonce, shredded_at_utc, rotated_at_utc) ON vault.encrypted_instruments TO zp_vault;

GRANT SELECT, INSERT ON vault.token_audit_events TO zp_vault;
-- +goose StatementEnd
