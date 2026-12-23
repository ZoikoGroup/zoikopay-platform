-- BC-09 merchant webhook queries (sqlc). Run as zp_governance. Every query
-- except the delivery_schedule ones runs inside the tenant's transaction
-- (db.InTenantTx): row-level security limits rows to that tenant.

-- name: InsertEndpoint :exec
INSERT INTO notify.webhook_endpoints (
    endpoint_id, public_id, environment, tenant_id, merchant_id, cell_id, legal_entity_id,
    url_ciphertext, url_kek_id, url_host, url_sha256, local_test, status, verified_at_utc,
    api_version, row_version, created_at_utc, updated_at_utc, description)
VALUES (
    @endpoint_id, @public_id, @environment, @tenant_id, @merchant_id, @cell_id, @legal_entity_id,
    @url_ciphertext, @url_kek_id, @url_host, @url_sha256, @local_test, 'PENDING_VERIFICATION', NULL,
    @api_version, 1, @now, @now, sqlc.narg(description));

-- name: GetEndpoint :one
SELECT * FROM notify.webhook_endpoints WHERE endpoint_id = @endpoint_id;

-- name: GetEndpointByPublicID :one
SELECT * FROM notify.webhook_endpoints
WHERE public_id = @public_id AND merchant_id = @merchant_id AND environment = @environment;

-- name: ListEndpoints :many
SELECT * FROM notify.webhook_endpoints
WHERE tenant_id = @tenant_id AND merchant_id = @merchant_id AND environment = @environment
ORDER BY public_id
LIMIT @max_rows;

-- name: FindEndpointByURL :one
-- A live endpoint of the merchant with the same URL (by digest), if any.
SELECT * FROM notify.webhook_endpoints
WHERE tenant_id = @tenant_id AND merchant_id = @merchant_id AND environment = @environment
  AND url_sha256 = @url_sha256 AND status <> 'REVOKED'
LIMIT 1;

-- name: SetEndpointStatus :execrows
-- Optimistic: changes the row only at the expected row_version.
UPDATE notify.webhook_endpoints
SET status = @status, verified_at_utc = sqlc.narg(verified_at_utc), revoked_at_utc = sqlc.narg(revoked_at_utc),
    row_version = row_version + 1, updated_at_utc = @now
WHERE endpoint_id = @endpoint_id AND row_version = @expected_version;

-- name: InsertSigningKey :exec
INSERT INTO notify.webhook_signing_keys (
    key_id, public_id, endpoint_id, tenant_id, secret_ciphertext, kek_id, state, created_at_utc, activated_at_utc)
VALUES (
    @key_id, @public_id, @endpoint_id, @tenant_id, @secret_ciphertext, @kek_id, @state, @now, sqlc.narg(activated_at_utc));

-- name: ListSigningKeys :many
SELECT * FROM notify.webhook_signing_keys WHERE endpoint_id = @endpoint_id ORDER BY created_at_utc, key_id;

-- name: GetActiveSigningKey :one
SELECT * FROM notify.webhook_signing_keys WHERE endpoint_id = @endpoint_id AND state = 'ACTIVE';

-- name: SetSigningKeyState :execrows
-- Moves a key from from_state to to_state; the guard trigger checks the move.
UPDATE notify.webhook_signing_keys
SET state = @to_state::text,
    activated_at_utc = CASE WHEN @to_state::text = 'ACTIVE' THEN @now::timestamptz ELSE activated_at_utc END,
    retired_at_utc   = CASE WHEN @to_state::text = 'RETIRED' THEN @now::timestamptz ELSE retired_at_utc END,
    revoked_at_utc   = CASE WHEN @to_state::text = 'REVOKED' THEN @now::timestamptz ELSE revoked_at_utc END
WHERE key_id = @key_id AND state = @from_state::text;

-- name: InsertPublicEvent :exec
INSERT INTO notify.public_events (
    event_id, public_id, environment, tenant_id, merchant_id, event_type, schema_version, api_version,
    simulated, payload, payload_sha256, occurred_at_utc, created_at_utc)
VALUES (
    @event_id, @public_id, @environment, @tenant_id, @merchant_id, @event_type, @schema_version, @api_version,
    @simulated, @payload, @payload_sha256, @occurred_at_utc, @now);

-- name: GetPublicEvent :one
SELECT * FROM notify.public_events WHERE event_id = @event_id;

-- name: InsertDelivery :exec
INSERT INTO notify.webhook_deliveries (
    delivery_id, public_id, endpoint_id, event_id, environment, tenant_id, cell_id, legal_entity_id,
    kind, status, attempts, next_due_at_utc, expires_at_utc, fence_epoch, created_at_utc, updated_at_utc,
    resend_of, sign_with_key_id)
VALUES (
    @delivery_id, @public_id, @endpoint_id, @event_id, @environment, @tenant_id, @cell_id, @legal_entity_id,
    @kind, 'QUEUED', 0, @now::timestamptz, @expires_at_utc, 0, @now, @now,
    sqlc.narg(resend_of), sqlc.narg(sign_with_key_id));

-- name: GetDelivery :one
SELECT * FROM notify.webhook_deliveries WHERE delivery_id = @delivery_id;

-- name: ListEndpointDeliveries :many
SELECT * FROM notify.webhook_deliveries
WHERE endpoint_id = @endpoint_id
ORDER BY created_at_utc DESC, delivery_id DESC
LIMIT @max_rows;

-- name: LeaseDelivery :one
-- Takes a due delivery, or one whose lease has run out, under a new fence
-- epoch. SKIP LOCKED: a delivery another dispatcher is leasing right now is
-- not waited for; no row means someone else has it (or it is not due).
UPDATE notify.webhook_deliveries d
SET status = 'LEASED', fence_epoch = d.fence_epoch + 1, lease_owner = @lease_owner::text,
    lease_until_utc = @lease_until_utc::timestamptz, updated_at_utc = @now
FROM (
    SELECT c.delivery_id FROM notify.webhook_deliveries c
    WHERE c.delivery_id = @delivery_id
      AND ((c.status IN ('QUEUED','RETRY_SCHEDULED') AND c.next_due_at_utc <= @now)
           OR (c.status = 'LEASED' AND c.lease_until_utc <= @now))
    FOR UPDATE SKIP LOCKED
) due
WHERE d.delivery_id = due.delivery_id
RETURNING d.*;

-- name: LockEndpointLeasing :exec
-- Serializes leasing for one endpoint until the transaction ends, so its
-- in-flight cap (45.17) is counted and kept by one dispatcher at a time.
SELECT pg_advisory_xact_lock(hashtextextended('notify.webhook_endpoint_leasing:' || @endpoint_id::text, 0));

-- name: CountLiveLeases :one
-- The endpoint's other deliveries that are leased or in flight under a lease
-- that has not run out (index webhook_deliveries_in_flight).
SELECT count(*) FROM notify.webhook_deliveries
WHERE endpoint_id = @endpoint_id AND status IN ('LEASED','IN_FLIGHT') AND lease_until_utc > @now
  AND delivery_id <> @delivery_id;

-- name: LockLeasedDelivery :one
-- The delivery while this dispatcher still holds a live lease on it (the
-- current fence, not run out), locked until the attempt's start is written.
-- No row: the lease moved on or ran out, and nothing is sent.
SELECT * FROM notify.webhook_deliveries
WHERE delivery_id = @delivery_id AND status = 'LEASED' AND fence_epoch = @fence_epoch AND lease_until_utc > @now
FOR UPDATE;

-- name: MarkDeliveryInFlight :execrows
-- Goes from LEASED to IN_FLIGHT once the attempt's start is written, only for
-- the current fence epoch: a dispatcher whose lease moved on sends nothing (0 rows).
UPDATE notify.webhook_deliveries SET status = 'IN_FLIGHT', updated_at_utc = @now
WHERE delivery_id = @delivery_id AND status = 'LEASED' AND fence_epoch = @fence_epoch;

-- name: RecordDeliveryOutcome :execrows
-- Ends the lease with the attempt's result, only for the current fence epoch:
-- a stale dispatcher changes nothing (0 rows).
UPDATE notify.webhook_deliveries
SET status = @status, attempts = attempts + 1, next_due_at_utc = sqlc.narg(next_due_at_utc),
    lease_owner = NULL, lease_until_utc = NULL, last_class = @last_class::text, updated_at_utc = @now,
    completed_at_utc = sqlc.narg(completed_at_utc)
WHERE delivery_id = @delivery_id AND status = 'IN_FLIGHT' AND fence_epoch = @fence_epoch;

-- name: HoldDelivery :execrows
-- Ends the lease without an attempt (the endpoint cannot receive now).
UPDATE notify.webhook_deliveries
SET status = 'HELD', next_due_at_utc = NULL, lease_owner = NULL, lease_until_utc = NULL, updated_at_utc = @now
WHERE delivery_id = @delivery_id AND status = 'LEASED' AND fence_epoch = @fence_epoch;

-- name: ExpireDelivery :execrows
-- Ends the lease without an attempt once the delivery's 24-hour limit passed.
UPDATE notify.webhook_deliveries
SET status = 'EXHAUSTED', next_due_at_utc = NULL, lease_owner = NULL, lease_until_utc = NULL,
    updated_at_utc = @now, completed_at_utc = @now
WHERE delivery_id = @delivery_id AND status = 'LEASED' AND fence_epoch = @fence_epoch;

-- name: InsertAttempt :exec
-- The fence trigger refuses an attempt from a stale lease.
INSERT INTO notify.webhook_attempts (
    attempt_id, public_id, delivery_id, tenant_id, attempt_number, fence_epoch, signing_key_id, signed_at_utc,
    started_at_utc, finished_at_utc, outcome_class, http_status, transport_error, response_sha256, connected_ip)
VALUES (
    @attempt_id, @public_id, @delivery_id, @tenant_id, @attempt_number, @fence_epoch, sqlc.narg(signing_key_id),
    sqlc.narg(signed_at_utc), @started_at_utc, @finished_at_utc, @outcome_class, sqlc.narg(http_status),
    sqlc.narg(transport_error), sqlc.narg(response_sha256), sqlc.narg(connected_ip));

-- name: InsertAttemptStart :exec
-- Written before the send (04-07 §9 IN_FLIGHT); the fence trigger refuses a stale lease.
INSERT INTO notify.webhook_attempt_starts (
    attempt_id, public_id, delivery_id, tenant_id, attempt_number, fence_epoch, signing_key_id, signed_at_utc)
VALUES (@attempt_id, @public_id, @delivery_id, @tenant_id, @attempt_number, @fence_epoch, @signing_key_id, @signed_at_utc);

-- name: GetOpenAttemptStart :one
-- The attempt an IN_FLIGHT delivery's worker started and never finished.
SELECT s.* FROM notify.webhook_attempt_starts s
WHERE s.delivery_id = @delivery_id AND s.fence_epoch = @fence_epoch
  AND NOT EXISTS (SELECT 1 FROM notify.webhook_attempts a WHERE a.attempt_id = s.attempt_id)
ORDER BY s.attempt_number DESC
LIMIT 1;

-- name: ListAttempts :many
SELECT * FROM notify.webhook_attempts WHERE delivery_id = @delivery_id ORDER BY attempt_number;

-- name: InsertSchedule :exec
-- delivery_schedule is not tenant-isolated (IDs and times only).
INSERT INTO notify.delivery_schedule (delivery_id, environment, tenant_id, cell_id, legal_entity_id, due_at_utc)
VALUES (@delivery_id, @environment, @tenant_id, @cell_id, @legal_entity_id, @due_at_utc);

-- name: DueSchedule :many
-- Due work across tenants, oldest first. Runs outside any tenant.
SELECT delivery_id, environment, tenant_id, cell_id, legal_entity_id, due_at_utc
FROM notify.delivery_schedule
WHERE done_at_utc IS NULL AND due_at_utc <= @now
ORDER BY due_at_utc, delivery_id
LIMIT @max_rows;

-- name: RescheduleDelivery :exec
UPDATE notify.delivery_schedule SET due_at_utc = @due_at_utc WHERE delivery_id = @delivery_id AND done_at_utc IS NULL;

-- name: FinishSchedule :exec
UPDATE notify.delivery_schedule SET done_at_utc = @now::timestamptz WHERE delivery_id = @delivery_id AND done_at_utc IS NULL;

-- name: InsertSubscription :exec
INSERT INTO notify.webhook_subscriptions (subscription_id, endpoint_id, tenant_id, catalog_key, created_at_utc)
VALUES (@subscription_id, @endpoint_id, @tenant_id, @catalog_key, @now);

-- name: ListSubscriptions :many
-- The catalog keys an endpoint listens to now.
SELECT * FROM notify.webhook_subscriptions
WHERE endpoint_id = @endpoint_id AND removed_at_utc IS NULL
ORDER BY catalog_key;

-- name: RemoveSubscription :execrows
UPDATE notify.webhook_subscriptions SET removed_at_utc = @now::timestamptz
WHERE endpoint_id = @endpoint_id AND catalog_key = @catalog_key AND removed_at_utc IS NULL;

-- name: ListHeldDeliveries :many
-- Deliveries held while the endpoint could not receive, oldest first.
SELECT * FROM notify.webhook_deliveries
WHERE endpoint_id = @endpoint_id AND status = 'HELD'
ORDER BY created_at_utc, delivery_id
LIMIT @max_rows;

-- name: RequeueDelivery :execrows
-- A held delivery is due again (45.16); its schedule row is reopened next.
UPDATE notify.webhook_deliveries
SET status = 'QUEUED', next_due_at_utc = @now::timestamptz, updated_at_utc = @now
WHERE delivery_id = @delivery_id AND status = 'HELD';

-- name: GiveUpDelivery :execrows
-- A held delivery past its 24-hour limit is given up (45.16).
UPDATE notify.webhook_deliveries
SET status = 'EXHAUSTED', next_due_at_utc = NULL, updated_at_utc = @now::timestamptz, completed_at_utc = @now::timestamptz
WHERE delivery_id = @delivery_id AND status = 'HELD';

-- name: ReopenSchedule :execrows
-- Puts a queued-again delivery back on the schedule. The schedule guard allows
-- this only while the delivery is QUEUED.
UPDATE notify.delivery_schedule SET due_at_utc = @due_at_utc::timestamptz, done_at_utc = NULL
WHERE delivery_id = @delivery_id AND done_at_utc IS NOT NULL;

-- name: UpdateEndpoint :execrows
-- A merchant's edit: URL (sealed), description, and the status the URL change
-- leads to. Optimistic: changes the row only at the expected row_version.
UPDATE notify.webhook_endpoints
SET url_ciphertext = @url_ciphertext, url_kek_id = @url_kek_id, url_host = @url_host, url_sha256 = @url_sha256,
    local_test = @local_test, description = sqlc.narg(description), status = @status,
    verified_at_utc = sqlc.narg(verified_at_utc), row_version = row_version + 1, updated_at_utc = @now
WHERE endpoint_id = @endpoint_id AND row_version = @expected_version;

-- name: HoldEndpointDeliveries :exec
-- Holds every waiting delivery of an endpoint that can no longer receive
-- (paused or deleted) and takes it off the schedule. A delivery being sent
-- right now finishes its attempt.
WITH held AS (
    UPDATE notify.webhook_deliveries
    SET status = 'HELD', next_due_at_utc = NULL, updated_at_utc = @now::timestamptz
    WHERE endpoint_id = @endpoint_id AND status IN ('QUEUED','RETRY_SCHEDULED')
    RETURNING delivery_id
)
UPDATE notify.delivery_schedule s SET done_at_utc = @now::timestamptz
FROM held WHERE s.delivery_id = held.delivery_id AND s.done_at_utc IS NULL;

-- name: GetSigningKey :one
SELECT * FROM notify.webhook_signing_keys WHERE key_id = @key_id;

-- name: LockSigningKey :one
-- Holds a key while one delivery is signed with it (04-07 WH-INV-13): FOR SHARE
-- makes a revoke or roll that starts now wait until the signature is made.
SELECT * FROM notify.webhook_signing_keys WHERE key_id = @key_id FOR SHARE;

-- name: GetSigningKeyByPublicID :one
SELECT * FROM notify.webhook_signing_keys WHERE public_id = @public_id AND endpoint_id = @endpoint_id;

-- name: RollConfirmed :one
-- Whether a roll-confirmation test signed with this key was acknowledged.
SELECT EXISTS (
    SELECT 1 FROM notify.webhook_deliveries
    WHERE sign_with_key_id = @key_id AND kind = 'TEST' AND status = 'ACKNOWLEDGED'
) AS confirmed;

-- name: GetDeliveryByPublicID :one
SELECT * FROM notify.webhook_deliveries WHERE public_id = @public_id;

-- name: CountResends :one
SELECT count(*) FROM notify.webhook_deliveries
WHERE endpoint_id = @endpoint_id AND event_id = @event_id AND kind = 'RESEND';

-- name: DeliveryPending :one
-- Whether a delivery of this event to this endpoint is still on its way.
SELECT EXISTS (
    SELECT 1 FROM notify.webhook_deliveries
    WHERE endpoint_id = @endpoint_id AND event_id = @event_id
      AND status NOT IN ('ACKNOWLEDGED','QUARANTINED','EXHAUSTED')
) AS pending;

-- name: ListResendCandidates :many
-- Failed event deliveries of an endpoint created in [from, to) whose event
-- was never acknowledged there and has nothing on its way: the latest
-- delivery of each such event, oldest first.
SELECT d.* FROM notify.webhook_deliveries d
WHERE d.endpoint_id = @endpoint_id AND d.kind IN ('EVENT','RESEND') AND d.status IN ('QUARANTINED','EXHAUSTED')
  AND d.created_at_utc >= @from_utc::timestamptz AND d.created_at_utc < @to_utc::timestamptz
  AND NOT EXISTS (
      SELECT 1 FROM notify.webhook_deliveries o
      WHERE o.endpoint_id = d.endpoint_id AND o.event_id = d.event_id AND o.delivery_id <> d.delivery_id
        AND (o.status NOT IN ('QUARANTINED','EXHAUSTED') OR o.created_at_utc > d.created_at_utc
             OR (o.created_at_utc = d.created_at_utc AND o.delivery_id > d.delivery_id)))
ORDER BY d.created_at_utc, d.delivery_id
LIMIT @max_rows;

-- name: RecordEndpointFailure :one
-- One more failed attempt in a row (auto-suspend, 45.L3). Leaves row_version
-- alone; a deleted endpoint is not touched (no row).
UPDATE notify.webhook_endpoints
SET consecutive_failures = consecutive_failures + 1, failing_since_utc = COALESCE(failing_since_utc, @now::timestamptz)
WHERE endpoint_id = @endpoint_id AND status <> 'REVOKED'
RETURNING consecutive_failures, failing_since_utc, status, row_version;

-- name: ResetEndpointFailures :exec
UPDATE notify.webhook_endpoints SET consecutive_failures = 0, failing_since_utc = NULL
WHERE endpoint_id = @endpoint_id AND consecutive_failures > 0 AND status <> 'REVOKED';

-- name: DueIntake :many
-- Relayed events waiting across tenants, oldest first. Runs outside any tenant.
SELECT event_id, environment, tenant_id, cell_id, legal_entity_id, received_at_utc
FROM notify.intake_queue
WHERE done_at_utc IS NULL
ORDER BY received_at_utc, event_id
LIMIT @max_rows;

-- name: GetIntake :one
SELECT * FROM notify.event_intake WHERE event_id = @event_id;

-- name: MarkIntakeProcessed :execrows
UPDATE notify.event_intake SET processed_at_utc = @now::timestamptz
WHERE event_id = @event_id AND processed_at_utc IS NULL AND parked_at_utc IS NULL;

-- name: ParkIntake :execrows
-- For a person: a type notify does not know, or an envelope it cannot use.
UPDATE notify.event_intake SET parked_at_utc = @now::timestamptz, park_reason = @reason::text
WHERE event_id = @event_id AND processed_at_utc IS NULL AND parked_at_utc IS NULL;

-- name: FinishIntake :exec
UPDATE notify.intake_queue SET done_at_utc = @now::timestamptz WHERE event_id = @event_id AND done_at_utc IS NULL;

-- name: ListSubscribedEndpoints :many
-- The merchant's endpoints that listen to a catalog key and can hold events:
-- ACTIVE ones receive them; paused or suspended ones hold them (45.16).
-- Unverified and deleted endpoints get nothing.
SELECT e.* FROM notify.webhook_endpoints e
JOIN notify.webhook_subscriptions s ON s.endpoint_id = e.endpoint_id AND s.removed_at_utc IS NULL
WHERE e.tenant_id = @tenant_id AND e.merchant_id = @merchant_id AND e.environment = @environment
  AND s.catalog_key = @catalog_key AND e.status IN ('ACTIVE','DISABLED','SUSPENDED')
ORDER BY e.public_id;

-- name: ListDeliveryPage :many
-- One page of an endpoint's deliveries, newest first (public IDs are
-- time-ordered UUIDv7), with each event's public ID and type.
SELECT d.public_id, d.kind, d.status, d.attempts, d.last_class, d.next_due_at_utc, d.expires_at_utc,
       d.created_at_utc, d.completed_at_utc, e.public_id AS event_public_id, e.event_type,
       r.public_id AS resend_of_public_id
FROM notify.webhook_deliveries d
JOIN notify.public_events e ON e.event_id = d.event_id
LEFT JOIN notify.webhook_deliveries r ON r.delivery_id = d.resend_of
WHERE d.endpoint_id = @endpoint_id
  AND (sqlc.narg(starting_after)::text IS NULL OR d.public_id < sqlc.narg(starting_after)::text)
ORDER BY d.public_id DESC
LIMIT @max_rows;

-- name: GetDeliveryDetail :one
-- One delivery of the merchant in this environment, by public ID.
SELECT d.delivery_id, d.public_id, d.kind, d.status, d.attempts, d.last_class, d.next_due_at_utc, d.expires_at_utc,
       d.created_at_utc, d.completed_at_utc, e.public_id AS event_public_id, e.event_type,
       w.public_id AS endpoint_public_id, r.public_id AS resend_of_public_id
FROM notify.webhook_deliveries d
JOIN notify.webhook_endpoints w ON w.endpoint_id = d.endpoint_id
JOIN notify.public_events e ON e.event_id = d.event_id
LEFT JOIN notify.webhook_deliveries r ON r.delivery_id = d.resend_of
WHERE d.public_id = @public_id AND w.merchant_id = @merchant_id AND w.environment = @environment;

-- name: ListAttemptViews :many
SELECT a.public_id, a.attempt_number, k.public_id AS signing_key_public_id, a.signed_at_utc, a.started_at_utc,
       a.finished_at_utc, a.outcome_class, a.http_status, a.transport_error, a.connected_ip
FROM notify.webhook_attempts a
LEFT JOIN notify.webhook_signing_keys k ON k.key_id = a.signing_key_id
WHERE a.delivery_id = @delivery_id
ORDER BY a.attempt_number;

-- name: ListEventPage :many
-- One page of the merchant's public events, newest first, with how many
-- deliveries each has.
SELECT e.public_id, e.event_type, e.schema_version, e.api_version, e.environment, e.simulated, e.payload,
       e.occurred_at_utc, e.created_at_utc,
       (SELECT count(*) FROM notify.webhook_deliveries d WHERE d.event_id = e.event_id)::integer AS delivery_count
FROM notify.public_events e
WHERE e.tenant_id = @tenant_id AND e.merchant_id = @merchant_id AND e.environment = @environment
  AND (sqlc.narg(starting_after)::text IS NULL OR e.public_id < sqlc.narg(starting_after)::text)
ORDER BY e.public_id DESC
LIMIT @max_rows;

-- name: GetEventByPublicID :one
SELECT e.public_id, e.event_type, e.schema_version, e.api_version, e.environment, e.simulated, e.payload,
       e.occurred_at_utc, e.created_at_utc,
       (SELECT count(*) FROM notify.webhook_deliveries d WHERE d.event_id = e.event_id)::integer AS delivery_count
FROM notify.public_events e
WHERE e.public_id = @public_id AND e.merchant_id = @merchant_id AND e.environment = @environment;
