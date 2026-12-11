package domain_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/merchant/domain"
)

func TestSandboxAnswers(t *testing.T) {
	ok := domain.SandboxAnswers{BusinessName: "  Dana's Bakery ", Country: "GB", Website: "https://bakery.example.test",
		Description: " Bread and cakes ", Products: []string{"billing", "payments", "billing"}, SetupPath: "guided"}
	got, err := ok.Normalize()
	if err != nil {
		t.Fatalf("valid answers: %v", err)
	}
	if got.BusinessName != "Dana's Bakery" || got.Description != "Bread and cakes" ||
		strings.Join(got.Products, ",") != "billing,payments" {
		t.Fatalf("normalized = %+v; want trimmed text and unique products in order", got)
	}
	if _, err := (domain.SandboxAnswers{BusinessName: "Only a name"}).Normalize(); err != nil {
		t.Fatalf("every answer but the name is optional (Skip): %v", err)
	}

	for name, a := range map[string]domain.SandboxAnswers{
		"blank name":           {BusinessName: "   "},
		"name too long":        {BusinessName: strings.Repeat("n", 201)},
		"control character":    {BusinessName: "Bad\u0007Name"},
		"token-looking name":   {BusinessName: "eyJhbGciOi"},
		"lower-case country":   {BusinessName: "x", Country: "gb"},
		"three-letter country": {BusinessName: "x", Country: "GBR"},
		"http website":         {BusinessName: "x", Website: "http://bakery.example.test"},
		"website with spaces":  {BusinessName: "x", Website: "https://bad site.example"},
		"description too long": {BusinessName: "x", Description: strings.Repeat("d", 501)},
		"token-looking text":   {BusinessName: "x", Description: "my token eyJhbGciOi"},
		"unknown product":      {BusinessName: "x", Products: []string{"crypto"}},
		"unknown setup path":   {BusinessName: "x", SetupPath: "magic"},
		"website too long":     {BusinessName: "x", Website: "https://" + strings.Repeat("a", 201)},
	} {
		var inv *domain.InvalidAnswer
		if _, err := a.Normalize(); !errors.As(err, &inv) || inv.Field == "" {
			t.Errorf("%s: err = %v; want an InvalidAnswer naming the field", name, err)
		}
	}
}
