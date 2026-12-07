-- DRAFT ONLY: revised exact proposal, NOT APPROVED and NOT APPLIED anywhere.
-- Keep outside db/pilot-migrations. Future attempts only; no backfill.
CREATE TABLE control.payment_notification_attempts (
 id text PRIMARY KEY,
 tenant_id text NOT NULL,
 delivery_id text NOT NULL REFERENCES control.webhook_deliveries(id),
 event_id text NOT NULL CHECK(length(event_id) BETWEEN 1 AND 100),
 endpoint_id text NOT NULL REFERENCES control.webhook_endpoints(id),
 -- Opaque endpoint reference plus SHA-256 of the immutable configured URL.
 -- Do not copy URLs, query strings, secrets, response bodies or headers.
 destination_hash text NOT NULL CHECK(destination_hash ~ '^[a-f0-9]{64}$'),
 attempt integer NOT NULL CHECK(attempt > 0),
 phase text NOT NULL CHECK(phase IN ('START','RESULT','RECOVERY','STALE')),
 outcome text NOT NULL CHECK(outcome IN ('IN_FLIGHT','DELIVERED','RETRY_SCHEDULED','FAILED','UNKNOWN','SUPPRESSED')),
 http_status integer CHECK(http_status BETWEEN 0 AND 599),
 reason_code text NOT NULL CHECK(reason_code IN (
  'ATTEMPT_STARTED','DELIVERED','HTTP_NON_SUCCESS','TRANSPORT_UNCONFIRMED',
  'LEASE_EXPIRED','RETRY_BUDGET_EXHAUSTED','SUCCESS_HELD','STALE_LEASE'
 )),
 lease_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,delivery_id,attempt,phase),
 CHECK(phase<>'START' OR (http_status IS NULL AND reason_code='ATTEMPT_STARTED')),
 CHECK(outcome<>'DELIVERED' OR (http_status IS NOT NULL AND http_status BETWEEN 200 AND 299)),
 CHECK((phase='START' AND outcome='IN_FLIGHT') OR (phase<>'START' AND outcome<>'IN_FLIGHT'))
);
CREATE INDEX notification_attempt_delivery_fk ON control.payment_notification_attempts(delivery_id);
CREATE INDEX notification_attempt_endpoint ON control.payment_notification_attempts(endpoint_id,created_at,id);
CREATE INDEX notification_attempt_event ON control.payment_notification_attempts(tenant_id,event_id,created_at,id);
ALTER TABLE control.payment_notification_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE control.payment_notification_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON control.payment_notification_attempts
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),''))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON control.payment_notification_attempts TO zp_control;
CREATE FUNCTION control.notification_attempt_tenant_guard() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM control.webhook_deliveries d JOIN control.webhook_endpoints e
   ON e.id=d.endpoint_id AND e.tenant_id=d.tenant_id
   WHERE d.id=NEW.delivery_id AND d.tenant_id=NEW.tenant_id
   AND d.event_id=NEW.event_id AND d.endpoint_id=NEW.endpoint_id
   AND NEW.destination_hash=encode(sha256(convert_to(e.url,'UTF8')),'hex')) THEN
  RAISE EXCEPTION 'notification attempt parent, destination or tenant mismatch';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER notification_attempt_tenant BEFORE INSERT ON control.payment_notification_attempts
 FOR EACH ROW EXECUTE FUNCTION control.notification_attempt_tenant_guard();
CREATE TRIGGER notification_attempt_immutable BEFORE UPDATE OR DELETE ON control.payment_notification_attempts
 FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER notification_attempt_no_truncate BEFORE TRUNCATE ON control.payment_notification_attempts
 FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();
