package store

import (
	"context"
	"time"
)

// Instant TEST sandboxes (db/migrations/merchant/00006_test_sandboxes.sql,
// OPEN_QUESTIONS Q42). Hand-written: sqlc does not read the function's result
// table. Every rule is enforced by merchant.zp_provision_test_sandbox, which
// runs as zp_sandbox_provisioner; zp_gateway may only call it.

// ProvisionTestSandboxParams are the function's arguments.
type ProvisionTestSandboxParams struct {
	Issuer, Subject               string
	BusinessName                  string
	Country, Website, Description *string
	Products                      []string
	SetupPath                     *string
	KeyDigest, Fingerprint        []byte
	GrantTTL                      time.Duration
	DailyLimit                    int32
}

// ProvisionedSandbox is the function's single result row.
type ProvisionedSandbox struct {
	TenantID, MerchantID, MembershipID string
	BusinessName                       string
	Country, Website, Description      *string
	Products                           []string
	SetupPath                          *string
	CreatedAtUtc, GrantExpiresAtUtc    time.Time
	Replayed                           bool
}

const provisionTestSandbox = `SELECT sandbox_tenant_id, sandbox_merchant_id, sandbox_membership_id, sandbox_business_name,
	sandbox_country, sandbox_website, sandbox_description, sandbox_products, sandbox_setup_path,
	sandbox_created_at_utc, grant_expires_at_utc, replayed
FROM merchant.zp_provision_test_sandbox($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, make_interval(secs => $11), $12)`

// ProvisionTestSandbox creates the caller's sandbox, or replays it for the
// same idempotency key and request.
func (q *Queries) ProvisionTestSandbox(ctx context.Context, p ProvisionTestSandboxParams) (ProvisionedSandbox, error) {
	var r ProvisionedSandbox
	err := q.db.QueryRow(ctx, provisionTestSandbox, p.Issuer, p.Subject, p.BusinessName, p.Country, p.Website, p.Description,
		p.Products, p.SetupPath, p.KeyDigest, p.Fingerprint, p.GrantTTL.Seconds(), p.DailyLimit).
		Scan(&r.TenantID, &r.MerchantID, &r.MembershipID, &r.BusinessName, &r.Country, &r.Website, &r.Description,
			&r.Products, &r.SetupPath, &r.CreatedAtUtc, &r.GrantExpiresAtUtc, &r.Replayed)
	return r, err
}
