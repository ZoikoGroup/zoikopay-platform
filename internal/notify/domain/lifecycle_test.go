package domain

import (
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func TestEndpointTransitions(t *testing.T) {
	pending := NewEndpoint()
	active := Endpoint{Status: EndpointActive, Verified: true}
	disabledVerified := Endpoint{Status: EndpointDisabled, Verified: true}
	disabledUnverified := Endpoint{Status: EndpointDisabled}
	suspended := Endpoint{Status: EndpointSuspended}
	revoked := Endpoint{Status: EndpointRevoked}

	cases := []struct {
		name string
		from Endpoint
		ev   EndpointEvent
		want Endpoint
		err  bool
	}{
		{"a new endpoint waits for verification (45.5)", pending, Verified, active, false},
		{"verified again stays active", active, Verified, active, false},
		{"a suspended endpoint resumes only by verification", suspended, Verified, active, false},
		{"no test reaches a paused endpoint", disabledVerified, Verified, Endpoint{}, true},
		{"pause an active endpoint", active, Disable, disabledVerified, false},
		{"pause a pending endpoint", pending, Disable, disabledUnverified, false},
		{"pause a suspended endpoint", suspended, Disable, disabledUnverified, false},
		{"pause twice", disabledVerified, Disable, Endpoint{}, true},
		{"resume a verified endpoint", disabledVerified, Enable, active, false},
		{"resume an unverified endpoint needs verification", disabledUnverified, Enable, pending, false},
		{"enable an active endpoint", active, Enable, Endpoint{}, true},
		{"suspend an active endpoint, which loses verification", active, Suspend, suspended, false},
		{"suspend a pending endpoint", pending, Suspend, Endpoint{}, true},
		{"a new URL needs verification", active, URLChanged, pending, false},
		{"a new URL on a paused endpoint stays paused, unverified", disabledVerified, URLChanged, disabledUnverified, false},
		{"delete", active, Revoke, revoked, false},
		{"revoked is terminal: verify", revoked, Verified, Endpoint{}, true},
		{"revoked is terminal: enable", revoked, Enable, Endpoint{}, true},
		{"revoked is terminal: revoke", revoked, Revoke, Endpoint{}, true},
	}
	for _, c := range cases {
		got, err := c.from.Apply(c.ev)
		if c.err {
			if !errors.Is(err, ErrTransition) {
				t.Errorf("%s: err = %v, want ErrTransition", c.name, err)
			}
			continue
		}
		if err != nil || got != c.want {
			t.Errorf("%s: got %+v, %v; want %+v", c.name, got, err, c.want)
		}
	}
	if pending.ReceivesEvents() || !pending.ReceivesTests() || !active.ReceivesEvents() || disabledVerified.ReceivesTests() ||
		suspended.ReceivesEvents() || !suspended.ReceivesTests() || revoked.ReceivesTests() {
		t.Error("who receives what is wrong")
	}
}

func states(keys []Key) map[string]KeyState {
	out := map[string]KeyState{}
	for _, k := range keys {
		out[k.ID] = k.State
	}
	return out
}

func TestTwoPhaseRoll(t *testing.T) {
	t0 := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	keys := NewKeyring("kid_a", t0)
	if k, ok := SigningKey(keys); !ok || k.ID != "kid_a" {
		t.Fatal("a new endpoint signs with its first key")
	}
	keys, err := StartRoll(keys, "kid_b", t0.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if k, _ := SigningKey(keys); k.ID != "kid_a" {
		t.Fatal("signing must stay on the ACTIVE key until the switch (45.3)")
	}
	if _, err := StartRoll(keys, "kid_c", t0); !errors.Is(err, ErrRollPending) {
		t.Fatalf("second roll: %v", err)
	}
	if _, err := ActivateNext(keys, false); !errors.Is(err, ErrNotConfirmed) {
		t.Fatalf("switch without a confirmed test: %v", err)
	}
	keys, err = ActivateNext(keys, true)
	if err != nil {
		t.Fatal(err)
	}
	if s := states(keys); s["kid_a"] != KeyRetired || s["kid_b"] != KeyActive {
		t.Fatalf("after switch: %v", s)
	}
	if _, err := ActivateNext(keys, true); !errors.Is(err, ErrNoRoll) {
		t.Fatalf("switch without a roll: %v", err)
	}
}

func TestNextKeyExpiresAfterTheOverlap(t *testing.T) {
	t0 := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	keys, _ := StartRoll(NewKeyring("kid_a", t0), "kid_b", t0)
	if _, _, err := ExpireNext(keys, t0, 0); !errors.Is(err, ErrKeyring) {
		t.Fatal("an overlap limit must be configured")
	}
	same, changed, err := ExpireNext(keys, t0.Add(59*time.Minute), time.Hour)
	if err != nil || changed || states(same)["kid_b"] != KeyNext {
		t.Fatalf("inside the overlap: %v %v %v", states(same), changed, err)
	}
	gone, changed, err := ExpireNext(keys, t0.Add(time.Hour), time.Hour)
	if err != nil || !changed || states(gone)["kid_b"] != KeyRevoked || states(gone)["kid_a"] != KeyActive {
		t.Fatalf("after the overlap: %v %v %v", states(gone), changed, err)
	}
}

// A key signs only while it may (04-07 WH-INV-13): ACTIVE always; NEXT only
// for its own roll test and only inside the overlap; RETIRED and REVOKED never.
func TestCanSign(t *testing.T) {
	t0 := time.Date(2026, 12, 23, 10, 0, 0, 0, time.UTC)
	cases := []struct {
		state    KeyState
		rollTest bool
		age      time.Duration
		want     bool
	}{
		{KeyActive, false, 0, true},
		{KeyActive, true, 0, true},
		{KeyActive, false, 48 * time.Hour, true},
		{KeyNext, true, 0, true},
		{KeyNext, true, 59 * time.Minute, true},
		{KeyNext, true, time.Hour, false}, // expired: the overlap ran out
		{KeyNext, false, 0, false},        // a NEXT key never signs events
		{KeyRetired, false, 0, false},
		{KeyRetired, true, 0, false},
		{KeyRevoked, false, 0, false},
		{KeyRevoked, true, 0, false},
		{KeyState("UNKNOWN"), false, 0, false},
	}
	for _, c := range cases {
		k := Key{ID: "kid_a", State: c.state, CreatedAt: t0}
		if got := CanSign(k, c.rollTest, t0.Add(c.age), time.Hour); got != c.want {
			t.Errorf("CanSign(%s, rollTest=%v, age %s) = %v; want %v", c.state, c.rollTest, c.age, got, c.want)
		}
	}
}

func TestEmergencyRollAndRevokeAll(t *testing.T) {
	t0 := time.Date(2026, 12, 19, 10, 0, 0, 0, time.UTC)
	keys, _ := StartRoll(NewKeyring("kid_a", t0), "kid_b", t0)
	keys, err := EmergencyRoll(keys, "kid_c", t0)
	if err != nil {
		t.Fatal(err)
	}
	if s := states(keys); s["kid_a"] != KeyRevoked || s["kid_b"] != KeyRevoked || s["kid_c"] != KeyActive {
		t.Fatalf("emergency: %v", s)
	}
	for _, k := range RevokeAll(keys) {
		if k.State != KeyRevoked {
			t.Fatalf("revoke all: %+v", k)
		}
	}
}

func TestKeyringInvariants(t *testing.T) {
	t0 := time.Now()
	for name, keys := range map[string][]Key{
		"two active":          {{ID: "a", State: KeyActive}, {ID: "b", State: KeyActive}},
		"two next":            {{ID: "a", State: KeyActive}, {ID: "b", State: KeyNext}, {ID: "c", State: KeyNext}},
		"next without active": {{ID: "a", State: KeyRetired}, {ID: "b", State: KeyNext}},
		"duplicate id":        {{ID: "a", State: KeyActive}, {ID: "a", State: KeyRetired}},
		"unknown state":       {{ID: "a", State: "ROTATING"}},
	} {
		if err := CheckKeyring(keys); !errors.Is(err, ErrKeyring) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, err := StartRoll([]Key{{ID: "a", State: KeyRetired, CreatedAt: t0}}, "b", t0); !errors.Is(err, ErrKeyring) {
		t.Error("a roll needs an active key")
	}
}

func TestTestEventBody(t *testing.T) {
	at := time.Date(2026, 12, 19, 10, 0, 0, 0, time.FixedZone("IST", 19800))
	body, err := TestEventBody("evt_1", "we_1", "2026-12-19", "TEST", at)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"id":"evt_1","type":"webhook_endpoint.test","schema_version":"1.0","api_version":"2026-12-19","occurred_at":"2026-12-19T04:30:00Z","environment":"test","simulated":true,"data":{"object":"webhook_endpoint","id":"we_1"}}`
	if string(body) != want {
		t.Fatalf("body = %s", body)
	}
	var m map[string]any
	if json.Unmarshal(body, &m) != nil {
		t.Fatal("not JSON")
	}
	if _, has := m["aggregate_version"]; has {
		t.Fatal("no aggregate_version in public payloads (45.10)")
	}
	if _, err := TestEventBody("evt_1", "we_1", "v", "STAGING", at); err == nil {
		t.Fatal("unknown environment accepted")
	}
	if _, err := TestEventBody("evt 1", "we_1", "v", "TEST", at); err == nil {
		t.Fatal("bad event id accepted")
	}
}
