-- +goose Up
-- BC-03 Phase 1: Independent refund aggregate (re_...), operation kind REFUND,
-- and append-only refund transition audit (06-01 §8.3; ADR 0009 §2.5).
-- +goose StatementBegin

-- zp:contract expand payment.payment_operations.kind to admit REFUND alongside CONFIRM, CAPTURE, VOID
ALTER TABLE payment.payment_operations DROP CONSTRAINT IF EXISTS payment_operations_kind_check;
ALTER TABLE payment.payment_operations ADD CONSTRAINT payment_operations_kind_check
    CHECK (kind IN ('CONFIRM','CAPTURE','VOID','REFUND'));

-- zp:contract scope payment_operations_one_active to primary intent operations (CONFIRM, CAPTURE, VOID) so multiple partial refunds remain independent
DROP INDEX IF EXISTS payment.payment_operations_one_active;
CREATE UNIQUE INDEX payment_operations_one_active ON payment.payment_operations (intent_id)
    WHERE kind IN ('CONFIRM','CAPTURE','VOID') AND resolution IN ('PENDING','UNKNOWN','CONFLICTED');

CREATE TABLE payment.refunds (
    refund_id           uuid        PRIMARY KEY CHECK (uuid_extract_version(refund_id) = 7),
    public_id           text        NOT NULL UNIQUE
                                    CHECK (public_id ~ '^re_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    intent_id           uuid        NOT NULL REFERENCES payment.payment_intents (intent_id),
    environment         text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    cell_id             text        NOT NULL,
    legal_entity_id     text        NOT NULL,
    operation_id        uuid        NOT NULL UNIQUE REFERENCES payment.payment_operations (operation_id),
    economic_effect_id  uuid        NOT NULL UNIQUE CHECK (uuid_extract_version(economic_effect_id) = 7),
    amount_minor        bigint      NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 999999999999999),
    currency            text        NOT NULL CHECK (currency IN ('EUR','GBP','INR','USD')),
    reason              text        NOT NULL CHECK (reason IN ('duplicate','fraudulent','requested_by_customer','expired_uncaptured_reversal','other')),
    merchant_reference  text        NULL CHECK (length(merchant_reference) BETWEEN 1 AND 128),
    status              text        NOT NULL CHECK (status IN ('REQUESTED','PROCESSING','SUCCEEDED','FAILED','UNKNOWN')),
    aggregate_version   bigint      NOT NULL CHECK (aggregate_version > 0),
    status_reason_code  text        NULL,
    created_at_utc      timestamptz NOT NULL,
    updated_at_utc      timestamptz NOT NULL,
    resolved_at_utc     timestamptz NULL,
    CHECK ((status IN ('SUCCEEDED','FAILED')) = (resolved_at_utc IS NOT NULL))
);

CREATE INDEX refunds_by_intent ON payment.refunds (intent_id, created_at_utc DESC);
CREATE INDEX refunds_list ON payment.refunds (tenant_id, merchant_id, environment, public_id);

-- Enforce cumulative refund cap (sum(refund.amount_minor) <= intent.captured_minor) under parent intent lock.
CREATE FUNCTION payment.zp_refund_cap_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    v_intent payment.payment_intents%ROWTYPE;
    v_committed bigint;
BEGIN
    SELECT * INTO v_intent FROM payment.payment_intents WHERE intent_id = NEW.intent_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'parent payment intent not found' USING ERRCODE = 'foreign_key_violation';
    END IF;
    IF (v_intent.tenant_id, v_intent.merchant_id, v_intent.environment, v_intent.currency)
       IS DISTINCT FROM
       (NEW.tenant_id, NEW.merchant_id, NEW.environment, NEW.currency) THEN
        RAISE EXCEPTION 'refund scope/currency must match parent payment intent' USING ERRCODE = 'restrict_violation';
    END IF;
    IF v_intent.captured_minor <= 0 THEN
        RAISE EXCEPTION 'cannot refund an uncaptured payment intent' USING ERRCODE = 'restrict_violation';
    END IF;
    SELECT coalesce(sum(amount_minor), 0) INTO v_committed
    FROM payment.refunds
    WHERE intent_id = NEW.intent_id AND status IN ('REQUESTED','PROCESSING','SUCCEEDED','UNKNOWN');
    IF v_committed + NEW.amount_minor > v_intent.captured_minor THEN
        RAISE EXCEPTION 'cumulative refund amount % exceeds captured amount %', v_committed + NEW.amount_minor, v_intent.captured_minor
            USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER refunds_cap_guard BEFORE INSERT ON payment.refunds
    FOR EACH ROW EXECUTE FUNCTION payment.zp_refund_cap_guard();

CREATE FUNCTION payment.zp_refund_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'refunds are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.refund_id, NEW.public_id, NEW.intent_id, NEW.environment, NEW.tenant_id, NEW.merchant_id,
        NEW.cell_id, NEW.legal_entity_id, NEW.operation_id, NEW.economic_effect_id,
        NEW.amount_minor, NEW.currency, NEW.reason, NEW.merchant_reference, NEW.created_at_utc)
       IS DISTINCT FROM
       (OLD.refund_id, OLD.public_id, OLD.intent_id, OLD.environment, OLD.tenant_id, OLD.merchant_id,
        OLD.cell_id, OLD.legal_entity_id, OLD.operation_id, OLD.economic_effect_id,
        OLD.amount_minor, OLD.currency, OLD.reason, OLD.merchant_reference, OLD.created_at_utc) THEN
        RAISE EXCEPTION 'immutable refund field changed' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.aggregate_version <> OLD.aggregate_version + 1 THEN
        RAISE EXCEPTION 'refund aggregate_version must advance by one' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status IN ('SUCCEEDED','FAILED') AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'terminal refund status % cannot change', OLD.status USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER refunds_guard BEFORE UPDATE OR DELETE ON payment.refunds
    FOR EACH ROW EXECUTE FUNCTION payment.zp_refund_guard();
CREATE TRIGGER refunds_guard_truncate BEFORE TRUNCATE ON payment.refunds
    FOR EACH STATEMENT EXECUTE FUNCTION payment.zp_no_delete();

CREATE TABLE payment.refund_transitions (
    transition_id     uuid        PRIMARY KEY CHECK (uuid_extract_version(transition_id) = 7),
    refund_id         uuid        NOT NULL REFERENCES payment.refunds (refund_id),
    tenant_id         text        NOT NULL,
    aggregate_version bigint      NOT NULL,
    input             text        NOT NULL,
    from_status       text        NULL,
    to_status         text        NOT NULL,
    operation_id      uuid        NOT NULL REFERENCES payment.payment_operations (operation_id),
    observation_id    uuid        NULL REFERENCES payment.provider_observations (observation_id),
    actor             text        NOT NULL,
    reason_code       text        NULL,
    correlation_id    text        NOT NULL,
    recorded_at_utc   timestamptz NOT NULL,
    UNIQUE (refund_id, aggregate_version)
);
CREATE TRIGGER refund_transitions_append_only BEFORE UPDATE OR DELETE ON payment.refund_transitions
    FOR EACH ROW EXECUTE FUNCTION payment.zp_append_only();
CREATE TRIGGER refund_transitions_append_only_truncate BEFORE TRUNCATE ON payment.refund_transitions
    FOR EACH STATEMENT EXECUTE FUNCTION payment.zp_append_only();

ALTER TABLE payment.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment.refunds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment.refunds
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

ALTER TABLE payment.refund_transitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment.refund_transitions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON payment.refund_transitions
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));

GRANT SELECT, INSERT ON payment.refunds, payment.refund_transitions TO zp_execution;
GRANT UPDATE (status, aggregate_version, status_reason_code, updated_at_utc, resolved_at_utc)
    ON payment.refunds TO zp_execution;
-- +goose StatementEnd
