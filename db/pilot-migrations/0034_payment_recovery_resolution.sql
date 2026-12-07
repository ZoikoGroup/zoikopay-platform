-- Priority 1 only: append-only sandbox recovery decisions; never rewrite a hold or journal.
CREATE TABLE execution.recovery_resolutions(
 id text PRIMARY KEY,tenant_id text NOT NULL,operation_id text NOT NULL,
 action text NOT NULL CHECK(action IN ('PROPOSED','APPROVED')),proposal_id text REFERENCES execution.recovery_resolutions(id),
 proof_id text NOT NULL REFERENCES execution.provider_evidence(id),basis_hash text NOT NULL CHECK(basis_hash ~ '^[a-f0-9]{64}$'),
 actor text NOT NULL,reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 1 AND 1000),
 environment text NOT NULL DEFAULT 'sandbox' CHECK(environment='sandbox'),provider text NOT NULL DEFAULT 'SIM' CHECK(provider='SIM'),
 trace_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(tenant_id,operation_id) REFERENCES execution.operations(tenant_id,id),
 CHECK((action='PROPOSED' AND proposal_id IS NULL) OR (action='APPROVED' AND proposal_id IS NOT NULL))
);
CREATE UNIQUE INDEX recovery_approval_once ON execution.recovery_resolutions(tenant_id,operation_id) WHERE action='APPROVED';
ALTER TABLE execution.recovery_resolutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE execution.recovery_resolutions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON execution.recovery_resolutions USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON execution.recovery_resolutions TO zp_execution_ts;
CREATE TRIGGER recovery_resolution_immutable BEFORE UPDATE OR DELETE ON execution.recovery_resolutions FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER recovery_resolution_no_truncate BEFORE TRUNCATE ON execution.recovery_resolutions FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();

-- Narrow tenant-bound read contracts. SECURITY DEFINER avoids widening table grants across modules.
CREATE FUNCTION execution.recovery_evidence_valid(t text,op text,proof text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT t=nullif(current_setting('app.tenant_id',true),'') AND EXISTS(
 SELECT 1 FROM execution.operations o JOIN execution.payment_intents p ON p.id=o.intent_id AND p.tenant_id=t
 JOIN execution.provider_attempts a ON a.operation_id=o.id AND a.tenant_id=t
 JOIN execution.provider_evidence e ON e.id=proof AND e.tenant_id=t AND e.operation_id=o.id
 WHERE o.tenant_id=t AND o.id=op AND o.recovery_escalated AND o.outcome='SUCCEEDED' AND NOT o.conflicted
 AND p.status='SUCCEEDED' AND NOT p.under_review AND o.currency='USD' AND p.currency=o.currency
 AND p.amount_captured_minor=p.amount_minor AND (o.kind='CHARGE' AND o.amount_minor=p.amount_captured_minor OR o.kind='REFUND' AND o.amount_minor<=p.amount_refunded_minor)
 AND a.provider_attempt_ref='sim_'||o.id AND e.signature_valid AND e.source IN ('INQUIRY','WEBHOOK')
 AND e.payload_raw->>'attempt_ref'=a.provider_attempt_ref AND e.payload_raw->>'outcome'='SUCCEEDED'
 AND e.payload_raw->>'amount_minor'=o.amount_minor::text AND e.payload_raw->>'currency'=o.currency)
$$;
REVOKE ALL ON FUNCTION execution.recovery_evidence_valid(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION execution.recovery_evidence_valid(text,text,text) TO zp_execution_ts;

CREATE FUNCTION execution.validate_recovery_resolution() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE maker text; proposal record;
BEGIN
 SELECT o.requested_by INTO maker FROM execution.operations o JOIN execution.payment_intents p ON p.id=o.intent_id AND p.tenant_id=o.tenant_id WHERE o.id=NEW.operation_id AND o.tenant_id=NEW.tenant_id FOR UPDATE OF p,o;
 IF maker IS NULL OR NEW.actor=maker OR NOT coalesce(execution.recovery_evidence_valid(NEW.tenant_id,NEW.operation_id,NEW.proof_id),false) THEN RAISE EXCEPTION 'verified successful independent recovery evidence required'; END IF;
 IF NEW.action='APPROVED' THEN
  SELECT * INTO proposal FROM execution.recovery_resolutions WHERE id=NEW.proposal_id AND tenant_id=NEW.tenant_id AND operation_id=NEW.operation_id AND action='PROPOSED';
  IF NOT FOUND OR proposal.actor=NEW.actor OR proposal.proof_id<>NEW.proof_id OR proposal.basis_hash<>NEW.basis_hash THEN RAISE EXCEPTION 'independent current recovery proposal required'; END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION execution.validate_recovery_resolution() FROM PUBLIC;
CREATE TRIGGER recovery_resolution_guard BEFORE INSERT ON execution.recovery_resolutions FOR EACH ROW EXECUTE FUNCTION execution.validate_recovery_resolution();

CREATE FUNCTION execution.recovery_resolved(t text,op text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT t=nullif(current_setting('app.tenant_id',true),'') AND EXISTS(
 SELECT 1 FROM execution.recovery_resolutions a JOIN execution.recovery_resolutions p ON p.id=a.proposal_id AND p.tenant_id=t
 JOIN execution.operations o ON o.id=a.operation_id AND o.tenant_id=t
 WHERE a.tenant_id=t AND a.operation_id=op AND a.action='APPROVED' AND p.action='PROPOSED' AND p.operation_id=op
 AND a.actor<>p.actor AND a.actor<>o.requested_by AND p.actor<>o.requested_by AND a.proof_id=p.proof_id AND a.basis_hash=p.basis_hash
 AND execution.recovery_evidence_valid(t,op,a.proof_id))
$$;
REVOKE ALL ON FUNCTION execution.recovery_resolved(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION execution.recovery_resolved(text,text) TO zp_execution_ts;

CREATE FUNCTION execution.active_financial_hold(t text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT t IS DISTINCT FROM nullif(current_setting('app.tenant_id',true),'') OR EXISTS(SELECT 1 FROM execution.payment_intents WHERE tenant_id=t AND under_review)
 OR EXISTS(SELECT 1 FROM execution.operations o WHERE o.tenant_id=t AND (o.conflicted OR o.recovery_escalated AND NOT coalesce(execution.recovery_resolved(t,o.id),false)))
$$;
REVOKE ALL ON FUNCTION execution.active_financial_hold(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION execution.active_financial_hold(text) TO zp_execution_ts;

CREATE FUNCTION finance.has_execution_hold(t text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT execution.active_financial_hold(t) OR EXISTS(SELECT 1 FROM finance.execution_holds h WHERE h.tenant_id=t AND
 (h.reason<>'sandbox.operation.unresolved.v1' OR NOT coalesce(execution.recovery_resolved(t,h.resource),false)))
$$;
REVOKE ALL ON FUNCTION finance.has_execution_hold(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.has_execution_hold(text) TO zp_finance_ts;
CREATE OR REPLACE FUNCTION finance.execution_export_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF TG_OP='UPDATE' AND NEW.status='ACKNOWLEDGED' AND OLD.status IN ('APPROVED','ACKNOWLEDGED') THEN RETURN NEW;END IF;
 IF finance.has_execution_hold(NEW.tenant_id) THEN RAISE EXCEPTION 'unresolved execution evidence prevents export';END IF;RETURN NEW;END $$;
