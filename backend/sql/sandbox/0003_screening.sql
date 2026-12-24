-- Self-hosted sanctions screening for TEST onboarding (OPEN_QUESTIONS Q44).
-- Applied as zp_sandbox_owner: on a fresh volume by deploy/compose/sandbox/init.sh,
-- on an existing one by `make sandbox-upgrade` (never by editing applied files).
-- +goose Up
CREATE SCHEMA screening;

-- Official list snapshots. One ACTIVE row per source. The list entries are stored gzip-compressed JSON.
CREATE TABLE screening.snapshots(
 id uuid PRIMARY KEY,
 source text NOT NULL CHECK(source IN('OFAC_SDN','OFAC_CONS','UK','UN')),
 sha256 text NOT NULL CHECK(sha256 ~ '^[0-9a-f]{64}$'),
 etag text, last_modified text, published text,
 entry_count integer NOT NULL CHECK(entry_count>0),
 entries bytea NOT NULL,
 status text NOT NULL CHECK(status IN('ACTIVE','SUPERSEDED')),
 environment text NOT NULL DEFAULT 'TEST' CHECK(environment='TEST'),
 fetched_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 -- Last time the publisher confirmed this file is still current (a 304 or an identical download).
 verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 superseded_at timestamptz
);
CREATE UNIQUE INDEX screening_one_active ON screening.snapshots(source) WHERE status='ACTIVE';

CREATE FUNCTION screening.snapshot_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Snapshots are never deleted'; END IF;
 IF ROW(NEW.id,NEW.source,NEW.sha256,NEW.etag,NEW.last_modified,NEW.published,NEW.entry_count,NEW.entries,NEW.environment,NEW.fetched_at)
    IS DISTINCT FROM ROW(OLD.id,OLD.source,OLD.sha256,OLD.etag,OLD.last_modified,OLD.published,OLD.entry_count,OLD.entries,OLD.environment,OLD.fetched_at)
    OR NEW.verified_at<OLD.verified_at
    OR (NEW.status<>OLD.status AND NOT (OLD.status='ACTIVE' AND NEW.status='SUPERSEDED' AND NEW.superseded_at IS NOT NULL))
    OR (NEW.status=OLD.status AND NEW.superseded_at IS DISTINCT FROM OLD.superseded_at) THEN
  RAISE EXCEPTION 'Only verification time and supersession may change on a snapshot';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER snapshot_guard BEFORE UPDATE OR DELETE ON screening.snapshots FOR EACH ROW EXECUTE FUNCTION screening.snapshot_guard();

CREATE FUNCTION screening.immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Append-only screening record'; END $$;

-- Every download outcome: activated, unchanged, refused or failed. No tenant data.
CREATE TABLE screening.snapshot_log(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 source text NOT NULL CHECK(source IN('OFAC_SDN','OFAC_CONS','UK','UN','ALL')),
 event text NOT NULL CHECK(event IN('ACTIVATED','UNCHANGED','REJECTED','FETCH_FAILED','ALGORITHM')),
 snapshot_id uuid REFERENCES screening.snapshots(id),
 sha256 text,
 detail jsonb NOT NULL DEFAULT '{}'::jsonb,
 at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER snapshot_log_immutable BEFORE UPDATE OR DELETE ON screening.snapshot_log FOR EACH ROW EXECUTE FUNCTION screening.immutable();
CREATE TRIGGER snapshot_log_no_truncate BEFORE TRUNCATE ON screening.snapshot_log FOR EACH STATEMENT EXECUTE FUNCTION screening.immutable();

-- One row per screening of one subject. Holds no applicant name or date of birth:
-- the subject is the person's ID (or 'business'); candidates are public list data only.
CREATE TABLE screening.runs(
 id uuid PRIMARY KEY,
 tenant_id text NOT NULL,
 application_id uuid NOT NULL,
 subject text NOT NULL,
 subject_kind text NOT NULL CHECK(subject_kind IN('PERSON','BUSINESS')),
 purpose text NOT NULL CHECK(purpose IN('ONBOARDING','RESCREEN')),
 check_id uuid,
 binding text,
 snapshots jsonb NOT NULL,
 algorithm text NOT NULL,
 threshold integer NOT NULL CHECK(threshold BETWEEN 1 AND 100),
 top_score integer NOT NULL CHECK(top_score BETWEEN 0 AND 100),
 outcome text NOT NULL CHECK(outcome IN('CLEAR','POSSIBLE_MATCH','UNAVAILABLE')),
 candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
 environment text NOT NULL DEFAULT 'TEST' CHECK(environment='TEST'),
 at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(tenant_id,application_id) REFERENCES onboarding.applications(tenant_id,id)
);
CREATE INDEX screening_runs_application ON screening.runs(tenant_id,application_id,at);
CREATE TRIGGER runs_immutable BEFORE UPDATE OR DELETE ON screening.runs FOR EACH ROW EXECUTE FUNCTION screening.immutable();
CREATE TRIGGER runs_no_truncate BEFORE TRUNCATE ON screening.runs FOR EACH STATEMENT EXECUTE FUNCTION screening.immutable();

-- Possible matches waiting for a person. Never closed automatically.
CREATE TABLE screening.alerts(
 id uuid PRIMARY KEY,
 tenant_id text NOT NULL,
 application_id uuid NOT NULL,
 run_id uuid NOT NULL REFERENCES screening.runs(id),
 subject text NOT NULL,
 purpose text NOT NULL CHECK(purpose IN('ONBOARDING','RESCREEN')),
 check_id uuid,
 status text NOT NULL DEFAULT 'OPEN' CHECK(status IN('OPEN','CLEARED','CONFIRMED')),
 decided_by text, decided_at timestamptz, reason text,
 environment text NOT NULL DEFAULT 'TEST' CHECK(environment='TEST'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((status='OPEN') = (decided_by IS NULL AND decided_at IS NULL AND reason IS NULL)),
 FOREIGN KEY(tenant_id,application_id) REFERENCES onboarding.applications(tenant_id,id)
);
CREATE INDEX screening_alerts_open ON screening.alerts(tenant_id,status,created_at);
CREATE FUNCTION screening.alert_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP<>'UPDATE' OR OLD.status<>'OPEN' OR NEW.status NOT IN('CLEARED','CONFIRMED')
    OR ROW(NEW.id,NEW.tenant_id,NEW.application_id,NEW.run_id,NEW.subject,NEW.purpose,NEW.check_id,NEW.environment,NEW.created_at)
       IS DISTINCT FROM ROW(OLD.id,OLD.tenant_id,OLD.application_id,OLD.run_id,OLD.subject,OLD.purpose,OLD.check_id,OLD.environment,OLD.created_at) THEN
  RAISE EXCEPTION 'An alert is decided once, by a person, and never deleted';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER alert_guard BEFORE UPDATE OR DELETE ON screening.alerts FOR EACH ROW EXECUTE FUNCTION screening.alert_guard();
CREATE TRIGGER alerts_no_truncate BEFORE TRUNCATE ON screening.alerts FOR EACH STATEMENT EXECUTE FUNCTION screening.immutable();

ALTER TABLE screening.runs ENABLE ROW LEVEL SECURITY; ALTER TABLE screening.runs FORCE ROW LEVEL SECURITY;
ALTER TABLE screening.alerts ENABLE ROW LEVEL SECURITY; ALTER TABLE screening.alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_runs ON screening.runs USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));
CREATE POLICY tenant_alerts ON screening.alerts USING(tenant_id=current_setting('app.tenant_id',true)) WITH CHECK(tenant_id=current_setting('app.tenant_id',true));

-- Runtime role: read and append; the only updates are the guarded columns above.
GRANT USAGE ON SCHEMA screening TO zp_sandbox_runtime;
GRANT SELECT, INSERT ON screening.snapshots, screening.snapshot_log, screening.runs, screening.alerts TO zp_sandbox_runtime;
GRANT UPDATE(status, superseded_at, verified_at) ON screening.snapshots TO zp_sandbox_runtime;
GRANT UPDATE(status, decided_by, decided_at, reason) ON screening.alerts TO zp_sandbox_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA screening TO zp_sandbox_runtime;
