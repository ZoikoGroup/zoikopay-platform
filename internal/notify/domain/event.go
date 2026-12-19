package domain

import (
	"encoding/json"
	"fmt"
	"time"
)

// TestEventType is the type of an endpoint test event. Provisional
// (OPEN_QUESTIONS Q45 45.9): the public catalog waits for the lead (45.L1),
// so the name lives only here.
const TestEventType = "webhook_endpoint.test"

// SchemaVersion of the public event envelope (04-07 §5).
const SchemaVersion = "1.0"

// testEvent is the public body of a test event: minimal, no aggregate_version
// (45.10), clearly marked as simulated (04-10 §14).
type testEvent struct {
	ID            string   `json:"id"`
	Type          string   `json:"type"`
	SchemaVersion string   `json:"schema_version"`
	APIVersion    string   `json:"api_version"`
	OccurredAt    string   `json:"occurred_at"`
	Environment   string   `json:"environment"`
	Simulated     bool     `json:"simulated"`
	Data          testData `json:"data"`
}

type testData struct {
	Object string `json:"object"`
	ID     string `json:"id"`
}

// TestEventBody returns the exact bytes of a test event for an endpoint.
// They are stored once and sent unchanged on every attempt.
func TestEventBody(eventID, endpointID, apiVersion, environment string, occurred time.Time) ([]byte, error) {
	if !signedID.MatchString(eventID) || !signedID.MatchString(endpointID) || apiVersion == "" {
		return nil, fmt.Errorf("%w: test event identity", ErrSigningInput)
	}
	env := map[string]string{"TEST": "test", "LIVE": "live"}[environment]
	if env == "" {
		return nil, fmt.Errorf("%w: environment %q", ErrSigningInput, environment)
	}
	return json.Marshal(testEvent{
		ID: eventID, Type: TestEventType, SchemaVersion: SchemaVersion, APIVersion: apiVersion,
		OccurredAt: occurred.UTC().Format(time.RFC3339), Environment: env, Simulated: true,
		Data: testData{Object: "webhook_endpoint", ID: endpointID},
	})
}
