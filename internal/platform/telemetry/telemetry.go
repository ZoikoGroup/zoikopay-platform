package telemetry

import (
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxPathBuckets = 256

type httpKey struct {
	method      string
	path        string
	statusClass string
}

type durKey struct {
	method string
	path   string
}

type durAgg struct {
	count uint64
	sum   float64
}

type outboxKey struct {
	schema string
}

type outboxStats struct {
	published uint64
	failed    uint64
	parked    uint64
	oldestSec float64
}

// Registry holds concurrency-safe in-process service telemetry exposed at /metrics.
type Registry struct {
	mu       sync.Mutex
	httpReqs map[httpKey]uint64
	httpDurs map[durKey]durAgg
	paths    map[string]struct{}
	outbox   map[outboxKey]*outboxStats
}

// NewRegistry builds an empty telemetry registry.
func NewRegistry() *Registry {
	return &Registry{
		httpReqs: make(map[httpKey]uint64),
		httpDurs: make(map[durKey]durAgg),
		paths:    make(map[string]struct{}),
		outbox:   make(map[outboxKey]*outboxStats),
	}
}

var defaultRegistry = NewRegistry()

// Default returns the process-wide telemetry registry.
func Default() *Registry { return defaultRegistry }

// SanitizePath collapses dynamic IDs (UUIDs, prefixed public IDs, numbers) so
// HTTP metric labels keep bounded cardinality and never echo raw identifiers.
func SanitizePath(rawPath string) string {
	if rawPath == "" {
		return "/"
	}
	parts := strings.Split(rawPath, "/")
	for i, seg := range parts {
		if seg == "" {
			continue
		}
		if isIdentifierSegment(seg) {
			parts[i] = "{id}"
		}
	}
	out := strings.Join(parts, "/")
	if out == "" {
		return "/"
	}
	return out
}

func isIdentifierSegment(seg string) bool {
	if len(seg) == 36 && seg[8] == '-' && seg[13] == '-' && seg[18] == '-' && seg[23] == '-' {
		return true
	}
	for _, prefix := range []string{"pi_", "op_", "re_", "mer_", "ten_", "inv_", "acr_", "mbr_", "cs_", "xa_", "sk_", "pk_", "whsec_"} {
		if strings.HasPrefix(seg, prefix) && len(seg) > len(prefix)+4 {
			return true
		}
	}
	if len(seg) >= 16 && isHex(seg) {
		return true
	}
	allDigits := true
	for i := 0; i < len(seg); i++ {
		if seg[i] < '0' || seg[i] > '9' {
			allDigits = false
			break
		}
	}
	return allDigits
}

func isHex(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		isDigit := c >= '0' && c <= '9'
		isLower := c >= 'a' && c <= 'f'
		isUpper := c >= 'A' && c <= 'F'
		if !isDigit && !isLower && !isUpper {
			return false
		}
	}
	return len(s) > 0
}

func statusClass(status int) string {
	if status < 100 || status >= 600 {
		return "other"
	}
	return strconv.Itoa(status/100) + "xx"
}

// RecordHTTPRequest records one completed HTTP request with bounded path cardinality.
func (r *Registry) RecordHTTPRequest(method, rawPath string, status int, d time.Duration) {
	if r == nil {
		return
	}
	path := SanitizePath(rawPath)
	sc := statusClass(status)

	r.mu.Lock()
	defer r.mu.Unlock()

	if _, ok := r.paths[path]; !ok {
		if len(r.paths) >= maxPathBuckets {
			path = "/{overflow}"
		} else {
			r.paths[path] = struct{}{}
		}
	}
	r.httpReqs[httpKey{method: method, path: path, statusClass: sc}]++
	dk := durKey{method: method, path: path}
	agg := r.httpDurs[dk]
	agg.count++
	agg.sum += max(d.Seconds(), 0)
	r.httpDurs[dk] = agg
}

// RecordOutboxStats updates cumulative counters and age gauge for one schema poll pass.
func (r *Registry) RecordOutboxStats(schema string, published, failed, parked int, oldestAge time.Duration) {
	if r == nil || schema == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()

	k := outboxKey{schema: schema}
	st, ok := r.outbox[k]
	if !ok {
		st = &outboxStats{}
		r.outbox[k] = st
	}
	if published > 0 {
		st.published += uint64(published)
	}
	if failed > 0 {
		st.failed += uint64(failed)
	}
	if parked > 0 {
		st.parked += uint64(parked)
	}
	st.oldestSec = max(oldestAge.Seconds(), 0)
}

// WritePrometheus writes all recorded metrics in Prometheus text exposition format.
func (r *Registry) WritePrometheus(w io.Writer) error {
	r.mu.Lock()
	httpKeys := make([]httpKey, 0, len(r.httpReqs))
	for k := range r.httpReqs {
		httpKeys = append(httpKeys, k)
	}
	httpReqs := make(map[httpKey]uint64, len(r.httpReqs))
	for k, v := range r.httpReqs {
		httpReqs[k] = v
	}
	durKeys := make([]durKey, 0, len(r.httpDurs))
	for k := range r.httpDurs {
		durKeys = append(durKeys, k)
	}
	httpDurs := make(map[durKey]durAgg, len(r.httpDurs))
	for k, v := range r.httpDurs {
		httpDurs[k] = v
	}
	obKeys := make([]outboxKey, 0, len(r.outbox))
	for k := range r.outbox {
		obKeys = append(obKeys, k)
	}
	obCopy := make(map[outboxKey]outboxStats, len(r.outbox))
	for k, v := range r.outbox {
		obCopy[k] = *v
	}
	r.mu.Unlock()

	sort.Slice(httpKeys, func(i, j int) bool {
		a, b := httpKeys[i], httpKeys[j]
		if a.method != b.method {
			return a.method < b.method
		}
		if a.path != b.path {
			return a.path < b.path
		}
		return a.statusClass < b.statusClass
	})
	sort.Slice(durKeys, func(i, j int) bool {
		a, b := durKeys[i], durKeys[j]
		if a.method != b.method {
			return a.method < b.method
		}
		return a.path < b.path
	})
	sort.Slice(obKeys, func(i, j int) bool { return obKeys[i].schema < obKeys[j].schema })

	var b strings.Builder
	if len(httpKeys) > 0 {
		b.WriteString("# HELP zoikopay_http_requests_total Total HTTP requests handled.\n")
		b.WriteString("# TYPE zoikopay_http_requests_total counter\n")
		for _, k := range httpKeys {
			fmt.Fprintf(&b, "zoikopay_http_requests_total{method=%q,path=%q,status_class=%q} %d\n",
				k.method, k.path, k.statusClass, httpReqs[k])
		}
	}
	if len(durKeys) > 0 {
		b.WriteString("# HELP zoikopay_http_request_duration_seconds Total HTTP request duration and count.\n")
		b.WriteString("# TYPE zoikopay_http_request_duration_seconds summary\n")
		for _, k := range durKeys {
			agg := httpDurs[k]
			fmt.Fprintf(&b, "zoikopay_http_request_duration_seconds_sum{method=%q,path=%q} %g\n",
				k.method, k.path, agg.sum)
			fmt.Fprintf(&b, "zoikopay_http_request_duration_seconds_count{method=%q,path=%q} %d\n",
				k.method, k.path, agg.count)
		}
	}
	if len(obKeys) > 0 {
		b.WriteString("# HELP zoikopay_outbox_events_published_total Outbox events published per schema.\n")
		b.WriteString("# TYPE zoikopay_outbox_events_published_total counter\n")
		for _, k := range obKeys {
			fmt.Fprintf(&b, "zoikopay_outbox_events_published_total{schema=%q} %d\n", k.schema, obCopy[k].published)
		}
		b.WriteString("# HELP zoikopay_outbox_events_failed_total Outbox publish failures per schema.\n")
		b.WriteString("# TYPE zoikopay_outbox_events_failed_total counter\n")
		for _, k := range obKeys {
			fmt.Fprintf(&b, "zoikopay_outbox_events_failed_total{schema=%q} %d\n", k.schema, obCopy[k].failed)
		}
		b.WriteString("# HELP zoikopay_outbox_events_parked_total Outbox events parked per schema.\n")
		b.WriteString("# TYPE zoikopay_outbox_events_parked_total counter\n")
		for _, k := range obKeys {
			fmt.Fprintf(&b, "zoikopay_outbox_events_parked_total{schema=%q} %d\n", k.schema, obCopy[k].parked)
		}
		b.WriteString("# HELP zoikopay_outbox_oldest_unpublished_seconds Age of oldest unpublished outbox row.\n")
		b.WriteString("# TYPE zoikopay_outbox_oldest_unpublished_seconds gauge\n")
		for _, k := range obKeys {
			fmt.Fprintf(&b, "zoikopay_outbox_oldest_unpublished_seconds{schema=%q} %g\n", k.schema, obCopy[k].oldestSec)
		}
	}
	_, err := io.WriteString(w, b.String())
	return err
}

// Handler serves Prometheus metrics at /metrics.
func (r *Registry) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = r.WritePrometheus(w)
	})
}
