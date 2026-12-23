-- +goose Up
-- BC-06 Reconciliation: bank/acquirer statement import, deterministic matching,
-- exception escalation and auditable resolution (Phase 3). Writer: zp_finance (D3).
-- +goose StatementBegin

CREATE FUNCTION recon.zp_no_delete() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION '% rows are never deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

CREATE TABLE recon.bank_statements (
    statement_id            uuid        PRIMARY KEY CHECK (uuid_extract_version(statement_id) = 7),
    public_id               text        NOT NULL UNIQUE
                                        CHECK (public_id ~ '^stmt_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment             text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id               text        NOT NULL,
    merchant_id             text        NOT NULL,
    source_format           text        NOT NULL CHECK (source_format IN ('CSV', 'CAMT053', 'MT940', 'SIMULATED_ACQUIRER')),
    acquirer_name           text        NOT NULL CHECK (length(acquirer_name) BETWEEN 2 AND 100),
    statement_ref           text        NOT NULL CHECK (length(statement_ref) BETWEEN 1 AND 128),
    currency                text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    opening_balance_minor   bigint      NOT NULL DEFAULT 0,
    closing_balance_minor   bigint      NOT NULL DEFAULT 0,
    line_count              integer     NOT NULL CHECK (line_count >= 0),
    matched_count           integer     NOT NULL DEFAULT 0 CHECK (matched_count >= 0),
    exception_count         integer     NOT NULL DEFAULT 0 CHECK (exception_count >= 0),
    content_sha256          text        NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    imported_by             text        NOT NULL,
    imported_at_utc         timestamptz NOT NULL,
    UNIQUE (environment, tenant_id, merchant_id, statement_ref)
);
CREATE INDEX bank_statements_merchant ON recon.bank_statements (tenant_id, merchant_id, environment, imported_at_utc DESC);

CREATE TRIGGER bank_statements_no_delete BEFORE DELETE ON recon.bank_statements
    FOR EACH ROW EXECUTE FUNCTION recon.zp_no_delete();
CREATE TRIGGER bank_statements_no_delete_truncate BEFORE TRUNCATE ON recon.bank_statements
    FOR EACH STATEMENT EXECUTE FUNCTION recon.zp_no_delete();
ALTER TABLE recon.bank_statements ENABLE ROW LEVEL SECURITY;
ALTER TABLE recon.bank_statements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recon.bank_statements
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON recon.bank_statements TO zp_finance;
GRANT UPDATE (matched_count, exception_count) ON recon.bank_statements TO zp_finance;

CREATE TABLE recon.statement_lines (
    line_id             uuid        PRIMARY KEY CHECK (uuid_extract_version(line_id) = 7),
    statement_id        uuid        NOT NULL REFERENCES recon.bank_statements (statement_id),
    environment         text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id           text        NOT NULL,
    merchant_id         text        NOT NULL,
    line_no             integer     NOT NULL CHECK (line_no > 0),
    external_ref        text        NOT NULL CHECK (length(external_ref) BETWEEN 1 AND 128),
    payment_intent_id   text        NULL,
    payout_id           text        NULL,
    entry_type          text        NOT NULL CHECK (entry_type IN ('CREDIT', 'DEBIT', 'FEE', 'REVERSAL')),
    amount_minor        bigint      NOT NULL CHECK (amount_minor > 0),
    currency            text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    booked_at_utc       timestamptz NOT NULL,
    match_status        text        NOT NULL CHECK (match_status IN ('MATCHED', 'UNMATCHED', 'EXCEPTION', 'RESOLVED')),
    matched_journal_id  uuid        NULL,
    UNIQUE (statement_id, line_no)
);
CREATE INDEX statement_lines_status ON recon.statement_lines (tenant_id, merchant_id, environment, match_status);

CREATE TRIGGER statement_lines_no_delete BEFORE DELETE ON recon.statement_lines
    FOR EACH ROW EXECUTE FUNCTION recon.zp_no_delete();
CREATE TRIGGER statement_lines_no_delete_truncate BEFORE TRUNCATE ON recon.statement_lines
    FOR EACH STATEMENT EXECUTE FUNCTION recon.zp_no_delete();
ALTER TABLE recon.statement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE recon.statement_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recon.statement_lines
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON recon.statement_lines TO zp_finance;
GRANT UPDATE (match_status, matched_journal_id) ON recon.statement_lines TO zp_finance;

CREATE TABLE recon.exceptions (
    exception_id            uuid        PRIMARY KEY CHECK (uuid_extract_version(exception_id) = 7),
    public_id               text        NOT NULL UNIQUE
                                        CHECK (public_id ~ '^rex_[0-9a-f]{12}7[0-9a-f]{3}[89ab][0-9a-f]{15}$'),
    environment             text        NOT NULL CHECK (environment IN ('TEST', 'LIVE')),
    tenant_id               text        NOT NULL,
    merchant_id             text        NOT NULL,
    statement_line_id       uuid        NOT NULL UNIQUE REFERENCES recon.statement_lines (line_id),
    exception_kind          text        NOT NULL CHECK (exception_kind IN (
                                            'AMOUNT_MISMATCH', 'CURRENCY_MISMATCH', 'MISSING_IN_LEDGER',
                                            'MISSING_IN_BANK', 'DUPLICATE_STATEMENT_LINE', 'TIMING_DIFFERENCE'
                                        )),
    expected_minor          bigint      NOT NULL DEFAULT 0,
    actual_minor            bigint      NOT NULL DEFAULT 0,
    currency                text        NOT NULL CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD')),
    status                  text        NOT NULL CHECK (status IN ('OPEN', 'INVESTIGATING', 'RESOLVED_ADJUSTED', 'RESOLVED_IGNORED')),
    resolution_journal_id   uuid        NULL,
    resolution_note         text        NULL,
    resolved_by             text        NULL,
    created_at_utc          timestamptz NOT NULL,
    resolved_at_utc         timestamptz NULL
);
CREATE INDEX recon_exceptions_open ON recon.exceptions (tenant_id, merchant_id, environment, status);

CREATE TRIGGER recon_exceptions_no_delete BEFORE DELETE ON recon.exceptions
    FOR EACH ROW EXECUTE FUNCTION recon.zp_no_delete();
CREATE TRIGGER recon_exceptions_no_delete_truncate BEFORE TRUNCATE ON recon.exceptions
    FOR EACH STATEMENT EXECUTE FUNCTION recon.zp_no_delete();
ALTER TABLE recon.exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE recon.exceptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON recon.exceptions
    USING (tenant_id = current_setting('zp.tenant_id', true))
    WITH CHECK (tenant_id = current_setting('zp.tenant_id', true));
GRANT SELECT, INSERT ON recon.exceptions TO zp_finance;
GRANT UPDATE (status, resolution_journal_id, resolution_note, resolved_by, resolved_at_utc) ON recon.exceptions TO zp_finance;
-- +goose StatementEnd
