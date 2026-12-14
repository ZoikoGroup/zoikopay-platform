-- Revision 1. Dedicated sandbox passkey database only. Requires explicit approval.
BEGIN;
CREATE TABLE zoiko_security.recovery_codes (
 id uuid PRIMARY KEY,
 scope text NOT NULL,
 digest bytea NOT NULL CHECK (octet_length(digest)=32),
 state text NOT NULL DEFAULT 'ACTIVE' CHECK(state IN ('ACTIVE','USED','REPLACED')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 closed_at timestamptz,
 UNIQUE(scope,id),
 CHECK ((state='ACTIVE')=(closed_at IS NULL))
);
CREATE UNIQUE INDEX recovery_one_active ON zoiko_security.recovery_codes(scope) WHERE state='ACTIVE';
CREATE TABLE zoiko_security.recovery_events (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 scope text NOT NULL,
 code_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('ISSUED','USED','REPLACED')),
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(scope,code_id) REFERENCES zoiko_security.recovery_codes(scope,id),
 UNIQUE(code_id,action)
);
CREATE FUNCTION zoiko_security.guard_recovery_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Recovery history cannot be deleted'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'ACTIVE' OR NEW.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Invalid initial state'; END IF;
  NEW.created_at:=clock_timestamp();
 ELSE
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.scope IS DISTINCT FROM OLD.scope OR NEW.digest IS DISTINCT FROM OLD.digest OR NEW.created_at IS DISTINCT FROM OLD.created_at OR OLD.state<>'ACTIVE' OR NEW.state NOT IN ('USED','REPLACED') THEN RAISE EXCEPTION 'Invalid recovery transition'; END IF;
  NEW.closed_at:=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER recovery_guard BEFORE INSERT OR UPDATE OR DELETE ON zoiko_security.recovery_codes FOR EACH ROW EXECUTE FUNCTION zoiko_security.guard_recovery_code();
CREATE FUNCTION zoiko_security.recovery_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO zoiko_security.recovery_events(scope,code_id,action) VALUES(NEW.scope,NEW.id,CASE WHEN TG_OP='INSERT' THEN 'ISSUED' ELSE NEW.state END);
 RETURN NEW;
END $$;
CREATE TRIGGER recovery_history AFTER INSERT OR UPDATE ON zoiko_security.recovery_codes FOR EACH ROW EXECUTE FUNCTION zoiko_security.recovery_history();
CREATE FUNCTION zoiko_security.guard_recovery_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP<>'INSERT' OR pg_trigger_depth()<2 THEN RAISE EXCEPTION 'Recovery events are database-generated and append-only'; END IF;
 NEW.at:=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER recovery_event_guard BEFORE INSERT OR UPDATE OR DELETE ON zoiko_security.recovery_events FOR EACH ROW EXECUTE FUNCTION zoiko_security.guard_recovery_event();
ALTER TABLE zoiko_security.recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE zoiko_security.recovery_codes FORCE ROW LEVEL SECURITY;
CREATE POLICY account_scope ON zoiko_security.recovery_codes USING(scope=current_setting('zoiko.passkey_scope',true)) WITH CHECK(scope=current_setting('zoiko.passkey_scope',true));
ALTER TABLE zoiko_security.recovery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE zoiko_security.recovery_events FORCE ROW LEVEL SECURITY;
CREATE POLICY account_scope ON zoiko_security.recovery_events USING(scope=current_setting('zoiko.passkey_scope',true)) WITH CHECK(scope=current_setting('zoiko.passkey_scope',true));
COMMIT;
