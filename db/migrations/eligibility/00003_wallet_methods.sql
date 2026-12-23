-- +goose Up
-- Expand BC-02 merchant_terminals allowed_methods constraint to explicitly support
-- Apple Pay and Google Pay capability flags alongside existing methods.
-- zp:contract expand allowed_methods check constraint for apple_pay and google_pay
-- +goose StatementBegin

ALTER TABLE eligibility.merchant_terminals
    DROP CONSTRAINT IF EXISTS merchant_terminals_allowed_methods_check;

ALTER TABLE eligibility.merchant_terminals
    ADD CONSTRAINT merchant_terminals_allowed_methods_check
    CHECK (cardinality(allowed_methods) >= 1
        AND allowed_methods <@ ARRAY['card','upi','bank_transfer','wallet','apple_pay','google_pay','subscription']::text[]);

-- +goose StatementEnd
