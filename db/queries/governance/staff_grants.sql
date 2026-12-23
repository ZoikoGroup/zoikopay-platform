-- BC-08 internal staff grant queries (sqlc).

-- name: LiveStaffGrantsForSubject :many
-- Reads a caller's own active staff grants under subject RLS (zp.subject_issuer, zp.subject).
SELECT grant_id, issuer, subject, environment, staff_persona, purpose, effective_from_utc, expires_at_utc
FROM governance.staff_grants
WHERE issuer = @issuer AND subject = @subject
  AND revoked_at_utc IS NULL
  AND effective_from_utc <= @now AND expires_at_utc > @now
ORDER BY environment, staff_persona;

-- name: InsertStaffGrant :exec
INSERT INTO governance.staff_grants (
    grant_id, issuer, subject, environment, staff_persona, purpose,
    granted_by_issuer, granted_by_subject, approved_by_issuer, approved_by_subject,
    granted_at_utc, effective_from_utc, expires_at_utc
) VALUES (
    @grant_id, @issuer, @subject, @environment, @staff_persona, @purpose,
    @granted_by_issuer, @granted_by_subject, @approved_by_issuer, @approved_by_subject,
    now(), COALESCE(sqlc.narg('effective_from_utc')::timestamptz, now()), @expires_at_utc
);

-- name: RevokeStaffGrant :execrows
UPDATE governance.staff_grants
SET revoked_by_issuer = @revoked_by_issuer,
    revoked_by_subject = @revoked_by_subject,
    revoked_at_utc = @revoked_at_utc
WHERE grant_id = @grant_id AND revoked_at_utc IS NULL;

-- name: ListActiveStaffGrantsByEnv :many
SELECT grant_id, issuer, subject, environment, staff_persona, purpose,
       granted_by_issuer, granted_by_subject, approved_by_issuer, approved_by_subject,
       granted_at_utc, effective_from_utc, expires_at_utc
FROM governance.staff_grants
WHERE environment = @environment AND revoked_at_utc IS NULL
ORDER BY granted_at_utc DESC;
