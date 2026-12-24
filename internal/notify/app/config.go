package app

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

// Config is the webhook dispatcher's configuration (OPEN_QUESTIONS Q45).
type Config struct {
	// APIVersion stamps new endpoints and events. Provisional until the
	// public API is versioned (phase 2).
	APIVersion string
	// Ports allowed for https endpoints; empty means 443 only.
	Ports []uint16
	// AllowLocalHTTP is the local-only TEST flag (45.7, D8): off by default,
	// and never applied to LIVE endpoints or deliveries.
	AllowLocalHTTP bool
	// TestSchedule is the fast TEST schedule (45.4, D5). It applies only to
	// TEST deliveries; LIVE deliveries always use domain.StandardSchedule.
	// Nil: TEST uses the standard schedule too.
	TestSchedule *domain.Schedule
	// LeaseFor is how long a dispatcher holds a delivery; it must outlast an
	// attempt (the sender's total timeout) with room to record the result.
	LeaseFor time.Duration
	// Batch is how many due deliveries one RunOnce looks at.
	Batch int
	// MaxInFlight is the most attempts one endpoint may have leased or in
	// flight at once, across all dispatchers (04-07 §8 bounded per-endpoint
	// concurrency, WH-INV-18; 45.17). Zero means DefaultMaxInFlight, a
	// developer default until the NFR amendment (04-07 §14) sets the number.
	MaxInFlight int
	// RollOverlap is how long a NEXT signing key may wait to be confirmed
	// before it is revoked (45.3; 04-07 DEC-06). Zero means DefaultRollOverlap.
	RollOverlap time.Duration

	// Auto-suspend thresholds: pending the lead's decision (45.L3, D6).
	// An ACTIVE endpoint is suspended after SuspendAfterFailures failed event
	// attempts in a row spanning at least SuspendAfter. Off unless both are set.
	SuspendAfterFailures int
	SuspendAfter         time.Duration
}

// Configuration defaults.
const (
	DefaultAPIVersion = "2026-12-19"
	DefaultLeaseFor   = 60 * time.Second
	DefaultBatch      = 50
	// DefaultMaxInFlight: two attempts at once per endpoint (45.17).
	DefaultMaxInFlight = 2
	// MaxMaxInFlight bounds the setting.
	MaxMaxInFlight = 100
	// DefaultRollOverlap: a NEXT key not confirmed within a day is revoked.
	DefaultRollOverlap = 24 * time.Hour
)

// ErrConfig is returned for an invalid configuration.
var ErrConfig = errors.New("invalid webhook configuration")

var apiVersionPattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}$`)

// Validate checks the configuration.
func (c Config) Validate() error {
	if !apiVersionPattern.MatchString(c.APIVersion) {
		return fmt.Errorf("%w: API version must be YYYY-MM-DD", ErrConfig)
	}
	if c.TestSchedule != nil {
		if err := c.TestSchedule.Validate(); err != nil {
			return fmt.Errorf("%w: TEST schedule: %w", ErrConfig, err)
		}
	}
	if c.LeaseFor <= 0 || c.Batch <= 0 || c.Batch > 1000 {
		return fmt.Errorf("%w: lease and batch must be positive (batch at most 1000)", ErrConfig)
	}
	if c.RollOverlap < 0 {
		return fmt.Errorf("%w: the roll overlap cannot be negative", ErrConfig)
	}
	if c.MaxInFlight < 0 || c.MaxInFlight > MaxMaxInFlight {
		return fmt.Errorf("%w: attempts in flight per endpoint must be 1 to %d", ErrConfig, MaxMaxInFlight)
	}
	if c.SuspendAfterFailures < 0 || c.SuspendAfter < 0 {
		return fmt.Errorf("%w: suspend thresholds cannot be negative", ErrConfig)
	}
	return nil
}

// Overlap returns the roll overlap limit.
func (c Config) Overlap() time.Duration {
	if c.RollOverlap == 0 {
		return DefaultRollOverlap
	}
	return c.RollOverlap
}

// InFlightCap returns the most attempts one endpoint may have in flight.
func (c Config) InFlightCap() int {
	if c.MaxInFlight == 0 {
		return DefaultMaxInFlight
	}
	return c.MaxInFlight
}

// Schedule returns the retry schedule for an environment: the fast TEST
// schedule only for TEST, the 04-07 schedule always for LIVE.
func (c Config) Schedule(environment string) domain.Schedule {
	if environment == "TEST" && c.TestSchedule != nil {
		return *c.TestSchedule
	}
	return domain.StandardSchedule()
}

// Policy returns the egress policy for an environment: local URLs only in TEST
// and only with the flag.
func (c Config) Policy(environment string) domain.EgressPolicy {
	return domain.EgressPolicy{Ports: c.Ports, AllowLocalHTTP: c.AllowLocalHTTP && environment == "TEST"}
}

// Environment variable names read by ConfigFromEnv. None holds a secret; the
// key file's path is read separately by the program (ZP_WEBHOOK_KEK_FILE).
const (
	EnvAPIVersion      = "ZP_WEBHOOK_API_VERSION"
	EnvPorts           = "ZP_WEBHOOK_PORTS"
	EnvAllowLocalHTTP  = "ZP_WEBHOOK_ALLOW_LOCAL_HTTP"
	EnvTestSchedule    = "ZP_WEBHOOK_TEST_SCHEDULE"
	EnvTestTTL         = "ZP_WEBHOOK_TEST_TTL"
	EnvLeaseFor        = "ZP_WEBHOOK_LEASE"
	EnvBatch           = "ZP_WEBHOOK_BATCH"
	EnvMaxInFlight     = "ZP_WEBHOOK_MAX_IN_FLIGHT"
	EnvRollOverlap     = "ZP_WEBHOOK_ROLL_OVERLAP"
	EnvSuspendFailures = "ZP_WEBHOOK_SUSPEND_AFTER_FAILURES"
	EnvSuspendAfter    = "ZP_WEBHOOK_SUSPEND_AFTER"
)

// ConfigFromEnv reads the configuration; unset values take the defaults.
func ConfigFromEnv(getenv func(string) string) (Config, error) {
	c := Config{APIVersion: DefaultAPIVersion, LeaseFor: DefaultLeaseFor, Batch: DefaultBatch, MaxInFlight: DefaultMaxInFlight}
	var err error
	if v := getenv(EnvAPIVersion); v != "" {
		c.APIVersion = v
	}
	if v := getenv(EnvPorts); v != "" {
		for _, f := range strings.Split(v, ",") {
			p, perr := strconv.ParseUint(strings.TrimSpace(f), 10, 16)
			if perr != nil || p == 0 {
				return Config{}, fmt.Errorf("%w: %s: %q is not a port", ErrConfig, EnvPorts, f)
			}
			c.Ports = append(c.Ports, uint16(p))
		}
	}
	if v := getenv(EnvAllowLocalHTTP); v != "" {
		if c.AllowLocalHTTP, err = strconv.ParseBool(v); err != nil {
			return Config{}, fmt.Errorf("%w: %s must be true or false", ErrConfig, EnvAllowLocalHTTP)
		}
	}
	if v := getenv(EnvTestSchedule); v != "" {
		delays, derr := domain.ParseDelays(v)
		if derr != nil {
			return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvTestSchedule, derr)
		}
		ttl := time.Hour
		if t := getenv(EnvTestTTL); t != "" {
			if ttl, err = time.ParseDuration(t); err != nil {
				return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvTestTTL, err)
			}
		}
		c.TestSchedule = &domain.Schedule{Delays: delays, TTL: ttl}
	}
	if v := getenv(EnvLeaseFor); v != "" {
		if c.LeaseFor, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvLeaseFor, err)
		}
	}
	if v := getenv(EnvBatch); v != "" {
		if c.Batch, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvBatch, err)
		}
	}
	if v := getenv(EnvMaxInFlight); v != "" {
		if c.MaxInFlight, err = strconv.Atoi(v); err != nil || c.MaxInFlight == 0 {
			return Config{}, fmt.Errorf("%w: %s must be a whole number from 1 to %d", ErrConfig, EnvMaxInFlight, MaxMaxInFlight)
		}
	}
	if v := getenv(EnvRollOverlap); v != "" {
		if c.RollOverlap, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvRollOverlap, err)
		}
	}
	if v := getenv(EnvSuspendFailures); v != "" {
		if c.SuspendAfterFailures, err = strconv.Atoi(v); err != nil {
			return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvSuspendFailures, err)
		}
	}
	if v := getenv(EnvSuspendAfter); v != "" {
		if c.SuspendAfter, err = time.ParseDuration(v); err != nil {
			return Config{}, fmt.Errorf("%w: %s: %w", ErrConfig, EnvSuspendAfter, err)
		}
	}
	return c, c.Validate()
}
