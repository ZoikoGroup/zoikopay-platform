package domain

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// OutcomeClass is how one delivery attempt ended (04-07 §9; OPEN_QUESTIONS Q45 45.4).
type OutcomeClass string

// Attempt outcomes.
const (
	// OutcomeAcknowledged: a 2xx. Receipt by the endpoint only; never a payment or settlement fact (WH-INV-21).
	OutcomeAcknowledged OutcomeClass = "ACKNOWLEDGED"
	// OutcomeRetryable: 408, 425, 429 or 5xx.
	OutcomeRetryable OutcomeClass = "RETRYABLE"
	// OutcomeNoAnswer: timeout, reset or no response. Whether the endpoint got
	// it is unknown, which is not a failure: the same delivery is retried.
	OutcomeNoAnswer OutcomeClass = "NO_ANSWER"
	// OutcomeRedirect: a 3xx. Redirects are never followed; a configuration fault.
	OutcomeRedirect OutcomeClass = "REDIRECT_REFUSED"
	// OutcomeRejected: any other status (400, 401, 403, 404, 405, 409, 410, 413, 415, 422, ...). Not retried.
	OutcomeRejected OutcomeClass = "REJECTED"
	// OutcomeBlocked: nothing was sent, or the connection was refused for
	// safety: unsafe URL, DNS or address, or a TLS failure. Not retried.
	OutcomeBlocked OutcomeClass = "EGRESS_BLOCKED"
)

// Transport is a failure below HTTP.
type Transport int

// Transport failures.
const (
	TransportTimeout Transport = iota + 1 // no answer within the time limit
	TransportConnect                      // connection refused or reset
	TransportTLS                          // certificate or handshake failure
	TransportUnsafe                       // the egress policy refused the URL, DNS answer or address
	// TransportAbandoned: the worker stopped after it started the attempt and
	// before it wrote the outcome. Whether the endpoint got it is unknown.
	TransportAbandoned
)

// ClassifyStatus maps an HTTP status code to its outcome (04-07 §9 table).
func ClassifyStatus(code int) OutcomeClass {
	switch {
	case code >= 200 && code <= 299:
		return OutcomeAcknowledged
	case code >= 300 && code <= 399:
		return OutcomeRedirect
	case code == 408 || code == 425 || code == 429 || (code >= 500 && code <= 599):
		return OutcomeRetryable
	default:
		return OutcomeRejected
	}
}

// ClassifyTransport maps a failure below HTTP to its outcome.
func ClassifyTransport(t Transport) OutcomeClass {
	switch t {
	case TransportTimeout, TransportConnect, TransportAbandoned:
		return OutcomeNoAnswer
	default:
		return OutcomeBlocked
	}
}

// DeliveryStatus is the state of one logical delivery of one event to one endpoint (04-07 §9).
type DeliveryStatus string

// Delivery states.
const (
	DeliveryQueued DeliveryStatus = "QUEUED"
	DeliveryLeased DeliveryStatus = "LEASED"
	// DeliveryInFlight: the attempt's start is written and the request is
	// being sent (04-07 §9). Shown publicly as LEASED (45.17).
	DeliveryInFlight       DeliveryStatus = "IN_FLIGHT"
	DeliveryAcknowledged   DeliveryStatus = "ACKNOWLEDGED"
	DeliveryRetryScheduled DeliveryStatus = "RETRY_SCHEDULED"
	DeliveryQuarantined    DeliveryStatus = "QUARANTINED"
	DeliveryExhausted      DeliveryStatus = "EXHAUSTED"
	DeliveryHeld           DeliveryStatus = "HELD"
)

// Public is the status the API shows: IN_FLIGHT is a step inside LEASED there
// (OPEN_QUESTIONS Q45 45.17), so the public contract keeps its states.
func (s DeliveryStatus) Public() DeliveryStatus {
	if s == DeliveryInFlight {
		return DeliveryLeased
	}
	return s
}

// Final reports whether no further attempt is made without an explicit resend.
func (s DeliveryStatus) Final() bool {
	return s == DeliveryAcknowledged || s == DeliveryQuarantined || s == DeliveryExhausted
}

// Schedule is a finite retry budget (WH-INV-18).
type Schedule struct {
	// Delays[i] is the nominal wait before attempt i+1, counted from the end of
	// the previous attempt; Delays[0] is 0 (send at once). len(Delays) is the
	// maximum number of attempts.
	Delays []time.Duration
	// Jitter adds a random 0..Jitter fraction to each wait.
	Jitter float64
	// TTL is the hard limit from the delivery's creation; no attempt starts after it.
	TTL time.Duration
}

// StandardSchedule is the 04-07 §9 proposal adopted by Q45 45.4: 10 attempts,
// 0–20 % jitter, 24 hours.
func StandardSchedule() Schedule {
	m := time.Minute
	return Schedule{
		Delays: []time.Duration{0, 1 * m, 5 * m, 15 * m, 30 * m, 60 * m, 120 * m, 180 * m, 240 * m, 360 * m},
		Jitter: 0.2,
		TTL:    24 * time.Hour,
	}
}

// ErrSchedule is returned for a schedule that is not a finite, bounded budget.
var ErrSchedule = errors.New("invalid retry schedule")

// maxAttempts caps any configured schedule.
const maxAttempts = 20

// Validate checks the schedule is a finite budget: 1–20 attempts, the first
// at once, waits not negative, jitter 0–20 %, a positive TTL no longer than 24 hours.
func (s Schedule) Validate() error {
	if len(s.Delays) == 0 || len(s.Delays) > maxAttempts || s.Delays[0] != 0 {
		return fmt.Errorf("%w: 1 to %d attempts, the first at once", ErrSchedule, maxAttempts)
	}
	for _, d := range s.Delays {
		if d < 0 {
			return fmt.Errorf("%w: negative wait", ErrSchedule)
		}
	}
	if s.Jitter < 0 || s.Jitter > 0.2 {
		return fmt.Errorf("%w: jitter must be 0 to 0.2", ErrSchedule)
	}
	if s.TTL <= 0 || s.TTL > 24*time.Hour {
		return fmt.Errorf("%w: TTL must be positive and at most 24h", ErrSchedule)
	}
	return nil
}

// ParseDelays reads a configured list such as "0s,2s,5s" (the fast TEST schedule, 45.4).
func ParseDelays(list string) ([]time.Duration, error) {
	var out []time.Duration
	for _, f := range strings.Split(list, ",") {
		d, err := time.ParseDuration(strings.TrimSpace(f))
		if err != nil {
			return nil, fmt.Errorf("%w: %q", ErrSchedule, f)
		}
		out = append(out, d)
	}
	return out, nil
}

// Next is what follows an attempt.
type Next struct {
	Status DeliveryStatus
	DueAt  time.Time // set for DeliveryRetryScheduled
}

// After decides what follows attempt number `attempt` (1-based) that ended at
// `finished` with outcome `class`, for a delivery created at `created`.
// retryAfter is the endpoint's Retry-After (0 if none); it is honored only
// inside the TTL. rnd returns a value in [0, 1) for jitter.
func (s Schedule) After(class OutcomeClass, attempt int, created, finished time.Time, retryAfter time.Duration, rnd func() float64) Next {
	switch class {
	case OutcomeAcknowledged:
		return Next{Status: DeliveryAcknowledged}
	case OutcomeRetryable, OutcomeNoAnswer:
	default:
		return Next{Status: DeliveryQuarantined}
	}
	deadline := created.Add(s.TTL)
	if attempt >= len(s.Delays) || !finished.Before(deadline) {
		return Next{Status: DeliveryExhausted}
	}
	wait := s.Delays[attempt]
	if s.Jitter > 0 && rnd != nil {
		r := rnd()
		if r < 0 || r >= 1 {
			r = 0
		}
		wait += time.Duration(float64(wait) * s.Jitter * r)
	}
	if retryAfter > wait {
		wait = retryAfter
	}
	due := finished.Add(wait)
	if due.After(deadline) {
		due = deadline
	}
	return Next{Status: DeliveryRetryScheduled, DueAt: due}
}
