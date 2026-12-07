CREATE FUNCTION execution.economic_operation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
 IF NEW.outcome IN ('SUCCEEDED','FAILED') AND NEW.outcome IS DISTINCT FROM OLD.outcome AND NOT EXISTS(
  SELECT 1 FROM execution.provider_evidence e WHERE e.operation_id=NEW.id AND e.tenant_id=NEW.tenant_id AND e.signature_valid AND e.payload_raw->>'outcome'=NEW.outcome AND e.payload_raw->>'amount_minor'=NEW.amount_minor::text AND e.payload_raw->>'currency'=NEW.currency
 ) THEN RAISE EXCEPTION 'final outcome requires matching provider evidence';END IF;RETURN NEW;END $$;
CREATE TRIGGER economic_operation_guard BEFORE UPDATE ON execution.operations FOR EACH ROW EXECUTE FUNCTION execution.economic_operation_guard();
CREATE FUNCTION execution.economic_intent_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ DECLARE refunded numeric;BEGIN
 IF NEW.amount_captured_minor>OLD.amount_captured_minor AND NOT EXISTS(SELECT 1 FROM execution.operations o WHERE o.intent_id=NEW.id AND o.tenant_id=NEW.tenant_id AND o.kind='CHARGE' AND o.outcome='SUCCEEDED' AND o.amount_minor=NEW.amount_captured_minor) THEN RAISE EXCEPTION 'capture total requires a proven charge';END IF;
 SELECT COALESCE(sum(amount_minor),0) INTO refunded FROM execution.operations WHERE intent_id=NEW.id AND tenant_id=NEW.tenant_id AND kind='REFUND' AND outcome='SUCCEEDED';
 IF NEW.amount_refunded_minor>refunded THEN RAISE EXCEPTION 'refund total exceeds proven refunds';END IF;RETURN NEW;END $$;
CREATE TRIGGER economic_intent_guard BEFORE UPDATE ON execution.payment_intents FOR EACH ROW EXECUTE FUNCTION execution.economic_intent_guard();
