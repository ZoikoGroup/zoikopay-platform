package outbox_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/outbox"
)

// noDB is a pool for tests that must be refused before any database work.
type noDB struct{}

func (noDB) Begin(context.Context) (pgx.Tx, error) {
	return nil, errors.New("the database must not be reached")
}

func TestIntakePublisherConfig(t *testing.T) {
	for name, p := range map[string]outbox.IntakePublisher{
		"no pool":         {Schema: "notify", Environment: "TEST"},
		"no schema":       {Pool: noDB{}, Environment: "TEST"},
		"no environment":  {Pool: noDB{}, Schema: "notify"},
		"bad environment": {Pool: noDB{}, Schema: "notify", Environment: "test"},
	} {
		if err := p.Check(); !errors.Is(err, outbox.ErrIntakeConfig) {
			t.Errorf("%s: %v; want ErrIntakeConfig", name, err)
		}
		if err := p.Publish(context.Background(), outbox.Message{}); !errors.Is(err, outbox.ErrIntakeConfig) {
			t.Errorf("%s publish: %v; want ErrIntakeConfig", name, err)
		}
	}
}

func TestIntakePublisherRefusesBadEnvelopesBeforeTheDatabase(t *testing.T) {
	p := outbox.IntakePublisher{Pool: noDB{}, Schema: "notify", Environment: "TEST"}
	good := validEvent()
	b, err := json.Marshal(good)
	if err != nil {
		t.Fatal(err)
	}
	invalid := validEvent()
	invalid.TenantID = ""
	ib, _ := json.Marshal(invalid)
	for name, m := range map[string]outbox.Message{
		"not JSON":          {EventID: good.ID, Type: good.Type, AggregateID: good.AggregateID, Envelope: []byte("{")},
		"invalid envelope":  {EventID: good.ID, Type: good.Type, AggregateID: good.AggregateID, Envelope: ib},
		"another event ID":  {EventID: "019b95b1-28f1-7f02-a7c7-140000000099", Type: good.Type, AggregateID: good.AggregateID, Envelope: b},
		"another type":      {EventID: good.ID, Type: "com.zoiko.pay.payment.capture.confirmed.v1", AggregateID: good.AggregateID, Envelope: b},
		"another aggregate": {EventID: good.ID, Type: good.Type, AggregateID: "pi_2", Envelope: b},
	} {
		if err := p.Publish(context.Background(), m); !errors.Is(err, outbox.ErrInvalidEvent) {
			t.Errorf("%s: %v; want ErrInvalidEvent", name, err)
		}
	}
}
