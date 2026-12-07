-- Forward only. Preserve prior dates/decisions; never upgrade old evidence silently.
ALTER TABLE control.kyc_documents ALTER COLUMN expires_on DROP NOT NULL;
ALTER TABLE control.kyc_documents DROP CONSTRAINT kyc_documents_kind_check;
ALTER TABLE control.kyc_documents ADD CONSTRAINT kyc_documents_kind_check CHECK(kind IN ('PAN','IDENTITY','BUSINESS','BUSINESS_SECOND','CONSTITUTION','GST','OWNERSHIP','BANK','AUTHORITY','ADDRESS','EDD','SELFIE'));
ALTER TABLE control.kyc_submissions ADD COLUMN evidence_policy text,
 ADD COLUMN requirements_snapshot jsonb,
 ADD COLUMN assurance text NOT NULL DEFAULT 'SANDBOX_ONLY' CHECK(assurance='SANDBOX_ONLY');
-- Existing forced tenant RLS and insert-only permissions also cover these columns.
