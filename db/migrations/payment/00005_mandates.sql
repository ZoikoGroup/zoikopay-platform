-- +goose Up
-- BC-03: TEST-only recurring payment mandates (mdt_...) for merchant-initiated
-- transactions. A mandate records the customer's stored-credential consent
-- (exact terms, their SHA-256, when consented, scope and revocation) separately
-- from the vault's reusable payment method (pm_...), which it only references
-- (Business Requirements: "Recurring or merchant-initiated payments require a
-- distinct consent/mandate and token provenance contract").
-- +goose StatementBegin

CREATE TABLE payment.mandates (
    mandate_id            uuid        PRIMARY KEY CHECK (uuid_extract_version(mandate_id) = 7),
    public_id             text        NOT NULL UNIQUE
                                      CHECK (public_id ~ '^mdt_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment           text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id             text        NOT NULL,
    merchant_id           text        NOT NULL,
    cell_id               text        NOT NULL,
    legal_entity_id       text        NOT NULL,
    payment_method_ref    text        NOT NULL
                                      CHECK (payment_method_ref ~ '^pm_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    customer_reference    text        NOT NULL CHECK (length(customer_reference) BETWEEN 1 AND 120),
    currency              text        NOT NULL CHECK (currency IN ('EUR','GBP','INR','USD')),
    currency_spec_version text        NOT NULL,
    max_amount_minor      bigint      NOT NULL CHECK (max_amount_minor > 0 AND max_amount_minor <= 999999999999999),
    billing_interval      text        NOT NULL CHECK (billing_interval IN ('month','year')),
    description           text        NOT NULL CHECK (length(description) BETWEEN 1 AND 200),
    consent_text          text        NOT NULL CHECK (length(consent_text) BETWEEN 1 AND 2000),
    consent_text_sha256   text        NOT NULL CHECK (consent_text_sha256 ~ '^[0-9a-f]{64}$'),
    consented_at_utc      timestamptz NOT NULL,
    status                text        NOT NULL CHECK (status IN ('ACTIVE','REVOKED')),
    created_by            text        NOT NULL,
    created_at_utc        timestamptz NOT NULL,
    revoked_at_utc        timestamptz NULL,
    revoked_by            text        NULL,
    -- TEST only until LIVE mandates are approved; lifting this needs a reviewed migration.
    CONSTRAINT mandates_test_only CHECK (environment = 'TEST'),
    CONSTRAINT mandates_consent_digest CHECK (consent_text_sha256 = encode(sha256(convert_to(consent_text, 'UTF8')), 'hex')),
    CONSTRAINT mandates_consent_not_future CHECK (consented_at_utc <= created_at_utc),
    CONSTRAINT mandates_revocation CHECK ((status = 'REVOKED') = (revoked_at_utc IS NOT NULL)
                                          AND (revoked_at_utc IS NULL) = (revoked_by IS NULL))
);

CREATE INDEX mandates_by_customer ON payment.mandates (merchant_id, customer_reference);
CREATE INDEX mandates_list ON payment.mandates (tenant_id, merchant_id, environment, public_id);

-- Consent is immutable; the only change is ACTIVE -> REVOKED, once. Never deleted.
CREATE FUNCTION payment.zp_mandate_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'mandates are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.mandate_id, NEW.public_id, NEW.environment, NEW.tenant_id, NEW.merchant_id, NEW.cell_id, NEW.legal_entity_id,
        NEW.payment_method_ref, NEW.customer_reference, NEW.currency, NEW.currency_spec_version, NEW.max_amount_minor,
        NEW.billing_interval, NEW.description, NEW.consent_text, NEW.consent_text_sha256, NEW.consented_at_utc,
        NEW.created_by, NEW.created_at_utc)
       IS DISTINCT FROM
       (OLD.mandate_id, OLD.public_id, OLD.environment, OLD.tenant_id, OLD.merchant_id, OLD.cell_id, OLD.legal_entity_id,
        OLD.payment_method_ref, OLD.customer_reference, OLD.currency, OLD.currency_spec_version, OLD.max_amount_minor,
        OLD.billing_interval, OLD.description, OLD.consent_text, OLD.consent_text_sha256, OLD.consented_at_utc,
        OLD.created_by, OLD.created_at_utc) THEN
        RAISE EXCEPTION 'immutable mandate field changed' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status = 'REVOKED' AND (NEW.status, NEW.revoked_at_utc, NEW.revoked_by)
       IS DISTINCT FROM (OLD.status, OLD.revoked_at_utc, OLD.revoked_by) THEN
        RAISE EXCEPTION 'a revoked mandate cannot change' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER mandates_guard BEFORE UPDATE OR DELETE ON payment.mandates
    FOR EACH ROW EXECUTE FUNCTION payment.zp_mandate_guard();
CREATE TRIGGER mandates_guard_truncate BEFORE TRUNCATE ON payment.mandates
    FOR EACH STATEMENT EXECUTE FUNCTION payment.zp_no_delete();

ALTER TABLE payment.mandates ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment.mandates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment.mandates
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

GRANT SELECT, INSERT ON payment.mandates TO zp_execution;
GRANT UPDATE (status, revoked_at_utc, revoked_by) ON payment.mandates TO zp_execution;

-- A merchant-initiated intent references the mandate it charges under (nullable;
-- customer-present intents have none). zp_execution gets no UPDATE on it.
ALTER TABLE payment.payment_intents ADD COLUMN mandate_id uuid NULL REFERENCES payment.mandates (mandate_id);
CREATE INDEX payment_intents_by_mandate ON payment.payment_intents (mandate_id) WHERE mandate_id IS NOT NULL;

-- DB guard behind the application check: an intent may be created under a
-- mandate only if the mandate is ACTIVE, in the same scope and currency, for
-- the same payment method, and the amount is within the per-charge cap. The
-- mandate row is share-locked so a concurrent revoke serializes with it.
CREATE FUNCTION payment.zp_intent_mandate_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    v_mandate payment.mandates%ROWTYPE;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.mandate_id IS DISTINCT FROM OLD.mandate_id THEN
            RAISE EXCEPTION 'payment intent mandate_id is immutable' USING ERRCODE = 'restrict_violation';
        END IF;
        IF NEW.mandate_id IS NOT NULL AND NEW.payment_method_token_ref IS DISTINCT FROM OLD.payment_method_token_ref THEN
            RAISE EXCEPTION 'a mandate-backed intent cannot change its payment method' USING ERRCODE = 'restrict_violation';
        END IF;
        RETURN NEW;
    END IF;
    IF NEW.mandate_id IS NULL THEN
        RETURN NEW;
    END IF;
    SELECT * INTO v_mandate FROM payment.mandates WHERE mandate_id = NEW.mandate_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'mandate not found' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF (v_mandate.tenant_id, v_mandate.merchant_id, v_mandate.environment, v_mandate.currency, v_mandate.payment_method_ref)
       IS DISTINCT FROM
       (NEW.tenant_id, NEW.merchant_id, NEW.environment, NEW.currency, NEW.payment_method_token_ref) THEN
        RAISE EXCEPTION 'intent scope, currency or payment method does not match its mandate' USING ERRCODE = 'restrict_violation';
    END IF;
    IF v_mandate.status <> 'ACTIVE' THEN
        RAISE EXCEPTION 'mandate is not active' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.amount_requested_minor > v_mandate.max_amount_minor THEN
        RAISE EXCEPTION 'amount % exceeds mandate cap %', NEW.amount_requested_minor, v_mandate.max_amount_minor
            USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER payment_intents_mandate_guard BEFORE INSERT OR UPDATE ON payment.payment_intents
    FOR EACH ROW EXECUTE FUNCTION payment.zp_intent_mandate_guard();
-- +goose StatementEnd
