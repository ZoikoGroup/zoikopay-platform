package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"testing"

	"github.com/jackc/pgx/v5"
)

type noDB struct{}

func (noDB) Begin(context.Context) (pgx.Tx, error) {
	return nil, errors.New("no database in this test")
}

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestRelayWorkers(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	ws, err := relayWorkers(log, noDB{}, env(map[string]string{envEnvironment: "TEST", envTick: "250ms"}))
	if err != nil || len(ws) != 1 || ws[0].Name != "payment-to-notify" || ws[0].Interval.String() != "250ms" {
		t.Fatalf("workers = %+v, %v", ws, err)
	}
	for name, m := range map[string]map[string]string{
		"no environment":  {},
		"bad environment": {envEnvironment: "staging"},
		"bad tick":        {envEnvironment: "TEST", envTick: "0s"},
	} {
		if _, err := relayWorkers(log, noDB{}, env(m)); !errors.Is(err, errRelayConfig) {
			t.Errorf("%s: %v; want errRelayConfig", name, err)
		}
	}
	if _, err := relayWorkers(log, nil, env(map[string]string{envEnvironment: "TEST"})); !errors.Is(err, errRelayConfig) {
		t.Errorf("no pool: %v; want errRelayConfig", err)
	}
}
