package app

import (
	"errors"
	"reflect"
	"testing"

	"github.com/zoiko/zoikopay/internal/platform/ids"
)

func TestBulkResentRecordRoundTrips(t *testing.T) {
	for _, b := range []BulkResent{
		{Skipped: 0, Queued: []Resent{}},
		{Skipped: 3, Queued: []Resent{{DeliveryID: "dlv_a", ResendOf: "dlv_b"}, {DeliveryID: "dlv_c", ResendOf: "dlv_d"}}},
	} {
		got, err := ParseBulkResent(b.resource())
		if err != nil || !reflect.DeepEqual(got, b) {
			t.Errorf("round trip of %+v: %+v, %v", b, got, err)
		}
	}
	for _, bad := range []string{"", "x:", "-1:", "2:dlv_a"} {
		if _, err := ParseBulkResent(bad); err == nil {
			t.Errorf("ParseBulkResent(%q) accepted", bad)
		}
	}
}

func TestPageLimits(t *testing.T) {
	if n, after, err := (Page{}).check(ids.Delivery); err != nil || n != DefaultPageSize+1 || after != nil {
		t.Errorf("default page: %d, %v, %v", n, after, err)
	}
	for _, p := range []Page{{Limit: -1}, {Limit: MaxPageSize + 1}, {StartingAfter: "evt_x"}, {StartingAfter: ids.NewPublic(ids.PublicEvent)}} {
		if _, _, err := p.check(ids.Delivery); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("%+v: %v; want ErrInvalidInput", p, err)
		}
	}
	after := ids.NewPublic(ids.Delivery)
	if n, got, err := (Page{Limit: 5, StartingAfter: after}).check(ids.Delivery); err != nil || n != 6 || *got != after {
		t.Errorf("page after: %d, %v, %v", n, got, err)
	}
}

// IN_FLIGHT is a step inside LEASED in the API (45.17); every other status
// is shown as it is.
func TestPublicStatus(t *testing.T) {
	for in, want := range map[string]string{
		"IN_FLIGHT": "LEASED", "LEASED": "LEASED", "QUEUED": "QUEUED", "ACKNOWLEDGED": "ACKNOWLEDGED", "HELD": "HELD",
	} {
		if got := publicStatus(in); got != want {
			t.Errorf("publicStatus(%s) = %s; want %s", in, got, want)
		}
	}
}
