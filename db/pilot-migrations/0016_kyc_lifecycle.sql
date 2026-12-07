-- Additive sandbox-only KYC completion. Existing evidence and decisions are retained.
ALTER TABLE control.kyc_jobs DROP CONSTRAINT kyc_jobs_kind_check;
ALTER TABLE control.kyc_jobs ADD CONSTRAINT kyc_jobs_kind_check CHECK(kind IN ('DOCUMENT','PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP'));
CREATE INDEX kyc_current_document_requirement ON control.kyc_documents(tenant_id,application_id,kind,subject_id) WHERE status<>'SUPERSEDED';
CREATE INDEX kyc_expiry_due ON control.kyc_documents(tenant_id,expires_on,application_id) WHERE status<>'SUPERSEDED';

ALTER TABLE control.kyc_applications ALTER COLUMN policy_version SET DEFAULT 'IN_SANDBOX_2';
