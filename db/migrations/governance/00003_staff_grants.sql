-- +goose Up
-- Q39 / BC-08 internal platform staff grants (separate from merchant.memberships).
-- Platform staff personas (SUPER_ADMIN, POR, PFIN, PIAM, PSRE, ...) belong here
-- under two-reviewer maker-checker evidence and forced RLS; merchant.memberships
-- remains exclusively for merchant users (MOWN, MOPS, MFIN, MDEV, MVIEW).
-- +goose StatementBegin

CREATE TABLE governance.staff_grants (
    grant_id            uuid        PRIMARY KEY CHECK (uuid_extract_version(grant_id) = 7),
    issuer              text        NOT NULL CHECK (issuer ~ '^https?://[^[:space:]]+$' AND length(issuer) <= 512 AND issuer !~ 'eyJ'),
    subject             text        NOT NULL CHECK (length(subject) BETWEEN 1 AND 255 AND subject !~ '[[:space:]]' AND subject !~ '^eyJ'),
    environment         text        NOT NULL CHECK (environment IN ('TEST','LIVE')),
    staff_persona       text        NOT NULL CHECK (staff_persona IN (
                                        'SUPER_ADMIN','POR','PSUP','PRISK','PCOMP','PRECON',
                                        'PFIN','PPSP','PIAM','PSEC','PSRE','PAUD')),
    purpose             text        NOT NULL CHECK (length(trim(purpose)) BETWEEN 4 AND 256),
    granted_by_issuer   text        NOT NULL,
    granted_by_subject  text        NOT NULL,
    approved_by_issuer  text        NOT NULL,
    approved_by_subject text        NOT NULL,
    granted_at_utc      timestamptz NOT NULL,
    effective_from_utc  timestamptz NOT NULL,
    expires_at_utc      timestamptz NOT NULL,
    revoked_by_issuer   text        NULL,
    revoked_by_subject  text        NULL,
    revoked_at_utc      timestamptz NULL,
    CONSTRAINT staff_evidence_present CHECK (
        granted_by_issuer <> '' AND granted_by_subject <> '' AND approved_by_issuer <> '' AND approved_by_subject <> ''
        AND coalesce(revoked_by_issuer, '-') <> '' AND coalesce(revoked_by_subject, '-') <> ''),
    CONSTRAINT staff_checker_independent CHECK ((approved_by_issuer, approved_by_subject) <> (granted_by_issuer, granted_by_subject)),
    CONSTRAINT staff_no_self_grant CHECK ((granted_by_issuer, granted_by_subject) <> (issuer, subject)),
    CONSTRAINT staff_no_self_approval CHECK ((approved_by_issuer, approved_by_subject) <> (issuer, subject)),
    CONSTRAINT staff_validity_window CHECK (expires_at_utc > effective_from_utc),
    CONSTRAINT staff_effective_after_granted CHECK (effective_from_utc >= granted_at_utc),
    CONSTRAINT staff_revocation_complete CHECK (
        (revoked_at_utc IS NULL AND revoked_by_issuer IS NULL AND revoked_by_subject IS NULL)
        OR (revoked_at_utc IS NOT NULL AND revoked_by_issuer IS NOT NULL AND revoked_by_subject IS NOT NULL)),
    CONSTRAINT staff_revoked_after_granted CHECK (revoked_at_utc IS NULL OR revoked_at_utc >= granted_at_utc)
);

CREATE UNIQUE INDEX staff_grants_one_active ON governance.staff_grants
    (issuer, subject, environment, staff_persona)
    WHERE revoked_at_utc IS NULL;
CREATE INDEX staff_grants_by_subject ON governance.staff_grants (issuer, subject) WHERE revoked_at_utc IS NULL;
CREATE INDEX staff_grants_by_env ON governance.staff_grants (environment, staff_persona) WHERE revoked_at_utc IS NULL;

CREATE FUNCTION governance.zp_staff_grant_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP IN ('DELETE','TRUNCATE') THEN
        RAISE EXCEPTION 'staff grants are never deleted; revoke them instead' USING ERRCODE = 'restrict_violation';
    END IF;
    IF (NEW.grant_id, NEW.issuer, NEW.subject, NEW.environment, NEW.staff_persona, NEW.purpose,
        NEW.granted_by_issuer, NEW.granted_by_subject, NEW.approved_by_issuer, NEW.approved_by_subject,
        NEW.granted_at_utc, NEW.effective_from_utc, NEW.expires_at_utc)
       IS DISTINCT FROM
       (OLD.grant_id, OLD.issuer, OLD.subject, OLD.environment, OLD.staff_persona, OLD.purpose,
        OLD.granted_by_issuer, OLD.granted_by_subject, OLD.approved_by_issuer, OLD.approved_by_subject,
        OLD.granted_at_utc, OLD.effective_from_utc, OLD.expires_at_utc) THEN
        RAISE EXCEPTION 'a staff grant cannot change; revoke it and grant a new one' USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.revoked_at_utc IS NOT NULL AND (NEW.revoked_at_utc, NEW.revoked_by_issuer, NEW.revoked_by_subject)
       IS DISTINCT FROM (OLD.revoked_at_utc, OLD.revoked_by_issuer, OLD.revoked_by_subject) THEN
        RAISE EXCEPTION 'a staff grant revocation is final' USING ERRCODE = 'restrict_violation';
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER staff_grants_guard BEFORE UPDATE OR DELETE ON governance.staff_grants
    FOR EACH ROW EXECUTE FUNCTION governance.zp_staff_grant_guard();
CREATE TRIGGER staff_grants_guard_truncate BEFORE TRUNCATE ON governance.staff_grants
    FOR EACH STATEMENT EXECUTE FUNCTION governance.zp_staff_grant_guard();

ALTER TABLE governance.staff_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE governance.staff_grants FORCE ROW LEVEL SECURITY;

-- Caller lookup: a verified subject sees only their own active, in-window grants.
CREATE POLICY own_active_staff_grants ON governance.staff_grants FOR SELECT
    USING (revoked_at_utc IS NULL
           AND effective_from_utc <= now() AND expires_at_utc > now()
           AND issuer = current_setting('zp.subject_issuer', true)
           AND subject = current_setting('zp.subject', true));

-- Governance administration: scoped strictly to the transaction environment.
CREATE POLICY admin_env_staff_grants ON governance.staff_grants FOR ALL TO zp_governance
    USING (environment = current_setting('zp.environment', true)
           AND current_setting('zp.staff_admin', true) = 'true')
    WITH CHECK (environment = current_setting('zp.environment', true)
                AND current_setting('zp.staff_admin', true) = 'true');

GRANT USAGE ON SCHEMA governance TO zp_gateway;
GRANT SELECT ON governance.staff_grants TO zp_gateway;
GRANT SELECT, INSERT ON governance.staff_grants TO zp_governance;
GRANT UPDATE (revoked_at_utc, revoked_by_issuer, revoked_by_subject) ON governance.staff_grants TO zp_governance;
-- +goose StatementEnd
