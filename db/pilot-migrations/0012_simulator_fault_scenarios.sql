ALTER TABLE simulator.effects DROP CONSTRAINT effects_outcome_check;
ALTER TABLE simulator.effects ADD CONSTRAINT effects_outcome_check CHECK(outcome IN ('SUCCEEDED','FAILED','UNKNOWN','REQUIRES_CUSTOMER_ACTION'));
ALTER TABLE simulator.effects ADD COLUMN inquiries integer NOT NULL DEFAULT 0 CHECK(inquiries>=0);
GRANT UPDATE(inquiries) ON simulator.effects TO zp_simulator;
ALTER TABLE simulator.webhook_jobs ADD COLUMN copies integer NOT NULL DEFAULT 1 CHECK(copies BETWEEN 1 AND 2),ADD COLUMN valid_signature boolean NOT NULL DEFAULT true;
