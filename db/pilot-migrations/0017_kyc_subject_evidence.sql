-- Additive checklist revision. Prior evidence and decisions are preserved.
ALTER TABLE control.kyc_applications ALTER COLUMN policy_version SET DEFAULT 'IN_SANDBOX_3';
