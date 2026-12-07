ALTER TABLE control.api_keys ADD COLUMN publishable_key text UNIQUE;
UPDATE control.api_keys SET publishable_key='zp_pk_test_'||replace(id,'key_','');
CREATE FUNCTION control.resolve_publishable_key(value text) RETURNS TABLE(subject text,tenant_id text,role text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT k.id,k.tenant_id,'publishable'::text FROM control.api_keys k JOIN control.tenants t ON t.id=k.tenant_id
 WHERE k.publishable_key=$1 AND k.revoked_at IS NULL AND k.mode='sandbox' AND t.status='ACTIVE'
$$;
REVOKE ALL ON FUNCTION control.resolve_publishable_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.resolve_publishable_key(text) TO zp_control;
ALTER TABLE execution.payment_intents ADD COLUMN amount_captured_minor bigint NOT NULL DEFAULT 0 CHECK(amount_captured_minor>=0 AND amount_captured_minor<=amount_minor), ADD COLUMN amount_refunded_minor bigint NOT NULL DEFAULT 0 CHECK(amount_refunded_minor>=0 AND amount_refunded_minor<=amount_captured_minor), ADD COLUMN payment_method_token text, ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(), ADD COLUMN under_review boolean NOT NULL DEFAULT false;
CREATE TABLE execution.operations(id text PRIMARY KEY,tenant_id text NOT NULL,intent_id text NOT NULL REFERENCES execution.payment_intents(id),kind text NOT NULL CHECK(kind IN ('CHARGE','REFUND')),amount_minor bigint NOT NULL CHECK(amount_minor>0),currency text NOT NULL CHECK(currency='USD'),outcome text NOT NULL CHECK(outcome IN ('PENDING','UNKNOWN','SUCCEEDED','FAILED')),effect_key text UNIQUE NOT NULL,requested_by text NOT NULL,trace_id text NOT NULL,conflicted boolean NOT NULL DEFAULT false,created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX single_unresolved_effect ON execution.operations(intent_id) WHERE outcome IN ('PENDING','UNKNOWN');
CREATE TABLE execution.provider_attempts(id text PRIMARY KEY,tenant_id text NOT NULL,operation_id text UNIQUE NOT NULL REFERENCES execution.operations(id),provider_attempt_ref text UNIQUE NOT NULL,token text NOT NULL,sent_at timestamptz);
CREATE TABLE execution.provider_evidence(id text PRIMARY KEY,tenant_id text NOT NULL,operation_id text NOT NULL REFERENCES execution.operations(id),source text NOT NULL CHECK(source IN ('RESPONSE','INQUIRY','WEBHOOK')),payload_raw jsonb NOT NULL,signature_valid boolean NOT NULL,received_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE execution.refunds(id text PRIMARY KEY,tenant_id text NOT NULL,intent_id text NOT NULL REFERENCES execution.payment_intents(id),operation_id text UNIQUE NOT NULL REFERENCES execution.operations(id),amount_minor bigint NOT NULL CHECK(amount_minor>0),reason text NOT NULL,requested_by text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE execution.idempotency_records(tenant_id text NOT NULL,principal text NOT NULL,endpoint text NOT NULL,key_hash text NOT NULL,request_hash text NOT NULL,response_body jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,principal,endpoint,key_hash));
CREATE TABLE execution.timeline(id text PRIMARY KEY,tenant_id text NOT NULL,intent_id text NOT NULL REFERENCES execution.payment_intents(id),operation_id text,kind text NOT NULL,detail jsonb NOT NULL,trace_id text NOT NULL,at timestamptz NOT NULL DEFAULT now());
CREATE TABLE execution.outbox(event_id text PRIMARY KEY,tenant_id text NOT NULL,event_type text NOT NULL,aggregate_id text NOT NULL,trace_id text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),published_at timestamptz,UNIQUE(tenant_id,event_type,aggregate_id));
CREATE TABLE execution.webhook_inbox(id text PRIMARY KEY,tenant_id text NOT NULL,provider_event_id text NOT NULL,payload_raw jsonb NOT NULL,signature_valid boolean NOT NULL,processed_at timestamptz,received_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX provider_event_once ON execution.webhook_inbox(tenant_id,provider_event_id) WHERE signature_valid;
CREATE FUNCTION execution.sandbox_state_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF OLD.status IN ('SUCCEEDED','FAILED','CANCELED') AND NEW.status<>OLD.status THEN RAISE EXCEPTION 'terminal payment status is immutable'; END IF;
 IF NEW.amount_captured_minor<OLD.amount_captured_minor OR NEW.amount_refunded_minor<OLD.amount_refunded_minor THEN RAISE EXCEPTION 'economic totals cannot decrease'; END IF;
 IF NEW.status='SUCCEEDED' AND NEW.amount_captured_minor<>NEW.amount_minor THEN RAISE EXCEPTION 'success requires full capture evidence'; END IF;
 RETURN NEW;END $$;
CREATE TRIGGER sandbox_state_guard BEFORE UPDATE ON execution.payment_intents FOR EACH ROW EXECUTE FUNCTION execution.sandbox_state_guard();
CREATE FUNCTION execution.operation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF (NEW.tenant_id,NEW.intent_id,NEW.kind,NEW.amount_minor,NEW.currency,NEW.effect_key) IS DISTINCT FROM (OLD.tenant_id,OLD.intent_id,OLD.kind,OLD.amount_minor,OLD.currency,OLD.effect_key) THEN RAISE EXCEPTION 'operation identity is immutable'; END IF;
 IF OLD.outcome IN ('SUCCEEDED','FAILED') AND NEW.outcome<>OLD.outcome THEN RAISE EXCEPTION 'final operation outcome is immutable'; END IF;RETURN NEW;END $$;
CREATE TRIGGER operation_guard BEFORE UPDATE ON execution.operations FOR EACH ROW EXECUTE FUNCTION execution.operation_guard();
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['operations','provider_attempts','provider_evidence','refunds','idempotency_records','timeline','outbox','webhook_inbox'] LOOP
  EXECUTE format('ALTER TABLE execution.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE execution.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON execution.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
  EXECUTE format('GRANT SELECT,INSERT ON execution.%I TO zp_execution_ts',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['provider_evidence','timeline','refunds','idempotency_records'] LOOP
  EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON execution.%I FOR EACH ROW EXECUTE FUNCTION governance.no_change()',t);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON execution.%I FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change()',t);
 END LOOP;
END $$;
GRANT INSERT ON execution.payment_intents TO zp_execution_ts;
GRANT UPDATE(status,amount_captured_minor,amount_refunded_minor,under_review) ON execution.payment_intents TO zp_execution_ts;
GRANT UPDATE(outcome,conflicted) ON execution.operations TO zp_execution_ts;
GRANT UPDATE(sent_at) ON execution.provider_attempts TO zp_execution_ts;
GRANT UPDATE(published_at) ON execution.outbox TO zp_execution_ts;
GRANT UPDATE(processed_at) ON execution.webhook_inbox TO zp_execution_ts;
CREATE SCHEMA simulator;
CREATE ROLE zp_simulator LOGIN PASSWORD 'local-dev-only-simulator';
REVOKE ALL ON SCHEMA simulator FROM PUBLIC;GRANT USAGE ON SCHEMA simulator TO zp_simulator;
CREATE TABLE simulator.effects(tenant_id text NOT NULL,attempt_ref text NOT NULL,kind text NOT NULL CHECK(kind IN ('CHARGE','REFUND')),amount_minor bigint NOT NULL CHECK(amount_minor>0),currency text NOT NULL CHECK(currency='USD'),token text NOT NULL,outcome text NOT NULL CHECK(outcome IN ('SUCCEEDED','FAILED','REQUIRES_CUSTOMER_ACTION')),request_hash text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,attempt_ref));
ALTER TABLE simulator.effects ENABLE ROW LEVEL SECURITY;ALTER TABLE simulator.effects FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON simulator.effects USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON simulator.effects TO zp_simulator;
