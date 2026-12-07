-- Preserve all memberships; the API must reject ambiguous identity-to-tenant binding.
CREATE OR REPLACE FUNCTION control.resolve_membership(requested_subject text,chosen_tenant text) RETURNS TABLE(subject text,tenant_id text,role text)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $$
 SELECT u.zoiko_id_subject,m.tenant_id,m.role FROM control.users u JOIN control.memberships m ON m.user_id=u.id JOIN control.tenants t ON t.id=m.tenant_id
 WHERE u.zoiko_id_subject=$1 AND ($2 IS NULL OR m.tenant_id=$2) AND t.status='ACTIVE'
 ORDER BY m.tenant_id
$$;
REVOKE ALL ON FUNCTION control.resolve_membership(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION control.resolve_membership(text,text) TO zp_control;
