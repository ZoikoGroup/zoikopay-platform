-- Revision NR2-20261207. PROPOSAL ONLY: NOT APPROVED / NOT APPLIED.
-- Alternative to unapplied R1, NOT a migration to run after R1.
-- Approved deployment name would remain 0035_payment_notification_attempts.sql.
-- PostgreSQL 16; run only inside migration transaction after explicit approval.
SET LOCAL lock_timeout='5s';
LOCK TABLE control.webhook_deliveries IN SHARE ROW EXCLUSIVE MODE;
CREATE ROLE zp_notification_writer NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
GRANT USAGE,CREATE ON SCHEMA control TO zp_notification_writer;
GRANT SELECT ON control.webhook_deliveries,control.webhook_endpoints TO zp_notification_writer;
GRANT UPDATE(attempts,status,available_at,lease_until,last_status,lease_token)
 ON control.webhook_deliveries TO zp_notification_writer;

CREATE TABLE control.payment_notification_attempts (
 id text PRIMARY KEY CHECK(id ~ '^na_[a-f0-9]{32}$'),
 tenant_id text NOT NULL,
 delivery_id text NOT NULL REFERENCES control.webhook_deliveries(id),
 event_id text NOT NULL CHECK(length(event_id) BETWEEN 1 AND 100),
 endpoint_id text NOT NULL REFERENCES control.webhook_endpoints(id),
 destination_hash text NOT NULL CHECK(destination_hash ~ '^[a-f0-9]{64}$'),
 ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 5),
 command_id uuid NOT NULL,
 lease_id uuid NOT NULL,
 created_at timestamptz NOT NULL,
 lease_expires_at timestamptz NOT NULL,
 CONSTRAINT notification_start_ordinal UNIQUE(tenant_id,delivery_id,ordinal),
 CONSTRAINT notification_claim_idempotency UNIQUE(tenant_id,delivery_id,command_id),
 CONSTRAINT notification_event_parent UNIQUE(tenant_id,id,lease_id),
 CONSTRAINT notification_lease_duration CHECK(lease_expires_at=created_at+interval '30 seconds')
);
CREATE TABLE control.payment_notification_attempt_events (
 id text PRIMARY KEY CHECK(id ~ '^ne_[a-f0-9]{32}$'),
 tenant_id text NOT NULL,
 attempt_id text NOT NULL,
 lease_id uuid NOT NULL,
 phase text NOT NULL CHECK(phase IN ('RESULT','RECOVERY','LATE')),
 outcome text NOT NULL CHECK(outcome IN ('DELIVERED','RETRY_SCHEDULED','FAILED','UNKNOWN')),
 http_status integer CHECK(http_status=0 OR http_status BETWEEN 100 AND 599),
 reason_code text NOT NULL CHECK(reason_code IN ('DELIVERED','HTTP_NON_SUCCESS','TRANSPORT_UNCONFIRMED','LEASE_EXPIRED','RETRY_BUDGET_EXHAUSTED','STALE_LEASE')),
 created_at timestamptz NOT NULL,
 CONSTRAINT notification_result_start FOREIGN KEY(tenant_id,attempt_id,lease_id)
  REFERENCES control.payment_notification_attempts(tenant_id,id,lease_id) NOT DEFERRABLE,
 CONSTRAINT notification_phase_idempotency UNIQUE(tenant_id,attempt_id,phase),
 CONSTRAINT notification_phase_outcome CHECK(
   (phase='RESULT' AND http_status IS NOT NULL AND (
     (outcome='DELIVERED' AND http_status BETWEEN 200 AND 299 AND reason_code='DELIVERED') OR
     (outcome IN ('RETRY_SCHEDULED','FAILED') AND (http_status=0 OR http_status<200 OR http_status>=300)
       AND reason_code IN ('HTTP_NON_SUCCESS','TRANSPORT_UNCONFIRMED','RETRY_BUDGET_EXHAUSTED')))) OR
   (phase='RECOVERY' AND http_status IS NULL AND (
     (outcome='UNKNOWN' AND reason_code='LEASE_EXPIRED') OR
     (outcome='FAILED' AND reason_code='RETRY_BUDGET_EXHAUSTED'))) OR
   (phase='LATE' AND outcome='UNKNOWN' AND http_status IS NOT NULL AND reason_code='STALE_LEASE'))
);
-- Exactly one closing event: an authoritative result OR an expired-lease recovery.
CREATE UNIQUE INDEX notification_single_close ON control.payment_notification_attempt_events(tenant_id,attempt_id)
 WHERE phase IN ('RESULT','RECOVERY');
CREATE INDEX notification_start_delivery_fk ON control.payment_notification_attempts(delivery_id);
CREATE INDEX notification_start_endpoint ON control.payment_notification_attempts(endpoint_id,created_at,id);
CREATE INDEX notification_start_event ON control.payment_notification_attempts(tenant_id,event_id,created_at,id);
-- PK + 3 UNIQUE + 3 explicit start indexes; event PK + UNIQUE + partial UNIQUE.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['payment_notification_attempts','payment_notification_attempt_events'] LOOP
  EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING (tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK (tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
  EXECUTE format('CREATE TRIGGER notification_immutable BEFORE UPDATE OR DELETE ON control.%I FOR EACH ROW EXECUTE FUNCTION governance.no_change()',t);
  EXECUTE format('CREATE TRIGGER notification_no_truncate BEFORE TRUNCATE ON control.%I FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change()',t);
 END LOOP;
END $$;
GRANT SELECT ON control.payment_notification_attempts,control.payment_notification_attempt_events TO zp_control;
GRANT SELECT,INSERT ON control.payment_notification_attempts,control.payment_notification_attempt_events TO zp_notification_writer;

-- Invoker triggers run under the narrowly privileged lifecycle-function owner.
-- Table defaults deliberately omit ID/time/lease: explicit caller values are rejected.
CREATE FUNCTION control.notification_start_guard() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE d control.webhook_deliveries%ROWTYPE; e control.webhook_endpoints%ROWTYPE; previous_start control.payment_notification_attempts%ROWTYPE; previous_close control.payment_notification_attempt_events%ROWTYPE;
BEGIN
 IF NEW.id IS NOT NULL OR NEW.created_at IS NOT NULL OR NEW.lease_id IS NOT NULL OR NEW.lease_expires_at IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_server_fields_only';
 END IF;
 IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'') THEN
  RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='notification_tenant_required';
 END IF;
 SELECT * INTO d FROM control.webhook_deliveries WHERE id=NEW.delivery_id AND tenant_id=NEW.tenant_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='notification_delivery_unavailable'; END IF;
 SELECT * INTO e FROM control.webhook_endpoints WHERE id=d.endpoint_id AND tenant_id=d.tenant_id;
 IF NOT FOUND OR NOT e.enabled OR d.status<>'PENDING' OR d.attempts>=5 OR d.lease_token IS NOT NULL
    OR d.available_at>clock_timestamp() THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_not_claimable';
 END IF;
 SELECT * INTO previous_start FROM control.payment_notification_attempts WHERE tenant_id=d.tenant_id AND delivery_id=d.id ORDER BY ordinal DESC LIMIT 1;
 IF FOUND THEN
  SELECT * INTO previous_close FROM control.payment_notification_attempt_events WHERE tenant_id=d.tenant_id AND attempt_id=previous_start.id AND phase IN ('RESULT','RECOVERY');
  IF NOT FOUND OR previous_start.ordinal<>d.attempts THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_previous_attempt_unresolved';
  END IF;
 END IF;
 IF NEW.ordinal<>d.attempts+1 OR NEW.event_id IS DISTINCT FROM d.event_id OR NEW.endpoint_id IS DISTINCT FROM d.endpoint_id
    OR NEW.destination_hash IS DISTINCT FROM encode(sha256(convert_to(e.url,'UTF8')),'hex') THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_parent_mismatch';
 END IF;
 NEW.created_at=clock_timestamp();
 IF previous_start.id IS NOT NULL AND NEW.created_at<previous_close.created_at THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_database_clock_regressed';
 END IF;
 NEW.id='na_'||replace(gen_random_uuid()::text,'-',''); NEW.lease_id=gen_random_uuid();
 NEW.lease_expires_at=NEW.created_at+interval '30 seconds';
 RETURN NEW;
END $$;
CREATE TRIGGER notification_start_guard BEFORE INSERT ON control.payment_notification_attempts
 FOR EACH ROW EXECUTE FUNCTION control.notification_start_guard();
CREATE FUNCTION control.notification_start_apply() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 UPDATE control.webhook_deliveries SET attempts=NEW.ordinal,lease_token=NEW.lease_id::text,lease_until=NEW.lease_expires_at
  WHERE id=NEW.delivery_id AND tenant_id=NEW.tenant_id AND status='PENDING' AND attempts=NEW.ordinal-1 AND lease_token IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_claim_conflict'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_start_apply AFTER INSERT ON control.payment_notification_attempts
 FOR EACH ROW EXECUTE FUNCTION control.notification_start_apply();

CREATE FUNCTION control.notification_event_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE a control.payment_notification_attempts%ROWTYPE; d control.webhook_deliveries%ROWTYPE; expected_outcome text; expected_reason text;
BEGIN
 IF NEW.id IS NOT NULL OR NEW.created_at IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_server_fields_only'; END IF;
 IF NEW.tenant_id IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'') THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='notification_tenant_required'; END IF;
 SELECT * INTO a FROM control.payment_notification_attempts WHERE tenant_id=NEW.tenant_id AND id=NEW.attempt_id AND lease_id=NEW.lease_id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='notification_start_or_lease_missing'; END IF;
 SELECT * INTO d FROM control.webhook_deliveries WHERE id=a.delivery_id AND tenant_id=a.tenant_id FOR UPDATE;
 NEW.created_at=clock_timestamp();
 IF NEW.created_at<a.created_at OR EXISTS(SELECT 1 FROM control.payment_notification_attempt_events WHERE tenant_id=a.tenant_id AND attempt_id=a.id AND created_at>NEW.created_at) THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_database_clock_regressed';
 END IF;
 IF NEW.phase='RESULT' THEN
  IF d.status<>'PENDING' OR d.lease_token IS DISTINCT FROM a.lease_id::text OR NEW.created_at>=a.lease_expires_at THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_result_lease_not_current';
  END IF;
  IF NEW.http_status IS NULL OR NOT (NEW.http_status=0 OR NEW.http_status BETWEEN 100 AND 599) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_http_status_invalid'; END IF;
  expected_outcome=CASE WHEN NEW.http_status BETWEEN 200 AND 299 THEN 'DELIVERED' WHEN a.ordinal=5 THEN 'FAILED' ELSE 'RETRY_SCHEDULED' END;
  expected_reason=CASE WHEN expected_outcome='DELIVERED' THEN 'DELIVERED' WHEN a.ordinal=5 THEN 'RETRY_BUDGET_EXHAUSTED' WHEN NEW.http_status=0 THEN 'TRANSPORT_UNCONFIRMED' ELSE 'HTTP_NON_SUCCESS' END;
 ELSIF NEW.phase='RECOVERY' THEN
  IF d.status<>'PENDING' OR d.lease_token IS DISTINCT FROM a.lease_id::text OR NEW.created_at<a.lease_expires_at THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_recovery_not_expired';
  END IF;
  expected_outcome=CASE WHEN a.ordinal=5 THEN 'FAILED' ELSE 'UNKNOWN' END;
  expected_reason=CASE WHEN a.ordinal=5 THEN 'RETRY_BUDGET_EXHAUSTED' ELSE 'LEASE_EXPIRED' END;
  IF NEW.http_status IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_recovery_has_no_response'; END IF;
 ELSIF NEW.phase='LATE' THEN
  IF d.status='PENDING' AND d.lease_token=a.lease_id::text AND NEW.created_at<a.lease_expires_at THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_late_response_not_stale';
  END IF;
  expected_outcome='UNKNOWN'; expected_reason='STALE_LEASE';
 ELSE RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_phase_invalid'; END IF;
 IF NEW.outcome IS DISTINCT FROM expected_outcome OR NEW.reason_code IS DISTINCT FROM expected_reason THEN
  RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_outcome_mismatch';
 END IF;
 NEW.id='ne_'||replace(gen_random_uuid()::text,'-',''); RETURN NEW;
END $$;
CREATE TRIGGER notification_event_guard BEFORE INSERT ON control.payment_notification_attempt_events
 FOR EACH ROW EXECUTE FUNCTION control.notification_event_guard();
CREATE FUNCTION control.notification_event_apply() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE a control.payment_notification_attempts%ROWTYPE;
BEGIN
 IF NEW.phase='LATE' THEN RETURN NEW; END IF;
 SELECT * INTO STRICT a FROM control.payment_notification_attempts WHERE id=NEW.attempt_id AND tenant_id=NEW.tenant_id AND lease_id=NEW.lease_id;
 UPDATE control.webhook_deliveries SET status=CASE WHEN NEW.outcome IN ('DELIVERED','FAILED') THEN NEW.outcome ELSE 'PENDING' END,
  last_status=COALESCE(NEW.http_status,0),lease_token=NULL,lease_until=NULL,
  available_at=NEW.created_at+make_interval(secs=>power(2,a.ordinal)::integer)
 WHERE id=a.delivery_id AND tenant_id=a.tenant_id AND status='PENDING' AND lease_token=a.lease_id::text;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='notification_result_conflict'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_event_apply AFTER INSERT ON control.payment_notification_attempt_events
 FOR EACH ROW EXECUTE FUNCTION control.notification_event_apply();

CREATE FUNCTION control.notification_claim(p_delivery text,p_command uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE d control.webhook_deliveries%ROWTYPE; e control.webhook_endpoints%ROWTYPE; a control.payment_notification_attempts%ROWTYPE; t text=nullif(current_setting('app.tenant_id',true),'');
BEGIN
 IF t IS NULL OR p_command IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_context_required'; END IF;
 SELECT * INTO d FROM control.webhook_deliveries WHERE id=p_delivery AND tenant_id=t FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='notification_delivery_unavailable'; END IF;
 SELECT * INTO a FROM control.payment_notification_attempts WHERE tenant_id=t AND delivery_id=d.id AND command_id=p_command;
 IF FOUND THEN RETURN jsonb_build_object('state','REPLAY','dispatch',false,'attempt',to_jsonb(a)); END IF;
 IF d.status<>'PENDING' OR d.attempts>=5 OR d.lease_token IS NOT NULL OR d.available_at>clock_timestamp() THEN
  RETURN jsonb_build_object('state','NOT_CLAIMABLE','dispatch',false);
 END IF;
 SELECT * INTO e FROM control.webhook_endpoints WHERE id=d.endpoint_id AND tenant_id=t;
 IF NOT FOUND OR NOT e.enabled THEN RETURN jsonb_build_object('state','DISABLED','dispatch',false); END IF;
 INSERT INTO control.payment_notification_attempts(tenant_id,delivery_id,event_id,endpoint_id,destination_hash,ordinal,command_id)
 VALUES(t,d.id,d.event_id,d.endpoint_id,encode(sha256(convert_to(e.url,'UTF8')),'hex'),d.attempts+1,p_command) RETURNING * INTO a;
 RETURN jsonb_build_object('state','CLAIMED','dispatch',true,'attempt',to_jsonb(a));
END $$;
CREATE FUNCTION control.notification_complete(p_attempt text,p_lease uuid,p_http integer) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE a control.payment_notification_attempts%ROWTYPE; d control.webhook_deliveries%ROWTYPE; x control.payment_notification_attempt_events%ROWTYPE; ph text; outc text; reason text; t text=nullif(current_setting('app.tenant_id',true),'');
BEGIN
 IF t IS NULL OR p_http IS NULL OR NOT (p_http=0 OR p_http BETWEEN 100 AND 599) THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_context_or_http_invalid'; END IF;
 SELECT * INTO a FROM control.payment_notification_attempts WHERE id=p_attempt AND tenant_id=t AND lease_id=p_lease;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='notification_start_or_lease_missing'; END IF;
 SELECT * INTO d FROM control.webhook_deliveries WHERE id=a.delivery_id AND tenant_id=t FOR UPDATE;
 SELECT * INTO x FROM control.payment_notification_attempt_events WHERE tenant_id=t AND attempt_id=a.id AND phase IN ('RESULT','LATE') ORDER BY created_at,id LIMIT 1;
 IF FOUND THEN
  IF x.http_status IS DISTINCT FROM p_http THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='notification_conflicting_duplicate'; END IF;
  RETURN jsonb_build_object('state','REPLAY','event',to_jsonb(x));
 END IF;
 ph=CASE WHEN d.status='PENDING' AND d.lease_token=a.lease_id::text AND clock_timestamp()<a.lease_expires_at THEN 'RESULT' ELSE 'LATE' END;
 outc=CASE WHEN ph='LATE' THEN 'UNKNOWN' WHEN p_http BETWEEN 200 AND 299 THEN 'DELIVERED' WHEN a.ordinal=5 THEN 'FAILED' ELSE 'RETRY_SCHEDULED' END;
 reason=CASE WHEN ph='LATE' THEN 'STALE_LEASE' WHEN outc='DELIVERED' THEN 'DELIVERED' WHEN a.ordinal=5 THEN 'RETRY_BUDGET_EXHAUSTED' WHEN p_http=0 THEN 'TRANSPORT_UNCONFIRMED' ELSE 'HTTP_NON_SUCCESS' END;
 INSERT INTO control.payment_notification_attempt_events(tenant_id,attempt_id,lease_id,phase,outcome,http_status,reason_code)
 VALUES(t,a.id,a.lease_id,ph,outc,p_http,reason) RETURNING * INTO x;
 RETURN jsonb_build_object('state',ph,'event',to_jsonb(x));
END $$;
CREATE FUNCTION control.notification_recover(p_attempt text,p_lease uuid) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$
DECLARE a control.payment_notification_attempts%ROWTYPE; d control.webhook_deliveries%ROWTYPE; x control.payment_notification_attempt_events%ROWTYPE; t text=nullif(current_setting('app.tenant_id',true),'');
BEGIN
 IF t IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='notification_tenant_required'; END IF;
 SELECT * INTO a FROM control.payment_notification_attempts WHERE id=p_attempt AND tenant_id=t AND lease_id=p_lease;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='notification_start_or_lease_missing'; END IF;
 SELECT * INTO d FROM control.webhook_deliveries WHERE id=a.delivery_id AND tenant_id=t FOR UPDATE;
 SELECT * INTO x FROM control.payment_notification_attempt_events WHERE tenant_id=t AND attempt_id=a.id AND phase IN ('RESULT','RECOVERY');
 IF FOUND THEN RETURN jsonb_build_object('state','REPLAY','event',to_jsonb(x)); END IF;
 IF clock_timestamp()<a.lease_expires_at THEN RETURN jsonb_build_object('state','IN_FLIGHT'); END IF;
 INSERT INTO control.payment_notification_attempt_events(tenant_id,attempt_id,lease_id,phase,outcome,http_status,reason_code)
 VALUES(t,a.id,a.lease_id,'RECOVERY',CASE WHEN a.ordinal=5 THEN 'FAILED' ELSE 'UNKNOWN' END,NULL,
  CASE WHEN a.ordinal=5 THEN 'RETRY_BUDGET_EXHAUSTED' ELSE 'LEASE_EXPIRED' END) RETURNING * INTO x;
 RETURN jsonb_build_object('state','RECOVERY','event',to_jsonb(x));
END $$;
-- Defer before claim: does not fabricate an attempt or consume retry budget.
CREATE FUNCTION control.notification_defer(p_delivery text) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET row_security=on AS $$ BEGIN
 UPDATE control.webhook_deliveries SET available_at=clock_timestamp()+interval '30 seconds'
 WHERE id=p_delivery AND tenant_id=nullif(current_setting('app.tenant_id',true),'') AND status='PENDING' AND lease_token IS NULL;
END $$;

-- Fail closed for old delivery writers. Queue inserts retain their actual existing columns.
REVOKE UPDATE ON control.webhook_deliveries FROM zp_control;
REVOKE INSERT ON control.webhook_deliveries FROM zp_control;
GRANT INSERT(id,tenant_id,endpoint_id,event_id,payload) ON control.webhook_deliveries TO zp_control;
-- No existing rows are updated; only future lifecycle commands may update parent aggregates.
-- Restricted owner is not a table owner, cannot log in, cannot bypass RLS or change schema.
ALTER FUNCTION control.notification_claim(text,uuid) OWNER TO zp_notification_writer;
ALTER FUNCTION control.notification_complete(text,uuid,integer) OWNER TO zp_notification_writer;
ALTER FUNCTION control.notification_recover(text,uuid) OWNER TO zp_notification_writer;
ALTER FUNCTION control.notification_defer(text) OWNER TO zp_notification_writer;
REVOKE CREATE ON SCHEMA control FROM zp_notification_writer;
REVOKE ALL ON FUNCTION control.notification_start_guard(),control.notification_start_apply(),control.notification_event_guard(),control.notification_event_apply(),
 control.notification_claim(text,uuid),control.notification_complete(text,uuid,integer),control.notification_recover(text,uuid),control.notification_defer(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.notification_start_guard(),control.notification_start_apply(),control.notification_event_guard(),control.notification_event_apply() TO zp_notification_writer;
GRANT EXECUTE ON FUNCTION control.notification_claim(text,uuid),control.notification_complete(text,uuid,integer),control.notification_recover(text,uuid),control.notification_defer(text) TO zp_control;
-- No role membership in zp_notification_writer is granted to the runtime.
-- After future approved deployment, retain this exact catalogue entry on application rollback.
