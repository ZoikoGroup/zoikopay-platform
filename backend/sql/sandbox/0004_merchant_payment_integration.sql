-- PROPOSAL: apply only to an explicitly approved sandbox database. No auto-migration.
-- +goose Up
CREATE SCHEMA IF NOT EXISTS onboarding;

CREATE TABLE onboarding.merchant_payment_profiles (
  tenant_id text NOT NULL,
  merchant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  display_name text NOT NULL,
  kyc_status text NOT NULL CHECK (kyc_status IN ('APPROVED', 'PENDING_KYC', 'NOT_APPROVED')),
  live_enabled boolean NOT NULL DEFAULT false CHECK (live_enabled = false),
  payments_enabled boolean NOT NULL DEFAULT false CHECK (payments_enabled = false),
  allowed_domains jsonb NOT NULL DEFAULT '[]'::jsonb,
  allowed_return_urls jsonb NOT NULL DEFAULT '[]'::jsonb,
  profile jsonb NOT NULL,
  environment text NOT NULL DEFAULT 'TEST' CHECK (environment = 'TEST'),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, merchant_id)
);

CREATE TABLE onboarding.merchant_api_keys (
  id text NOT NULL,
  tenant_id text NOT NULL,
  merchant_id text NOT NULL,
  environment text NOT NULL CHECK (environment IN ('SANDBOX', 'LIVE')),
  publishable_key text NOT NULL,
  secret_hash text NOT NULL,
  secret_masked text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED', 'INACTIVE_UNAPPROVED')),
  metadata jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);
CREATE INDEX merchant_api_keys_hash_idx ON onboarding.merchant_api_keys(secret_hash);

CREATE TABLE onboarding.checkout_sessions (
  tenant_id text NOT NULL,
  id text NOT NULL,
  merchant_id text NOT NULL,
  idempotency_key text NOT NULL,
  request_digest text NOT NULL,
  status text NOT NULL,
  payment_status text NOT NULL,
  total_amount_minor bigint NOT NULL CHECK (total_amount_minor > 0),
  currency text NOT NULL,
  payload jsonb NOT NULL,
  environment text NOT NULL DEFAULT 'TEST' CHECK (environment = 'TEST'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, merchant_id, idempotency_key)
);

CREATE TABLE onboarding.payment_transactions (
  tenant_id text NOT NULL,
  id text NOT NULL,
  session_id text NOT NULL,
  merchant_id text NOT NULL,
  status text NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL,
  payload jsonb NOT NULL,
  environment text NOT NULL DEFAULT 'TEST' CHECK (environment = 'TEST'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE onboarding.merchant_webhook_endpoints (
  tenant_id text NOT NULL,
  id text NOT NULL,
  merchant_id text NOT NULL,
  url text NOT NULL,
  status text NOT NULL CHECK (status IN ('ACTIVE', 'DISABLED', 'FAILING')),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE onboarding.merchant_webhook_deliveries (
  id text NOT NULL,
  tenant_id text NOT NULL,
  merchant_id text NOT NULL,
  endpoint_id text NOT NULL,
  event_id text NOT NULL,
  event_type text NOT NULL,
  status text NOT NULL CHECK (status IN ('DELIVERED', 'RETRYING', 'FAILED', 'DEAD_LETTER')),
  attempt_count integer NOT NULL CHECK (attempt_count >= 0),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE onboarding.payment_audit_logs (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id text NOT NULL,
  tenant_id text NOT NULL,
  merchant_id text NOT NULL,
  actor text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  detail jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TRIGGER payment_audit_immutable BEFORE UPDATE OR DELETE ON onboarding.payment_audit_logs
  FOR EACH ROW EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER payment_audit_no_truncate BEFORE TRUNCATE ON onboarding.payment_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION onboarding.immutable();

ALTER TABLE onboarding.merchant_payment_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_payment_profiles FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_api_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.checkout_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.payment_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_webhook_endpoints FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.merchant_webhook_deliveries FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.payment_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE onboarding.payment_audit_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_mpp ON onboarding.merchant_payment_profiles USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_mak ON onboarding.merchant_api_keys USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_cs ON onboarding.checkout_sessions USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_ptx ON onboarding.payment_transactions USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_mwe ON onboarding.merchant_webhook_endpoints USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_mwd ON onboarding.merchant_webhook_deliveries USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_pal ON onboarding.payment_audit_logs USING (tenant_id = current_setting('app.tenant_id', true)) WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

-- +goose Down
DROP TABLE IF EXISTS onboarding.payment_audit_logs;
DROP TABLE IF EXISTS onboarding.merchant_webhook_deliveries;
DROP TABLE IF EXISTS onboarding.merchant_webhook_endpoints;
DROP TABLE IF EXISTS onboarding.payment_transactions;
DROP TABLE IF EXISTS onboarding.checkout_sessions;
DROP TABLE IF EXISTS onboarding.merchant_api_keys;
DROP TABLE IF EXISTS onboarding.merchant_payment_profiles;
