-- Extend the existing Governance case registry rather than creating a second case system.
ALTER TABLE governance.cases ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK(version>0),
 ADD COLUMN context jsonb NOT NULL DEFAULT '{}',ADD COLUMN proposed_by text,ADD COLUMN proposed_resolution text;
CREATE UNIQUE INDEX governance_case_tenant_identity ON governance.cases(tenant_id,id);
GRANT UPDATE(version,context,proposed_by,proposed_resolution) ON governance.cases TO zp_governance_ts;
CREATE TABLE governance.case_history(
 id text PRIMARY KEY,tenant_id text NOT NULL,case_id text NOT NULL,actor text NOT NULL,action text NOT NULL,
 at timestamptz NOT NULL DEFAULT now(),case_version integer NOT NULL,correlation_id text NOT NULL,
 request_key text NOT NULL,request_hash text NOT NULL,detail jsonb NOT NULL,response jsonb NOT NULL,
 FOREIGN KEY(tenant_id,case_id) REFERENCES governance.cases(tenant_id,id),UNIQUE(tenant_id,case_id,request_key)
);
ALTER TABLE governance.case_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE governance.case_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON governance.case_history USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),''));
GRANT SELECT,INSERT ON governance.case_history TO zp_governance_ts;
CREATE TRIGGER case_history_immutable BEFORE UPDATE OR DELETE ON governance.case_history FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER case_history_no_truncate BEFORE TRUNCATE ON governance.case_history FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();
-- Narrow cross-context eligibility read. No Control access to confidential case notes.
GRANT USAGE ON SCHEMA governance TO zp_control;
CREATE FUNCTION governance.kyc_case_hold(chosen_tenant text,application text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN nullif(current_setting('app.tenant_id',true),'') IS DISTINCT FROM chosen_tenant THEN true
 ELSE EXISTS(SELECT 1 FROM governance.cases c WHERE c.tenant_id=chosen_tenant AND c.resource=application AND c.reason='KYC_DUPLICATE_IDENTITY') END
$$;
REVOKE ALL ON FUNCTION governance.kyc_case_hold(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION governance.kyc_case_hold(text,text) TO zp_control;
-- A recorded case disposition is not an approved policy exception. No release path is enabled.
