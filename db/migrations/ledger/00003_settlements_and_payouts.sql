-- +goose Up
-- BC-05 Verified Beneficiaries, Settlement Batches, Maker-Checker Payouts and Disputes (Phase 3).
-- Writer: zp_finance (deployable D3). Keeps live_enabled = false and blocks self-approval.
-- +goose StatementBegin

CREATE TABLE ledger.beneficiaries (
    beneficiary_id      uuid        PRIMARY KEY CHECK (uuid_extract_version(beneficiary_id) = 7),
    public_id           text        NOT NULL UNIQUE
                                    CHECK (public_id ~ '^ben_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment         text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    rail                text        NOT NULL CHECK (rail IN ('FPS', 'SEPA', 'ACH', 'IMPS', 'NEFT', 'SWIFT')),
    currency            text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    bank_name           text        NOT NULL CHECK (length(bank_name) BETWEEN 2 AND 120),
    account_holder      text        NOT NULL CHECK (length(account_holder) BETWEEN 2 AND 120),
    account_last4       text        NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
    routing_mask        text        NOT NULL CHECK (length(routing_mask) BETWEEN 3 AND 32),
    account_fingerprint_sha256 text NOT NULL CHECK (account_fingerprint_sha256 ~ '^[0-9a-f]{64}$'),
    verification_status text        NOT NULL CHECK (verification_status IN ('PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED')),
    verification_note   text        NULL,
    created_by          text        NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    verified_by         text        NULL,
    created_at_utc      timestamptz NOT NULL,
    verified_at_utc     timestamptz NULL,
    updated_at_utc      timestamptz NOT NULL,
    CHECK (verified_by IS NULL OR verified_by <> created_by),
    CHECK ((verification_status IN ('VERIFIED', 'REJECTED')) = (verified_by IS NOT NULL)),
    UNIQUE (environment, tenant_id, merchant_id, rail, currency, account_fingerprint_sha256)
);
CREATE INDEX beneficiaries_merchant ON ledger.beneficiaries (tenant_id, merchant_id, environment, verification_status);

CREATE TRIGGER beneficiaries_no_delete BEFORE DELETE ON ledger.beneficiaries
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_no_delete();
CREATE TRIGGER beneficiaries_no_delete_truncate BEFORE TRUNCATE ON ledger.beneficiaries
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_no_delete();
ALTER TABLE ledger.beneficiaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.beneficiaries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.beneficiaries
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.beneficiaries TO zp_finance;
GRANT UPDATE (verification_status, verification_note, verified_by, verified_at_utc, updated_at_utc) ON ledger.beneficiaries TO zp_finance;

CREATE TABLE ledger.settlement_batches (
    batch_id            uuid        PRIMARY KEY CHECK (uuid_extract_version(batch_id) = 7),
    public_id           text        NOT NULL UNIQUE
                                    CHECK (public_id ~ '^stl_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment         text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    currency            text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    period_start_utc    timestamptz NOT NULL,
    period_end_utc      timestamptz NOT NULL,
    gross_minor         bigint      NOT NULL DEFAULT 0 CHECK (gross_minor >= 0),
    fees_minor          bigint      NOT NULL DEFAULT 0 CHECK (fees_minor >= 0),
    tax_minor           bigint      NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
    reserve_minor       bigint      NOT NULL DEFAULT 0 CHECK (reserve_minor >= 0),
    refunds_minor       bigint      NOT NULL DEFAULT 0 CHECK (refunds_minor >= 0),
    disputes_minor      bigint      NOT NULL DEFAULT 0 CHECK (disputes_minor >= 0),
    net_payable_minor   bigint      NOT NULL,
    status              text        NOT NULL CHECK (status IN ('CALCULATED', 'SCHEDULED', 'SETTLED', 'CANCELED')),
    economic_effect_id  uuid        NOT NULL UNIQUE,
    journal_id          uuid        NULL REFERENCES ledger.journals (journal_id),
    created_at_utc      timestamptz NOT NULL,
    settled_at_utc      timestamptz NULL,
    CHECK (period_end_utc >= period_start_utc)
);
CREATE INDEX settlement_batches_merchant ON ledger.settlement_batches (tenant_id, merchant_id, environment, currency, created_at_utc DESC);

CREATE TRIGGER settlement_batches_no_delete BEFORE DELETE ON ledger.settlement_batches
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_no_delete();
CREATE TRIGGER settlement_batches_no_delete_truncate BEFORE TRUNCATE ON ledger.settlement_batches
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_no_delete();
ALTER TABLE ledger.settlement_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.settlement_batches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.settlement_batches
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.settlement_batches TO zp_finance;
GRANT UPDATE (status, journal_id, settled_at_utc) ON ledger.settlement_batches TO zp_finance;

CREATE TABLE ledger.payouts (
    payout_id           uuid        PRIMARY KEY CHECK (uuid_extract_version(payout_id) = 7),
    public_id           text        NOT NULL UNIQUE
                                    CHECK (public_id ~ '^po_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment         text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    beneficiary_id      uuid        NOT NULL REFERENCES ledger.beneficiaries (beneficiary_id),
    settlement_batch_id uuid        NULL REFERENCES ledger.settlement_batches (batch_id),
    currency            text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    amount_minor        bigint      NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 999999999999999),
    status              text        NOT NULL CHECK (status IN (
                                        'REQUIRES_APPROVAL', 'APPROVED', 'SUBMITTED_SIMULATED',
                                        'SETTLED_SIMULATED', 'REJECTED', 'CANCELED', 'FAILED'
                                    )),
    live_enabled        boolean     NOT NULL DEFAULT false CHECK (live_enabled = false),
    economic_effect_id  uuid        NOT NULL UNIQUE,
    reserve_journal_id  uuid        NULL REFERENCES ledger.journals (journal_id),
    settlement_journal_id uuid      NULL REFERENCES ledger.journals (journal_id),
    created_by          text        NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
    approved_by         text        NULL,
    rejected_by         text        NULL,
    rejection_reason    text        NULL,
    scheduled_for_utc   timestamptz NOT NULL,
    approved_at_utc     timestamptz NULL,
    executed_at_utc     timestamptz NULL,
    created_at_utc      timestamptz NOT NULL,
    updated_at_utc      timestamptz NOT NULL,
    CHECK (approved_by IS NULL OR approved_by <> created_by),
    CHECK (rejected_by IS NULL OR rejected_by <> created_by),
    CHECK (status NOT IN ('APPROVED', 'SUBMITTED_SIMULATED', 'SETTLED_SIMULATED') OR approved_by IS NOT NULL)
);
CREATE INDEX payouts_merchant ON ledger.payouts (tenant_id, merchant_id, environment, status, created_at_utc DESC);

CREATE FUNCTION ledger.zp_payout_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    ben_status text;
    ben_merchant text;
    ben_curr text;
BEGIN
    IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'payout rows are never deleted' USING ERRCODE = 'restrict_violation';
    END IF;
    IF NEW.live_enabled THEN
        RAISE EXCEPTION 'live payouts are disabled (live_enabled must stay false)' USING ERRCODE = 'restrict_violation';
    END IF;

    SELECT verification_status, merchant_id, currency
      INTO ben_status, ben_merchant, ben_curr
      FROM ledger.beneficiaries
     WHERE beneficiary_id = NEW.beneficiary_id;

    IF ben_status IS NULL OR ben_merchant <> NEW.merchant_id OR ben_curr <> NEW.currency THEN
        RAISE EXCEPTION 'beneficiary % does not belong to merchant/currency', NEW.beneficiary_id USING ERRCODE = 'check_violation';
    END IF;

    IF NEW.status IN ('APPROVED', 'SUBMITTED_SIMULATED', 'SETTLED_SIMULATED') THEN
        IF ben_status <> 'VERIFIED' THEN
            RAISE EXCEPTION 'payout requires VERIFIED beneficiary (got %)', ben_status USING ERRCODE = 'restrict_violation';
        END IF;
        IF NEW.approved_by IS NULL OR NEW.approved_by = NEW.created_by THEN
            RAISE EXCEPTION 'payout approval requires an independent checker' USING ERRCODE = 'restrict_violation';
        END IF;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF (NEW.payout_id, NEW.public_id, NEW.environment, NEW.tenant_id, NEW.merchant_id, NEW.beneficiary_id,
            NEW.currency, NEW.amount_minor, NEW.economic_effect_id, NEW.created_by, NEW.created_at_utc)
           IS DISTINCT FROM
           (OLD.payout_id, OLD.public_id, OLD.environment, OLD.tenant_id, OLD.merchant_id, OLD.beneficiary_id,
            OLD.currency, OLD.amount_minor, OLD.economic_effect_id, OLD.created_by, OLD.created_at_utc) THEN
            RAISE EXCEPTION 'immutable payout identity/amount field changed' USING ERRCODE = 'restrict_violation';
        END IF;
        IF OLD.status IN ('SETTLED_SIMULATED', 'REJECTED', 'CANCELED') AND NEW.status <> OLD.status THEN
            RAISE EXCEPTION 'terminal payout status % cannot change', OLD.status USING ERRCODE = 'restrict_violation';
        END IF;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER payout_guard BEFORE INSERT OR UPDATE OR DELETE ON ledger.payouts
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_payout_guard();
CREATE TRIGGER payout_guard_truncate BEFORE TRUNCATE ON ledger.payouts
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_payout_guard();
ALTER TABLE ledger.payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.payouts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.payouts
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.payouts TO zp_finance;
GRANT UPDATE (status, settlement_journal_id, approved_by, rejected_by, rejection_reason, approved_at_utc, executed_at_utc, updated_at_utc) ON ledger.payouts TO zp_finance;

CREATE TABLE ledger.disputes (
    dispute_id              uuid        PRIMARY KEY CHECK (uuid_extract_version(dispute_id) = 7),
    public_id               text        NOT NULL UNIQUE
                                        CHECK (public_id ~ '^dsp_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment             text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id               text        NOT NULL,
    merchant_id             text        NOT NULL,
    payment_intent_id       text        NOT NULL CHECK (payment_intent_id ~ '^pi_[0-9a-f]{32}$'),
    currency                text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    amount_minor            bigint      NOT NULL CHECK (amount_minor > 0),
    fee_minor               bigint      NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
    reason_code             text        NOT NULL CHECK (length(reason_code) BETWEEN 1 AND 64),
    status                  text        NOT NULL CHECK (status IN ('OPEN', 'UNDER_REVIEW', 'WON', 'LOST', 'REVERSED')),
    hold_journal_id         uuid        NOT NULL REFERENCES ledger.journals (journal_id),
    resolution_journal_id   uuid        NULL REFERENCES ledger.journals (journal_id),
    evidence_summary        text        NULL,
    opened_by               text        NOT NULL,
    resolved_by             text        NULL,
    due_by_utc              timestamptz NOT NULL,
    created_at_utc          timestamptz NOT NULL,
    updated_at_utc          timestamptz NOT NULL
);
CREATE INDEX disputes_merchant ON ledger.disputes (tenant_id, merchant_id, environment, status);

CREATE TRIGGER disputes_no_delete BEFORE DELETE ON ledger.disputes
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_no_delete();
CREATE TRIGGER disputes_no_delete_truncate BEFORE TRUNCATE ON ledger.disputes
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_no_delete();
ALTER TABLE ledger.disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.disputes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.disputes
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.disputes TO zp_finance;
GRANT UPDATE (status, resolution_journal_id, evidence_summary, resolved_by, updated_at_utc) ON ledger.disputes TO zp_finance;
-- +goose StatementEnd
