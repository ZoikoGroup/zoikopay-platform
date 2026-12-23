-- +goose Up
-- BC-04 follow-up routing (OPEN_QUESTIONS Q43): a CAPTURE, VOID or REFUND must go to the connector that
-- authorized the payment, against that connector's reference. Attempts now record their payment intent so
-- the dispatcher can find the authorizing attempt. An attempt row is written before the provider call
-- (status DISPATCHING), so the connector chosen on a transport-failure fallback may be updated.
-- +goose StatementBegin

ALTER TABLE connector.provider_attempts
    ADD COLUMN payment_intent_id text NULL;

CREATE INDEX provider_attempts_intent ON connector.provider_attempts (payment_intent_id, operation_kind);

GRANT UPDATE (connector_id) ON connector.provider_attempts TO zp_execution;
-- +goose StatementEnd
