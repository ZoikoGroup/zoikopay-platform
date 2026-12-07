-- Additive sandbox payment operations. Existing economic and KYC evidence is preserved.
ALTER TABLE execution.payment_intents ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN customer_reference text NOT NULL DEFAULT '',ADD COLUMN description text NOT NULL DEFAULT '',
 ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}',ADD COLUMN payment_method text NOT NULL DEFAULT 'card' CHECK(payment_method='card');
CREATE FUNCTION execution.payment_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=now();RETURN NEW;END $$;
CREATE TRIGGER payment_updated_at BEFORE UPDATE ON execution.payment_intents FOR EACH ROW EXECUTE FUNCTION execution.payment_updated_at();
GRANT INSERT(customer_reference,description,metadata,payment_method) ON execution.payment_intents TO zp_execution_ts;
ALTER TABLE execution.refunds ADD COLUMN internal_reference text NOT NULL DEFAULT '';
GRANT INSERT(internal_reference) ON execution.refunds TO zp_execution_ts;
ALTER TABLE execution.timeline ADD COLUMN actor text NOT NULL DEFAULT 'legacy_actor_not_recorded';
CREATE INDEX payment_period_lookup ON execution.payment_intents(tenant_id,created_at DESC,id DESC);
CREATE INDEX payment_reference_lookup ON execution.payment_intents(tenant_id,merchant_id,external_reference);
CREATE TABLE execution.refund_requests(
 id text PRIMARY KEY,tenant_id text NOT NULL,intent_id text NOT NULL,amount_minor bigint NOT NULL CHECK(amount_minor>0),
 reason text NOT NULL,internal_reference text NOT NULL DEFAULT '',requested_by text NOT NULL,approved_by text,
 approval_status text NOT NULL CHECK(approval_status IN ('PENDING_APPROVAL','APPROVED','REJECTED','CANCELED')),
 policy_version text NOT NULL DEFAULT 'SIM_REFUNDS_1',simulation text NOT NULL DEFAULT 'success',
 version integer NOT NULL DEFAULT 1,refund_id text UNIQUE,created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id),FOREIGN KEY(intent_id) REFERENCES execution.payment_intents(id)
);
CREATE TABLE execution.routing_policies(
 id text PRIMARY KEY,tenant_id text NOT NULL,name text NOT NULL,version integer NOT NULL DEFAULT 1,
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','APPROVED','ACTIVE','RETIRED')),
 config jsonb NOT NULL,created_by text NOT NULL,last_edited_by text NOT NULL,approved_by text,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id)
);
CREATE TABLE execution.routing_history(
 id text PRIMARY KEY,tenant_id text NOT NULL,policy_id text NOT NULL,version integer NOT NULL,status text NOT NULL,
 config jsonb NOT NULL,actor text NOT NULL,reason text NOT NULL,trace_id text NOT NULL,at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,policy_id) REFERENCES execution.routing_policies(tenant_id,id),UNIQUE(tenant_id,policy_id,version)
);
CREATE TABLE execution.routing_decisions(
 id text PRIMARY KEY,tenant_id text NOT NULL,intent_id text,policy_id text,policy_version integer NOT NULL,
 policy_snapshot jsonb NOT NULL,decision text NOT NULL,provider text,explanation jsonb NOT NULL,
 actor text NOT NULL,trace_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id)
);
ALTER TABLE execution.operations ADD COLUMN routing_decision_id text REFERENCES execution.routing_decisions(id);
GRANT UPDATE(routing_decision_id) ON execution.operations TO zp_execution_ts;
CREATE TABLE execution.payment_links(
 id text PRIMARY KEY,tenant_id text NOT NULL,merchant_id text NOT NULL,amount_minor bigint NOT NULL CHECK(amount_minor>0),
 currency text NOT NULL CHECK(currency='USD'),description text NOT NULL,customer_reference text NOT NULL DEFAULT '',external_reference text NOT NULL,
 expires_at timestamptz NOT NULL,max_payments integer NOT NULL CHECK(max_payments BETWEEN 1 AND 100),
 return_path text NOT NULL DEFAULT '/',method text NOT NULL CHECK(method='card'),scenario text NOT NULL DEFAULT 'success',
 status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','ACTIVE','CANCELED','DISABLED')),
 version integer NOT NULL DEFAULT 1,token_hash text NOT NULL UNIQUE,token_cipher text NOT NULL,created_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id)
);
CREATE TABLE execution.checkout_sessions(
 id text PRIMARY KEY,tenant_id text NOT NULL,intent_id text NOT NULL UNIQUE,merchant_id text NOT NULL,link_id text,
 client_nonce text,expires_at timestamptz NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,id),
 FOREIGN KEY(intent_id) REFERENCES execution.payment_intents(id),
 FOREIGN KEY(tenant_id,link_id) REFERENCES execution.payment_links(tenant_id,id),UNIQUE(tenant_id,link_id,client_nonce)
);
CREATE TABLE execution.link_history(
 id text PRIMARY KEY,tenant_id text NOT NULL,link_id text NOT NULL,version integer NOT NULL,action text NOT NULL,
 actor text NOT NULL,detail jsonb NOT NULL,trace_id text NOT NULL,at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,link_id) REFERENCES execution.payment_links(tenant_id,id)
);
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['refund_requests','routing_policies','routing_history','routing_decisions','payment_links','checkout_sessions','link_history'] LOOP
  EXECUTE format('ALTER TABLE execution.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE execution.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON execution.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
  EXECUTE format('GRANT SELECT,INSERT ON execution.%I TO zp_execution_ts',t);
 END LOOP;
 FOREACH t IN ARRAY ARRAY['routing_history','routing_decisions','checkout_sessions','link_history'] LOOP
  EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON execution.%I FOR EACH ROW EXECUTE FUNCTION governance.no_change()',t);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON execution.%I FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change()',t);
 END LOOP;
END $$;
GRANT UPDATE(approval_status,approved_by,refund_id,version) ON execution.refund_requests TO zp_execution_ts;
GRANT UPDATE(name,config,version,status,last_edited_by,approved_by) ON execution.routing_policies TO zp_execution_ts;
GRANT UPDATE(status,version) ON execution.payment_links TO zp_execution_ts;
CREATE FUNCTION execution.resolve_link(link text,digest text) RETURNS TABLE(tenant_id text)
 LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$ SELECT l.tenant_id FROM execution.payment_links l WHERE l.id=$1 AND l.token_hash=$2 $$;
REVOKE ALL ON FUNCTION execution.resolve_link(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION execution.resolve_link(text,text) TO zp_execution_ts;
