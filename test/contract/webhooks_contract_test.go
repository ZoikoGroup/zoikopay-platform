package contract

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

// spec is an OpenAPI contract read as text: every path and every component
// as its exact block of lines, keyed by section ("paths", "schemas", ...).
type spec map[string]map[string]string

var (
	keyLine2  = regexp.MustCompile(`^  ([^ :#][^:]*):\s*$`)
	keyLine4  = regexp.MustCompile(`^    ([^ :#][^:]*):\s*$`)
	schemaRef = regexp.MustCompile(`#/components/schemas/([A-Za-z0-9]+)`)
	opLine    = regexp.MustCompile(`(?m)^    (get|post|put|patch|delete):\s*$`)
	opIDLine  = regexp.MustCompile(`(?m)^      operationId: (\w+)\s*$`)
)

func readSpec(t *testing.T, name string) spec {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "api", "openapi", name)) //nolint:gosec // G304: test reads repository files.
	if err != nil {
		t.Fatal(err)
	}
	s := spec{}
	top, section, key := "", "", ""
	for _, l := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
		if l != "" && l[0] != ' ' && l[0] != '#' { // a top-level key
			top, section, key = strings.TrimSuffix(strings.TrimSpace(l), ":"), "", ""
			if top == "paths" {
				section = "paths"
			}
			continue
		}
		if top == "components" {
			if m := keyLine2.FindStringSubmatch(l); m != nil {
				section, key = m[1], ""
				continue
			}
		}
		if section == "" {
			continue
		}
		re := keyLine4
		if section == "paths" {
			re = keyLine2
		}
		if m := re.FindStringSubmatch(l); m != nil {
			key = m[1]
		}
		if key != "" && strings.TrimSpace(l) != "" { // blank lines carry no meaning
			if s[section] == nil {
				s[section] = map[string]string{}
			}
			s[section][key] += l + "\n"
		}
	}
	return s
}

// webhookOps is the API of docs/plans/webhooks.md §4 (45.15).
var webhookOps = []string{
	"GET /event_types",
	"POST /merchants/{merchant_id}/webhook_endpoints/validate",
	"POST /merchants/{merchant_id}/webhook_endpoints",
	"GET /merchants/{merchant_id}/webhook_endpoints",
	"GET /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}",
	"PATCH /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}",
	"DELETE /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/disable",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/enable",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/test_events",
	"GET /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/signing_secrets",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/signing_secrets",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/signing_secrets/{signing_secret_id}/test_events",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/signing_secrets/{signing_secret_id}/activate",
	"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/signing_secrets/{signing_secret_id}/revoke",
	"GET /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/deliveries",
	"POST /merchants/{merchant_id}/webhook_deliveries/resend",
	"GET /merchants/{merchant_id}/webhook_deliveries/{delivery_id}",
	"POST /merchants/{merchant_id}/webhook_deliveries/{delivery_id}/resend",
	"GET /merchants/{merchant_id}/events",
	"GET /merchants/{merchant_id}/events/{event_id}",
}

// operations splits a path block into its operations.
func operations(path, block string) map[string]string {
	out := map[string]string{}
	locs := opLine.FindAllStringSubmatchIndex(block, -1)
	for i, loc := range locs {
		end := len(block)
		if i+1 < len(locs) {
			end = locs[i+1][0]
		}
		out[strings.ToUpper(block[loc[2]:loc[3]])+" "+path] = block[loc[0]:end]
	}
	return out
}

func webhookOperations(s spec) map[string]string {
	out := map[string]string{}
	for path, block := range s["paths"] {
		for op, text := range operations(path, block) {
			if strings.Contains(text, "tags: [webhooks]") {
				out[op] = text
			}
		}
	}
	return out
}

// reachable returns the schemas text refers to, directly or through others.
func reachable(s spec, text string) map[string]bool {
	seen := map[string]bool{}
	var walk func(string)
	walk = func(text string) {
		for _, m := range schemaRef.FindAllStringSubmatch(text, -1) {
			if !seen[m[1]] {
				seen[m[1]] = true
				walk(s["schemas"][m[1]])
			}
		}
	}
	walk(text)
	return seen
}

// TestWebhookContract checks the webhook contract (docs/plans/webhooks.md
// phase 2A, commit 10): the plan's operations, an exact internal copy for D4
// governance (ADR 0009), and secrets only where 45.12 allows them.
func TestWebhookContract(t *testing.T) {
	pub, gov := readSpec(t, "public.v1.yaml"), readSpec(t, "governance.v1.yaml")

	t.Run("public.v1.yaml has exactly the plan's webhook operations", func(t *testing.T) {
		ops := webhookOperations(pub)
		got := make([]string, 0, len(ops))
		for op := range ops {
			got = append(got, op)
		}
		want := slices.Clone(webhookOps)
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Fatalf("webhook operations:\n got %v\nwant %v", got, want)
		}
		ids := map[string]bool{}
		for op, text := range ops {
			m := opIDLine.FindStringSubmatch(text)
			if m == nil || ids[m[1]] {
				t.Errorf("%s: missing or repeated operationId", op)
				continue
			}
			ids[m[1]] = true
			if !strings.Contains(m[1], "Webhook") {
				t.Errorf("%s: operationId %s does not name webhooks", op, m[1])
			}
		}
	})

	t.Run("governance.v1.yaml is an exact copy for D4", func(t *testing.T) {
		if len(gov["paths"]) == 0 {
			t.Fatal("governance.v1.yaml has no paths")
		}
		if got, want := len(webhookOperations(gov)), len(webhookOps); got != want {
			t.Errorf("governance has %d webhook operations; want %d", got, want)
		}
		for section, blocks := range gov {
			for key, block := range blocks {
				if pub[section][key] != block {
					t.Errorf("governance %s %q differs from public.v1.yaml", section, key)
				}
			}
		}
		for path, block := range pub["paths"] {
			if strings.Contains(block, "tags: [webhooks]") && gov["paths"][path] == "" {
				t.Errorf("governance lacks %s", path)
			}
		}
	})

	t.Run("signing secrets appear only in create and roll responses", func(t *testing.T) {
		for name, block := range pub["schemas"] {
			if strings.Contains(block, "\n        secret:") && name != "WebhookSigningSecretIssued" {
				t.Errorf("schema %s has a secret property", name)
			}
		}
		allowed := map[string]bool{
			"POST /merchants/{merchant_id}/webhook_endpoints":                               true,
			"POST /merchants/{merchant_id}/webhook_endpoints/{endpoint_id}/signing_secrets": true,
		}
		for op, text := range webhookOperations(pub) {
			responses := text[strings.Index(text, "      responses:"):]
			if reachable(pub, responses)["WebhookSigningSecretIssued"] != allowed[op] {
				t.Errorf("%s: a secret in its response is %v; want %v", op, !allowed[op], allowed[op])
			}
			if requests := text[:strings.Index(text, "      responses:")]; reachable(pub, requests)["WebhookSigningSecretIssued"] {
				t.Errorf("%s: a secret in its request", op)
			}
		}
	})

	t.Run("responses never carry the full URL", func(t *testing.T) {
		for op, text := range webhookOperations(pub) {
			responses := text[strings.Index(text, "      responses:"):]
			for name := range reachable(pub, responses) {
				if strings.Contains(pub["schemas"][name], "\n        url:") {
					t.Errorf("%s: response schema %s has a url property", op, name)
				}
			}
		}
	})

	t.Run("quarantined is described as the retry classifier decides it", func(t *testing.T) {
		desc := strings.Join(strings.Fields(pub["schemas"]["WebhookDeliveryStatus"]), " ")
		// Every outcome that ends a delivery as quarantined (domain.Schedule.After) is named, and no other.
		named := map[domain.OutcomeClass][]string{
			domain.OutcomeRejected: {"a 4xx other than 408, 425 or 429"},
			domain.OutcomeRedirect: {"a redirect (3xx, never followed)"},
			domain.OutcomeBlocked:  {"a TLS failure", "an unsafe URL, DNS answer or address"},
		}
		s := domain.Schedule{Delays: []time.Duration{0, time.Minute}, TTL: time.Hour}
		at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
		for _, c := range []domain.OutcomeClass{domain.OutcomeAcknowledged, domain.OutcomeRetryable, domain.OutcomeNoAnswer,
			domain.OutcomeRedirect, domain.OutcomeRejected, domain.OutcomeBlocked} {
			quarantines := s.After(c, 1, at, at, 0, nil).Status == domain.DeliveryQuarantined
			phrases, ok := named[c]
			if quarantines != ok {
				t.Errorf("%s: quarantines %v, but the test names it %v", c, quarantines, ok)
			}
			for _, p := range phrases {
				if !strings.Contains(desc, p) {
					t.Errorf("WebhookDeliveryStatus does not say %q (%s)", p, c)
				}
			}
		}
		// "a 4xx other than 408, 425 or 429" is exactly what the classifier rejects.
		for code := 400; code <= 499; code++ {
			retried := code == 408 || code == 425 || code == 429
			if got := domain.ClassifyStatus(code); (got == domain.OutcomeRejected) == retried {
				t.Errorf("status %d is %s", code, got)
			}
		}
		if strings.Contains(desc, "410 or a refused redirect") {
			t.Error("WebhookDeliveryStatus still says quarantined means only 410 or a refused redirect")
		}
	})

	t.Run("every catalog name fits the contract's event type pattern", func(t *testing.T) {
		m := regexp.MustCompile(`pattern: '([^']+)'`).FindStringSubmatch(pub["schemas"]["WebhookEventTypeName"])
		if m == nil {
			t.Fatal("WebhookEventTypeName has no pattern")
		}
		re := regexp.MustCompile(m[1])
		for _, e := range domain.Catalog {
			if !re.MatchString(e.Name) {
				t.Errorf("catalog name %q does not match %s", e.Name, m[1])
			}
		}
	})
}
