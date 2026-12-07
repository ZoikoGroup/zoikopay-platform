-- Explicit fictional console identities. No anonymous, production or Super Admin grants.
-- Prefix subjects so a pilot-realm token cannot impersonate a console-realm subject.
INSERT INTO control.tenants(id,name,status) VALUES('ten_northwind','Northwind sandbox workspace','ACTIVE'),('ten_alder','Alder sandbox workspace','ACTIVE');
INSERT INTO control.users(id,zoiko_id_subject,email) VALUES
 ('usr_console_ops','console:00000000-0000-4000-8000-000000000002','ops.agent@console.invalid'),
 ('usr_console_finance','console:00000000-0000-4000-8000-000000000003','finance.a@console.invalid'),
 ('usr_console_finance_checker','console:00000000-0000-4000-8000-000000000004','finance.b@console.invalid'),
 ('usr_console_risk','console:00000000-0000-4000-8000-000000000005','risk@console.invalid'),
 ('usr_console_owner','console:00000000-0000-4000-8000-000000000010','owner@console.invalid'),
 ('usr_console_merchant_ops','console:00000000-0000-4000-8000-000000000011','merchant.ops@console.invalid'),
 ('usr_console_viewer','console:00000000-0000-4000-8000-000000000012','viewer@console.invalid'),
 ('usr_console_compliance','console:00000000-0000-4000-8000-000000000013','compliance@console.invalid'),
 ('usr_console_merchant_finance','console:00000000-0000-4000-8000-000000000014','merchant.finance@console.invalid'),
 ('usr_console_developer','console:00000000-0000-4000-8000-000000000015','developer@console.invalid'),
 ('usr_console_recon','console:00000000-0000-4000-8000-000000000016','recon@console.invalid'),
 ('usr_console_partner','console:00000000-0000-4000-8000-000000000017','partner@console.invalid');
INSERT INTO control.memberships(user_id,tenant_id,role) VALUES
 ('usr_console_owner','ten_northwind','merchant_admin'),('usr_console_merchant_ops','ten_northwind','merchant_admin'),
 ('usr_console_viewer','ten_alder','merchant_viewer'),('usr_console_merchant_finance','ten_northwind','finance'),('usr_console_developer','ten_northwind','merchant_developer');
INSERT INTO control.memberships(user_id,tenant_id,role)
 SELECT subject,tenant,role FROM (VALUES
 ('usr_console_ops','payops_approver'),('usr_console_finance','finance'),('usr_console_finance_checker','finance_approver'),
 ('usr_console_risk','compliance_reviewer'),('usr_console_compliance','compliance_reviewer'),('usr_console_recon','finance'),('usr_console_partner','payops_analyst')) AS grants(subject,role)
 CROSS JOIN (VALUES('ten_demo'),('ten_northwind'),('ten_alder')) AS tenants(tenant);
INSERT INTO control.charge_execution_controls(tenant_id,new_charges_enabled,reason,changed_by) VALUES
 ('ten_northwind',true,'Fictional isolated console workspace; SIM only','migration:console-sandbox'),
 ('ten_alder',true,'Fictional isolated console workspace; SIM only','migration:console-sandbox');
