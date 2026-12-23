// Package payment exposes BC-03's public contract types for bounded contexts (ADR 0002).
package payment

import "github.com/zoiko/zoikopay/internal/payment/events"

const (
	TypeAttemptDispatched = events.TypeAttemptDispatched
	TypeOutcomeObserved   = events.TypeOutcomeObserved
)

type (
	AttemptDispatched = events.AttemptDispatched
	OutcomeObserved   = events.OutcomeObserved
)

// SchemaURI returns the canonical JSON Schema URN for a payment CloudEvent type.
func SchemaURI(eventType string) string { return events.SchemaURI(eventType) }
