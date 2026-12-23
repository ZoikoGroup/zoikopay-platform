-- PROPOSAL: apply only to an explicitly approved sandbox database, after 0002. No auto-migration.
-- Provider webhook event log, deduplication, retry/dead-letter state, and sanitized audit metadata.
-- No secrets, raw webhook payloads, full Aadhaar numbers, or personal/business values are stored.
-- +goose Up

CREATE FUNCTION onboarding.valid_webhook_metadata(value jsonb) RETURNS boolean
 LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE k text;
BEGIN
 IF jsonb_typeof(value) <> 'object' THEN RETURN false; END IF;
 IF octet_length(value::text) > 8192 THEN RETURN false; END IF;
 FOR k IN SELECT jsonb_object_keys(value) LOOP
  IF k ~* '(secret|token|password|signature|authorization|aadhaar|submittedValue|returnedValue|rawBody|documentContent|photo|xml)' THEN
   RETURN false;
  END IF;
  IF jsonb_typeof(value -> k) NOT IN ('string', 'number', 'boolean', 'null') THEN
   RETURN false;
  END IF;
  IF jsonb_typeof(value -> k) = 'string' AND length(value ->> k) > 512 THEN
   RETURN false;
  END IF;
 END LOOP;
 RETURN true;
END $$;

CREATE TABLE onboarding.provider_webhook_events (
 id uuid PRIMARY KEY,
 provider text NOT NULL CHECK (provider IN ('SUMSUB', 'TRULIOO', 'CASHFREE_SECUREID', 'VERIFF')),
 tenant_id text NOT NULL,
 application_id uuid,
 merchant_id text,
 verification_request_id text CHECK (verification_request_id IS NULL OR verification_request_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 provider_reference text CHECK (provider_reference IS NULL OR provider_reference ~ '^[A-Za-z0-9_.:-]{1,128}$'),
 dedup_fingerprint text NOT NULL CHECK (dedup_fingerprint ~ '^[A-Za-z0-9_.:-]{16,128}$'),
 event_type text NOT NULL CHECK (event_type ~ '^[A-Za-z0-9_.:-]{1,100}$'),
 verification_status text NOT NULL CHECK (verification_status IN (
  'NOT_STARTED', 'VERIFICATION_PENDING', 'VERIFIED', 'FAILED',
  'RESUBMISSION_REQUIRED', 'ADDITIONAL_REVIEW_REQUIRED', 'PROVIDER_UNAVAILABLE', 'UNKNOWN'
 )),
 signature_outcome text NOT NULL CHECK (signature_outcome IN ('VALID', 'INVALID', 'MISSING', 'NON_SANDBOX_REFUSED')),
 processing_status text NOT NULL CHECK (processing_status IN (
  'RECEIVED', 'PROCESSING', 'PROCESSED', 'STALE', 'IGNORED_DUPLICATE', 'FAILED_RETRYABLE', 'DEAD_LETTER'
 )),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 processed_at timestamptz,
 retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0 AND retry_count <= 20),
 next_retry_at timestamptz,
 error_category text CHECK (error_category IS NULL OR error_category ~ '^[a-z][a-z0-9_]{2,79}$'),
 audit_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (onboarding.valid_webhook_metadata(audit_metadata)),
 environment text NOT NULL DEFAULT 'TEST' CHECK (environment IN ('TEST', 'LIVE')),
 UNIQUE (provider, dedup_fingerprint),
 FOREIGN KEY (tenant_id, application_id) REFERENCES onboarding.applications (tenant_id, id)
);

CREATE INDEX provider_webhook_events_tenant_received
 ON onboarding.provider_webhook_events (tenant_id, received_at DESC, id DESC);
CREATE INDEX provider_webhook_events_retry
 ON onboarding.provider_webhook_events (processing_status, next_retry_at)
 WHERE processing_status IN ('RECEIVED', 'FAILED_RETRYABLE');
CREATE INDEX provider_webhook_events_app
 ON onboarding.provider_webhook_events (tenant_id, application_id, received_at DESC)
 WHERE application_id IS NOT NULL;

CREATE FUNCTION onboarding.webhook_events_immutable_identity() RETURNS trigger
 LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.id <> OLD.id OR NEW.provider <> OLD.provider OR NEW.tenant_id <> OLD.tenant_id
    OR NEW.dedup_fingerprint <> OLD.dedup_fingerprint OR NEW.event_type <> OLD.event_type
    OR NEW.signature_outcome <> OLD.signature_outcome OR NEW.received_at <> OLD.received_at
    OR NEW.environment <> OLD.environment THEN
  RAISE EXCEPTION 'Webhook event identity and signature outcome are immutable';
 END IF;
 RETURN NEW;
END $$;

CREATE TRIGGER provider_webhook_events_no_delete
 BEFORE DELETE ON onboarding.provider_webhook_events FOR EACH ROW EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER provider_webhook_events_no_truncate
 BEFORE TRUNCATE ON onboarding.provider_webhook_events FOR EACH STATEMENT EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER provider_webhook_events_guard
 BEFORE UPDATE ON onboarding.provider_webhook_events FOR EACH ROW EXECUTE FUNCTION onboarding.webhook_events_immutable_identity();

ALTER TABLE onboarding.provider_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.provider_webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_provider_webhook_events ON onboarding.provider_webhook_events
 USING (tenant_id = current_setting('app.tenant_id', true))
 WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Operator grants to the separate NOSUPERUSER NOBYPASSRLS runtime role:
--   GRANT SELECT, INSERT, UPDATE (application_id, merchant_id, verification_request_id, provider_reference,
--     verification_status, processing_status, processed_at, retry_count, next_retry_at, error_category, audit_metadata)
--     ON onboarding.provider_webhook_events TO <runtime_role>;

-- +goose Down
-- Forward-only in shared environments. For a disposable local sandbox only:
-- DROP TABLE onboarding.provider_webhook_events;
-- DROP FUNCTION onboarding.webhook_events_immutable_identity();
-- DROP FUNCTION onboarding.valid_webhook_metadata(jsonb);
