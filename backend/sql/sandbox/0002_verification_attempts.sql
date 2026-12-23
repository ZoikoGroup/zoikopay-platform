-- PROPOSAL: apply only to an explicitly approved sandbox database, after 0001. No auto-migration.
-- Provider attempt records and mismatch evidence for audit and metrics (registry v3).
-- No values are stored: no names, identifiers, documents or provider payloads. `matches` holds field names, match
-- statuses, machine reasons and mismatch positions/lengths only (validated by the application before insert).
-- +goose Up
-- Defence in depth: reject unknown value-bearing keys and evidence outside the allowed metadata shape.
CREATE FUNCTION onboarding.valid_match_evidence(value jsonb) RETURNS boolean
 LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE item jsonb; k text; n jsonb;
BEGIN
 IF jsonb_typeof(value) <> 'array' THEN RETURN false; END IF;
 IF jsonb_array_length(value) > 20 OR octet_length(value::text) > 8192 THEN RETURN false; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(value) LOOP
  IF jsonb_typeof(item) <> 'object' THEN RETURN false; END IF;
  IF item - ARRAY['field','status','reason','position','submittedLength','returnedLength'] <> '{}'::jsonb THEN RETURN false; END IF;
  IF NOT COALESCE(jsonb_typeof(item->'field') = 'string' AND item->>'field' ~ '^[A-Za-z][A-Za-z0-9_.]{0,59}$'
   AND jsonb_typeof(item->'reason') = 'string' AND item->>'reason' ~ '^[a-z][a-z0-9_]{2,79}$'
   AND item->>'status' IN ('MATCH','MISMATCH','MISSING'), false) THEN RETURN false; END IF;
  FOR k,n IN SELECT * FROM jsonb_each(item) WHERE key IN ('position','submittedLength','returnedLength') LOOP
   IF jsonb_typeof(n) <> 'number' OR n::text !~ '^[0-9]{1,5}$' THEN RETURN false; END IF;
   IF (n::text)::integer > 10000 OR item->>'status' <> 'MISMATCH' THEN RETURN false; END IF;
  END LOOP;
 END LOOP;
 RETURN true;
END $$;
CREATE TABLE onboarding.verification_attempts (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 tenant_id text NOT NULL,
 application_id uuid NOT NULL,
 application_version integer NOT NULL CHECK (application_version > 0),
 check_id text NOT NULL CHECK (check_id ~ '^[A-Za-z0-9_-]{1,100}$'),
 check_kind text NOT NULL CHECK (check_kind ~ '^[A-Z_]{2,40}$'),
 check_slot text NOT NULL CHECK (check_slot ~ '^[A-Za-z0-9_:-]{1,120}$'),
 provider text NOT NULL CHECK (provider ~ '^[A-Z][A-Z_]{1,39}$'),
 outcome text NOT NULL CHECK (outcome IN ('PASSED','FAILED','PENDING','UNAVAILABLE','UNKNOWN')),
 reason text NOT NULL CHECK (reason ~ '^[a-z][a-z0-9_]{2,79}$'),
 provider_reference text CHECK (provider_reference IS NULL OR provider_reference ~ '^[A-Za-z0-9_-]{1,100}$'),
 country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
 binding text NOT NULL CHECK (length(binding) <= 200),
 fallback boolean NOT NULL,
 matches jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (onboarding.valid_match_evidence(matches)),
 environment text NOT NULL DEFAULT 'TEST' CHECK (environment = 'TEST'),
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY (tenant_id, application_id) REFERENCES onboarding.applications (tenant_id, id)
);
CREATE INDEX verification_attempts_application ON onboarding.verification_attempts (tenant_id, application_id, id);
CREATE INDEX verification_attempts_metrics ON onboarding.verification_attempts (tenant_id, at DESC, country, provider);
CREATE TRIGGER verification_attempts_immutable BEFORE UPDATE OR DELETE ON onboarding.verification_attempts FOR EACH ROW EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER verification_attempts_no_truncate BEFORE TRUNCATE ON onboarding.verification_attempts FOR EACH STATEMENT EXECUTE FUNCTION onboarding.immutable();
ALTER TABLE onboarding.verification_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.verification_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_verification_attempts ON onboarding.verification_attempts
 USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- Metrics by country, provider and check. security_invoker keeps the caller's row-level security in force.
CREATE VIEW onboarding.verification_attempt_summary WITH (security_invoker = true) AS
 SELECT tenant_id, country, provider, check_kind, outcome, fallback, count(*) AS attempts, max(at) AS last_at
 FROM onboarding.verification_attempts GROUP BY tenant_id, country, provider, check_kind, outcome, fallback;

-- Operator grants to the separate NOSUPERUSER NOBYPASSRLS runtime role:
--   GRANT SELECT, INSERT ON onboarding.verification_attempts TO <runtime_role>;
--   GRANT USAGE ON SEQUENCE onboarding.verification_attempts_id_seq TO <runtime_role>;
--   GRANT SELECT ON onboarding.verification_attempt_summary TO <runtime_role>;
-- No existing table is changed.

-- +goose Down
-- Forward-only in shared environments. For a disposable local sandbox only:
-- DROP VIEW onboarding.verification_attempt_summary; DROP TABLE onboarding.verification_attempts;
