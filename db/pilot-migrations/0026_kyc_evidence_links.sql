-- Preserve originals and per-requirement records; reuse grants no verification result.
ALTER TABLE control.kyc_documents ADD COLUMN source_document_id text, ADD COLUMN document_type text,
 ADD COLUMN validity_policy text NOT NULL DEFAULT 'LEGACY',
 ADD COLUMN issued_on date, ADD COLUMN document_expires_on date,
 ADD COLUMN validity_basis text NOT NULL DEFAULT 'LEGACY_REVIEW_DATE',
 ADD CONSTRAINT kyc_evidence_source_fk FOREIGN KEY(tenant_id,source_document_id) REFERENCES control.kyc_documents(tenant_id,id),
 ADD CONSTRAINT kyc_evidence_not_self CHECK(source_document_id IS NULL OR source_document_id<>id),
 ADD CONSTRAINT kyc_validity_dates CHECK(document_expires_on IS NULL OR expires_on<=document_expires_on);
CREATE INDEX kyc_document_source ON control.kyc_documents(tenant_id,source_document_id);
