-- Additive sandbox reliability controls. Never rewrite prior applied migrations.
ALTER TABLE control.webhook_deliveries ADD COLUMN lease_token text;
GRANT UPDATE(lease_token) ON control.webhook_deliveries TO zp_control;
ALTER TABLE execution.provider_attempts ADD COLUMN dispatch_lease_until timestamptz, ADD COLUMN dispatch_token text;
GRANT UPDATE(dispatch_lease_until,dispatch_token) ON execution.provider_attempts TO zp_execution_ts;
ALTER TABLE execution.operations ADD COLUMN recovery_escalated boolean NOT NULL DEFAULT false, ADD COLUMN scheduled_at timestamptz;
GRANT UPDATE(recovery_escalated,scheduled_at) ON execution.operations TO zp_execution_ts;
CREATE TABLE execution.webhook_conflicts(id text PRIMARY KEY,tenant_id text NOT NULL,provider_event_id text NOT NULL,original_hash text NOT NULL,conflicting_hash text NOT NULL,payload jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,provider_event_id,conflicting_hash));
ALTER TABLE execution.webhook_conflicts ENABLE ROW LEVEL SECURITY;ALTER TABLE execution.webhook_conflicts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON execution.webhook_conflicts USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON execution.webhook_conflicts TO zp_execution_ts;
CREATE TRIGGER webhook_conflicts_immutable BEFORE UPDATE OR DELETE ON execution.webhook_conflicts FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TABLE finance.execution_holds(tenant_id text NOT NULL,resource text NOT NULL,reason text NOT NULL,event_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,resource));
ALTER TABLE finance.execution_holds ENABLE ROW LEVEL SECURITY;ALTER TABLE finance.execution_holds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON finance.execution_holds USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON finance.execution_holds TO zp_finance_ts;
CREATE TRIGGER execution_holds_immutable BEFORE UPDATE OR DELETE ON finance.execution_holds FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE FUNCTION finance.execution_export_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF TG_OP='UPDATE' AND NEW.status='ACKNOWLEDGED' AND OLD.status IN ('APPROVED','ACKNOWLEDGED') THEN RETURN NEW;END IF;
 IF EXISTS(SELECT 1 FROM finance.execution_holds WHERE tenant_id=NEW.tenant_id) THEN RAISE EXCEPTION 'unresolved execution evidence prevents export';END IF;RETURN NEW;END $$;
CREATE TRIGGER execution_export_guard BEFORE INSERT OR UPDATE ON finance.corex_batches FOR EACH ROW EXECUTE FUNCTION finance.execution_export_guard();
CREATE TABLE finance.journal_seals(tenant_id text NOT NULL,journal_id text NOT NULL,sealed_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,journal_id),FOREIGN KEY(tenant_id,journal_id) REFERENCES finance.journals(tenant_id,id));
ALTER TABLE finance.journal_seals ENABLE ROW LEVEL SECURITY;ALTER TABLE finance.journal_seals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON finance.journal_seals USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT ON finance.journal_seals TO zp_finance_ts;
INSERT INTO finance.journal_seals(tenant_id,journal_id) SELECT tenant_id,id FROM finance.journals;
CREATE TRIGGER journal_seals_immutable BEFORE UPDATE OR DELETE ON finance.journal_seals FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE FUNCTION finance.seal_journal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN
 INSERT INTO finance.journal_seals(tenant_id,journal_id) VALUES(NEW.tenant_id,NEW.id) ON CONFLICT DO NOTHING;RETURN NULL;END $$;
REVOKE ALL ON FUNCTION finance.seal_journal() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER z_seal_journal AFTER INSERT ON finance.journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance.seal_journal();
CREATE FUNCTION finance.enforce_journal_seal() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF EXISTS(SELECT 1 FROM finance.journal_seals WHERE tenant_id=NEW.tenant_id AND journal_id=NEW.journal_id) THEN RAISE EXCEPTION 'posted journal is sealed; use an approved correction';END IF;RETURN NEW;END $$;
CREATE TRIGGER enforce_journal_seal BEFORE INSERT ON finance.journal_entries FOR EACH ROW EXECUTE FUNCTION finance.enforce_journal_seal();
ALTER TABLE control.kyc_jobs ADD CONSTRAINT kyc_job_tenant_identity UNIQUE(tenant_id,id);
CREATE TABLE control.kyc_job_history(id text PRIMARY KEY,tenant_id text NOT NULL,job_id text NOT NULL,attempt integer NOT NULL,action text NOT NULL,actor text NOT NULL,detail jsonb NOT NULL,at timestamptz NOT NULL DEFAULT now(),FOREIGN KEY(tenant_id,job_id) REFERENCES control.kyc_jobs(tenant_id,id));
-- 0014 has a globally unique job ID; add composite identity for tenant-bound attempt history.
ALTER TABLE control.kyc_job_history ENABLE ROW LEVEL SECURITY;ALTER TABLE control.kyc_job_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.kyc_job_history USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON control.kyc_job_history TO zp_control;
CREATE TRIGGER kyc_job_history_immutable BEFORE UPDATE OR DELETE ON control.kyc_job_history FOR EACH ROW EXECUTE FUNCTION governance.no_change();
ALTER TABLE control.kyc_jobs ADD COLUMN completed_at timestamptz;
ALTER TABLE control.kyc_jobs ADD COLUMN subject_id text NOT NULL DEFAULT 'business';
CREATE TABLE control.kyc_submissions(tenant_id text NOT NULL,application_id text NOT NULL,version integer NOT NULL,manifest jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,application_id,version),FOREIGN KEY(tenant_id,application_id,version) REFERENCES control.kyc_profile_versions(tenant_id,application_id,version));
ALTER TABLE control.kyc_submissions ENABLE ROW LEVEL SECURITY;ALTER TABLE control.kyc_submissions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.kyc_submissions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON control.kyc_submissions TO zp_control;
CREATE TRIGGER kyc_submissions_immutable BEFORE UPDATE OR DELETE ON control.kyc_submissions FOR EACH ROW EXECUTE FUNCTION governance.no_change();
-- Preserve upgrade compatibility: explicitly identify the original, already persisted job set.
INSERT INTO control.kyc_submissions(tenant_id,application_id,version,manifest)
SELECT a.tenant_id,a.id,a.submitted_version,jsonb_agg(jsonb_build_object('id',j.id,'kind',j.kind,'subject_id',j.subject_id,'document_id',j.document_id) ORDER BY j.id)
FROM control.kyc_applications a JOIN control.kyc_jobs j ON j.tenant_id=a.tenant_id AND j.application_id=a.id AND j.submission_version=a.submitted_version
WHERE a.submitted_version IS NOT NULL GROUP BY a.tenant_id,a.id,a.submitted_version;
ALTER TABLE control.kyc_jobs ADD COLUMN retry_round integer NOT NULL DEFAULT 0 CHECK(retry_round BETWEEN 0 AND 3);
-- Narrow worker bootstrap exception: tenant IDs only, no merchant or document data.
CREATE FUNCTION control.worker_tenants() RETURNS TABLE(id text) LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$ SELECT id FROM control.tenants WHERE status='ACTIVE' ORDER BY id $$;
REVOKE ALL ON FUNCTION control.worker_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.worker_tenants() TO zp_control;
