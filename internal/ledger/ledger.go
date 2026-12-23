package ledger

import (
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/zoiko/zoikopay/internal/ledger/app"
	"github.com/zoiko/zoikopay/internal/ledger/domain"
	ledgerhttp "github.com/zoiko/zoikopay/internal/ledger/http"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

type Service = app.Service
type Scope = app.Scope
type Journal = app.Journal
type PostJournalInput = app.PostJournalInput
type CapturePostingInput = domain.CapturePostingInput
type Line = domain.Line
type Currency = domain.Currency
type RoundingPolicyID = domain.RoundingPolicyID
type ReconExpectation = app.ReconExpectation
type Handler = ledgerhttp.Handler
type ServiceAuth = ledgerhttp.ServiceAuth

const (
	GBP Currency = domain.GBP
	EUR Currency = domain.EUR
	INR Currency = domain.INR
	USD Currency = domain.USD
)

func NewService(pool *pgxpool.Pool) *Service {
	return app.NewService(pool)
}

func NewHandler(svc *Service, verifier *serviceauth.Verifier) *Handler {
	return &ledgerhttp.Handler{
		Svc:  svc,
		Auth: &ledgerhttp.ServiceAuth{Verifier: verifier},
	}
}

func WrapAuthMiddleware(verifier *serviceauth.Verifier, next http.Handler) http.Handler {
	return ledgerhttp.WrapAuthMiddleware(&ledgerhttp.ServiceAuth{Verifier: verifier}, nil, next)
}
