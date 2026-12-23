package app

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/payment/domain"
	"github.com/zoiko/zoikopay/internal/payment/store"
	"github.com/zoiko/zoikopay/internal/platform/apierror"
	"github.com/zoiko/zoikopay/internal/platform/idempotency"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/money"
)

// Mandate commands (TEST only). They emit no outbox events: 04-06 has no
// mandate event type, and none is invented here.
const (
	commandMandateCreate = "mandate.create"
	commandMandateRevoke = "mandate.revoke"

	routeCreateMandate = "/v1/mandates"
	routeRevokeMandate = "/v1/mandates/{mandate_id}/revoke"
)

// CreateMandateRequest is the body of POST /v1/mandates.
type CreateMandateRequest struct {
	PaymentMethod     string
	CustomerReference string
	Currency          string
	MaxAmount         money.Minor
	Interval          string
	Description       string
	ConsentText       string
	ConsentedAt       time.Time
}

// MandateView is the wire representation (execution.v1.yaml Mandate). The
// consent text is returned only by GET; its digest is never returned.
type MandateView struct {
	ID                string      `json:"id"`
	Object            string      `json:"object"`
	Status            string      `json:"status"`
	PaymentMethod     string      `json:"payment_method"`
	CustomerReference string      `json:"customer_reference"`
	Currency          string      `json:"currency"`
	MaxAmount         money.Minor `json:"max_amount_minor"`
	Interval          string      `json:"interval"`
	Description       string      `json:"description"`
	ConsentText       *string     `json:"consent_text,omitempty"`
	ConsentedAt       time.Time   `json:"consented_at"`
	CreatedAt         time.Time   `json:"created_at"`
	RevokedAt         *time.Time  `json:"revoked_at"`
	Livemode          bool        `json:"livemode"`
}

func mandateView(m store.PaymentMandate, withConsent bool) MandateView {
	v := MandateView{
		ID: m.PublicID, Object: "mandate", Status: lower(m.Status), PaymentMethod: m.PaymentMethodRef,
		CustomerReference: m.CustomerReference, Currency: m.Currency, MaxAmount: money.Minor(m.MaxAmountMinor),
		Interval: m.BillingInterval, Description: m.Description, ConsentedAt: m.ConsentedAtUtc.UTC(),
		CreatedAt: m.CreatedAtUtc.UTC(), Livemode: m.Environment == "LIVE",
	}
	if m.RevokedAtUtc != nil {
		t := m.RevokedAtUtc.UTC()
		v.RevokedAt = &t
	}
	if withConsent {
		c := m.ConsentText
		v.ConsentText = &c
	}
	return v
}

func errLiveMandate() *apierror.Problem {
	return apierror.New(apierror.CapabilityNotAvailable, "Recurring payment mandates are available in the TEST environment only.")
}

// CreateMandate is POST /v1/mandates: it records the customer's consent to
// merchant-initiated charges on a saved, active payment method of this merchant.
func (s *Service) CreateMandate(ctx context.Context, sc Scope, key idempotency.Key, req CreateMandateRequest) (Result, error) {
	if sc.Environment != "TEST" {
		p := errLiveMandate()
		s.logRefusal(ctx, sc, commandMandateCreate, "", p)
		return Result{}, p
	}
	now := s.now()
	terms := domain.MandateTerms{PaymentMethod: req.PaymentMethod, CustomerReference: req.CustomerReference,
		Currency: req.Currency, MaxAmount: int64(req.MaxAmount), Interval: req.Interval, Description: req.Description,
		ConsentText: req.ConsentText, ConsentedAt: req.ConsentedAt}
	if ps := domain.ValidateMandate(terms, now); len(ps) > 0 {
		fields := make([]apierror.FieldError, 0, len(ps))
		for _, f := range ps {
			fields = append(fields, apierror.FieldError{Field: f.Field, Reason: f.Reason})
		}
		p := apierror.Validation("The mandate is not valid.", fields...)
		s.logRefusal(ctx, sc, commandMandateCreate, "", p)
		return Result{}, p
	}
	// The same vault check intents use: the pm_ must be ACTIVE, unexpired and
	// this merchant's. A reusable pm_ is not consumed by verification.
	if err := s.verifyToken(ctx, sc, req.PaymentMethod); err != nil {
		s.logRefusal(ctx, sc, commandMandateCreate, "", problem(err))
		return Result{}, err
	}
	consentedAt := req.ConsentedAt.UTC()
	body := map[string]any{"payment_method": req.PaymentMethod, "customer_reference": req.CustomerReference,
		"currency": req.Currency, "max_amount_minor": req.MaxAmount.String(), "interval": req.Interval,
		"description": req.Description, "consent_text": req.ConsentText, "consented_at": consentedAt.Format(time.RFC3339Nano)}
	return s.execute(ctx, sc, key, command{name: commandMandateCreate, route: routeCreateMandate, body: body,
		run: func(ctx context.Context, _ pgx.Tx, q *store.Queries) (Result, string, error) {
			row := store.InsertMandateParams{
				MandateID: s.IDs.NewInternal(), PublicID: s.IDs.NewPublic(ids.Mandate), Environment: sc.Environment,
				TenantID: sc.TenantID, MerchantID: sc.MerchantID, CellID: sc.CellID, LegalEntityID: sc.LegalEntityID,
				PaymentMethodRef: req.PaymentMethod, CustomerReference: req.CustomerReference, Currency: req.Currency,
				CurrencySpecVersion: money.SpecVersion, MaxAmountMinor: int64(req.MaxAmount), BillingInterval: req.Interval,
				Description: req.Description, ConsentText: req.ConsentText, ConsentTextSha256: domain.ConsentDigest(req.ConsentText),
				ConsentedAtUtc: consentedAt, CreatedBy: sc.PrincipalID, CreatedAtUtc: now,
			}
			if err := q.InsertMandate(ctx, row); err != nil {
				return Result{}, "", fmt.Errorf("insert mandate: %w", err)
			}
			m, err := q.GetMandateByPublicID(ctx, store.GetMandateByPublicIDParams{PublicID: row.PublicID, MerchantID: sc.MerchantID, Environment: sc.Environment})
			if err != nil {
				return Result{}, "", err
			}
			v := mandateView(m, false)
			return Result{Status: http.StatusCreated, Mandate: &v}, row.PublicID, nil
		}})
}

// GetMandate is GET /v1/mandates/{id}; out-of-scope mandates are a masked 404.
func (s *Service) GetMandate(ctx context.Context, sc Scope, mandateID string) (MandateView, error) {
	if _, err := ids.Parse(ids.Mandate, mandateID); err != nil {
		return MandateView{}, problem(errNotFound)
	}
	var v MandateView
	err := s.inTenant(ctx, sc, func(tx pgx.Tx) error {
		m, err := store.New(tx).GetMandateByPublicID(ctx, store.GetMandateByPublicIDParams{PublicID: mandateID, MerchantID: sc.MerchantID, Environment: sc.Environment})
		if err != nil {
			return err
		}
		v = mandateView(m, true)
		return nil
	})
	return v, problemOrNil(err)
}

// RevokeMandate is POST /v1/mandates/{id}/revoke. Revoking a revoked mandate
// returns it unchanged (200).
func (s *Service) RevokeMandate(ctx context.Context, sc Scope, key idempotency.Key, mandateID string) (Result, error) {
	if _, err := ids.Parse(ids.Mandate, mandateID); err != nil {
		p := problem(errNotFound)
		s.logRefusal(ctx, sc, commandMandateRevoke, "", p)
		return Result{}, p
	}
	return s.execute(ctx, sc, key, command{name: commandMandateRevoke, route: routeRevokeMandate,
		params: map[string]string{"mandate_id": mandateID}, body: map[string]any{},
		run: func(ctx context.Context, _ pgx.Tx, q *store.Queries) (Result, string, error) {
			m, err := q.LockMandateByPublicID(ctx, store.LockMandateByPublicIDParams{PublicID: mandateID, MerchantID: sc.MerchantID, Environment: sc.Environment})
			if err != nil {
				return Result{}, "", err
			}
			if _, changed := domain.RevokeMandate(domain.MandateStatus(m.Status)); changed {
				now, by := s.now(), sc.PrincipalID
				n, err := q.RevokeMandate(ctx, store.RevokeMandateParams{RevokedAtUtc: &now, RevokedBy: &by, MandateID: m.MandateID})
				if err != nil {
					return Result{}, "", fmt.Errorf("revoke mandate: %w", err)
				}
				if n != 1 {
					return Result{}, "", fmt.Errorf("revoke mandate: %d rows", n)
				}
				m, err = q.GetMandateByPublicID(ctx, store.GetMandateByPublicIDParams{PublicID: mandateID, MerchantID: sc.MerchantID, Environment: sc.Environment})
				if err != nil {
					return Result{}, "", err
				}
			}
			v := mandateView(m, false)
			return Result{Status: http.StatusOK, Mandate: &v}, m.PublicID, nil
		}})
}

// checkMandate validates a merchant-initiated intent against its mandate inside
// the command transaction. The mandate is share-locked so a concurrent revoke
// serializes with the insert (the database trigger checks again). An unknown
// or out-of-scope mandate is a validation error on mandate_id.
func checkMandate(ctx context.Context, q *store.Queries, sc Scope, mandateID, token, currency string, amount int64) (string, error) {
	invalid := func(reason string) error {
		return apierror.Validation("The payment intent is not valid.", apierror.FieldError{Field: "mandate_id", Reason: reason})
	}
	m, err := q.ShareLockMandateByPublicID(ctx, store.ShareLockMandateByPublicIDParams{PublicID: mandateID, MerchantID: sc.MerchantID, Environment: sc.Environment})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", invalid("no such mandate")
	}
	if err != nil {
		return "", err
	}
	err = domain.CheckMandateCharge(domain.MandateCharge{Status: domain.MandateStatus(m.Status), PaymentMethod: m.PaymentMethodRef,
		Currency: m.Currency, MaxAmount: m.MaxAmountMinor}, token, currency, amount)
	switch {
	case err == nil:
		return m.MandateID, nil
	case errors.Is(err, domain.ErrStateConflict):
		return "", apierror.New(apierror.OperationStateConflict, "The mandate is revoked. No payment was created.")
	default:
		return "", invalid(stripSentinel(err))
	}
}

// stripSentinel returns the detail after the domain sentinel prefix.
func stripSentinel(err error) string {
	return strings.TrimPrefix(err.Error(), domain.ErrInvalid.Error()+": ")
}
