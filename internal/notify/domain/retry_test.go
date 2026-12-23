package domain

import (
	"errors"
	"testing"
	"time"
)

func TestClassifyEveryStatus(t *testing.T) {
	for code := 100; code <= 599; code++ {
		got := ClassifyStatus(code)
		var want OutcomeClass
		switch {
		case code >= 200 && code < 300:
			want = OutcomeAcknowledged
		case code >= 300 && code < 400:
			want = OutcomeRedirect
		case code == 408 || code == 425 || code == 429 || code >= 500:
			want = OutcomeRetryable
		default:
			want = OutcomeRejected
		}
		if got != want {
			t.Errorf("%d: %s, want %s", code, got, want)
		}
	}
	// 04-07 §9 named codes.
	for _, c := range []int{400, 401, 403, 404, 405, 409, 410, 413, 415, 422} {
		if ClassifyStatus(c) != OutcomeRejected {
			t.Errorf("%d must not be retried", c)
		}
	}
	for _, c := range []int{202, 204} {
		if ClassifyStatus(c) != OutcomeAcknowledged {
			t.Errorf("%d is a receipt", c)
		}
	}
	for _, c := range []int{0, -1, 600, 999} {
		if ClassifyStatus(c) != OutcomeRejected {
			t.Errorf("unexpected %d must not be retried blindly", c)
		}
	}
}

func TestInFlightIsPubliclyLeased(t *testing.T) {
	if DeliveryInFlight.Public() != DeliveryLeased || DeliveryInFlight.Final() {
		t.Error("IN_FLIGHT is shown as LEASED (45.17) and is not final")
	}
	for _, s := range []DeliveryStatus{DeliveryQueued, DeliveryLeased, DeliveryAcknowledged, DeliveryRetryScheduled, DeliveryQuarantined, DeliveryExhausted, DeliveryHeld} {
		if s.Public() != s {
			t.Errorf("%s is shown as %s", s, s.Public())
		}
	}
}

func TestClassifyTransport(t *testing.T) {
	want := map[Transport]OutcomeClass{
		TransportTimeout: OutcomeNoAnswer, // unknown, not failed
		TransportConnect: OutcomeNoAnswer,
		TransportTLS:     OutcomeBlocked,
		TransportUnsafe:  OutcomeBlocked,
		// A worker stopped mid-send: whether it arrived is unknown, so it is retried.
		TransportAbandoned: OutcomeNoAnswer,
	}
	for tr, w := range want {
		if got := ClassifyTransport(tr); got != w {
			t.Errorf("%d: %s, want %s", tr, got, w)
		}
	}
}

func TestStandardScheduleIs0407Proposal(t *testing.T) {
	s := StandardSchedule()
	if err := s.Validate(); err != nil {
		t.Fatal(err)
	}
	mins := []time.Duration{0, 1, 5, 15, 30, 60, 120, 180, 240, 360}
	if len(s.Delays) != 10 || s.Jitter != 0.2 || s.TTL != 24*time.Hour {
		t.Fatalf("%+v", s)
	}
	for i, m := range mins {
		if s.Delays[i] != m*time.Minute {
			t.Fatalf("attempt %d waits %s", i+1, s.Delays[i])
		}
	}
}

func TestAfter(t *testing.T) {
	s := StandardSchedule()
	created := time.Date(2026, 12, 19, 0, 0, 0, 0, time.UTC)
	zero := func() float64 { return 0 }
	almostOne := func() float64 { return 0.999999 }

	if n := s.After(OutcomeAcknowledged, 3, created, created, 0, zero); n.Status != DeliveryAcknowledged {
		t.Fatalf("ack: %+v", n)
	}
	for _, c := range []OutcomeClass{OutcomeRejected, OutcomeRedirect, OutcomeBlocked} {
		if n := s.After(c, 1, created, created, 0, zero); n.Status != DeliveryQuarantined {
			t.Fatalf("%s: %+v", c, n)
		}
	}
	// No answer is retried like a 5xx (unknown is not failed).
	for _, c := range []OutcomeClass{OutcomeRetryable, OutcomeNoAnswer} {
		n := s.After(c, 1, created, created.Add(time.Second), 0, zero)
		if n.Status != DeliveryRetryScheduled || !n.DueAt.Equal(created.Add(time.Second+time.Minute)) {
			t.Fatalf("%s after attempt 1: %+v", c, n)
		}
	}
	// Jitter stays within 0–20 %.
	n := s.After(OutcomeRetryable, 2, created, created, 0, almostOne)
	if d := n.DueAt.Sub(created); d < 5*time.Minute || d > 6*time.Minute {
		t.Fatalf("jittered wait %s", d)
	}
	// Retry-After is honored, but never past the 24-hour limit.
	if n := s.After(OutcomeRetryable, 1, created, created, 2*time.Hour, zero); !n.DueAt.Equal(created.Add(2 * time.Hour)) {
		t.Fatalf("retry-after: %+v", n)
	}
	late := created.Add(23 * time.Hour)
	if n := s.After(OutcomeRetryable, 9, created, late, 0, zero); !n.DueAt.Equal(created.Add(24 * time.Hour)) {
		t.Fatalf("capped at the limit: %+v", n)
	}
	if n := s.After(OutcomeRetryable, 1, created, created.Add(24*time.Hour), 0, zero); n.Status != DeliveryExhausted {
		t.Fatalf("past the limit: %+v", n)
	}
	if n := s.After(OutcomeNoAnswer, 10, created, created.Add(time.Hour), 0, zero); n.Status != DeliveryExhausted {
		t.Fatalf("after the tenth attempt: %+v", n)
	}
	// A bad random source cannot stretch the wait.
	if n := s.After(OutcomeRetryable, 1, created, created, 0, func() float64 { return 7 }); !n.DueAt.Equal(created.Add(time.Minute)) {
		t.Fatalf("bad rnd: %+v", n)
	}
	// The whole standard budget fits in 24 hours even at full jitter.
	at := created
	for attempt := 1; attempt < 10; attempt++ {
		n := s.After(OutcomeNoAnswer, attempt, created, at, 0, almostOne)
		if n.Status != DeliveryRetryScheduled {
			t.Fatalf("attempt %d: %+v", attempt, n)
		}
		at = n.DueAt
	}
	if at.Sub(created) > 21*time.Hour {
		t.Fatalf("tenth attempt at %s", at.Sub(created))
	}
}

func TestScheduleValidation(t *testing.T) {
	fast, err := ParseDelays("0s, 2s,5s")
	if err != nil || len(fast) != 3 || fast[1] != 2*time.Second {
		t.Fatalf("parse: %v %v", fast, err)
	}
	if err := (Schedule{Delays: fast, TTL: time.Minute}).Validate(); err != nil {
		t.Fatalf("fast TEST schedule: %v", err)
	}
	if _, err := ParseDelays("0s,soon"); !errors.Is(err, ErrSchedule) {
		t.Fatal("garbage accepted")
	}
	many := make([]time.Duration, 21)
	for name, s := range map[string]Schedule{
		"empty":           {TTL: time.Hour},
		"first not now":   {Delays: []time.Duration{time.Second}, TTL: time.Hour},
		"negative":        {Delays: []time.Duration{0, -time.Second}, TTL: time.Hour},
		"too many":        {Delays: many, TTL: time.Hour},
		"jitter too high": {Delays: []time.Duration{0}, Jitter: 0.5, TTL: time.Hour},
		"no TTL":          {Delays: []time.Duration{0}},
		"TTL over 24h":    {Delays: []time.Duration{0}, TTL: 25 * time.Hour},
	} {
		if err := s.Validate(); !errors.Is(err, ErrSchedule) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if !DeliveryAcknowledged.Final() || !DeliveryExhausted.Final() || !DeliveryQuarantined.Final() || DeliveryRetryScheduled.Final() || DeliveryHeld.Final() {
		t.Error("final states")
	}
}
