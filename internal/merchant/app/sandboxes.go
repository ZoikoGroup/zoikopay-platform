package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/zoiko/zoikopay/internal/merchant/domain"
	"github.com/zoiko/zoikopay/internal/merchant/store"
	"github.com/zoiko/zoikopay/internal/platform/authz"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
)

// Instant TEST sandboxes (OPEN_QUESTIONS Q42, pending lead review).
var (
	// ErrSandboxTestOnly: this deployment is not TEST.
	ErrSandboxTestOnly = errors.New("instant sandboxes exist only in TEST")
	// ErrSandboxExists: the person already has their one sandbox.
	ErrSandboxExists = errors.New("sandbox already exists")
	// ErrAlreadyMember: the person already holds a live grant.
	ErrAlreadyMember = errors.New("already holds a grant")
	// ErrSandboxLimit: the daily cap is reached.
	ErrSandboxLimit = errors.New("daily sandbox limit reached")
)

// Sandbox is a created (or replayed) instant TEST sandbox.
type Sandbox struct {
	TenantID, MerchantID, MembershipID string
	Answers                            domain.SandboxAnswers
	CreatedAt, GrantExpiresAt          time.Time
	Replayed                           bool
}

// Sandboxes creates instant TEST sandboxes through the database's one
// provisioning function. Every limit is checked there; this layer adds the
// deployment and email checks the database cannot see.
type Sandboxes struct {
	pool        db.Beginner // zp_gateway
	environment string
	grantTTL    time.Duration
	dailyLimit  int32
}

// NewSandboxes refuses incomplete configuration: the grant lifetime and the
// daily cap are required and have no default (Q36: no invented validity).
func NewSandboxes(pool db.Beginner, environment string, grantTTL time.Duration, dailyLimit int) (*Sandboxes, error) {
	switch {
	case environment != "TEST" && environment != "LIVE":
		return nil, fmt.Errorf("environment must be TEST or LIVE, got %q", environment)
	case grantTTL < time.Hour || grantTTL > 366*24*time.Hour:
		return nil, errors.New("sandbox grant lifetime must be between 1h and 366 days")
	case dailyLimit < 1 || dailyLimit > 100000:
		return nil, errors.New("daily sandbox limit must be between 1 and 100000")
	}
	// Bounded above, so the conversion cannot overflow.
	return &Sandboxes{pool: pool, environment: environment, grantTTL: grantTTL, dailyLimit: int32(dailyLimit)}, nil
}

// Create makes the caller's sandbox, or replays it for the same key and answers.
func (s *Sandboxes) Create(ctx context.Context, p authz.Principal, in domain.SandboxAnswers, key idempotency.Key) (Sandbox, error) {
	if s.environment != "TEST" {
		return Sandbox{}, ErrSandboxTestOnly
	}
	a, err := in.Normalize()
	if err != nil {
		var bad *domain.InvalidAnswer
		if errors.As(err, &bad) {
			return Sandbox{}, invalid(bad.Field, bad.Reason)
		}
		return Sandbox{}, err
	}
	products := make([]any, len(a.Products))
	for i, v := range a.Products {
		products[i] = v
	}
	fp, err := idempotency.Fingerprint(idempotency.Input{OperationKind: "test_sandbox.create", Method: http.MethodPost,
		Route: "/v1/test_sandboxes", Body: map[string]any{"business_name": a.BusinessName, "country": a.Country,
			"website": a.Website, "description": a.Description, "products": products, "setup_path": a.SetupPath}})
	if err != nil {
		return Sandbox{}, err
	}
	var row store.ProvisionedSandbox
	err = db.InTx(ctx, s.pool, func(tx pgx.Tx) error {
		var err error
		row, err = store.New(tx).ProvisionTestSandbox(ctx, store.ProvisionTestSandboxParams{
			Issuer: p.Identity.Issuer, Subject: p.Identity.Subject, BusinessName: a.BusinessName,
			Country: opt(a.Country), Website: opt(a.Website), Description: opt(a.Description), Products: a.Products,
			SetupPath: opt(a.SetupPath), KeyDigest: key.Digest(), Fingerprint: fp,
			GrantTTL: s.grantTTL, DailyLimit: s.dailyLimit,
		})
		return err
	})
	if err != nil {
		return Sandbox{}, sandboxError(err)
	}
	return Sandbox{
		TenantID: row.TenantID, MerchantID: row.MerchantID, MembershipID: row.MembershipID,
		Answers: domain.SandboxAnswers{BusinessName: row.BusinessName, Country: deref(row.Country), Website: deref(row.Website),
			Description: deref(row.Description), Products: row.Products, SetupPath: deref(row.SetupPath)},
		CreatedAt: row.CreatedAtUtc.UTC(), GrantExpiresAt: row.GrantExpiresAtUtc.UTC(), Replayed: row.Replayed,
	}, nil
}

// sandboxError maps the provisioning function's refusals.
func sandboxError(err error) error {
	var pg *pgconn.PgError
	if !errors.As(err, &pg) {
		return err
	}
	switch pg.Code {
	case "ZS001":
		return ErrSandboxExists
	case "ZS002":
		return ErrSandboxLimit
	case "ZS003":
		return ErrAlreadyMember
	case "ZS004":
		return ErrKeyReuse
	case "23514":
		return invalid("request", "refused by a database check")
	}
	return err
}
