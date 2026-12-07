-- Preserve rejected evidence while allowing a corrected file to supply the first valid match.
ALTER TABLE finance.settlement_lines DROP CONSTRAINT settlement_lines_tenant_id_provider_attempt_ref_key;
CREATE UNIQUE INDEX settlement_file_reference_once ON finance.settlement_lines(tenant_id,file_id,provider_attempt_ref);
