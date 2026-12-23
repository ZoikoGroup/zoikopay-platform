package mockpsp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/zoiko/zoikopay/internal/apigen/mockpspapi"
	"github.com/zoiko/zoikopay/internal/mockpsp"
)

func TestMockPSPChargesRefundsAndInquiry(t *testing.T) {
	srv := httptest.NewServer(mockpsp.NewHandler("whsec_test_1").Routes())
	defer srv.Close()

	key1 := "0196f300-0000-7000-8000-000000000001"
	reqBody := `{"provider_instruction_key":"` + key1 + `","amount_minor":"2500","currency":"INR","capture_mode":"automatic","token_ref":"tok_unknown_1"}`

	req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/mock_charges", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", `"`+key1+`"`)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	var out mockpspapi.MockOperationResult
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if out.Status != mockpspapi.Unknown || !out.SandboxOnly || !out.Simulated {
		t.Fatalf("unexpected result: %+v", out)
	}

	// Raw PAN rejected with 422.
	panBody := `{"provider_instruction_key":"0196f300-0000-7000-8000-000000000002","amount_minor":"1000","currency":"GBP","capture_mode":"automatic","token_ref":"4242424242424242"}`
	reqPan, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/mock_charges", strings.NewReader(panBody))
	reqPan.Header.Set("Content-Type", "application/json")
	reqPan.Header.Set("Idempotency-Key", `"0196f300-0000-7000-8000-000000000002"`)
	respPan, err := http.DefaultClient.Do(reqPan)
	if err != nil {
		t.Fatal(err)
	}
	_ = respPan.Body.Close()
	if respPan.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for raw PAN, got %d", respPan.StatusCode)
	}

	// Inquiry resolves unknown -> succeeded.
	reqInq, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, srv.URL+"/v1/mock_operations/"+key1, nil)
	respInq, err := http.DefaultClient.Do(reqInq)
	if err != nil {
		t.Fatal(err)
	}
	defer respInq.Body.Close()
	var inqOut mockpspapi.MockOperationResult
	if err := json.NewDecoder(respInq.Body).Decode(&inqOut); err != nil {
		t.Fatal(err)
	}
	if inqOut.Status != mockpspapi.Succeeded {
		t.Fatalf("expected succeeded after inquiry, got %s", inqOut.Status)
	}

	// Mock refund.
	refKey := "0196f300-0000-7000-8000-000000000003"
	refBody := `{"provider_instruction_key":"` + refKey + `","target_provider_reference":"` + out.ProviderReference + `","amount_minor":"1000","currency":"INR"}`
	reqRef, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, srv.URL+"/v1/mock_refunds", strings.NewReader(refBody))
	reqRef.Header.Set("Content-Type", "application/json")
	reqRef.Header.Set("Idempotency-Key", `"`+refKey+`"`)
	respRef, err := http.DefaultClient.Do(reqRef)
	if err != nil {
		t.Fatal(err)
	}
	defer respRef.Body.Close()
	if respRef.StatusCode != http.StatusOK {
		t.Fatalf("mock refund status = %d", respRef.StatusCode)
	}
}
