package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

type noDB struct{}

func (noDB) Begin(context.Context) (pgx.Tx, error) {
	return nil, errors.New("no database in this test")
}

// recorder records which consumer saw which event, in order.
type recorder struct {
	name string
	seen *[]string
	err  error
}

func (r recorder) Publish(_ context.Context, m outbox.Message) error {
	*r.seen = append(*r.seen, r.name+":"+m.EventID)
	return r.err
}

func TestRelayPublisher(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	ctx := context.Background()
	payment := outbox.Message{EventID: "e1", Type: "com.zoiko.pay.payment.intent.created.v1"}
	merchant := outbox.Message{EventID: "e2", Type: "com.zoiko.pay.merchant.merchant.created.v1"}

	pub, err := relayPublisher(log, noDB{}, "TEST", nil, outbox.HTTPPublisher{})
	if err != nil {
		t.Fatal(err)
	}
	if f, ok := pub.(fanOut); !ok || f.intakes["payment"] == nil {
		t.Fatalf("publisher = %#v; want the payment intake in front", pub)
	}

	fan := func(seen *[]string, intakeErr error, http outbox.Publisher) fanOut {
		if http == nil {
			http = recorder{"http", seen, nil}
		}
		return fanOut{intakes: map[string]outbox.Publisher{"payment": recorder{"intake", seen, intakeErr}}, http: http}
	}
	t.Run("a payment event reaches the intake, then the ledger", func(t *testing.T) {
		var seen []string
		if err := fan(&seen, nil, nil).Publish(ctx, payment); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(seen, []string{"intake:e1", "http:e1"}) {
			t.Errorf("seen = %v", seen)
		}
	})
	t.Run("without a payment destination the event reaches the intake but is not published", func(t *testing.T) {
		var seen []string
		err := fan(&seen, nil, outbox.HTTPPublisher{}).Publish(ctx, payment)
		if err == nil || !strings.Contains(err.Error(), "not configured") {
			t.Fatalf("err = %v; want the missing destination, so the relay retries and parks the row", err)
		}
		if !slices.Equal(seen, []string{"intake:e1"}) {
			t.Errorf("seen = %v", seen)
		}
	})
	t.Run("an intake failure is retried before the ledger sees the event", func(t *testing.T) {
		var seen []string
		boom := errors.New("boom")
		if err := fan(&seen, boom, nil).Publish(ctx, payment); !errors.Is(err, boom) {
			t.Fatalf("err = %v; want boom", err)
		}
		if !slices.Equal(seen, []string{"intake:e1"}) {
			t.Errorf("seen = %v", seen)
		}
	})
	t.Run("a ledger failure fails the publish, so the row is retried", func(t *testing.T) {
		var seen []string
		boom := errors.New("boom")
		if err := fan(&seen, nil, recorder{"http", &seen, boom}).Publish(ctx, payment); !errors.Is(err, boom) {
			t.Fatalf("err = %v; want boom", err)
		}
	})
	t.Run("other domains go to HTTP only, as before", func(t *testing.T) {
		var seen []string
		if err := fan(&seen, nil, nil).Publish(ctx, merchant); err != nil {
			t.Fatal(err)
		}
		if !slices.Equal(seen, []string{"http:e2"}) {
			t.Errorf("seen = %v", seen)
		}
	})

	if _, err := relayPublisher(log, nil, "TEST", nil, outbox.HTTPPublisher{}); !errors.Is(err, errRelayConfig) {
		t.Errorf("no pool: %v; want errRelayConfig", err)
	}
	for _, env := range []string{"", "staging"} {
		if _, err := relayPublisher(log, noDB{}, env, nil, outbox.HTTPPublisher{}); !errors.Is(err, errRelayConfig) {
			t.Errorf("environment %q: %v; want errRelayConfig", env, err)
		}
	}
}
