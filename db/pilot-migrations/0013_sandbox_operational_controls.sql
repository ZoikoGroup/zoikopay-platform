CREATE TABLE control.request_budgets(tenant_id text NOT NULL,principal_hash text NOT NULL,window_start bigint NOT NULL,used_count integer NOT NULL CHECK(used_count>0),PRIMARY KEY(tenant_id,principal_hash,window_start));
CREATE TABLE control.charge_execution_controls(tenant_id text PRIMARY KEY,new_charges_enabled boolean NOT NULL DEFAULT false,reason text NOT NULL,changed_by text NOT NULL,changed_at timestamptz NOT NULL DEFAULT now());
DO $$ DECLARE t text;BEGIN FOREACH t IN ARRAY ARRAY['request_budgets','charge_execution_controls'] LOOP
 EXECUTE format('ALTER TABLE control.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('ALTER TABLE control.%I FORCE ROW LEVEL SECURITY',t);
 EXECUTE format('CREATE POLICY tenant_isolation ON control.%I USING(tenant_id=nullif(current_setting(''app.tenant_id'',true),'''')) WITH CHECK(tenant_id=nullif(current_setting(''app.tenant_id'',true),''''))',t);
 EXECUTE format('GRANT SELECT,INSERT ON control.%I TO zp_control',t);
END LOOP;END $$;
GRANT UPDATE(used_count),DELETE ON control.request_budgets TO zp_control;
GRANT UPDATE(new_charges_enabled,reason,changed_by,changed_at) ON control.charge_execution_controls TO zp_control;
-- Previously authorized fictional fixtures only; all other tenants start disabled.
INSERT INTO control.charge_execution_controls(tenant_id,new_charges_enabled,reason,changed_by) VALUES('ten_demo',true,'Existing local sandbox pilot','migration:sandbox-fixture'),('ten_negative',true,'Existing isolated local test merchant','migration:sandbox-fixture');
INSERT INTO control.users VALUES('usr_ops_approver','00000000-0000-4000-8000-000000000106','ops@demo.invalid');
INSERT INTO control.memberships VALUES('usr_ops_approver','ten_demo','payops_approver');
