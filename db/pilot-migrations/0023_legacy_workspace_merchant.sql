-- Dedicated local merchant identity for ten_demo. Approver roles and existing
-- applications/evidence remain untouched; no grants to other tenants or live mode.
INSERT INTO control.users(id,zoiko_id_subject,email)
VALUES('usr_console_sandbox_merchant','console:00000000-0000-4000-8000-000000000019','sandbox.merchant@console.invalid');
INSERT INTO control.memberships(user_id,tenant_id,role)
VALUES('usr_console_sandbox_merchant','ten_demo','merchant_admin');
