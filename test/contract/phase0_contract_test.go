package contract

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/platform/money"
)

var (
	snakeSegment    = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)
	openAPIPathLine = regexp.MustCompile(`^  (/[^:]*):\s*$`)
	currencyEnumRe  = regexp.MustCompile(`(?ms)^    Currency:\s*\n\s+type:\s*string\s*\n\s+enum:\s*\[([^\]]+)\]`)
	numberTypeRe    = regexp.MustCompile(`(?m)^\s+type:\s*number\b`)
	errorCodeRe     = regexp.MustCompile(`(?m)^        '(4[0-9]{2}|5[0-9]{2})':\s*(.*)$`)
)

// TestOpenAPIPhase0Alignment validates Spectral style rules (snake_case paths,
// no float/number money types, RFC 9457 error responses) and aligned Phase 0
// currency registries across every OpenAPI contract.
func TestOpenAPIPhase0Alignment(t *testing.T) {
	specs, err := filepath.Glob(filepath.Join("..", "..", "api", "openapi", "*.v1.yaml"))
	if err != nil || len(specs) == 0 {
		t.Fatalf("no OpenAPI specs found: %v", err)
	}
	wantCurrencies := make([]string, 0, len(money.Currencies()))
	for _, c := range money.Currencies() {
		wantCurrencies = append(wantCurrencies, string(c))
	}
	slices.Sort(wantCurrencies)

	for _, spec := range specs {
		raw, err := os.ReadFile(spec) //nolint:gosec // G304: repository spec file in test.
		if err != nil {
			t.Fatal(err)
		}
		text := string(raw)
		name := filepath.Base(spec)

		if numberTypeRe.MatchString(text) {
			t.Errorf("%s: forbids JSON float type \"number\"", name)
		}

		for _, line := range strings.Split(text, "\n") {
			if m := openAPIPathLine.FindStringSubmatch(line); m != nil {
				for _, seg := range strings.Split(strings.TrimPrefix(m[1], "/"), "/") {
					if seg == "" || (strings.HasPrefix(seg, "{") && strings.HasSuffix(seg, "}")) {
						continue
					}
					if !snakeSegment.MatchString(seg) {
						t.Errorf("%s: path segment %q in %q is not snake_case", name, seg, m[1])
					}
				}
			}
			if m := errorCodeRe.FindStringSubmatch(line); m != nil {
				rest := strings.TrimSpace(m[2])
				if rest != "" && !strings.Contains(rest, "Problem") && !strings.Contains(rest, "Unauthenticated") {
					t.Errorf("%s: status %s error response %q should reference a RFC 9457 Problem response", name, m[1], rest)
				}
			}
		}

		if m := currencyEnumRe.FindStringSubmatch(text); m != nil {
			parts := strings.Split(m[1], ",")
			got := make([]string, 0, len(parts))
			for _, p := range parts {
				got = append(got, strings.TrimSpace(p))
			}
			slices.Sort(got)
			if !slices.Equal(got, wantCurrencies) {
				t.Errorf("%s Currency enum = %v; want %v (SpecVersion %s)", name, got, wantCurrencies, money.SpecVersion)
			}
		}
	}
}

// TestEventSchemasPhase0Alignment validates every JSON event schema under
// api/events/ has valid metadata and matches the aligned currency registry.
func TestEventSchemasPhase0Alignment(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "api", "events", "*", "*.schema.json"))
	if err != nil || len(files) < 11 {
		t.Fatalf("expected >= 11 event schemas across contexts, got %d (%v)", len(files), err)
	}
	wantCurrencies := make([]string, 0, len(money.Currencies()))
	for _, c := range money.Currencies() {
		wantCurrencies = append(wantCurrencies, string(c))
	}
	slices.Sort(wantCurrencies)

	for _, f := range files {
		raw, err := os.ReadFile(f) //nolint:gosec // G304: repository schema file in test.
		if err != nil {
			t.Fatal(err)
		}
		var schema struct {
			ID         string `json:"$id"`
			Title      string `json:"title"`
			Properties map[string]struct {
				Type any      `json:"type"`
				Enum []string `json:"enum"`
			} `json:"properties"`
		}
		if err := json.Unmarshal(raw, &schema); err != nil {
			t.Fatalf("%s: invalid json: %v", f, err)
		}
		if schema.ID != "urn:zoikopay:schema:"+schema.Title {
			t.Errorf("%s: $id %q != urn:zoikopay:schema:%s", filepath.Base(f), schema.ID, schema.Title)
		}
		if cur, ok := schema.Properties["currency"]; ok && len(cur.Enum) > 0 {
			got := slices.Clone(cur.Enum)
			slices.Sort(got)
			if !slices.Equal(got, wantCurrencies) {
				t.Errorf("%s: currency enum = %v; want %v", filepath.Base(f), got, wantCurrencies)
			}
		}
	}
}
