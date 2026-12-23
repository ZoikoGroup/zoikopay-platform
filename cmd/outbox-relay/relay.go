package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"slices"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

// intakeRoutes are the event domains also delivered into a consuming module's
// intake tables in this database (ADR 0002 §3: PostgreSQL stands in for the
// broker). Payment events reach BC-09 for merchant webhooks (OPEN_QUESTIONS
// Q45 45.14). Add a route when another module consumes another domain.
var intakeRoutes = map[string]string{"payment": "notify"}

var errRelayConfig = errors.New("outbox relay configuration")

// checkEnvironment refuses an environment the intake cannot record: envelopes
// do not carry one, so the relay's own is written with each intake row.
func checkEnvironment(env string) error {
	if env != "TEST" && env != "LIVE" {
		return fmt.Errorf("%w: ZP_ENVIRONMENT must be TEST or LIVE", errRelayConfig)
	}
	return nil
}

// fanOut is the relay's publisher. Each outbox row has one published_at, so
// only one worker may claim it, and every consumer of an event is served by
// that one publish: the domain's intake first, then its HTTP destination. The
// row is published only when both succeed. A domain without an HTTP
// destination fails as it does without an intake (errNoDestination), so the
// row is retried and then parked rather than published to the intake alone.
// The intake ignores a repeated event ID, so those retries are safe. A domain
// without an intake goes to HTTP only, as before.
type fanOut struct {
	intakes map[string]outbox.Publisher // by event domain
	http    outbox.Publisher
}

func (f fanOut) Publish(ctx context.Context, m outbox.Message) error {
	domain := outbox.EventDomain(m.Type)
	if intake, ok := f.intakes[domain]; ok {
		if err := intake.Publish(ctx, m); err != nil {
			return fmt.Errorf("%s intake: %w", domain, err)
		}
	}
	return f.http.Publish(ctx, m)
}

// relayPublisher puts the intakes in front of the HTTP publisher.
func relayPublisher(log *slog.Logger, pool db.Beginner, env string, destinations map[string]string, http outbox.Publisher) (outbox.Publisher, error) {
	if pool == nil {
		return nil, fmt.Errorf("%w: no database pool", errRelayConfig)
	}
	if err := checkEnvironment(env); err != nil {
		return nil, err
	}
	f := fanOut{intakes: map[string]outbox.Publisher{}, http: http}
	for _, domain := range slices.Sorted(maps.Keys(intakeRoutes)) {
		pub := outbox.IntakePublisher{Pool: pool, Schema: intakeRoutes[domain], Environment: env}
		if err := pub.Check(); err != nil {
			return nil, fmt.Errorf("%w: %w", errRelayConfig, err)
		}
		f.intakes[domain] = pub
		if _, ok := destinations[domain]; ok {
			log.Info("outbox intake on", "domain", domain, "intake", intakeRoutes[domain], "environment", env)
		} else {
			log.Warn("outbox intake on, but no HTTP destination: these events reach the intake and are then retried and parked, not published",
				"domain", domain, "intake", intakeRoutes[domain], "environment", env, "setting", "ZP_OUTBOX_DESTINATIONS")
		}
	}
	return f, nil
}
