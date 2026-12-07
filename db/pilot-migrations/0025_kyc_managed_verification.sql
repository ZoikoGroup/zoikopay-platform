-- Additional provider evidence remains sandbox-only, version/subject bound and tenant isolated.
ALTER TABLE control.kyc_external_consents DROP CONSTRAINT kyc_external_consents_provider_check;
ALTER TABLE control.kyc_external_consents ADD CHECK(provider IN ('CASHFREE_SANDBOX','SUMSUB_SANDBOX'));
ALTER TABLE control.kyc_external_consents DROP CONSTRAINT kyc_external_consents_policy_version_check;
ALTER TABLE control.kyc_external_consents ADD CHECK(policy_version IN ('EXTERNAL_SANDBOX_1','EXTERNAL_SANDBOX_2'));
ALTER TABLE control.kyc_external_consents ADD COLUMN scopes jsonb NOT NULL DEFAULT '["PAN","GST","BUSINESS","BANK"]';
ALTER TABLE control.kyc_jobs DROP CONSTRAINT kyc_jobs_status_check;
ALTER TABLE control.kyc_jobs ADD CHECK(status IN ('QUEUED','RUNNING','WAITING','PASSED','FAILED','INCONCLUSIVE','ERROR'));
ALTER TABLE control.kyc_documents ADD CHECK(kind IN ('PAN','IDENTITY','BUSINESS','GST','OWNERSHIP','BANK','AUTHORITY','ADDRESS','EDD','SELFIE'));
CREATE TABLE control.kyc_provider_sessions (
 id text PRIMARY KEY,tenant_id text NOT NULL,application_id text NOT NULL,submission_version integer NOT NULL,subject_id text NOT NULL,
 provider text NOT NULL CHECK(provider='SUMSUB_SANDBOX'),applicant_type text NOT NULL CHECK(applicant_type IN ('individual','company')),external_id text NOT NULL,level_name text NOT NULL,consent_id text NOT NULL,
 state text NOT NULL CHECK(state IN ('REQUESTED','CREATING','UNKNOWN','CAPTURE','PENDING','COMPLETE','ERROR','EXPIRED')),
 applicant_id text,link_cipher text,link_expires_at timestamptz,link_started_at timestamptz,
 create_attempts integer NOT NULL DEFAULT 0 CHECK(create_attempts BETWEEN 0 AND 3),link_attempts integer NOT NULL DEFAULT 0 CHECK(link_attempts BETWEEN 0 AND 3),lease_token text,lease_until timestamptz,polls integer NOT NULL DEFAULT 0,last_poll_at timestamptz,
 report_cipher text,evidence jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 UNIQUE(tenant_id,id),UNIQUE(tenant_id,application_id,submission_version,subject_id,provider),UNIQUE(provider,external_id),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id),
 FOREIGN KEY(tenant_id,consent_id) REFERENCES control.kyc_external_consents(tenant_id,id)
);
CREATE TABLE control.kyc_provider_inbox (
 provider text NOT NULL, event_key text NOT NULL,tenant_id text NOT NULL,session_id text NOT NULL,
 digest text NOT NULL,received_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(provider,event_key),
 FOREIGN KEY(tenant_id,session_id) REFERENCES control.kyc_provider_sessions(tenant_id,id)
);
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['kyc_provider_sessions','kyc_provider_inbox'] LOOP
 EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT ON control.%I TO zp_control',t);
END LOOP; END $$;
GRANT UPDATE ON control.kyc_provider_sessions TO zp_control;
CREATE TRIGGER kyc_provider_inbox_immutable BEFORE UPDATE OR DELETE ON control.kyc_provider_inbox FOR EACH ROW EXECUTE FUNCTION governance.no_change();

ALTER TABLE control.kyc_jobs DROP CONSTRAINT kyc_jobs_kind_check;
ALTER TABLE control.kyc_jobs ADD CHECK(kind IN ('DOCUMENT','PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD','LIVENESS','DOCUMENT_AUTHENTICITY','FACE_MATCH'));

ALTER TABLE control.kyc_external_attempts DROP CONSTRAINT kyc_external_attempts_state_check;
ALTER TABLE control.kyc_external_attempts ADD CHECK(state IN ('DISPATCHING','RETRYABLE','COMPLETE','UNKNOWN','PENDING','INQUIRING'));
ALTER TABLE control.kyc_external_attempts ADD COLUMN inquiries integer NOT NULL DEFAULT 0 CHECK(inquiries BETWEEN 0 AND 100),ADD COLUMN inquiry_lease text,ADD COLUMN inquiry_until timestamptz;
