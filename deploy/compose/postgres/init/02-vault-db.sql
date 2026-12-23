-- ZoikoPay isolated PCI-aligned Vault database bootstrap (Phase 2).
-- Ensures runtime non-vault roles (zp_gateway, zp_execution, zp_finance,
-- zp_governance, zp_relay, zp_audit) cannot even CONNECT to zoikopay_vault.
\set ON_ERROR_STOP on

CREATE DATABASE zoikopay_vault OWNER zp_migrator;
REVOKE ALL ON DATABASE zoikopay_vault FROM PUBLIC;
REVOKE ALL ON DATABASE zoikopay_vault FROM zp_gateway, zp_execution, zp_finance, zp_governance, zp_relay, zp_audit;
GRANT CONNECT, CREATE ON DATABASE zoikopay_vault TO zp_migrator;
GRANT CONNECT ON DATABASE zoikopay_vault TO zp_vault;

\connect zoikopay_vault
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA zp_migrations AUTHORIZATION zp_migrator;
ALTER DATABASE zoikopay_vault SET timezone TO 'UTC';
