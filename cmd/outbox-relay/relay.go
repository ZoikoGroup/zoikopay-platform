package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/bootstrap"
	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

const (
	// envEnvironment is the deployment's environment, TEST or LIVE. It is
	// required: envelopes do not carry one, and the intake records it.
	envEnvironment = "ZP_ENVIRONMENT"
	// envTick is how often each outbox is polled.
	envTick = "ZP_RELAY_TICK"
)

const defaultTick = time.Second

// route is one relayed outbox and where its events go.
type route struct {
	from string // schema whose outbox_events are relayed
	to   string // consuming schema with event_intake and intake_queue
}

// routes are the relayed outboxes: payment events reach BC-09 for merchant
// webhooks (45.14). Add a route when another consumer needs another outbox.
var routes = []route{{from: "payment", to: "notify"}}

var errRelayConfig = errors.New("outbox relay configuration")

// relayWorkers returns one worker per route.
func relayWorkers(log *slog.Logger, pool db.Beginner, getenv func(string) string) ([]bootstrap.Worker, error) {
	if pool == nil {
		return nil, fmt.Errorf("%w: no database pool", errRelayConfig)
	}
	env := getenv(envEnvironment)
	tick := defaultTick
	if v := getenv(envTick); v != "" {
		var err error
		if tick, err = time.ParseDuration(v); err != nil || tick <= 0 {
			return nil, fmt.Errorf("%w: %s must be a positive duration such as 1s", errRelayConfig, envTick)
		}
	}
	var out []bootstrap.Worker
	for _, r := range routes {
		pub := outbox.IntakePublisher{Pool: pool, Schema: r.to, Environment: env}
		if err := pub.Check(); err != nil {
			return nil, fmt.Errorf("%w: %s: %w", errRelayConfig, envEnvironment, err)
		}
		relay := outbox.Relay{Pool: pool, Schema: r.from, Publisher: pub}
		name := r.from + "-to-" + r.to
		out = append(out, bootstrap.Worker{
			Name:     name,
			Interval: tick,
			Tick: func(ctx context.Context) error {
				st, err := relay.RunOnce(ctx)
				if st != (outbox.Stats{}) {
					log.Info("outbox relayed", "route", name, "published", st.Published, "failed", st.Failed, "parked", st.Parked)
				}
				return err
			},
		})
		log.Info("outbox relay on", "route", name, "environment", env, "tick", tick.String())
	}
	return out, nil
}
