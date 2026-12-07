-- Forward-only hardening; applies after the initial local pilot migrations.
CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON governance.audit_log FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER inbox_no_truncate BEFORE TRUNCATE ON governance.inbox FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER migration_no_change BEFORE UPDATE OR DELETE ON public.pilot_migrations FOR EACH ROW EXECUTE FUNCTION governance.no_change();
CREATE TRIGGER migration_no_truncate BEFORE TRUNCATE ON public.pilot_migrations FOR EACH STATEMENT EXECUTE FUNCTION governance.no_change();
REVOKE ALL ON public.pilot_migrations FROM PUBLIC;
