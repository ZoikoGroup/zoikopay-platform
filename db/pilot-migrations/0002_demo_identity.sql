-- Fictional sandbox fixtures, not authorizations, real merchants, or executed payments.
INSERT INTO control.tenants VALUES('ten_demo','Zoiko Demo Tenant','ACTIVE'),('ten_negative','Negative-test tenant','ACTIVE');
INSERT INTO control.legal_cells VALUES('cell_demo','Zoiko Demo Entity','Demo Market','Zoiko Billing','card','SIM','USD','SANDBOX_ONLY');
INSERT INTO control.merchants VALUES('mer_demo','ten_demo','cell_demo','ACTIVE'),('mer_negative','ten_negative','cell_demo','ACTIVE');
INSERT INTO control.users VALUES('usr_admin','00000000-0000-4000-8000-000000000101','admin@demo.invalid'),('usr_viewer','00000000-0000-4000-8000-000000000102','viewer@demo.invalid'),('usr_finance','00000000-0000-4000-8000-000000000103','finance@demo.invalid'),('usr_negative','00000000-0000-4000-8000-000000000104','other@demo.invalid');
INSERT INTO control.memberships VALUES('usr_admin','ten_demo','merchant_admin'),('usr_viewer','ten_demo','merchant_viewer'),('usr_finance','ten_demo','finance'),('usr_negative','ten_negative','merchant_admin');
INSERT INTO execution.payment_intents VALUES('pi_demo_stage1','ten_demo','mer_demo','cell_demo',4900,'USD','REQUIRES_PAYMENT_METHOD','INV-DEMO-49','00000000000000000000000000000001'),('pi_negative_stage1','ten_negative','mer_negative','cell_demo',4900,'USD','REQUIRES_PAYMENT_METHOD','NEGATIVE-TEST','00000000000000000000000000000002');
