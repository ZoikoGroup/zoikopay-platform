package app

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

func env(m map[string]string) func(string) string { return func(k string) string { return m[k] } }

func TestConfigDefaults(t *testing.T) {
	c, err := ConfigFromEnv(env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if c.APIVersion != DefaultAPIVersion || c.LeaseFor != DefaultLeaseFor || c.Batch != DefaultBatch ||
		c.AllowLocalHTTP || c.TestSchedule != nil || c.SuspendAfterFailures != 0 || c.SuspendAfter != 0 {
		t.Errorf("defaults = %+v", c)
	}
	if c.InFlightCap() != 2 || (Config{}).InFlightCap() != 2 {
		t.Errorf("in-flight cap %d (unset %d); want 2 per endpoint (45.17)", c.InFlightCap(), (Config{}).InFlightCap())
	}
	if c, err := ConfigFromEnv(env(map[string]string{EnvMaxInFlight: "5"})); err != nil || c.InFlightCap() != 5 {
		t.Errorf("%s=5: cap %d, %v", EnvMaxInFlight, c.InFlightCap(), err)
	}
	if p := c.Policy("TEST"); p.AllowLocalHTTP || len(p.Ports) != 0 {
		t.Errorf("default policy %+v; want https on 443 only, no local URLs", p)
	}
}

func TestFastScheduleAndLocalFlagAreTestOnly(t *testing.T) {
	c, err := ConfigFromEnv(env(map[string]string{
		EnvTestSchedule: "0s,2s,5s", EnvTestTTL: "10m", EnvAllowLocalHTTP: "true", EnvPorts: "443,8443",
	}))
	if err != nil {
		t.Fatal(err)
	}
	fast := c.Schedule("TEST")
	if len(fast.Delays) != 3 || fast.Delays[2] != 5*time.Second || fast.TTL != 10*time.Minute {
		t.Errorf("TEST schedule = %+v", fast)
	}
	live := c.Schedule("LIVE")
	std := domain.StandardSchedule()
	if len(live.Delays) != len(std.Delays) || live.TTL != std.TTL || live.Jitter != std.Jitter {
		t.Errorf("LIVE schedule = %+v; want the 04-07 schedule whatever the TEST setting", live)
	}
	if !c.Policy("TEST").AllowLocalHTTP || c.Policy("LIVE").AllowLocalHTTP {
		t.Error("local URLs must be allowed in TEST only, and only with the flag")
	}
	if ports := c.Policy("LIVE").Ports; len(ports) != 2 || ports[1] != 8443 {
		t.Errorf("ports = %v", ports)
	}
}

func TestConfigRefusesBadValues(t *testing.T) {
	for name, m := range map[string]map[string]string{
		"first attempt not at once": {EnvTestSchedule: "1s,2s"},
		"TEST TTL over 24h":         {EnvTestSchedule: "0s,1s", EnvTestTTL: "25h"},
		"unparsable schedule":       {EnvTestSchedule: "0s,soon"},
		"port 0":                    {EnvPorts: "0"},
		"port out of range":         {EnvPorts: "70000"},
		"local flag not a bool":     {EnvAllowLocalHTTP: "yes please"},
		"bad API version":           {EnvAPIVersion: "v1"},
		"zero batch":                {EnvBatch: "0"},
		"no attempts in flight":     {EnvMaxInFlight: "0"},
		"negative in flight":        {EnvMaxInFlight: "-1"},
		"too many in flight":        {EnvMaxInFlight: "101"},
		"in flight not a number":    {EnvMaxInFlight: "two"},
		"negative suspend count":    {EnvSuspendFailures: "-1"},
		"negative suspend time":     {EnvSuspendAfter: "-1h"},
	} {
		if _, err := ConfigFromEnv(env(m)); !errors.Is(err, ErrConfig) {
			t.Errorf("%s: %v; want ErrConfig", name, err)
		}
	}
}

func TestSuspendPlaceholdersAreReadOnly(t *testing.T) {
	c, err := ConfigFromEnv(env(map[string]string{EnvSuspendFailures: "50", EnvSuspendAfter: "72h"}))
	if err != nil {
		t.Fatal(err)
	}
	if c.SuspendAfterFailures != 50 || c.SuspendAfter != 72*time.Hour {
		t.Errorf("placeholders = %d, %s", c.SuspendAfterFailures, c.SuspendAfter)
	}
}

func TestNewRefusesALeaseShorterThanAnAttempt(t *testing.T) {
	s, _ := NewSealer("local-1", testKEK(1))
	c, _ := ConfigFromEnv(env(nil))
	c.LeaseFor = 10 * time.Second
	if _, err := New(nopPool{}, s, &Sender{}, c); !errors.Is(err, ErrConfig) {
		t.Errorf("lease 10s with a 15s attempt: %v; want ErrConfig", err)
	}
}

// nopPool is a db.Beginner for tests that never reach the database.
type nopPool struct{}

func (nopPool) Begin(context.Context) (pgx.Tx, error) {
	return nil, errors.New("no database in this test")
}

func TestRollOverlap(t *testing.T) {
	c, err := ConfigFromEnv(env(nil))
	if err != nil || c.Overlap() != DefaultRollOverlap {
		t.Fatalf("default overlap = %s, %v", c.Overlap(), err)
	}
	c, err = ConfigFromEnv(env(map[string]string{EnvRollOverlap: "2h"}))
	if err != nil || c.Overlap() != 2*time.Hour {
		t.Errorf("2h = %s, %v", c.Overlap(), err)
	}
	for _, bad := range []string{"-1h", "soon"} {
		if _, err := ConfigFromEnv(env(map[string]string{EnvRollOverlap: bad})); !errors.Is(err, ErrConfig) {
			t.Errorf("%s: %v; want ErrConfig", bad, err)
		}
	}
}
