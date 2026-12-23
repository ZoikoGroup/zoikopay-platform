-- +goose Up
-- BC-09 merchant webhooks: a bounded number of attempts in flight per endpoint
-- (04-07 §8 "bounded per-endpoint concurrency", WH-INV-18 backpressure; OPEN_QUESTIONS
-- Q45 45.G2 and 45.17). Before it leases a delivery, the dispatcher takes a
-- per-endpoint advisory lock for the rest of its lease transaction and counts the
-- endpoint's live leases (LEASED or IN_FLIGHT, lease not run out); at the cap the
-- delivery waits a moment, without a lease or an attempt. This index keeps that
-- count to the few rows it is about.
CREATE INDEX webhook_deliveries_in_flight ON notify.webhook_deliveries (endpoint_id)
    WHERE status IN ('LEASED','IN_FLIGHT');
