-- Persisted dispute exercises only. No balance, ledger or bank-network side effects.
CREATE UNIQUE INDEX execution_payment_tenant_id ON execution.payment_intents(tenant_id,id);
CREATE TABLE execution.sandbox_disputes (
 id text PRIMARY KEY,tenant_id text NOT NULL,payment_id text NOT NULL,merchant_id text NOT NULL,
 amount_minor bigint NOT NULL CHECK(amount_minor>0),currency text NOT NULL CHECK(currency='USD'),
 reason text NOT NULL CHECK(reason IN ('FRAUDULENT','PRODUCT_NOT_RECEIVED','DUPLICATE','CREDIT_NOT_PROCESSED')),
 status text NOT NULL DEFAULT 'NEEDS_RESPONSE' CHECK(status IN ('NEEDS_RESPONSE','UNDER_REVIEW','WON','LOST','ACCEPTED')),
 version integer NOT NULL DEFAULT 1,created_by text NOT NULL,responded_by text,response_reference text,
 response_due_at timestamptz NOT NULL DEFAULT now()+interval '7 days',created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id), FOREIGN KEY(tenant_id,payment_id) REFERENCES execution.payment_intents(tenant_id,id)
);
CREATE UNIQUE INDEX sandbox_dispute_one_active ON execution.sandbox_disputes(tenant_id,payment_id) WHERE status IN ('NEEDS_RESPONSE','UNDER_REVIEW');
CREATE TABLE execution.sandbox_dispute_history (
 id text PRIMARY KEY,tenant_id text NOT NULL,dispute_id text NOT NULL,actor text NOT NULL,action text NOT NULL,version integer NOT NULL,at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,dispute_id) REFERENCES execution.sandbox_disputes(tenant_id,id),UNIQUE(tenant_id,dispute_id,version)
);
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['sandbox_disputes','sandbox_dispute_history'] LOOP
 EXECUTE format('ALTER TABLE execution.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE execution.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON execution.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT ON execution.%I TO zp_execution_ts',t);
END LOOP;END $$;
GRANT UPDATE(status,version,responded_by,response_reference,updated_at) ON execution.sandbox_disputes TO zp_execution_ts;
