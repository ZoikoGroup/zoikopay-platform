package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"

	"github.com/google/uuid"

	"github.com/zoiko/zoikopay/internal/ledger/domain"
	"github.com/zoiko/zoikopay/internal/platform/money"
)

// BC-03 events BC-05 posts (04-06 registry names). This is the consumer contract: BC-05 reads only these fields and
// does not import the payments module (ADR 0002).
const (
	PaymentCaptureConfirmed = "com.zoiko.pay.payment.capture.confirmed.v1"
	PaymentRefundConfirmed  = "com.zoiko.pay.payment.refund.confirmed.v1"
)

// ErrPaymentEventScope means the event belongs to another tenant, merchant or environment than the caller's
// verified service scope, or the environment is not TEST.
var ErrPaymentEventScope = errors.New("ledger: payment event outside the caller's scope")

// PaymentEvent is the CloudEvents envelope the outbox relay delivers (exact bytes of the BC-03 outbox row).
type PaymentEvent struct {
	ID            string          `json:"id"`
	Type          string          `json:"type"`
	TenantID      string          `json:"tenantid"`
	MerchantID    string          `json:"merchantid"`
	CellID        string          `json:"cellid"`
	LegalEntityID string          `json:"legalentityid"`
	Data          json.RawMessage `json:"data"`
}

type paymentMoneyEvent struct {
	PaymentIntentID  string      `json:"payment_intent_id"`
	RefundID         string      `json:"refund_id"`
	EconomicEffectID string      `json:"economic_effect_id"`
	Amount           money.Minor `json:"amount_minor"`
	Currency         string      `json:"currency"`
}

var (
	publicIntentID = regexp.MustCompile(`^pi_[0-9a-f]{32}$`)
	publicRefundID = regexp.MustCompile(`^re_[0-9a-f]{32}$`)
)

// PostFromPaymentEvent posts the journal for a BC-03 capture or refund confirmation exactly once per
// economic_effect_id (a redelivery replays the same journal). Other event types are not posted: ok is false.
func (s *Service) PostFromPaymentEvent(ctx context.Context, scope Scope, ev PaymentEvent) (j Journal, ok bool, err error) {
	if ev.Type != PaymentCaptureConfirmed && ev.Type != PaymentRefundConfirmed {
		return Journal{}, false, nil
	}
	if scope.Environment != "TEST" || ev.TenantID != scope.TenantID || ev.MerchantID != scope.MerchantID ||
		ev.CellID != scope.CellID || ev.LegalEntityID != scope.LegalEntityID {
		return Journal{}, false, ErrPaymentEventScope
	}
	var d paymentMoneyEvent
	if err := json.Unmarshal(ev.Data, &d); err != nil {
		return Journal{}, false, fmt.Errorf("%w: %s data: %w", domain.ErrInvalidJournal, ev.Type, err)
	}
	if !publicIntentID.MatchString(d.PaymentIntentID) {
		return Journal{}, false, fmt.Errorf("%w: payment_intent_id", domain.ErrInvalidJournal)
	}
	if _, err := uuid.Parse(d.EconomicEffectID); err != nil {
		return Journal{}, false, fmt.Errorf("%w: economic_effect_id", domain.ErrInvalidJournal)
	}
	cur := domain.Currency(d.Currency)
	amount := int64(d.Amount)
	// The standard capture and refund templates (09-01). The TEST sandbox charges no processing fee, tax or reserve,
	// so the whole amount moves between merchant clearing and the merchant's available payable.
	if ev.Type == PaymentRefundConfirmed {
		if !publicRefundID.MatchString(d.RefundID) {
			return Journal{}, false, fmt.Errorf("%w: refund_id", domain.ErrInvalidJournal)
		}
		j, err = s.PostRefund(ctx, scope, d.EconomicEffectID, d.PaymentIntentID, d.RefundID, scope.MerchantID, cur, amount, 0)
	} else {
		j, err = s.PostCapture(ctx, scope, d.EconomicEffectID, d.PaymentIntentID, domain.CapturePostingInput{
			MerchantID: scope.MerchantID, Currency: cur, GrossMinor: amount,
		})
	}
	if err != nil {
		return Journal{}, false, err
	}
	return j, true, nil
}
