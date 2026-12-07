-- Distinguish tenant merchant-finance readers from internal finance processors.
ALTER TABLE control.memberships DROP CONSTRAINT memberships_role_check;
ALTER TABLE control.memberships ADD CONSTRAINT memberships_role_check CHECK(role IN ('merchant_admin','merchant_viewer','merchant_developer','payops_analyst','payops_approver','finance','finance_approver','compliance_reviewer','compliance_approver','merchant_finance'));
UPDATE control.memberships SET role='merchant_finance' WHERE user_id='usr_console_merchant_finance' AND tenant_id='ten_northwind' AND role='finance';
