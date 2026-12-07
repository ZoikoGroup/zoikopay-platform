-- Local sandbox onboarding only. Existing demo merchants remain explicit legacy fixtures.
ALTER TABLE control.memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE control.memberships ADD CONSTRAINT memberships_role_check CHECK(role IN ('merchant_admin','merchant_viewer','merchant_developer','payops_analyst','payops_approver','finance','finance_approver','compliance_reviewer','compliance_approver'));
CREATE TABLE control.kyc_applications (
 id text PRIMARY KEY, tenant_id text NOT NULL, merchant_id text NOT NULL,
 created_by text NOT NULL, status text NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SUBMITTED','VERIFICATION_PENDING','INFORMATION_REQUIRED','UNDER_REVIEW','APPROVED','REJECTED','SUSPENDED')),
 version integer NOT NULL DEFAULT 1, submitted_version integer, profile_cipher text NOT NULL,
 policy_version text NOT NULL DEFAULT 'IN_SANDBOX_1', environment text NOT NULL DEFAULT 'sandbox' CHECK(environment='sandbox'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,merchant_id), UNIQUE(tenant_id,id)
);
CREATE TABLE control.kyc_documents (
 id text PRIMARY KEY,tenant_id text NOT NULL,application_id text NOT NULL,kind text NOT NULL, subject_id text NOT NULL,
 application_version integer NOT NULL, filename text NOT NULL,mime text NOT NULL,content_cipher text NOT NULL,content_hash text NOT NULL,
 expires_on date NOT NULL,status text NOT NULL DEFAULT 'QUARANTINED' CHECK(status IN ('QUARANTINED','READY','REJECTED','SUPERSEDED')),
 scan jsonb,extraction_cipher text, findings jsonb NOT NULL DEFAULT '[]', supersedes text,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id), UNIQUE(tenant_id,id)
);
CREATE TABLE control.kyc_jobs (
 id text PRIMARY KEY,tenant_id text NOT NULL,application_id text NOT NULL,document_id text,
 submission_version integer NOT NULL,kind text NOT NULL CHECK(kind IN ('DOCUMENT','PAN','GST','BUSINESS','IDENTITY','BANK')),
 status text NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','RUNNING','PASSED','FAILED','INCONCLUSIVE','ERROR')),
 attempts integer NOT NULL DEFAULT 0,available_at timestamptz NOT NULL DEFAULT now(),lease_until timestamptz,lease_token text,
 result jsonb, request_id text NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id),
 FOREIGN KEY(tenant_id,document_id) REFERENCES control.kyc_documents(tenant_id,id)
);
CREATE INDEX kyc_jobs_due ON control.kyc_jobs(tenant_id,status,available_at);
CREATE TABLE control.kyc_history (
 id text PRIMARY KEY,tenant_id text NOT NULL,application_id text NOT NULL,actor text NOT NULL,action text NOT NULL,
 application_version integer NOT NULL,detail jsonb NOT NULL,at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
CREATE TRIGGER kyc_history_immutable BEFORE UPDATE OR DELETE ON control.kyc_history FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TABLE control.kyc_commands (
 tenant_id text NOT NULL,actor text NOT NULL,route text NOT NULL,key text NOT NULL,digest text NOT NULL,response jsonb NOT NULL,
 PRIMARY KEY(tenant_id,actor,route,key)
);
CREATE TABLE control.kyc_callback_inbox(tenant_id text NOT NULL,event_id text NOT NULL,digest text NOT NULL,at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,event_id));
CREATE TRIGGER kyc_callback_immutable BEFORE UPDATE OR DELETE ON control.kyc_callback_inbox FOR EACH ROW EXECUTE FUNCTION governance.no_change();
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['kyc_applications','kyc_documents','kyc_jobs','kyc_history','kyc_commands','kyc_callback_inbox'] LOOP
  EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK (tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
  EXECUTE format('GRANT SELECT,INSERT ON control.%I TO zp_control',t);
 END LOOP;
END $$;
GRANT UPDATE ON control.kyc_applications,control.kyc_jobs TO zp_control;
GRANT UPDATE(status,scan,extraction_cipher,findings) ON control.kyc_documents TO zp_control;
GRANT INSERT ON control.merchants TO zp_control;
-- Atomic KYC history/outbox evidence is mandatory for each application state change.
CREATE FUNCTION control.kyc_version_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.version<>OLD.version+1 OR NEW.tenant_id<>OLD.tenant_id OR NEW.merchant_id<>OLD.merchant_id OR NEW.created_by<>OLD.created_by OR NEW.environment<>OLD.environment THEN RAISE EXCEPTION 'Invalid KYC version or immutable identity';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER kyc_version_guard BEFORE UPDATE ON control.kyc_applications FOR EACH ROW EXECUTE FUNCTION control.kyc_version_guard();
CREATE TABLE control.kyc_field_reviews(
 id text PRIMARY KEY,tenant_id text NOT NULL,application_id text NOT NULL,document_id text NOT NULL,submission_version integer NOT NULL,
 actor text NOT NULL,reason text NOT NULL,fields_cipher text NOT NULL,at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id),
 FOREIGN KEY(tenant_id,document_id) REFERENCES control.kyc_documents(tenant_id,id)
);
ALTER TABLE control.kyc_field_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE control.kyc_field_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.kyc_field_reviews USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON control.kyc_field_reviews TO zp_control;
CREATE TRIGGER kyc_field_reviews_immutable BEFORE UPDATE OR DELETE ON control.kyc_field_reviews FOR EACH ROW EXECUTE FUNCTION governance.no_change();
-- Fictional local identities only; Keycloak subject binding remains mandatory.
INSERT INTO control.users VALUES('usr_kyc_reviewer','00000000-0000-4000-8000-000000000107','kyc_reviewer@demo.invalid'),('usr_kyc_approver','00000000-0000-4000-8000-000000000108','kyc_approver@demo.invalid');
INSERT INTO control.memberships VALUES('usr_kyc_reviewer','ten_demo','compliance_reviewer'),('usr_kyc_approver','ten_demo','compliance_approver');
CREATE TABLE control.kyc_profile_versions(
 tenant_id text NOT NULL,application_id text NOT NULL,version integer NOT NULL,actor text NOT NULL,profile_cipher text NOT NULL,
 at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(tenant_id,application_id,version),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
ALTER TABLE control.kyc_profile_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE control.kyc_profile_versions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.kyc_profile_versions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON control.kyc_profile_versions TO zp_control;
CREATE TRIGGER kyc_profiles_immutable BEFORE UPDATE OR DELETE ON control.kyc_profile_versions FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TABLE control.kyc_sandbox_exemptions(tenant_id text NOT NULL,merchant_id text NOT NULL REFERENCES control.merchants(id),reason text NOT NULL,PRIMARY KEY(tenant_id,merchant_id));
ALTER TABLE control.kyc_sandbox_exemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE control.kyc_sandbox_exemptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.kyc_sandbox_exemptions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT ON control.kyc_sandbox_exemptions TO zp_control;
INSERT INTO control.kyc_sandbox_exemptions VALUES('ten_demo','mer_demo','Pre-existing fictional simulator regression fixture; no live authority'),('ten_negative','mer_negative','Pre-existing isolated simulator regression fixture; no live authority');
CREATE TRIGGER kyc_exemptions_immutable BEFORE UPDATE OR DELETE ON control.kyc_sandbox_exemptions FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE FUNCTION control.require_kyc_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM control.kyc_history WHERE tenant_id=NEW.tenant_id AND application_id=NEW.id AND application_version=NEW.version AND action<>'application.viewed' AND action<>'document.previewed') THEN RAISE EXCEPTION 'KYC changes require atomic versioned history';END IF;
 RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER kyc_history_required AFTER INSERT OR UPDATE ON control.kyc_applications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION control.require_kyc_history();
-- Composite references bind both tenant and application, including worker-created evidence links.
ALTER TABLE control.merchants ADD CONSTRAINT merchants_tenant_identity UNIQUE(tenant_id,id);
ALTER TABLE control.kyc_applications ADD CONSTRAINT kyc_merchant_binding FOREIGN KEY(tenant_id,merchant_id) REFERENCES control.merchants(tenant_id,id);
ALTER TABLE control.kyc_documents ADD CONSTRAINT kyc_document_application_identity UNIQUE(tenant_id,application_id,id);
ALTER TABLE control.kyc_jobs ADD CONSTRAINT kyc_job_document_binding FOREIGN KEY(tenant_id,application_id,document_id) REFERENCES control.kyc_documents(tenant_id,application_id,id);
ALTER TABLE control.kyc_field_reviews ADD CONSTRAINT kyc_field_document_binding FOREIGN KEY(tenant_id,application_id,document_id) REFERENCES control.kyc_documents(tenant_id,application_id,id);
GRANT UPDATE(status) ON control.merchants TO zp_control;
