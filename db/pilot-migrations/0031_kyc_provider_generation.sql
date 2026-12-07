-- Additive fencing only; historical records and legacy holds are preserved.
ALTER TABLE control.kyc_provider_sessions ADD COLUMN generation integer NOT NULL DEFAULT 0 CHECK(generation>=0);
