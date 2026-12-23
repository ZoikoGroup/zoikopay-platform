-- +goose Up
-- BC-05 Financial Subledger: immutable double-entry ledger, accounts, rounding policies
-- and deterministic rounding audit (Phase 3). Writer: zp_finance (deployable D3).
-- +goose StatementBegin

CREATE FUNCTION ledger.zp_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% is append-only; post a compensating journal instead', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE FUNCTION ledger.zp_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TABLE ledger.rounding_policies (
    policy_id   text PRIMARY KEY CHECK (policy_id IN ('round_v1_half_even', 'exact_no_rounding')),
    mode        text NOT NULL CHECK (mode IN ('half_even', 'exact_only')),
    status      text NOT NULL CHECK (status IN ('approved', 'legacy_fail_closed')),
    created_at_utc timestamptz NOT NULL DEFAULT now()
);

INSERT INTO ledger.rounding_policies (policy_id, mode, status) VALUES
    ('round_v1_half_even', 'half_even', 'approved'),
    ('exact_no_rounding', 'exact_only', 'approved');

CREATE TRIGGER rounding_policies_no_delete BEFORE DELETE ON ledger.rounding_policies
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_no_delete();
CREATE TRIGGER rounding_policies_no_delete_truncate BEFORE TRUNCATE ON ledger.rounding_policies
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_no_delete();
GRANT SELECT ON ledger.rounding_policies TO zp_finance;

CREATE TABLE ledger.accounts (
    account_id          uuid        PRIMARY KEY CHECK (uuid_extract_version(account_id) = 7),
    environment         text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    cell_id             text        NOT NULL,
    legal_entity_id     text        NOT NULL,
    account_code        text        NOT NULL CHECK (account_code ~ '^[a-z0-9._-]+$'),
    account_category    text        NOT NULL CHECK (account_category IN (
                                        'MERCHANT_PAYABLE', 'MERCHANT_CLEARING', 'FEE_REVENUE',
                                        'TAX_PAYABLE', 'RESERVE', 'SETTLEMENT_CLEARING', 'FX_CLEARING'
                                    )),
    currency            text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    normal_balance      text        NOT NULL CHECK (normal_balance IN ('debit', 'credit')),
    status              text        NOT NULL CHECK (status IN ('ACTIVE', 'FROZEN')) DEFAULT 'ACTIVE',
    created_at_utc      timestamptz NOT NULL,
    UNIQUE (environment, tenant_id, merchant_id, account_code, currency)
);
CREATE INDEX accounts_lookup ON ledger.accounts (tenant_id, merchant_id, environment, account_category, currency);

CREATE TRIGGER accounts_no_delete BEFORE DELETE ON ledger.accounts
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_no_delete();
CREATE TRIGGER accounts_no_delete_truncate BEFORE TRUNCATE ON ledger.accounts
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_no_delete();
ALTER TABLE ledger.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.accounts
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.accounts TO zp_finance;
GRANT UPDATE (status) ON ledger.accounts TO zp_finance;

CREATE TABLE ledger.journals (
    journal_id              uuid        PRIMARY KEY CHECK (uuid_extract_version(journal_id) = 7),
    environment             text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id               text        NOT NULL,
    merchant_id             text        NOT NULL,
    cell_id                 text        NOT NULL,
    legal_entity_id         text        NOT NULL,
    economic_effect_id      uuid        NOT NULL,
    source_event_type       text        NOT NULL CHECK (length(source_event_type) BETWEEN 1 AND 128),
    payment_intent_id       text        NULL CHECK (payment_intent_id IS NULL OR payment_intent_id ~ '^pi_[0-9a-f]{32}$'),
    refund_id               text        NULL CHECK (refund_id IS NULL OR refund_id ~ '^re_[0-9a-f]{32}$'),
    payout_id               text        NULL CHECK (payout_id IS NULL OR payout_id ~ '^po_[0-9a-f]{32}$'),
    dispute_id              text        NULL CHECK (dispute_id IS NULL OR dispute_id ~ '^dsp_[0-9a-f]{32}$'),
    reverses_journal_id     uuid        NULL REFERENCES ledger.journals (journal_id),
    rounding_policy_id      text        NOT NULL REFERENCES ledger.rounding_policies (policy_id),
    currency_spec_version   text        NOT NULL CHECK (length(currency_spec_version) BETWEEN 1 AND 32),
    payload_sha256          text        NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
    posted_at_utc           timestamptz NOT NULL,
    UNIQUE (environment, tenant_id, economic_effect_id)
);
CREATE UNIQUE INDEX journals_single_reversal ON ledger.journals (reverses_journal_id) WHERE reverses_journal_id IS NOT NULL;
CREATE INDEX journals_merchant_time ON ledger.journals (tenant_id, merchant_id, environment, posted_at_utc DESC);
CREATE INDEX journals_payment_intent ON ledger.journals (tenant_id, payment_intent_id) WHERE payment_intent_id IS NOT NULL;

CREATE TRIGGER journals_append_only BEFORE UPDATE OR DELETE ON ledger.journals
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_append_only();
CREATE TRIGGER journals_append_only_truncate BEFORE TRUNCATE ON ledger.journals
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_append_only();
ALTER TABLE ledger.journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.journals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.journals
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.journals TO zp_finance;

CREATE TABLE ledger.entries (
    entry_id        uuid        PRIMARY KEY CHECK (uuid_extract_version(entry_id) = 7),
    journal_id      uuid        NOT NULL REFERENCES ledger.journals (journal_id),
    line_no         integer     NOT NULL CHECK (line_no > 0),
    environment     text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id       text        NOT NULL,
    merchant_id     text        NOT NULL,
    account_id      uuid        NOT NULL REFERENCES ledger.accounts (account_id),
    account_code    text        NOT NULL CHECK (account_code ~ '^[a-z0-9._-]+$'),
    account_category text       NOT NULL CHECK (account_category IN (
                                    'MERCHANT_PAYABLE', 'MERCHANT_CLEARING', 'FEE_REVENUE',
                                    'TAX_PAYABLE', 'RESERVE', 'SETTLEMENT_CLEARING', 'FX_CLEARING'
                                )),
    direction       text        NOT NULL CHECK (direction IN ('debit', 'credit')),
    amount_minor    bigint      NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 999999999999999),
    currency        text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    created_at_utc  timestamptz NOT NULL,
    UNIQUE (journal_id, line_no)
);
CREATE INDEX entries_account_currency ON ledger.entries (tenant_id, merchant_id, environment, account_category, currency);
CREATE INDEX entries_journal ON ledger.entries (journal_id, line_no);

CREATE TRIGGER entries_append_only BEFORE UPDATE OR DELETE ON ledger.entries
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_append_only();
CREATE TRIGGER entries_append_only_truncate BEFORE TRUNCATE ON ledger.entries
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_append_only();
ALTER TABLE ledger.entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.entries
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.entries TO zp_finance;

-- Deferred double-entry balance invariant: every committed journal has >= 2 lines
-- and exact zero-sum (SUM(debit) = SUM(credit)) for every currency in that journal.
CREATE FUNCTION ledger.zp_journal_must_balance() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    line_cnt integer;
    unbalanced_curr text;
    net_diff bigint;
BEGIN
    SELECT count(*) INTO line_cnt FROM ledger.entries WHERE journal_id = NEW.journal_id;
    IF line_cnt < 2 THEN
        RAISE EXCEPTION 'ledger journal % must have at least 2 entries (got %)', NEW.journal_id, line_cnt
            USING ERRCODE = 'check_violation';
    END IF;

    SELECT e.currency, SUM(CASE WHEN e.direction = 'debit' THEN e.amount_minor ELSE -e.amount_minor END)
      INTO unbalanced_curr, net_diff
      FROM ledger.entries e
     WHERE e.journal_id = NEW.journal_id
     GROUP BY e.currency
    HAVING SUM(CASE WHEN e.direction = 'debit' THEN e.amount_minor ELSE -e.amount_minor END) <> 0
     LIMIT 1;

    IF unbalanced_curr IS NOT NULL THEN
        RAISE EXCEPTION 'ledger journal % is unbalanced for currency % (net diff %)', NEW.journal_id, unbalanced_curr, net_diff
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER journal_balance_check AFTER INSERT ON ledger.journals
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger.zp_journal_must_balance();
CREATE CONSTRAINT TRIGGER entry_balance_check AFTER INSERT ON ledger.entries
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger.zp_journal_must_balance();

CREATE TABLE ledger.rounding_audit (
    audit_id                uuid        PRIMARY KEY CHECK (uuid_extract_version(audit_id) = 7),
    environment             text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id               text        NOT NULL,
    merchant_id             text        NOT NULL,
    economic_effect_id      uuid        NOT NULL,
    journal_id              uuid        NOT NULL REFERENCES ledger.journals (journal_id),
    rounding_policy_id      text        NOT NULL REFERENCES ledger.rounding_policies (policy_id),
    currency                text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    currency_spec_version   text        NOT NULL,
    numerator_minor_scaled  bigint      NOT NULL,
    denominator             bigint      NOT NULL CHECK (denominator > 0),
    rounded_minor           bigint      NOT NULL,
    remainder_scaled        bigint      NOT NULL,
    created_at_utc          timestamptz NOT NULL,
    UNIQUE (environment, tenant_id, economic_effect_id, currency)
);
CREATE TRIGGER rounding_audit_append_only BEFORE UPDATE OR DELETE ON ledger.rounding_audit
    FOR EACH ROW EXECUTE FUNCTION ledger.zp_append_only();
CREATE TRIGGER rounding_audit_append_only_truncate BEFORE TRUNCATE ON ledger.rounding_audit
    FOR EACH STATEMENT EXECUTE FUNCTION ledger.zp_append_only();
ALTER TABLE ledger.rounding_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.rounding_audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.rounding_audit
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON ledger.rounding_audit TO zp_finance;
-- +goose StatementEnd
