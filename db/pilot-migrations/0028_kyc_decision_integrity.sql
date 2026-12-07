-- Additive sandbox hardening. Historical approvals and documents are preserved.
ALTER TABLE control.kyc_provider_sessions ADD COLUMN last_callback_at timestamptz;
-- Row-level immutable triggers do not cover TRUNCATE; protect append-only evidence.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['kyc_history','kyc_job_history','kyc_field_reviews','kyc_profile_versions','kyc_submissions','kyc_callback_inbox','kyc_provider_inbox'] LOOP
  EXECUTE format('CREATE TRIGGER kyc_no_truncate BEFORE TRUNCATE ON control.%I FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change()',t);
 END LOOP;
END $$;
