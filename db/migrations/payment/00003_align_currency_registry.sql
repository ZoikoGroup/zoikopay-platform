-- +goose Up
-- Align payment currency CHECK constraints with money.SpecVersion iso-2026-12-r1
-- (EUR, GBP, INR, USD; ADR 0009 §2.2).
-- +goose StatementBegin
-- zp:contract expand payment currency CHECK constraints to include INR alongside EUR, GBP, USD
ALTER TABLE payment.payment_intents DROP CONSTRAINT IF EXISTS payment_intents_currency_check;
ALTER TABLE payment.payment_intents ADD CONSTRAINT payment_intents_currency_check CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD'));
-- zp:contract expand operation currency CHECK constraints to include INR alongside EUR, GBP, USD
ALTER TABLE payment.payment_operations DROP CONSTRAINT IF EXISTS payment_operations_currency_check;
ALTER TABLE payment.payment_operations ADD CONSTRAINT payment_operations_currency_check CHECK (currency IN ('EUR', 'GBP', 'INR', 'USD'));
-- +goose StatementEnd
