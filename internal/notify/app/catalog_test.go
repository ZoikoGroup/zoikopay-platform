package app

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/zoiko/zoikopay/internal/notify/domain"
)

// eventsDir is the internal event schema registry (04-06).
var eventsDir = filepath.Join("..", "..", "..", "api", "events")

// TestCatalogSourcesExist checks that every available public event is
// projected from a registered internal event whose payload carries the
// object's ID (45.14).
func TestCatalogSourcesExist(t *testing.T) {
	if err := domain.CheckCatalog(domain.Catalog); err != nil {
		t.Fatal(err)
	}
	available := 0
	for _, e := range domain.Catalog {
		if !e.Available {
			continue
		}
		available++
		raw, err := os.ReadFile(filepath.Join(eventsDir, filepath.FromSlash(e.SourceFile()))) //nolint:gosec // G304: path from the fixed catalog.
		if err != nil {
			t.Fatalf("%s: source schema: %v", e.Name, err)
		}
		var schema struct {
			Required   []string                   `json:"required"`
			Properties map[string]json.RawMessage `json:"properties"`
		}
		if err := json.Unmarshal(raw, &schema); err != nil {
			t.Fatalf("%s: %v", e.Name, err)
		}
		if !slices.Contains(schema.Required, e.IDField) || schema.Properties[e.IDField] == nil {
			t.Fatalf("%s: %s does not require %s", e.Name, e.SourceFile(), e.IDField)
		}
	}
	if available == 0 {
		t.Fatal("no available events")
	}
	for typ := range domain.InternalOnly {
		if _, err := os.Stat(filepath.Join(eventsDir, "payment", typ+".v1.schema.json")); err != nil {
			t.Fatalf("internal-only %s: %v", typ, err)
		}
	}
}

// TestPublicEventGolden pins the exact public body of each available event.
// Set ZP_UPDATE_GOLDEN=1 to rewrite testdata/events after a reviewed change.
func TestPublicEventGolden(t *testing.T) {
	occurred := time.Date(2026, 12, 21, 9, 30, 0, 0, time.UTC)
	for _, e := range domain.Catalog {
		if !e.Available {
			continue
		}
		t.Run(e.Name, func(t *testing.T) {
			body, err := domain.PublicEventBody(e, "evt_0123456789abcdef0123456789abcdef",
				"pi_fedcba9876543210fedcba9876543210", "2026-12-01", "TEST", occurred)
			if err != nil {
				t.Fatal(err)
			}
			var pretty bytes.Buffer
			if err := json.Indent(&pretty, body, "", "  "); err != nil {
				t.Fatal(err)
			}
			pretty.WriteByte('\n')
			path := filepath.Join("testdata", "events", e.Name+".json")
			if os.Getenv("ZP_UPDATE_GOLDEN") == "1" {
				if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, pretty.Bytes(), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			want, err := os.ReadFile(path) //nolint:gosec // G304: fixed test data path.
			if err != nil {
				t.Fatal(err)
			}
			want = bytes.ReplaceAll(want, []byte("\r\n"), []byte("\n"))
			if !bytes.Equal(pretty.Bytes(), want) {
				t.Fatalf("%s body changed:\n%s\nwant:\n%s", e.Name, pretty.Bytes(), want)
			}
		})
	}
}
