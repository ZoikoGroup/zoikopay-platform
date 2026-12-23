package main

import (
	"encoding/json"
	"fmt"
	stdhttp "net/http"
	"os"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/outbox"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
)

// parseAudiences reads ZP_OUTBOX_ASSERTION_AUDIENCES ("payment=zoikopay-d3-finance,..."): destinations that need
// an mTLS client certificate and a service assertion per delivery.
func parseAudiences(raw string) (map[string]string, error) {
	out := map[string]string{}
	for entry := range strings.SplitSeq(raw, ",") {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		domain, aud, ok := strings.Cut(entry, "=")
		if !ok || strings.TrimSpace(domain) == "" || strings.TrimSpace(aud) == "" {
			return nil, fmt.Errorf("invalid ZP_OUTBOX_ASSERTION_AUDIENCES entry %q: expected domain=audience", entry)
		}
		out[strings.TrimSpace(domain)] = strings.TrimSpace(aud)
	}
	return out, nil
}

// assertionPublisher builds the HTTP publisher. With audiences configured it presents the workload mTLS client
// certificate and signs a short-lived assertion scoped to each event's own tenant, merchant, cell and legal entity,
// so a consumer such as BC-05 can verify who sent the event and for which scope.
func assertionPublisher(destinations map[string]string, env string) (outbox.HTTPPublisher, error) {
	pub := outbox.HTTPPublisher{Destinations: destinations}
	audiences, err := parseAudiences(os.Getenv("ZP_OUTBOX_ASSERTION_AUDIENCES"))
	if err != nil || len(audiences) == 0 {
		return pub, err
	}
	signer, tlsCfg, err := serviceauth.SignerAndTLSFromEnv(env)
	if err != nil {
		return pub, fmt.Errorf("outbox assertions: %w", err)
	}
	if signer == nil || tlsCfg == nil {
		return pub, fmt.Errorf("outbox assertions need a workload signing key and mTLS client certificate")
	}
	pub.Client = &stdhttp.Client{
		Timeout:       10 * time.Second,
		Transport:     &stdhttp.Transport{TLSClientConfig: tlsCfg.Clone(), ForceAttemptHTTP2: true, TLSHandshakeTimeout: 5 * time.Second},
		CheckRedirect: func(*stdhttp.Request, []*stdhttp.Request) error { return stdhttp.ErrUseLastResponse },
	}
	pub.Authorize = func(req *stdhttp.Request, domain string, m outbox.Message) error {
		aud, ok := audiences[domain]
		if !ok {
			return nil
		}
		var ev outbox.Event
		if err := json.Unmarshal(m.Envelope, &ev); err != nil {
			return fmt.Errorf("decode envelope: %w", err)
		}
		corr := ev.CorrelationID
		if corr == "" {
			corr = m.EventID
		}
		tok, err := signer.Sign(serviceauth.Claims{
			Audience: aud, Environment: env, TenantID: ev.TenantID, MerchantID: ev.MerchantID, CellID: ev.CellID,
			LegalEntityID: ev.LegalEntityID, PrincipalID: "outbox-relay", ClientID: "zoiko-outbox-relay",
			GrantVersion: "relay_v1", RequestID: m.EventID, CorrelationID: corr,
		})
		if err != nil {
			return err
		}
		req.Header.Set("X-Zoiko-Service-Assertion", tok)
		return nil
	}
	return pub, nil
}
