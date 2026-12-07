CREATE TABLE control.webhook_endpoints(id text PRIMARY KEY,tenant_id text NOT NULL,url text NOT NULL,secret_cipher text NOT NULL,enabled boolean NOT NULL DEFAULT true,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE control.webhook_deliveries(id text PRIMARY KEY,tenant_id text NOT NULL,endpoint_id text NOT NULL,event_id text NOT NULL,payload jsonb NOT NULL,attempts integer NOT NULL DEFAULT 0,status text NOT NULL DEFAULT 'PENDING',available_at timestamptz NOT NULL DEFAULT now(),lease_until timestamptz,last_status integer,UNIQUE(tenant_id,endpoint_id,event_id));
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['webhook_endpoints','webhook_deliveries'] LOOP
 EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT ON control.%I TO zp_control',t);
END LOOP;END $$;
GRANT UPDATE(enabled) ON control.webhook_endpoints TO zp_control;
GRANT UPDATE(attempts,status,available_at,lease_until,last_status) ON control.webhook_deliveries TO zp_control;
CREATE TABLE simulator.webhook_jobs(tenant_id text NOT NULL,event_id text NOT NULL,payload jsonb NOT NULL,attempts integer NOT NULL DEFAULT 0,available_at timestamptz NOT NULL DEFAULT now()+interval '1 second',delivered_at timestamptz,PRIMARY KEY(tenant_id,event_id));
ALTER TABLE simulator.webhook_jobs ENABLE ROW LEVEL SECURITY;ALTER TABLE simulator.webhook_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON simulator.webhook_jobs USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON simulator.webhook_jobs TO zp_simulator;GRANT UPDATE(attempts,available_at,delivered_at) ON simulator.webhook_jobs TO zp_simulator;
GRANT UPDATE(outcome) ON simulator.effects TO zp_simulator;
ALTER TABLE execution.payment_intents ADD CONSTRAINT intent_tenant_identity UNIQUE(tenant_id,id);
ALTER TABLE execution.operations ADD CONSTRAINT operation_tenant_identity UNIQUE(tenant_id,id),ADD CONSTRAINT operation_tenant_intent FOREIGN KEY(tenant_id,intent_id) REFERENCES execution.payment_intents(tenant_id,id);
ALTER TABLE execution.refunds ADD CONSTRAINT refund_tenant_intent FOREIGN KEY(tenant_id,intent_id) REFERENCES execution.payment_intents(tenant_id,id),ADD CONSTRAINT refund_tenant_operation FOREIGN KEY(tenant_id,operation_id) REFERENCES execution.operations(tenant_id,id);
ALTER TABLE execution.provider_attempts ADD CONSTRAINT attempt_tenant_operation FOREIGN KEY(tenant_id,operation_id) REFERENCES execution.operations(tenant_id,id);
ALTER TABLE execution.provider_evidence ADD CONSTRAINT evidence_tenant_operation FOREIGN KEY(tenant_id,operation_id) REFERENCES execution.operations(tenant_id,id);
