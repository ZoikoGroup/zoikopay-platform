package domain

import (
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// SandboxAnswers are the business setup wizard's answers for an instant TEST
// sandbox (OPEN_QUESTIONS Q42). Only the business name is required: every
// other step can be skipped. The database checks the same rules again.
type SandboxAnswers struct {
	BusinessName string
	Country      string   // ISO 3166-1 alpha-2, or ""
	Website      string   // https only, or ""
	Description  string   // or ""
	Products     []string // from SandboxProducts
	SetupPath    string   // "guided", "developer" or ""
}

// SandboxProducts are the "What do you need to get started?" options.
var SandboxProducts = []string{"payments", "billing", "payouts", "platform", "other"}

// InvalidAnswer names the answer that failed and why.
type InvalidAnswer struct{ Field, Reason string }

func (e *InvalidAnswer) Error() string { return e.Field + ": " + e.Reason }

var (
	countryCode = regexp.MustCompile(`^[A-Z]{2}$`)
	httpsURL    = regexp.MustCompile(`^https://\S{3,200}$`)
)

// Normalize trims the text answers, drops repeated products and checks every
// answer. It returns the answers to store.
func (a SandboxAnswers) Normalize() (SandboxAnswers, error) {
	out := SandboxAnswers{
		BusinessName: strings.TrimSpace(a.BusinessName), Country: a.Country, Website: a.Website,
		Description: strings.TrimSpace(a.Description), SetupPath: a.SetupPath,
	}
	switch n := utf8.RuneCountInString(out.BusinessName); {
	case n == 0 || n > 200:
		return SandboxAnswers{}, &InvalidAnswer{"business_name", "1 to 200 characters"}
	case strings.IndexFunc(out.BusinessName, unicode.IsControl) >= 0 || looksLikeToken(out.BusinessName):
		return SandboxAnswers{}, &InvalidAnswer{"business_name", "plain text only"}
	}
	if out.Country != "" && !countryCode.MatchString(out.Country) {
		return SandboxAnswers{}, &InvalidAnswer{"country", "an ISO 3166-1 alpha-2 code such as GB"}
	}
	if out.Website != "" && (len(out.Website) > 208 || !httpsURL.MatchString(out.Website)) {
		return SandboxAnswers{}, &InvalidAnswer{"website", "an https:// address of at most 200 characters"}
	}
	if out.Description != "" {
		if utf8.RuneCountInString(out.Description) > 500 || looksLikeToken(out.Description) {
			return SandboxAnswers{}, &InvalidAnswer{"description", "at most 500 characters of plain text"}
		}
	}
	for _, p := range a.Products {
		if !slices.Contains(SandboxProducts, p) {
			return SandboxAnswers{}, &InvalidAnswer{"products", "choose from the listed products"}
		}
		if !slices.Contains(out.Products, p) {
			out.Products = append(out.Products, p)
		}
	}
	if out.Products == nil {
		out.Products = []string{}
	}
	if out.SetupPath != "" && out.SetupPath != "guided" && out.SetupPath != "developer" {
		return SandboxAnswers{}, &InvalidAnswer{"setup_path", "guided or developer"}
	}
	return out, nil
}

// looksLikeToken refuses text that carries a JSON Web Token, so a pasted
// token never lands in a business record (the database checks the same).
func looksLikeToken(s string) bool { return strings.Contains(s, "eyJ") }
