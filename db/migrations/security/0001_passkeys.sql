BEGIN;
CREATE SCHEMA zoiko_security;
CREATE TABLE zoiko_security.passkeys (
 scope text NOT NULL,
 credential_id text PRIMARY KEY,
 public_key bytea NOT NULL,
 counter bigint NOT NULL CHECK(counter >= 0),
 transports jsonb NOT NULL DEFAULT '[]',
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 last_used_at timestamptz
);
CREATE INDEX passkeys_scope ON zoiko_security.passkeys(scope);
CREATE TABLE zoiko_security.ceremonies (
 id uuid PRIMARY KEY,
 scope text NOT NULL,
 challenge text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('register','authenticate')),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes'
);
CREATE INDEX ceremonies_expiry ON zoiko_security.ceremonies(expires_at);
ALTER TABLE zoiko_security.passkeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE zoiko_security.passkeys FORCE ROW LEVEL SECURITY;
CREATE POLICY account_scope ON zoiko_security.passkeys USING(scope=current_setting('zoiko.passkey_scope',true)) WITH CHECK(scope=current_setting('zoiko.passkey_scope',true));
ALTER TABLE zoiko_security.ceremonies ENABLE ROW LEVEL SECURITY;
ALTER TABLE zoiko_security.ceremonies FORCE ROW LEVEL SECURITY;
CREATE POLICY account_scope ON zoiko_security.ceremonies USING(scope=current_setting('zoiko.passkey_scope',true)) WITH CHECK(scope=current_setting('zoiko.passkey_scope',true));
COMMIT;
