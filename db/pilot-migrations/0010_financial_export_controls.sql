-- Additive controls only: no journal, import, acknowledgement or audit history is rewritten.
ALTER TABLE finance.recon_exceptions ADD COLUMN exception_key text, ADD COLUMN blocking boolean NOT NULL DEFAULT true;
CREATE UNIQUE INDEX one_open_recon_exception ON finance.recon_exceptions(tenant_id,exception_key) WHERE status<>'RESOLVED' AND exception_key IS NOT NULL;
CREATE TABLE finance.exception_history(id text PRIMARY KEY,tenant_id text NOT NULL,exception_id text NOT NULL,action text NOT NULL,actor text NOT NULL,reason text NOT NULL,trace_id text NOT NULL,at timestamptz NOT NULL DEFAULT now());
CREATE TABLE finance.journal_links(tenant_id text NOT NULL,journal_id text NOT NULL,operation_id text NOT NULL,payment_intent_id text NOT NULL,event_id text NOT NULL,trace_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(tenant_id,journal_id),FOREIGN KEY(tenant_id,journal_id) REFERENCES finance.journals(tenant_id,id));
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['exception_history','journal_links'] LOOP
 EXECUTE format('ALTER TABLE finance.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE finance.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON finance.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT ON finance.%I TO zp_finance_ts',t);
 EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON finance.%I FOR EACH ROW EXECUTE FUNCTION governance.no_change()',t);
 EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON finance.%I FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change()',t);
END LOOP;END $$;
ALTER TABLE finance.corex_batches ADD COLUMN business_date date;
CREATE FUNCTION finance.journal_export_ready(journal text,tenant text) RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE j record; cursor_id text:=journal; visited text[]:=ARRAY[]::text[]; op text;
BEGIN
 LOOP
  IF cursor_id=ANY(visited) THEN RETURN false;END IF;visited=array_append(visited,cursor_id);
  SELECT * INTO j FROM finance.journals WHERE id=cursor_id AND tenant_id=tenant;IF NOT FOUND THEN RETURN false;END IF;
  IF j.corrects_journal_id IS NOT NULL THEN cursor_id=j.corrects_journal_id;CONTINUE;END IF;
  IF j.source_type='PROVIDER_EVIDENCE' AND (j.effect_key LIKE 'capture:%' OR j.effect_key LIKE 'refund:%') THEN
   op=split_part(j.effect_key,':',2);
   RETURN EXISTS(SELECT 1 FROM finance.settlement_lines s JOIN finance.matches p ON p.right_ref=s.id AND p.tenant_id=tenant AND p.level='PSP' JOIN finance.matches b ON b.left_ref=s.payout_batch_id AND b.tenant_id=tenant AND b.level='BANK' WHERE s.tenant_id=tenant AND s.operation_id=op);
  ELSIF j.source_type='SETTLEMENT_LINE' THEN
   RETURN EXISTS(SELECT 1 FROM finance.settlement_lines s JOIN finance.matches p ON p.right_ref=s.id AND p.tenant_id=tenant AND p.level='PSP' JOIN finance.matches b ON b.left_ref=s.payout_batch_id AND b.tenant_id=tenant AND b.level='BANK' WHERE s.tenant_id=tenant AND s.id=j.source_id);
  ELSIF j.source_type='PSP_PAYOUT' THEN
   RETURN EXISTS(SELECT 1 FROM finance.matches WHERE tenant_id=tenant AND level='BANK' AND left_ref=j.source_id);
  ELSIF j.source_type='BANK_LINE' THEN
   RETURN EXISTS(SELECT 1 FROM finance.matches WHERE tenant_id=tenant AND level='BANK' AND right_ref=j.source_id);
  END IF;RETURN false;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION finance.journal_export_ready(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance.journal_export_ready(text,text) TO zp_finance_ts;
CREATE FUNCTION finance.export_eligibility_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$ DECLARE row_data jsonb; journal_date date;BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW.business_date IS DISTINCT FROM OLD.business_date THEN RAISE EXCEPTION 'export business date is immutable';END IF;
  IF NEW.status<>'APPROVED' OR OLD.status='APPROVED' THEN RETURN NEW;END IF;
 END IF;
 IF NEW.business_date IS NULL OR NEW.payload->>'business_date' IS DISTINCT FROM NEW.business_date::text THEN RAISE EXCEPTION 'explicit export business date required';END IF;
 IF EXISTS(SELECT 1 FROM finance.recon_exceptions WHERE tenant_id=NEW.tenant_id AND status<>'RESOLVED' AND blocking) THEN RAISE EXCEPTION 'blocking reconciliation exception prevents export';END IF;
 IF jsonb_typeof(NEW.payload->'journals') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.payload->'journals')=0 THEN RAISE EXCEPTION 'nonempty export required';END IF;
 FOR row_data IN SELECT value FROM jsonb_array_elements(NEW.payload->'journals') LOOP
  SELECT (posted_at AT TIME ZONE 'UTC')::date INTO journal_date FROM finance.journals WHERE tenant_id=NEW.tenant_id AND id=row_data->>'id';
  IF journal_date IS DISTINCT FROM NEW.business_date OR NOT finance.journal_export_ready(row_data->>'id',NEW.tenant_id) THEN RAISE EXCEPTION 'export journal lacks required date or reconciliation evidence';END IF;
 END LOOP;RETURN NEW;END $$;
CREATE TRIGGER export_eligibility_guard BEFORE INSERT OR UPDATE ON finance.corex_batches FOR EACH ROW EXECUTE FUNCTION finance.export_eligibility_guard();
GRANT INSERT(business_date) ON finance.corex_batches TO zp_finance_ts;
