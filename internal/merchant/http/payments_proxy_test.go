package http

import (
	"encoding/json"
	stdhttp "net/http"
	"net/http/httptest"
	"testing"
)

// TestMandateRoutesAreTestOnly: the gateway refuses mandate calls unless its execution link is TEST.
func TestMandateRoutesAreTestOnly(t *testing.T) {
	for name, proxy := range map[string]*ExecutionProxy{
		"not configured": nil,
		"LIVE":           {BaseURL: "https://d2.invalid", Environment: "LIVE"},
		"blank":          {BaseURL: "https://d2.invalid"},
	} {
		h := &Handler{execProxy: proxy}
		called := false
		next := func(stdhttp.ResponseWriter, *stdhttp.Request) { called = true }
		rec := httptest.NewRecorder()
		h.testOnly("createMandate", next)(rec, httptest.NewRequestWithContext(t.Context(), stdhttp.MethodPost, "/v1/mandates", nil))
		var p struct{ Code string }
		_ = json.Unmarshal(rec.Body.Bytes(), &p)
		if called || rec.Code != stdhttp.StatusForbidden || p.Code != "capability_not_available" {
			t.Errorf("%s: status %d code %q forwarded=%v; want 403 capability_not_available, not forwarded", name, rec.Code, p.Code, called)
		}
	}
	h := &Handler{execProxy: &ExecutionProxy{BaseURL: "https://d2.invalid", Environment: "TEST"}}
	called := false
	h.testOnly("getMandate", func(stdhttp.ResponseWriter, *stdhttp.Request) { called = true })(httptest.NewRecorder(),
		httptest.NewRequestWithContext(t.Context(), stdhttp.MethodGet, "/v1/mandates/mdt_x", nil))
	if !called {
		t.Error("TEST link: mandate request was not forwarded")
	}
}
