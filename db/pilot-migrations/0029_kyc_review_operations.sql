-- Additive case ownership. Every mutation uses the existing application lock,
-- version guard and deferred append-only history constraint.
ALTER TABLE control.kyc_applications ADD COLUMN assigned_reviewer text,
 ADD COLUMN review_escalated boolean NOT NULL DEFAULT false;
CREATE INDEX kyc_review_queue ON control.kyc_applications(tenant_id,assigned_reviewer,status);
-- Preserve historical approvals; classify them through immutable additive holds.
CREATE TABLE control.kyc_reverification_holds(
 tenant_id text NOT NULL,application_id text NOT NULL,reason text NOT NULL,
 required_assurance text NOT NULL CHECK(required_assurance='AUTHORIZED_PROVIDER_SANDBOX'),
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,application_id),
 FOREIGN KEY(tenant_id,application_id) REFERENCES control.kyc_applications(tenant_id,id)
);
INSERT INTO control.kyc_reverification_holds(tenant_id,application_id,reason,required_assurance)
 SELECT tenant_id,id,'Legacy approval without immutable binding; fresh authorized provider verification and independent review required','AUTHORIZED_PROVIDER_SANDBOX'
 FROM control.kyc_applications a WHERE status='APPROVED' AND NOT EXISTS(
 SELECT 1 FROM control.kyc_history h WHERE h.application_id=a.id AND h.action='review.approve' AND h.detail ? 'decision_digest');
INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail)
 SELECT 'kh_'||md5('legacy-reverification:'||a.id),a.tenant_id,a.id,'sandbox-migration-0029','review.legacy_reverification_required',a.version,
 jsonb_build_object('classification','REVERIFICATION_REQUIRED','correlation_id','migration-0029','submission_version',a.submitted_version,'required_assurance',h.required_assurance,'original_decisions_preserved',true)
 FROM control.kyc_reverification_holds h JOIN control.kyc_applications a ON a.id=h.application_id;
ALTER TABLE control.kyc_reverification_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE control.kyc_reverification_holds FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.kyc_reverification_holds USING(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT ON control.kyc_reverification_holds TO zp_control;
CREATE TRIGGER legacy_holds_immutable BEFORE UPDATE OR DELETE ON control.kyc_reverification_holds FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER legacy_holds_no_truncate BEFORE TRUNCATE ON control.kyc_reverification_holds FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();
