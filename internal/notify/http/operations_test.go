package http

import (
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/app"
)

// An abandoned attempt (its worker stopped mid-send, 45.G3) is shown as a
// plain no_answer: ABANDONED is not one of the public transport errors.
func TestWireDeliveryShowsOnlyPublicTransportErrors(t *testing.T) {
	at := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	name := func(s string) *string { return &s }
	d := wireDelivery(app.DeliveryView{
		DeliveryID: "dlv_1", Status: "RETRY_SCHEDULED", ExpiresAt: at, CreatedAt: at,
		AttemptList: []app.AttemptView{
			{AttemptID: "dlat_1", Number: 1, StartedAt: at, FinishedAt: at, Outcome: "NO_ANSWER", TransportError: name("ABANDONED")},
			{AttemptID: "dlat_2", Number: 2, StartedAt: at, FinishedAt: at, Outcome: "NO_ANSWER", TransportError: name("TIMEOUT")},
		},
	})
	list := *d.Attempts
	if list[0].Outcome != "no_answer" || list[0].TransportError != nil {
		t.Errorf("abandoned attempt on the wire: outcome %q, transport %v; want no_answer and none", list[0].Outcome, list[0].TransportError)
	}
	if list[1].TransportError == nil || *list[1].TransportError != "timeout" {
		t.Errorf("timed-out attempt on the wire: transport %v; want timeout", list[1].TransportError)
	}
}
