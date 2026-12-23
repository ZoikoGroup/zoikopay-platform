package recon

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/ledger"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/recon/app"
	"github.com/zoiko/zoikopay/internal/recon/domain"
	reconhttp "github.com/zoiko/zoikopay/internal/recon/http"
)

type Service = app.Service
type Scope = app.Scope
type Handler = reconhttp.Handler

type ledgerAdapter struct {
	ledgerSvc *ledger.Service
}

func (a *ledgerAdapter) ListExpectedForReconciliation(ctx context.Context, scope app.Scope, merchantID, currency string) ([]domain.ExpectedLedgerRecord, error) {
	items, err := a.ledgerSvc.ListReconciliationExpectations(ctx, ledger.Scope{
		Environment:   scope.Environment,
		CellID:        scope.CellID,
		LegalEntityID: scope.LegalEntityID,
		TenantID:      scope.TenantID,
		MerchantID:    scope.MerchantID,
		PrincipalID:   scope.PrincipalID,
		RequestID:     scope.RequestID,
		CorrelationID: scope.CorrelationID,
	}, merchantID, ledger.Currency(currency))
	if err != nil {
		return nil, err
	}
	out := make([]domain.ExpectedLedgerRecord, 0, len(items))
	for _, it := range items {
		out = append(out, domain.ExpectedLedgerRecord{
			JournalID:       it.JournalID,
			PaymentIntentID: it.PaymentIntentID,
			PayoutID:        it.PayoutID,
			Currency:        it.Currency,
			AmountMinor:     it.AmountMinor,
		})
	}
	return out, nil
}

func (a *ledgerAdapter) PostReconAdjustment(ctx context.Context, scope app.Scope, economicEffectID, merchantID, currency string, deltaMinor int64, reason string) (string, error) {
	j, err := a.ledgerSvc.PostReconAdjustment(ctx, ledger.Scope{
		Environment:   scope.Environment,
		CellID:        scope.CellID,
		LegalEntityID: scope.LegalEntityID,
		TenantID:      scope.TenantID,
		MerchantID:    merchantID,
		PrincipalID:   scope.PrincipalID,
		RequestID:     scope.RequestID,
		CorrelationID: scope.CorrelationID,
	}, economicEffectID, merchantID, ledger.Currency(currency), deltaMinor, reason)
	if err != nil {
		return "", err
	}
	return j.JournalID, nil
}

func NewService(pool *pgxpool.Pool, ledgerSvc *ledger.Service) *Service {
	var port app.LedgerPort
	if ledgerSvc != nil {
		port = &ledgerAdapter{ledgerSvc: ledgerSvc}
	}
	return app.NewService(pool, port)
}

func NewHandler(svc *Service, verifier *serviceauth.Verifier) *Handler {
	return &reconhttp.Handler{
		Svc:  svc,
		Auth: &reconhttp.ServiceAuth{Verifier: verifier},
	}
}
