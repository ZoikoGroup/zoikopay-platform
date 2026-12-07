-- Existing local compliance persona is the independent EDD checker.
-- Risk analyst remains the separate compliance reviewer. No live grants are added.
UPDATE control.memberships SET role='compliance_approver'
WHERE user_id='usr_console_compliance' AND role='compliance_reviewer'
AND tenant_id IN ('ten_demo','ten_northwind','ten_alder');
