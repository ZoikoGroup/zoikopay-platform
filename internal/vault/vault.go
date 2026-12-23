// Package vault exposes BC-06 contract types and an mTLS+EdDSA client
// so D2 execution verifies token references strictly across the isolated Vault boundary.
package vault

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	stdhttp "net/http"
	"strings"
	"time"

	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/platform/serviceauth"
	"github.com/zoiko/zoikopay/internal/vault/domain"
)

// ErrTokenRejected indicates the isolated Vault refused the token for missing, expired, revoked, or out-of-scope use.
var ErrTokenRejected = errors.New("payment method token rejected by the vault")

// Scope carries server-verified tenant/merchant authority for Vault requests.
type Scope struct {
	Environment   string
	CellID        string
	LegalEntityID string
	TenantID      string
	MerchantID    string
	ClientID      string
	PrincipalID   string
	CorrelationID string
}

// Client talks to cmd/vault over mTLS 1.3 + EdDSA workload assertions.
type Client struct {
	BaseURL string
	HTTP    *stdhttp.Client
	Signer  *serviceauth.Signer
}

// Verify checks token authenticity, scope, expiry, and revocation on cmd/vault.
func (c *Client) Verify(ctx context.Context, sc Scope, tokenRef string) error {
	return c.verifyInternal(ctx, sc, tokenRef, "")
}

// Consume atomically verifies and marks a SINGLE_USE token consumed for intentID (replay-safe).
func (c *Client) Consume(ctx context.Context, sc Scope, tokenRef, intentID string) error {
	return c.verifyInternal(ctx, sc, tokenRef, intentID)
}

func (c *Client) verifyInternal(ctx context.Context, sc Scope, tokenRef, intentID string) error {
	trimmed, err := checkRef(sc, tokenRef)
	if err != nil {
		return err
	}
	body := map[string]string{"token_ref": trimmed}
	if intentID != "" {
		body["consume_intent_id"] = intentID
	}
	status, _, err := c.post(ctx, sc, "/v1/vault/tokens/verify", body, 4096)
	if err != nil {
		return err
	}
	if status != stdhttp.StatusOK {
		return ErrTokenRejected
	}
	return nil
}

// Instrument is what the vault discloses to the execution workload about a token: its method type and, for an
// Apple Pay token consumed by the intent, Apple's still-encrypted paymentData. Never card numbers.
type Instrument struct {
	MethodType string `json:"method_type"`
	// SandboxBehavior is a documented TEST card's fixed simulated outcome (empty otherwise).
	SandboxBehavior   string          `json:"sandbox_behavior,omitempty"`
	WalletPaymentData json.RawMessage `json:"wallet_payment_data,omitempty"`
}

// DescribeInstrument asks cmd/vault what tokenRef is. The sealed wallet payload is released only to workloads
// the vault allowlists (ZP_VAULT_PROCESSOR_SPIFFE_IDS) and only after the token was consumed by intentID.
func (c *Client) DescribeInstrument(ctx context.Context, sc Scope, tokenRef, intentID string) (Instrument, error) {
	trimmed, err := checkRef(sc, tokenRef)
	if err != nil {
		return Instrument{}, err
	}
	status, raw, err := c.post(ctx, sc, "/v1/vault/tokens/instrument", map[string]string{"token_ref": trimmed, "intent_id": intentID}, 64<<10)
	if err != nil {
		return Instrument{}, err
	}
	if status != stdhttp.StatusOK {
		return Instrument{}, fmt.Errorf("%w: vault answered %d", ErrTokenRejected, status)
	}
	var out Instrument
	if err := json.Unmarshal(raw, &out); err != nil || out.MethodType == "" {
		return Instrument{}, fmt.Errorf("%w: malformed instrument reply", ErrTokenRejected)
	}
	return out, nil
}

func checkRef(sc Scope, tokenRef string) (string, error) {
	if sc.Environment != "TEST" {
		return "", domain.ErrLiveBlocked
	}
	trimmed := strings.TrimSpace(tokenRef)
	if trimmed == "" || (!strings.HasPrefix(trimmed, "pmt_") && !strings.HasPrefix(trimmed, "pm_") && !strings.HasPrefix(trimmed, "tok_") && !strings.HasPrefix(trimmed, "MOCK_")) {
		return "", ErrTokenRejected
	}
	return trimmed, nil
}

// post sends one signed request to cmd/vault and returns the status and at most limit bytes of the body.
func (c *Client) post(ctx context.Context, sc Scope, path string, body any, limit int64) (int, []byte, error) {
	if c == nil || c.BaseURL == "" {
		return 0, nil, ErrTokenRejected
	}
	corr := strings.TrimSpace(sc.CorrelationID)
	if corr == "" {
		corr = ids.NewInternal()
	}
	tok, err := c.Signer.Sign(serviceauth.Claims{
		Audience:      "zoikopay-d3-vault",
		Environment:   sc.Environment,
		TenantID:      sc.TenantID,
		MerchantID:    sc.MerchantID,
		CellID:        sc.CellID,
		LegalEntityID: sc.LegalEntityID,
		PrincipalID:   sc.PrincipalID,
		ClientID:      sc.ClientID,
		GrantVersion:  "d2_exec",
		RequestID:     ids.NewInternal(),
		CorrelationID: corr,
	})
	if err != nil {
		return 0, nil, err
	}
	raw, _ := json.Marshal(body)
	req, err := stdhttp.NewRequestWithContext(ctx, stdhttp.MethodPost, strings.TrimRight(c.BaseURL, "/")+path, bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(serviceauth.AssertionHeader, tok)
	httpCli := c.HTTP
	if httpCli == nil {
		httpCli = &stdhttp.Client{Timeout: 5 * time.Second}
	}
	resp, err := httpCli.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("%w: vault unavailable", ErrTokenRejected)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(io.LimitReader(resp.Body, limit))
	return resp.StatusCode, out, nil
}
