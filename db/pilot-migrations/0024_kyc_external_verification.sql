-- Sandbox-only external disclosure consent and durable dispatch receipts.
CREATE TABLE control.kyc_external_consents (
 id text PRIMARY KEY,tenant_id text NOT NULL,application_id text NOT NULL,
 profile_version integer NOT NULL,submission_version integer,provider text NOT NULL CHECK(provider='CASHFREE_SANDBOX'),
 actor text NOT NULL,purpose text NOT NULL CHECK(purpose='MERCHANT_KYC'),policy_version text NOT NULL CHECK(policy_version='EXTERNAL_SANDBOX_1'),
 test_data_only boolean NOT NULL CHECK(test_data_only),granted_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,revoked_at timestamptz,
 UNIQUE(tenant_id,id),FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
CREATE TABLE control.kyc_external_attempts (
 tenant_id text NOT NULL,job_id text NOT NULL,application_id text NOT NULL,submission_version integer NOT NULL,
 provider text NOT NULL CHECK(provider='CASHFREE_SANDBOX'),consent_id text NOT NULL,
 state text NOT NULL CHECK(state IN ('DISPATCHING','RETRYABLE','COMPLETE','UNKNOWN')),dispatches integer NOT NULL DEFAULT 1,
 evidence jsonb,started_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,
 PRIMARY KEY(tenant_id,job_id),FOREIGN KEY(tenant_id,job_id) REFERENCES control.kyc_jobs(tenant_id,id),FOREIGN KEY(tenant_id,consent_id) REFERENCES control.kyc_external_consents(tenant_id,id),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['kyc_external_consents','kyc_external_attempts'] LOOP
 EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE ON control.%I TO zp_control',t);
END LOOP; END $$;
CREATE INDEX kyc_external_consent_application ON control.kyc_external_consents(tenant_id,application_id,profile_version);

ALTER TABLE control.kyc_jobs DROP CONSTRAINT kyc_jobs_kind_check;
ALTER TABLE control.kyc_jobs ADD CONSTRAINT kyc_jobs_kind_check CHECK(kind IN ('DOCUMENT','PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD','LIVENESS','DOCUMENT_AUTHENTICITY'));
