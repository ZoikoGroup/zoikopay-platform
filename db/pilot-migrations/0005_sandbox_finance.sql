CREATE TABLE finance.ledger_accounts(code text PRIMARY KEY,name text NOT NULL,currency text NOT NULL CHECK(currency='USD'));
INSERT INTO finance.ledger_accounts VALUES('1100','PSP receivable','USD'),('2100','Merchant payable','USD'),('5100','PSP processing cost','USD'),('1200','Settlement in transit','USD'),('1000','Bank (synthetic evidence)','USD');
CREATE TABLE finance.journals(id text PRIMARY KEY,tenant_id text NOT NULL,effect_key text NOT NULL,source_type text NOT NULL,source_id text NOT NULL,trace_id text NOT NULL,corrects_journal_id text,approval_status text NOT NULL DEFAULT 'DRAFT_SANDBOX' CHECK(approval_status='DRAFT_SANDBOX'),posted_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,effect_key),UNIQUE(tenant_id,id));
CREATE TABLE finance.journal_entries(id text PRIMARY KEY,tenant_id text NOT NULL,journal_id text NOT NULL,account_code text NOT NULL REFERENCES finance.ledger_accounts(code),direction text NOT NULL CHECK(direction IN ('DEBIT','CREDIT')),amount_minor bigint NOT NULL CHECK(amount_minor>0),currency text NOT NULL CHECK(currency='USD'),FOREIGN KEY(tenant_id,journal_id) REFERENCES finance.journals(tenant_id,id));
CREATE TABLE finance.inbox(tenant_id text NOT NULL,event_id text NOT NULL,PRIMARY KEY(tenant_id,event_id));
CREATE TABLE finance.import_files(id text PRIMARY KEY,tenant_id text NOT NULL,kind text NOT NULL CHECK(kind IN ('PSP_SETTLEMENT','BANK_STATEMENT')),sha256 text NOT NULL,raw text NOT NULL,imported_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,kind,sha256));
CREATE TABLE finance.settlement_lines(id text PRIMARY KEY,tenant_id text NOT NULL,file_id text NOT NULL,operation_id text,intent_id text,provider_attempt_ref text NOT NULL,kind text NOT NULL,gross_minor bigint NOT NULL,fee_minor bigint NOT NULL,net_minor bigint NOT NULL,currency text NOT NULL,payout_batch_id text NOT NULL,value_date date NOT NULL,matched boolean NOT NULL,UNIQUE(tenant_id,provider_attempt_ref));
CREATE TABLE finance.bank_lines(id text PRIMARY KEY,tenant_id text NOT NULL,file_id text NOT NULL,amount_minor bigint NOT NULL,currency text NOT NULL,reference text NOT NULL,value_date date NOT NULL,UNIQUE(tenant_id,reference,currency,amount_minor,value_date));
CREATE TABLE finance.matches(id text PRIMARY KEY,tenant_id text NOT NULL,level text NOT NULL CHECK(level IN ('PSP','BANK')),left_ref text NOT NULL,right_ref text NOT NULL,matched_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,level,left_ref));
CREATE TABLE finance.recon_exceptions(id text PRIMARY KEY,tenant_id text NOT NULL,type text NOT NULL,refs jsonb NOT NULL,owner text,status text NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','INVESTIGATING','RESOLVED')),resolution text,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE finance.corex_batches(id text PRIMARY KEY,tenant_id text NOT NULL,contract_version text NOT NULL DEFAULT 'corex-gl-export.v1',payload jsonb NOT NULL,created_by text NOT NULL,approved_by text,status text NOT NULL CHECK(status IN ('DRAFT','APPROVED','ACKNOWLEDGED')),ack_ref text,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE finance.exported_journals(tenant_id text NOT NULL,journal_id text NOT NULL,batch_id text NOT NULL,PRIMARY KEY(tenant_id,journal_id),FOREIGN KEY(tenant_id,journal_id) REFERENCES finance.journals(tenant_id,id));
CREATE FUNCTION finance.balanced_journal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ DECLARE jid text; n bigint; delta numeric;BEGIN
 IF TG_TABLE_NAME='journals' THEN jid=NEW.id;ELSE jid=NEW.journal_id;END IF;
 SELECT count(*),COALESCE(sum(CASE direction WHEN 'DEBIT' THEN amount_minor ELSE -amount_minor END),0) INTO n,delta FROM finance.journal_entries WHERE journal_id=jid;
 IF n<2 OR delta<>0 THEN RAISE EXCEPTION 'journal must have two or more balanced entries'; END IF;RETURN NULL;END $$;
CREATE CONSTRAINT TRIGGER journal_balance AFTER INSERT ON finance.journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.balanced_journal();
CREATE CONSTRAINT TRIGGER entries_balance AFTER INSERT ON finance.journal_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.balanced_journal();
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['journals','journal_entries','inbox','import_files','settlement_lines','bank_lines','matches','recon_exceptions','corex_batches','exported_journals'] LOOP
  EXECUTE format('ALTER TABLE finance.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE finance.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON finance.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
  EXECUTE format('GRANT SELECT,INSERT ON finance.%I TO zp_finance_ts',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['journals','journal_entries','inbox','import_files','settlement_lines','bank_lines','matches','exported_journals'] LOOP
  EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON finance.%I FOR EACH ROW EXECUTE FUNCTION governance.no_change()',t);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON finance.%I FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change()',t);
 END LOOP;
END $$;
GRANT SELECT ON finance.ledger_accounts TO zp_finance_ts;
GRANT UPDATE(owner,status,resolution) ON finance.recon_exceptions TO zp_finance_ts;
GRANT UPDATE(approved_by,status,ack_ref) ON finance.corex_batches TO zp_finance_ts;
CREATE TABLE governance.cases(id text PRIMARY KEY,tenant_id text NOT NULL,resource text NOT NULL,reason text NOT NULL,opened_by text NOT NULL,owner text,status text NOT NULL DEFAULT 'OPEN',resolution text,decided_by text,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,resource,reason));
ALTER TABLE governance.cases ENABLE ROW LEVEL SECURITY;ALTER TABLE governance.cases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON governance.cases USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON governance.cases TO zp_governance_ts;GRANT UPDATE(owner,status,resolution,decided_by) ON governance.cases TO zp_governance_ts;
CREATE SCHEMA corex_stub;CREATE ROLE zp_corex_stub LOGIN PASSWORD 'local-dev-only-corex';REVOKE ALL ON SCHEMA corex_stub FROM PUBLIC;GRANT USAGE ON SCHEMA corex_stub TO zp_corex_stub;
CREATE TABLE corex_stub.batches(tenant_id text NOT NULL,id text NOT NULL,request_hash text NOT NULL,payload jsonb NOT NULL,ack_ref text NOT NULL,PRIMARY KEY(tenant_id,id));
ALTER TABLE corex_stub.batches ENABLE ROW LEVEL SECURITY;ALTER TABLE corex_stub.batches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON corex_stub.batches USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON corex_stub.batches TO zp_corex_stub;
-- Additional fictional second approver for local four-eyes tests; not a real identity.
INSERT INTO control.users VALUES('usr_finance_approver','00000000-0000-4000-8000-000000000105','approver@demo.invalid');
INSERT INTO control.memberships VALUES('usr_finance_approver','ten_demo','finance_approver');
