package domain

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// CatalogEntry is one public webhook event type (docs/plans/webhooks.md §3).
//
// The catalog is a proposal pending the lead (OPEN_QUESTIONS Q45 45.L1). It
// lives only in this table: Key is stable and is what subscriptions store,
// so renaming a public Name needs no data change.
type CatalogEntry struct {
	// Key is the stable catalog key: dot-separated lower-case words.
	Key string
	// Name is the public event type merchants see (04-01: snake_case
	// object, past-tense fact).
	Name  string
	Group string
	// Source is the internal 04-06 type without its version
	// (com.zoiko.pay.<domain>.<aggregate>.<fact>); empty when none exists.
	Source      string
	SourceMajor int
	// Object names data.object; IDField is the internal payload field that
	// holds the object's public ID.
	Object  string
	IDField string
	// Meaning and NotMeaning are shown in the event picker and reference.
	Meaning    string
	NotMeaning string
	// Available entries can be subscribed to; the others are shown greyed
	// out with Reason.
	Available bool
	Reason    string
}

// Catalog is every public event type, in display order.
var Catalog = []CatalogEntry{
	{
		Key: "payment.intent.created", Name: "payment_intent.created", Group: "Intent",
		Source: "com.zoiko.pay.payment.intent.created", SourceMajor: 1, Object: "payment_intent", IDField: "payment_intent_id",
		Meaning: "The payment request was accepted.", NotMeaning: "Nothing has reached a provider yet.", Available: true,
	},
	{
		Key: "payment.authorization.confirmed", Name: "payment_intent.authorization_confirmed", Group: "Provider result",
		Source: "com.zoiko.pay.payment.authorization.confirmed", SourceMajor: 1, Object: "payment_intent", IDField: "payment_intent_id",
		Meaning: "The provider confirmed the authorization.", NotMeaning: "The money is not captured yet.", Available: true,
	},
	{
		Key: "payment.capture.confirmed", Name: "payment_intent.capture_confirmed", Group: "Provider result",
		Source: "com.zoiko.pay.payment.capture.confirmed", SourceMajor: 1, Object: "payment_intent", IDField: "payment_intent_id",
		Meaning: "The provider confirmed the capture.", NotMeaning: "The money is not settled yet.", Available: true,
	},
	{
		Key: "payment.outcome.unknown", Name: "payment_intent.outcome_unknown", Group: "Provider result",
		Source: "com.zoiko.pay.payment.outcome.unknown", SourceMajor: 1, Object: "payment_intent", IDField: "payment_intent_id",
		Meaning:    "The provider's answer is not known yet.",
		NotMeaning: "Not a failure: do not retry or cancel; wait for the next event or check the API.", Available: true,
	},
	unavailable("payment.intent.failed", "payment_intent.failed", "Provider result", "No internal event yet (OPEN_QUESTIONS Q30)."),
	unavailable("payment.intent.canceled", "payment_intent.canceled", "Provider result", "No internal event yet (OPEN_QUESTIONS Q30)."),
	unavailable("payment.intent.expired", "payment_intent.expired", "Provider result", "No internal event yet (OPEN_QUESTIONS Q30)."),
	unavailable("refund.requested", "refund.requested", "Refunds", "Refunds are not built yet."),
	unavailable("refund.confirmed", "refund.confirmed", "Refunds", "Refunds are not built yet."),
	unavailable("dispute.opened", "dispute.opened", "Disputes", "Disputes are not built yet."),
	unavailable("dispute.closed", "dispute.closed", "Disputes", "Disputes are not built yet."),
	unavailable("payout.requested", "payout.requested", "Payouts", "Payouts come later."),
	unavailable("payout.sent", "payout.sent", "Payouts", "Payouts come later."),
	unavailable("payout.failed", "payout.failed", "Payouts", "Payouts come later."),
	unavailable("payout.outcome_unknown", "payout.outcome_unknown", "Payouts", "Payouts come later."),
	unavailable("account_application.submitted", "account_application.submitted", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
	unavailable("account_application.information_required", "account_application.information_required", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
	unavailable("account_application.approved", "account_application.approved", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
	unavailable("account_application.rejected", "account_application.rejected", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
}

func unavailable(key, name, group, reason string) CatalogEntry {
	return CatalogEntry{Key: key, Name: name, Group: group, Reason: reason}
}

// InternalOnly are internal event types notify knows and never publishes:
// they are processed without a public event. Any type that is neither here
// nor a catalog source is parked for a person.
var InternalOnly = map[string]bool{
	"com.zoiko.pay.payment.attempt.requested": true, // an internal step, not a fact for merchants
}

var (
	catalogKey  = regexp.MustCompile(`^[a-z][a-z0-9_]{0,47}(\.[a-z][a-z0-9_]{0,47}){1,4}$`)
	publicName  = regexp.MustCompile(`^[a-z][a-z_]{0,47}(\.[a-z][a-z_]{0,47}){1,3}$`)
	sourceType  = regexp.MustCompile(`^com\.zoiko\.pay\.[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+$`)
	versionedTy = regexp.MustCompile(`^(com\.zoiko\.pay\.[a-z0-9_]+\.[a-z0-9_]+\.[a-z0-9_]+)\.v([1-9][0-9]*)$`)
)

// CheckCatalog checks the table: keys and names unique and well formed, and
// every available entry tied to one internal source.
func CheckCatalog(c []CatalogEntry) error {
	keys, names, sources := map[string]bool{}, map[string]bool{}, map[string]bool{}
	for _, e := range c {
		switch {
		case !catalogKey.MatchString(e.Key) || keys[e.Key]:
			return fmt.Errorf("catalog: key %q is malformed or repeated", e.Key)
		case !publicName.MatchString(e.Name) || names[e.Name] || e.Name == TestEventType:
			return fmt.Errorf("catalog: name %q is malformed or repeated", e.Name)
		case e.Group == "":
			return fmt.Errorf("catalog: %s has no group", e.Key)
		case e.Available && (!sourceType.MatchString(e.Source) || e.SourceMajor < 1 || e.Object == "" || e.IDField == "" ||
			e.Meaning == "" || e.NotMeaning == "" || e.Reason != ""):
			return fmt.Errorf("catalog: available %s needs a source, object, meaning and no reason", e.Key)
		case !e.Available && (e.Reason == "" || e.Source != ""):
			return fmt.Errorf("catalog: unavailable %s needs a reason and no source", e.Key)
		case e.Source != "" && (sources[e.Source] || InternalOnly[e.Source]):
			return fmt.Errorf("catalog: source %s is used twice", e.Source)
		}
		keys[e.Key], names[e.Name] = true, true
		if e.Source != "" {
			sources[e.Source] = true
		}
	}
	return nil
}

// EntryByName returns the entry with a public name.
func EntryByName(name string) (CatalogEntry, bool) {
	for _, e := range Catalog {
		if e.Name == name {
			return e, true
		}
	}
	return CatalogEntry{}, false
}

// EntryByKey returns the entry with a catalog key.
func EntryByKey(key string) (CatalogEntry, bool) {
	for _, e := range Catalog {
		if e.Key == key {
			return e, true
		}
	}
	return CatalogEntry{}, false
}

// Routing says what notify does with an internal event type.
type Routing int

// Routings.
const (
	// RouteUnknown: notify does not know the type; the event is parked.
	RouteUnknown Routing = iota
	// RouteInternal: known, never public; processed without a public event.
	RouteInternal
	// RoutePublic: becomes the returned catalog entry's public event.
	RoutePublic
)

// Route returns what to do with a versioned internal type such as
// com.zoiko.pay.payment.intent.created.v1. A known source with another major
// version is unknown: its payload may have changed.
func Route(eventType string) (Routing, CatalogEntry) {
	m := versionedTy.FindStringSubmatch(eventType)
	if m == nil {
		return RouteUnknown, CatalogEntry{}
	}
	major, _ := strconv.Atoi(m[2])
	for _, e := range Catalog {
		if e.Available && e.Source == m[1] && e.SourceMajor == major {
			return RoutePublic, e
		}
	}
	if InternalOnly[m[1]] {
		return RouteInternal, CatalogEntry{}
	}
	return RouteUnknown, CatalogEntry{}
}

// publicEvent is the public body of a projected event: minimal, no
// aggregate_version (45.10); the merchant fetches details over the API.
// data.status is left out until the public status names are confirmed with
// the catalog (45.L1).
type publicEvent struct {
	ID            string     `json:"id"`
	Type          string     `json:"type"`
	SchemaVersion string     `json:"schema_version"`
	APIVersion    string     `json:"api_version"`
	OccurredAt    string     `json:"occurred_at"`
	Environment   string     `json:"environment"`
	Data          publicData `json:"data"`
}

type publicData struct {
	Object string `json:"object"`
	ID     string `json:"id"`
}

// PublicEventBody returns the exact bytes of a public event. They are
// stored once and sent unchanged on every attempt and resend.
func PublicEventBody(e CatalogEntry, eventID, objectID, apiVersion, environment string, occurred time.Time) ([]byte, error) {
	if !e.Available || !signedID.MatchString(eventID) || !signedID.MatchString(objectID) || apiVersion == "" {
		return nil, fmt.Errorf("%w: public event identity", ErrSigningInput)
	}
	env := map[string]string{"TEST": "test", "LIVE": "live"}[environment]
	if env == "" {
		return nil, fmt.Errorf("%w: environment %q", ErrSigningInput, environment)
	}
	return json.Marshal(publicEvent{
		ID: eventID, Type: e.Name, SchemaVersion: SchemaVersion, APIVersion: apiVersion,
		OccurredAt: occurred.UTC().Format(time.RFC3339), Environment: env,
		Data: publicData{Object: e.Object, ID: objectID},
	})
}

// SourceFile is the name of the entry's internal schema under api/events.
func (e CatalogEntry) SourceFile() string {
	if e.Source == "" {
		return ""
	}
	parts := strings.Split(e.Source, ".")
	return parts[3] + "/" + e.Source + ".v" + strconv.Itoa(e.SourceMajor) + ".schema.json"
}
