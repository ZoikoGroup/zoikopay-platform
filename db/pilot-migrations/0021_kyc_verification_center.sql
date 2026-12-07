-- Sandbox risk policy extension; no provider credentials or live capabilities.
ALTER TABLE control.kyc_applications ALTER COLUMN policy_version SET DEFAULT 'IN_SANDBOX_4';
ALTER TABLE control.kyc_jobs DROP CONSTRAINT kyc_jobs_kind_check;
ALTER TABLE control.kyc_jobs ADD CONSTRAINT kyc_jobs_kind_check CHECK(kind IN ('DOCUMENT','PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD'));
CREATE TABLE control.kyc_identity_index(
 tenant_id text NOT NULL,application_id text NOT NULL,kind text NOT NULL,subject_id text NOT NULL,fingerprint text NOT NULL,
 PRIMARY KEY(tenant_id,application_id,kind,subject_id),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
CREATE INDEX kyc_duplicate_identity ON control.kyc_identity_index(tenant_id,kind,fingerprint);
CREATE TABLE control.kyc_risk_assessments(
 tenant_id text NOT NULL,application_id text NOT NULL,submission_version integer NOT NULL,assessment jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,application_id,submission_version),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
CREATE TRIGGER kyc_risk_immutable BEFORE UPDATE OR DELETE ON control.kyc_risk_assessments FOR EACH ROW EXECUTE FUNCTION governance.no_change();
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['kyc_identity_index','kyc_risk_assessments'] LOOP
 EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);
 EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT ON control.%I TO zp_control',t);
END LOOP; END $$;
GRANT UPDATE,DELETE ON control.kyc_identity_index TO zp_control;
