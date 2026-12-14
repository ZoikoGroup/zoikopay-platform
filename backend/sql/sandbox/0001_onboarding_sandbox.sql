-- PROPOSAL: apply only to an explicitly approved sandbox database. No auto-migration.
-- +goose Up
CREATE SCHEMA IF NOT EXISTS onboarding;
CREATE TABLE onboarding.applications (
 tenant_id text NOT NULL, id uuid NOT NULL, legal_entity_id text NOT NULL, owner_sub text NOT NULL,
 version integer NOT NULL CHECK(version>0), state text NOT NULL CHECK(state IN('DRAFT','SUBMITTED','VERIFICATION_PENDING','INFORMATION_REQUIRED','UNDER_REVIEW','APPROVED','REJECTED','SUSPENDED')),
 cipher text NOT NULL, environment text NOT NULL DEFAULT 'TEST' CHECK(environment='TEST'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant_id,id)
);
CREATE INDEX onboarding_owner ON onboarding.applications(tenant_id,owner_sub,updated_at DESC);
CREATE TABLE onboarding.commands(tenant_id text NOT NULL,actor_sub text NOT NULL,key uuid NOT NULL,digest text NOT NULL,response_cipher text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(tenant_id,actor_sub,key));
CREATE TABLE onboarding.audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tenant_id text NOT NULL,application_id uuid NOT NULL,version integer NOT NULL,actor_sub text NOT NULL,event text NOT NULL,request_id text NOT NULL,detail jsonb NOT NULL,at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY(tenant_id,application_id) REFERENCES onboarding.applications(tenant_id,id));
CREATE INDEX onboarding_history ON onboarding.audit(tenant_id,application_id,id);
CREATE FUNCTION onboarding.immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Append-only onboarding history'; END $$;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON onboarding.audit FOR EACH ROW EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON onboarding.audit FOR EACH STATEMENT EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER commands_immutable BEFORE UPDATE OR DELETE ON onboarding.commands FOR EACH ROW EXECUTE FUNCTION onboarding.immutable();
CREATE TRIGGER commands_no_truncate BEFORE TRUNCATE ON onboarding.commands FOR EACH STATEMENT EXECUTE FUNCTION onboarding.immutable();
ALTER TABLE onboarding.applications ENABLE ROW LEVEL SECURITY; ALTER TABLE onboarding.applications FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.commands ENABLE ROW LEVEL SECURITY; ALTER TABLE onboarding.commands FORCE ROW LEVEL SECURITY;
ALTER TABLE onboarding.audit ENABLE ROW LEVEL SECURITY; ALTER TABLE onboarding.audit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_application ON onboarding.applications USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
CREATE POLICY tenant_commands ON onboarding.commands USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
CREATE POLICY tenant_audit ON onboarding.audit USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
-- Operator grants SELECT/INSERT/UPDATE on applications, SELECT/INSERT on audit/commands,
-- schema USAGE and audit sequence USAGE to a separate NOSUPERUSER NOBYPASSRLS runtime role.
-- Never run the application as the migration/schema owner. No existing tables are changed.

CREATE FUNCTION onboarding.application_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.version<>OLD.version+1 OR NEW.tenant_id<>OLD.tenant_id OR NEW.id<>OLD.id OR NEW.owner_sub<>OLD.owner_sub OR NEW.legal_entity_id<>OLD.legal_entity_id OR NEW.environment<>OLD.environment OR NEW.created_at<>OLD.created_at THEN RAISE EXCEPTION 'Invalid application version or immutable binding'; END IF;
 IF NEW.state<>OLD.state AND NOT (
 (OLD.state IN('DRAFT','INFORMATION_REQUIRED') AND NEW.state='VERIFICATION_PENDING') OR
 (OLD.state='VERIFICATION_PENDING' AND NEW.state IN('INFORMATION_REQUIRED','UNDER_REVIEW','REJECTED')) OR
 (OLD.state='UNDER_REVIEW' AND NEW.state IN('INFORMATION_REQUIRED','APPROVED','REJECTED')) OR
 (OLD.state='INFORMATION_REQUIRED' AND NEW.state='REJECTED') OR
 (OLD.state='APPROVED' AND NEW.state IN('INFORMATION_REQUIRED','SUSPENDED')) OR
 (OLD.state IN('REJECTED','SUSPENDED') AND NEW.state='INFORMATION_REQUIRED')
 ) THEN RAISE EXCEPTION 'Invalid application state transition'; END IF;
 NEW.updated_at=clock_timestamp(); RETURN NEW;
END $$;
CREATE TRIGGER application_guard BEFORE UPDATE ON onboarding.applications FOR EACH ROW EXECUTE FUNCTION onboarding.application_guard();
CREATE FUNCTION onboarding.require_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM onboarding.audit WHERE tenant_id=NEW.tenant_id AND application_id=NEW.id AND version=NEW.version) THEN RAISE EXCEPTION 'Versioned history required'; END IF; RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER application_history_required AFTER INSERT OR UPDATE ON onboarding.applications DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION onboarding.require_history();
