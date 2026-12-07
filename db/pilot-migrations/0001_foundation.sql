-- New PostgreSQL 16 pilot database only. Never apply against the legacy database.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='zp_control') THEN CREATE ROLE zp_control LOGIN PASSWORD 'local-dev-only-control'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='zp_execution_ts') THEN CREATE ROLE zp_execution_ts LOGIN PASSWORD 'local-dev-only-execution'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='zp_finance_ts') THEN CREATE ROLE zp_finance_ts LOGIN PASSWORD 'local-dev-only-finance'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='zp_governance_ts') THEN CREATE ROLE zp_governance_ts LOGIN PASSWORD 'local-dev-only-governance'; END IF;
END $$;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA control; CREATE SCHEMA execution; CREATE SCHEMA finance; CREATE SCHEMA governance;
REVOKE ALL ON SCHEMA control,execution,finance,governance FROM PUBLIC;
GRANT USAGE ON SCHEMA control TO zp_control;
GRANT USAGE ON SCHEMA execution TO zp_execution_ts;
GRANT USAGE ON SCHEMA finance TO zp_finance_ts;
GRANT USAGE ON SCHEMA governance TO zp_governance_ts;
CREATE TABLE control.tenants(id text PRIMARY KEY,name text NOT NULL,status text NOT NULL);
CREATE TABLE control.legal_cells(id text PRIMARY KEY,entity text NOT NULL,market text NOT NULL,segment text NOT NULL,method text NOT NULL,processor text NOT NULL CHECK(processor='SIM'),currency text NOT NULL CHECK(currency='USD'),approval_status text NOT NULL CHECK(approval_status IN ('SANDBOX_ONLY','PENDING','RESTRICTED')));
CREATE TABLE control.merchants(id text PRIMARY KEY,tenant_id text NOT NULL REFERENCES control.tenants(id),legal_cell_id text NOT NULL REFERENCES control.legal_cells(id),status text NOT NULL);
CREATE TABLE control.users(id text PRIMARY KEY,zoiko_id_subject text UNIQUE NOT NULL,email text NOT NULL);
CREATE TABLE control.memberships(user_id text NOT NULL REFERENCES control.users(id),tenant_id text NOT NULL REFERENCES control.tenants(id),role text NOT NULL CHECK(role IN ('merchant_admin','merchant_viewer','merchant_developer','payops_analyst','payops_approver','finance','finance_approver')),PRIMARY KEY(user_id,tenant_id));
CREATE TABLE control.api_keys(id text PRIMARY KEY,tenant_id text NOT NULL REFERENCES control.tenants(id),key_hash text UNIQUE NOT NULL,label text NOT NULL,mode text NOT NULL CHECK(mode='sandbox'),revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE control.outbox(event_id text PRIMARY KEY,tenant_id text NOT NULL,event_type text NOT NULL,aggregate_id text NOT NULL,trace_id text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),published_at timestamptz);
CREATE TABLE execution.payment_intents(id text PRIMARY KEY,tenant_id text NOT NULL,merchant_id text NOT NULL,legal_cell_id text NOT NULL,amount_minor bigint NOT NULL CHECK(amount_minor>0 AND amount_minor<=999999999999999),currency text NOT NULL CHECK(currency='USD'),status text NOT NULL CHECK(status IN ('REQUIRES_PAYMENT_METHOD','REQUIRES_CONFIRMATION','PROCESSING','REQUIRES_CUSTOMER_ACTION','SUCCEEDED','FAILED','CANCELED')),external_reference text NOT NULL,trace_id text NOT NULL);
-- No cross-schema FKs: execution owns immutable reference assertions, verified through Control's public interface.
CREATE TABLE governance.audit_log(id text PRIMARY KEY,tenant_id text NOT NULL,actor text NOT NULL,action text NOT NULL,resource text NOT NULL,outcome text NOT NULL CHECK(outcome IN ('ALLOWED','DENIED')),trace_id text NOT NULL,code text,at timestamptz NOT NULL DEFAULT now());
CREATE TABLE governance.inbox(consumer text NOT NULL,event_id text NOT NULL,tenant_id text NOT NULL,processed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(consumer,event_id));
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['control.tenants','control.merchants','control.memberships','control.api_keys','control.outbox','execution.payment_intents','governance.audit_log','governance.inbox'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY',t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s USING (%I = nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK (%I = nullif(current_setting(''app.tenant_id'',true),''''))',t,CASE WHEN t='control.tenants' THEN 'id' ELSE 'tenant_id' END,CASE WHEN t='control.tenants' THEN 'id' ELSE 'tenant_id' END);
  END LOOP;
END $$;
GRANT SELECT ON control.tenants,control.merchants,control.legal_cells TO zp_control;
GRANT SELECT,INSERT ON control.api_keys,control.outbox TO zp_control;
GRANT UPDATE(revoked_at) ON control.api_keys TO zp_control;
GRANT UPDATE(published_at) ON control.outbox TO zp_control;
GRANT SELECT ON execution.payment_intents TO zp_execution_ts;
GRANT SELECT,INSERT ON governance.audit_log,governance.inbox TO zp_governance_ts;
-- Identity bootstrap exceptions: fixed, narrow SECURITY DEFINER functions return only bindings.
-- Runtime identities never receive BYPASSRLS or direct access to users/memberships.
CREATE FUNCTION control.resolve_membership(requested_subject text,chosen_tenant text) RETURNS TABLE(subject text,tenant_id text,role text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT u.zoiko_id_subject,m.tenant_id,m.role FROM control.users u JOIN control.memberships m ON m.user_id=u.id JOIN control.tenants t ON t.id=m.tenant_id
 WHERE u.zoiko_id_subject=$1 AND ($2 IS NULL OR m.tenant_id=$2) AND t.status='ACTIVE'
 ORDER BY m.tenant_id LIMIT 1
$$;
CREATE FUNCTION control.resolve_api_key(digest text) RETURNS TABLE(subject text,tenant_id text,role text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT k.id,k.tenant_id,'merchant_developer'::text FROM control.api_keys k JOIN control.tenants t ON t.id=k.tenant_id
 WHERE k.key_hash=$1 AND k.revoked_at IS NULL AND k.mode='sandbox' AND t.status='ACTIVE'
$$;
REVOKE ALL ON FUNCTION control.resolve_membership(text,text),control.resolve_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.resolve_membership(text,text),control.resolve_api_key(text) TO zp_control;
CREATE FUNCTION governance.no_change() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN RAISE EXCEPTION 'append-only evidence cannot be changed'; END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON governance.audit_log FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER inbox_immutable BEFORE UPDATE OR DELETE ON governance.inbox FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE FUNCTION execution.intent_identity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF (NEW.tenant_id,NEW.merchant_id,NEW.legal_cell_id,NEW.amount_minor,NEW.currency) IS DISTINCT FROM (OLD.tenant_id,OLD.merchant_id,OLD.legal_cell_id,OLD.amount_minor,OLD.currency) THEN RAISE EXCEPTION 'payment scope and money are immutable'; END IF;RETURN NEW;END $$;
CREATE TRIGGER intent_identity BEFORE UPDATE ON execution.payment_intents FOR EACH ROW EXECUTE FUNCTION execution.intent_identity_guard();
