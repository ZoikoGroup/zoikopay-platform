package outbox

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/telemetry"
)

var errNoDestination = errors.New("outbox destination not configured for event domain")

// ParseDestinations parses a comma-separated domain=url map (for example,
// "payment=http://localhost:8082/events,merchant=https://notify.internal/events").
// Non-TEST environments require HTTPS; TEST permits loopback HTTP.
func ParseDestinations(raw, env string) (map[string]string, error) {
	out := make(map[string]string)
	if strings.TrimSpace(raw) == "" {
		return out, nil
	}
	for entry := range strings.SplitSeq(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		domain, rawURL, ok := strings.Cut(entry, "=")
		domain = strings.TrimSpace(domain)
		rawURL = strings.TrimSpace(rawURL)
		if !ok || domain == "" || !isLowerAlpha(domain) {
			return nil, fmt.Errorf("invalid outbox destination %q: expected domain=url", entry)
		}
		u, err := url.Parse(rawURL)
		if err != nil || u.Host == "" || u.User != nil || u.Fragment != "" {
			return nil, fmt.Errorf("invalid outbox URL for %s", domain)
		}
		host := strings.ToLower(u.Hostname())
		loopback := host == "localhost" || host == "127.0.0.1" || host == "::1"
		switch strings.ToLower(u.Scheme) {
		case "https":
		case "http":
			if env != "TEST" || !loopback {
				return nil, fmt.Errorf("outbox destination for %s must use https (http allowed only for loopback in TEST)", domain)
			}
		default:
			return nil, fmt.Errorf("unsupported outbox URL scheme %q for %s", u.Scheme, domain)
		}
		out[domain] = strings.TrimRight(u.String(), "/")
	}
	return out, nil
}

func isLowerAlpha(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 'a' || s[i] > 'z' {
			return false
		}
	}
	return len(s) > 0
}

// EventDomain extracts the domain segment from a CloudEvents type
// ("com.zoiko.pay.<domain>.<aggregate>...").
func EventDomain(eventType string) string {
	rest, ok := strings.CutPrefix(eventType, "com.zoiko.pay.")
	if !ok {
		return ""
	}
	domain, _, ok := strings.Cut(rest, ".")
	if !ok {
		return ""
	}
	return domain
}

// HTTPPublisher delivers exact CloudEvents envelopes to domain endpoints over HTTP(S).
type HTTPPublisher struct {
	Destinations map[string]string
	Client       *http.Client
	// Authorize, when set, adds credentials for one delivery (e.g. a service assertion scoped to the event's
	// tenant). An error fails the delivery, which is retried with backoff like any other failure.
	Authorize func(req *http.Request, domain string, m Message) error
}

// Publish dispatches one outbox message to its configured domain endpoint.
func (p HTTPPublisher) Publish(ctx context.Context, m Message) error {
	domain := EventDomain(m.Type)
	target, ok := p.Destinations[domain]
	if !ok || target == "" {
		return fmt.Errorf("%w: %q", errNoDestination, domain)
	}
	client := p.Client
	if client == nil {
		client = &http.Client{
			Timeout: 10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, target, bytes.NewReader(m.Envelope))
	if err != nil {
		return fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/cloudevents+json; charset=utf-8")
	req.Header.Set("Zoiko-Event-Id", m.EventID)
	req.Header.Set("Zoiko-Event-Type", m.Type)
	if p.Authorize != nil {
		if err := p.Authorize(req, domain, m); err != nil {
			return fmt.Errorf("authorize delivery: %w", err)
		}
	}

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("post outbox event: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("consumer returned status %d", resp.StatusCode)
	}
	return nil
}

// Worker polls one or more schemas for committed outbox rows until ctx cancels.
type Worker struct {
	Pool      db.Beginner
	Schemas   []string
	Publisher Publisher
	Interval  time.Duration
	Log       *slog.Logger
	Telemetry *telemetry.Registry
}

// RunOnceAll drains one batch from each configured schema and updates telemetry.
func (w Worker) RunOnceAll(ctx context.Context) {
	reg := w.Telemetry
	if reg == nil {
		reg = telemetry.Default()
	}
	for _, schema := range w.Schemas {
		r := Relay{
			Pool:      w.Pool,
			Schema:    schema,
			Publisher: w.Publisher,
		}
		st, err := r.RunOnce(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			if w.Log != nil {
				w.Log.WarnContext(ctx, "outbox poll failed", "schema", schema, "error", err)
			}
			continue
		}
		var age time.Duration
		var ageErr error
		if q, ok := w.Pool.(db.DBTX); ok {
			age, ageErr = r.OldestUnpublishedAge(ctx, q)
		}
		if ageErr != nil && ctx.Err() == nil && w.Log != nil {
			w.Log.WarnContext(ctx, "outbox oldest age query failed", "schema", schema, "error", ageErr)
		}
		reg.RecordOutboxStats(schema, st.Published, st.Failed, st.Parked, age)
		if (st.Published > 0 || st.Failed > 0 || st.Parked > 0) && w.Log != nil {
			w.Log.InfoContext(ctx, "outbox poll completed",
				"schema", schema,
				"published", st.Published,
				"failed", st.Failed,
				"parked", st.Parked,
			)
		}
	}
}

// Run polls repeatedly on w.Interval until ctx is canceled.
func (w Worker) Run(ctx context.Context) error {
	interval := w.Interval
	if interval <= 0 {
		interval = time.Second
	}
	w.RunOnceAll(ctx)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			w.RunOnceAll(ctx)
		}
	}
}
