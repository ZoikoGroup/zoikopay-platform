package domain

import "fmt"

// RefundStatus represents the canonical lifecycle of an independent refund aggregate (06-01 §8.3; ADR 0009 §2.5).
type RefundStatus string

const (
	RefundRequested  RefundStatus = "REQUESTED"
	RefundProcessing RefundStatus = "PROCESSING"
	RefundSucceeded  RefundStatus = "SUCCEEDED"
	RefundFailed     RefundStatus = "FAILED"
	RefundUnknown    RefundStatus = "UNKNOWN"
)

// Terminal reports whether no further state transition may occur on the refund.
func (s RefundStatus) Terminal() bool {
	return s == RefundSucceeded || s == RefundFailed
}

// ValidRefundReason reports whether reason is one of the frozen ADR 0009 refund reasons.
func ValidRefundReason(reason string) bool {
	switch reason {
	case "duplicate", "fraudulent", "requested_by_customer", "expired_uncaptured_reversal", "other":
		return true
	}
	return false
}

// Refund models an independent bounded refund aggregate (re_...).
type Refund struct {
	Status   RefundStatus
	Version  int64
	Amount   int64
	Currency string
	Reason   string
}

// RefundDecision is the pure result of creating or observing a refund.
type RefundDecision struct {
	From          RefundStatus
	To            RefundStatus
	Input         string
	NextVersion   int64
	OpResolution  Resolution
	AttemptStatus AttemptStatus
	Emits         []Emit
	Disposition   Disposition
	Case          CaseReason
	Reason        string
	Changed       bool
}

// RequestRefund validates cumulative refund capacity and creates a new refund aggregate.
func RequestRefund(intent Intent, committedRefundedMinor int64, amount int64, reason string) (Refund, error) {
	if intent.Frozen {
		return Refund{}, ErrFrozen
	}
	if intent.Captured <= 0 || (intent.Status != Succeeded && intent.Status != PartiallyCaptured) {
		return Refund{}, fmt.Errorf("%w: only captured payments can be refunded (status=%s)", ErrStateConflict, intent.Status)
	}
	if amount <= 0 {
		return Refund{}, fmt.Errorf("%w: refund amount_minor must be positive", ErrInvalid)
	}
	if !ValidRefundReason(reason) {
		return Refund{}, fmt.Errorf("%w: invalid refund reason %q", ErrInvalid, reason)
	}
	remaining := intent.Captured - committedRefundedMinor
	if amount > remaining {
		return Refund{}, fmt.Errorf("%w: refund %d exceeds remaining refundable %d", ErrInvalid, amount, remaining)
	}
	return Refund{
		Status:   RefundProcessing,
		Version:  1,
		Amount:   amount,
		Currency: intent.Currency,
		Reason:   reason,
	}, nil
}

// ObserveRefund reduces a normalized BC-04 outcome for a refund operation.
func ObserveRefund(r Refund, op Operation, ob Observation) RefundDecision {
	d := RefundDecision{
		From:        r.Status,
		To:          r.Status,
		NextVersion: r.Version,
	}
	keep := func(disp Disposition, reason string, c CaseReason) RefundDecision {
		d.Disposition, d.Reason, d.Case = disp, reason, c
		return d
	}

	if !KnownOutcome(ob.Outcome) {
		return keep(Quarantined, "UNKNOWN_OUTCOME_VALUE", CaseQuarantine)
	}
	switch op.Resolution {
	case ResConflicted:
		return keep(Recorded, "OPERATION_CONFLICTED", "")
	case ResPositive, ResNegative:
		imp := implied(ob.Outcome)
		if imp == "" || imp == op.Resolution {
			return keep(Duplicate, "OPERATION_ALREADY_RESOLVED", "")
		}
		d.OpResolution = ResConflicted
		d.Disposition, d.Reason, d.Case = Conflict, "CONTRADICTS_RESOLVED_REFUND", CaseConflict
		d.Input = "EVIDENCE_CONFLICT"
		d.NextVersion = r.Version + 1
		d.Changed = true
		return d
	}
	if op.Kind != OpRefund {
		return keep(Quarantined, "NOT_A_REFUND_OPERATION", CaseQuarantine)
	}
	if r.Status.Terminal() {
		return keep(IgnoredTerminal, "REFUND_TERMINAL", "")
	}

	switch ob.Outcome {
	case ProviderExecutionSuccess:
		if ob.Amount == nil || *ob.Amount != r.Amount || ob.Currency != r.Currency {
			d.OpResolution = ResConflicted
			d.Disposition, d.Reason, d.Case = Conflict, "EVIDENCE_AMOUNT_OR_CURRENCY_MISMATCH", CaseConflict
			d.Input = "EVIDENCE_CONFLICT"
			d.NextVersion = r.Version + 1
			d.Changed = true
			return d
		}
		d.To = RefundSucceeded
		d.NextVersion = r.Version + 1
		d.Input = string(ob.Outcome)
		d.OpResolution = ResPositive
		d.AttemptStatus = AttemptSucceeded
		d.Emits = []Emit{EmitRefundConfirmed}
		d.Disposition = Applied
		d.Reason = "REFUND_SUCCEEDED"
		d.Changed = true
		return d
	case ProviderDeclinedRetryable, ProviderDeclinedFinal, ProviderNoEffectProven:
		d.To = RefundFailed
		d.NextVersion = r.Version + 1
		d.Input = string(ob.Outcome)
		d.OpResolution = ResNegative
		d.AttemptStatus = AttemptDeclined
		if ob.Outcome == ProviderNoEffectProven {
			d.AttemptStatus = AttemptNoEffect
		}
		d.Disposition = Applied
		d.Reason = "REFUND_FAILED"
		d.Changed = true
		return d
	case ProviderPending:
		if r.Status == RefundProcessing && op.Resolution == ResPending {
			return keep(Recorded, "ALREADY_PROCESSING", "")
		}
		d.To = RefundProcessing
		d.NextVersion = r.Version + 1
		d.Input = string(ob.Outcome)
		d.OpResolution = ResPending
		d.AttemptStatus = AttemptPending
		d.Disposition = Applied
		d.Reason = "REFUND_PENDING"
		d.Changed = true
		return d
	case ProviderOutcomeUnknown:
		if r.Status == RefundUnknown && op.Resolution == ResUnknown {
			return keep(Recorded, "ALREADY_UNKNOWN", "")
		}
		d.To = RefundUnknown
		d.NextVersion = r.Version + 1
		d.Input = string(ob.Outcome)
		d.OpResolution = ResUnknown
		d.AttemptStatus = AttemptUnknown
		d.Emits = []Emit{EmitOutcomeUnknown}
		d.Disposition = Applied
		d.Reason = "REFUND_OUTCOME_UNKNOWN_INQUIRY_REQUIRED"
		d.Changed = true
		return d
	default:
		return keep(Quarantined, "OUTCOME_DOES_NOT_FIT_REFUND", CaseQuarantine)
	}
}
