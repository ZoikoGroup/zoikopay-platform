package adapters

import "testing"

func TestMockPSPScenarioFromSandboxBehavior(t *testing.T) {
	type in struct {
		behavior          string
		merchantInitiated bool
	}
	cases := map[in]string{
		{"decline", false}:            "declined_final",
		{"decline", true}:             "declined_final",
		{"insufficient_funds", false}: "declined_final",
		{"expired_card", true}:        "declined_final",
		{"decline_recurring", false}:  "", // the customer's own payment succeeds
		{"decline_recurring", true}:   "declined_final",
		{"three_ds_challenge", false}: "", // challenged by the checkout before payment; off-session charges carry no 3DS
		{"three_ds_challenge", true}:  "",
		{"", true}:                    "",
		{"anything_else", true}:       "",
	}
	for c, want := range cases {
		if got := scenarioFromSandboxBehavior(c.behavior, c.merchantInitiated); got != want {
			t.Fatalf("%+v -> %q, want %q", c, got, want)
		}
	}
	if scenarioFromToken("pm_01abc") != "" {
		t.Fatal("a vault reference carries no scenario of its own")
	}
}
