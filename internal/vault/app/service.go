package app

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/zoiko/zoikopay/internal/platform/db"
	"github.com/zoiko/zoikopay/internal/platform/ids"
	"github.com/zoiko/zoikopay/internal/vault/domain"
)

// Service implements BC-06 PCI-aligned tokenization, saved method lifecycle,
// wallet signature verification, atomic single-use consumption, and DEK rotation.
type Service struct {
	Pool         db.Beginner // zp_vault pool on isolated zoikopay_vault database
	Keys         *domain.KeyManager
	WalletConfig domain.WalletVerifyConfig
	IDs          ids.Generator
	Now          func() time.Time
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

// CreateSessionInput binds a Hosted Fields tokenization session to merchant, checkout, and origin.
type CreateSessionInput struct {
	Tenant            db.Tenant
	MerchantID        string
	CheckoutSessionID string
	AllowedOrigin     string
	CustomerReference string
	MethodTypes       []domain.MethodType
	SingleUseOnly     bool
	TTL               time.Duration
}

type CreatedSession struct {
	TokenSessionID string              `json:"token_session_id"`
	CSRFNonce      string              `json:"csrf_nonce"`
	AllowedOrigin  string              `json:"allowed_origin"`
	MethodTypes    []domain.MethodType `json:"method_types"`
	ExpiresAt      time.Time           `json:"expires_at"`
}

// EnsureActiveKEK idempotently records the active KEK ID in vault.kek_registry.
func (s *Service) EnsureActiveKEK(ctx context.Context) error {
	if s.Pool == nil || s.Keys == nil {
		return errors.New("vault: pool and key manager required")
	}
	now := s.now()
	kekID := s.Keys.ActiveKEKID()
	return db.InTx(ctx, s.Pool, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM vault.kek_registry WHERE kek_id = $1)`, kekID).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE vault.kek_registry SET status = 'DECRYPT_ONLY', rotated_at_utc = $1 WHERE status = 'ACTIVE'`, now); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO vault.kek_registry (kek_id, status, algorithm, created_at_utc)
			VALUES ($1, 'ACTIVE', 'AES-256-GCM-WRAP', $2)
			ON CONFLICT (kek_id) DO NOTHING`, kekID, now)
		return err
	})
}

// CreateTokenSession creates a short-lived tks_ session bound strictly to merchant + allowedOrigin.
func (s *Service) CreateTokenSession(ctx context.Context, in CreateSessionInput) (CreatedSession, error) {
	if in.Tenant.Environment != "TEST" {
		return CreatedSession{}, domain.ErrLiveBlocked
	}
	if in.Tenant.TenantID == "" || in.MerchantID == "" || in.CheckoutSessionID == "" || in.AllowedOrigin == "" {
		return CreatedSession{}, fmt.Errorf("%w: tenant, merchant, checkout_session_id, and allowed_origin required", domain.ErrInvalidInput)
	}
	if len(in.MethodTypes) == 0 {
		return CreatedSession{}, fmt.Errorf("%w: at least one method_type required", domain.ErrInvalidInput)
	}
	methods := make([]string, 0, len(in.MethodTypes))
	for _, m := range in.MethodTypes {
		if !m.Valid() {
			return CreatedSession{}, fmt.Errorf("%w: unsupported method_type %q", domain.ErrInvalidInput, m)
		}
		methods = append(methods, string(m))
	}
	ttl := in.TTL
	if ttl <= 0 || ttl > 30*time.Minute {
		ttl = 15 * time.Minute
	}
	nonceBytes := make([]byte, 24)
	if _, err := rand.Read(nonceBytes); err != nil {
		return CreatedSession{}, err
	}
	nonce := hex.EncodeToString(nonceBytes)
	nonceHash := sha256Hex(nonce)
	now := s.now()
	exp := now.Add(ttl)
	sessUUID := s.IDs.NewInternal()
	pubID := s.IDs.NewPublic(ids.TokenSession)

	err := db.InTenantTx(ctx, s.Pool, in.Tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
			INSERT INTO vault.token_sessions (
				session_id, public_id, environment, tenant_id, merchant_id, checkout_session_id,
				allowed_origin, csrf_nonce_sha256, customer_reference, method_types, single_use_only,
				status, expires_at_utc, created_at_utc
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'OPEN',$12,$13)`,
			sessUUID, pubID, in.Tenant.Environment, in.Tenant.TenantID, in.MerchantID,
			in.CheckoutSessionID, in.AllowedOrigin, nonceHash, nullableText(in.CustomerReference),
			methods, in.SingleUseOnly, exp, now,
		)
		return err
	})
	if err != nil {
		return CreatedSession{}, fmt.Errorf("create token session: %w", err)
	}
	return CreatedSession{
		TokenSessionID: pubID,
		CSRFNonce:      nonce,
		AllowedOrigin:  in.AllowedOrigin,
		MethodTypes:    in.MethodTypes,
		ExpiresAt:      exp,
	}, nil
}

// TokenizeSessionRequest carries Hosted Fields / Wallet payload directly to BC-06 Vault.
type TokenizeSessionRequest struct {
	TokenSessionID string
	RequestOrigin  string
	CSRFNonce      string
	MethodType     domain.MethodType
	Card           *domain.CardInput
	UPI            *domain.UPIInput
	BankTransfer   *domain.BankTransferInput
	ApplePay       *domain.ApplePayPaymentToken
	GooglePay      *domain.GooglePayToken
	SaveForFuture  bool
	ConsentPurpose string // stored verbatim as consent evidence, 3..maxConsentPurposeRunes characters
}

type TokenizedOutput struct {
	TokenRef        string                   `json:"token_ref"`
	PaymentMethodID string                   `json:"payment_method_id,omitempty"`
	UsageMode       domain.UsageMode         `json:"usage_mode"`
	Summary         domain.InstrumentSummary `json:"summary"`
	ExpiresAt       time.Time                `json:"expires_at"`
}

// TokenizeFromSession authenticates the tks_ origin/nonce, verifies synthetic/wallet payloads,
// seals ciphertext under AES-256-GCM DEK/KEK, and returns only opaque references.
func (s *Service) TokenizeFromSession(ctx context.Context, tenant db.Tenant, req TokenizeSessionRequest) (TokenizedOutput, error) {
	if tenant.Environment != "TEST" {
		return TokenizedOutput{}, domain.ErrLiveBlocked
	}
	if err := s.EnsureActiveKEK(ctx); err != nil {
		return TokenizedOutput{}, err
	}
	now := s.now()
	nonceHash := sha256Hex(strings.TrimSpace(req.CSRFNonce))

	var out TokenizedOutput
	err := db.InTenantTx(ctx, s.Pool, tenant, func(tx pgx.Tx) error {
		var (
			sessID, sessEnv, merchID, allowedOrig, expectedHash, sessStatus string
			custRef                                                         *string
			methodTypes                                                     []string
			singleOnly                                                      bool
			sessExp                                                         time.Time
		)
		err := tx.QueryRow(ctx, `
			SELECT session_id, environment, merchant_id, allowed_origin, csrf_nonce_sha256,
			       customer_reference, method_types, single_use_only, status, expires_at_utc
			FROM vault.token_sessions
			WHERE public_id = $1 AND tenant_id = $2
			FOR UPDATE`, req.TokenSessionID, tenant.TenantID).
			Scan(&sessID, &sessEnv, &merchID, &allowedOrig, &expectedHash, &custRef, &methodTypes, &singleOnly, &sessStatus, &sessExp)
		if err != nil {
			return domain.ErrSessionInvalid
		}
		if sessEnv != tenant.Environment || sessStatus != "OPEN" || !sessExp.After(now) ||
			!strings.EqualFold(allowedOrig, strings.TrimSpace(req.RequestOrigin)) || nonceHash != expectedHash {
			return domain.ErrSessionInvalid
		}
		methodAllowed := false
		for _, m := range methodTypes {
			if m == string(req.MethodType) {
				methodAllowed = true
				break
			}
		}
		if !methodAllowed {
			return fmt.Errorf("%w: method %q not enabled for token session", domain.ErrInvalidInput, req.MethodType)
		}

		var summary domain.InstrumentSummary
		var sealed domain.SealedPayload
		switch req.MethodType {
		case domain.MethodCard:
			if req.Card == nil {
				return fmt.Errorf("%w: card payload missing", domain.ErrInvalidInput)
			}
			summary, sealed, err = domain.ValidateCardInput(*req.Card, tenant.Environment, now)
		case domain.MethodUPI:
			if req.UPI == nil {
				return fmt.Errorf("%w: upi payload missing", domain.ErrInvalidInput)
			}
			summary, sealed, err = domain.ValidateUPI(*req.UPI, tenant.Environment)
		case domain.MethodBankTransfer:
			if req.BankTransfer == nil {
				return fmt.Errorf("%w: bank_transfer payload missing", domain.ErrInvalidInput)
			}
			summary, sealed, err = domain.ValidateBankTransfer(*req.BankTransfer, tenant.Environment)
		case domain.MethodApplePay:
			if req.ApplePay == nil {
				return fmt.Errorf("%w: apple_pay token missing", domain.ErrInvalidInput)
			}
			summary, sealed, err = domain.VerifyApplePayToken(*req.ApplePay, tenant.Environment, now, s.WalletConfig)
		case domain.MethodGooglePay:
			if req.GooglePay == nil {
				return fmt.Errorf("%w: google_pay token missing", domain.ErrInvalidInput)
			}
			summary, sealed, err = domain.VerifyGooglePayToken(*req.GooglePay, tenant.Environment, now, s.WalletConfig)
		default:
			return fmt.Errorf("%w: unsupported method %q", domain.ErrInvalidInput, req.MethodType)
		}
		if err != nil {
			return err
		}

		usage := domain.UsageSingleUse
		tokenExp := now.Add(15 * time.Minute)
		var pmUUID *string
		var pmPubID string
		customer := ""
		if custRef != nil {
			customer = *custRef
		}
		summaryJSON, err := json.Marshal(summary)
		if err != nil {
			return err
		}
		fingerprint := s.Keys.BlindFingerprint(tenant.TenantID, merchID, tenant.Environment, string(req.MethodType), sealed.PrimaryValue)

		if req.SaveForFuture {
			if singleOnly || customer == "" || len(strings.TrimSpace(req.ConsentPurpose)) < 3 {
				return fmt.Errorf("%w: saving payment method requires reusable session, customer reference, and explicit consent purpose", domain.ErrInvalidInput)
			}
			if utf8.RuneCountInString(strings.TrimSpace(req.ConsentPurpose)) > maxConsentPurposeRunes {
				return fmt.Errorf("%w: consent text is longer than %d characters", domain.ErrInvalidInput, maxConsentPurposeRunes)
			}
			usage = domain.UsageReusable
			pmExp := now.Add(365 * 24 * time.Hour)
			tokenExp = pmExp
			id := s.IDs.NewInternal()
			pmUUID = &id
			pmPubID = s.IDs.NewPublic(ids.PaymentMethod)
			if _, err := tx.Exec(ctx, `
				INSERT INTO vault.payment_methods (
					method_id, public_id, environment, tenant_id, merchant_id, customer_reference,
					method_type, fingerprint_sha256, display_summary, consent_granted_at_utc,
					consent_purpose, status, expires_at_utc, created_at_utc
				) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ACTIVE',$12,$10)`,
				id, pmPubID, tenant.Environment, tenant.TenantID, merchID, customer,
				string(req.MethodType), fingerprint, summaryJSON, now,
				strings.TrimSpace(req.ConsentPurpose), pmExp,
			); err != nil {
				return err
			}
		}

		tokUUID := s.IDs.NewInternal()
		tokPubID := s.IDs.NewPublic(ids.PaymentMethodToken)
		envCT, err := s.Keys.Seal(sealed, tenant.TenantID, merchID, tenant.Environment, tokUUID)
		if err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO vault.payment_method_tokens (
				token_id, public_id, environment, tenant_id, merchant_id, payment_method_id,
				customer_reference, token_session_id, method_type, usage_mode, fingerprint_sha256,
				display_summary, status, expires_at_utc, created_at_utc
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'ACTIVE',$13,$14)`,
			tokUUID, tokPubID, tenant.Environment, tenant.TenantID, merchID, pmUUID,
			nullableText(customer), req.TokenSessionID, string(req.MethodType), string(usage),
			fingerprint, summaryJSON, tokenExp, now,
		); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO vault.encrypted_instruments (
				token_id, tenant_id, merchant_id, kek_id, wrapped_dek, dek_nonce,
				ciphertext, payload_nonce, aad_digest, created_at_utc
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			tokUUID, tenant.TenantID, merchID, envCT.KEKID, envCT.WrappedDEK, envCT.DEKNonce,
			envCT.Ciphertext, envCT.PayloadNonce, envCT.AADDigest, now,
		); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `UPDATE vault.token_sessions SET status = 'USED', used_at_utc = $1 WHERE session_id = $2`, now, sessID); err != nil {
			return err
		}

		if err := s.auditTx(ctx, tx, tenant.Environment, tenant.TenantID, merchID, tokPubID, "token.created", "hosted_fields", envCT.KEKID,
			map[string]any{"method_type": req.MethodType, "usage_mode": usage, "saved": pmPubID != ""}); err != nil {
			return err
		}

		out = TokenizedOutput{
			TokenRef:        tokPubID,
			PaymentMethodID: pmPubID,
			UsageMode:       usage,
			Summary:         summary,
			ExpiresAt:       tokenExp,
		}
		return nil
	})
	if err != nil {
		return TokenizedOutput{}, err
	}
	return out, nil
}

// VerifyRequest validates and optionally consumes a pmt_ or pm_ reference for a PaymentIntent.
type VerifyRequest struct {
	Tenant          db.Tenant
	MerchantID      string
	TokenRef        string // pmt_ or pm_
	ConsumeIntentID string // optional pi_ ID; atomically consumes SINGLE_USE tokens
	ActorID         string
}

type VerifyResponse struct {
	Valid     bool                     `json:"valid"`
	TokenRef  string                   `json:"token_ref"`
	UsageMode domain.UsageMode         `json:"usage_mode"`
	Summary   domain.InstrumentSummary `json:"summary"`
	KEKID     string                   `json:"kek_id"`
}

// maxConsentPurposeRunes matches the payment_methods_consent_purpose_check bound (migration 00004).
const maxConsentPurposeRunes = 2000

// VerifyAndConsume enforces scope, expiry, revocation, saved-method active state, and single-use replay protection.
func (s *Service) VerifyAndConsume(ctx context.Context, req VerifyRequest) (VerifyResponse, error) {
	if req.Tenant.Environment != "TEST" {
		return VerifyResponse{}, domain.ErrLiveBlocked
	}
	now := s.now()
	var res VerifyResponse

	err := db.InTenantTx(ctx, s.Pool, req.Tenant, func(tx pgx.Tx) error {
		var (
			tokUUID, env, merchID, methodType, usageStr, status string
			pmID, consumedIntentID                              *string
			summaryRaw                                          []byte
			exp                                                 time.Time
			pmStatus                                            *string
			pmExp                                               *time.Time
		)
		var q string
		if strings.HasPrefix(req.TokenRef, "pm_") {
			q = `
				SELECT t.token_id, t.environment, t.merchant_id, t.method_type, t.usage_mode,
				       t.status, t.consumed_intent_id, t.payment_method_id, t.display_summary, t.expires_at_utc,
				       pm.status, pm.expires_at_utc
				FROM vault.payment_method_tokens t
				JOIN vault.payment_methods pm ON pm.method_id = t.payment_method_id
				WHERE pm.public_id = $1 AND t.tenant_id = $2
				ORDER BY t.created_at_utc DESC LIMIT 1
				FOR UPDATE OF t`
		} else {
			q = `
				SELECT t.token_id, t.environment, t.merchant_id, t.method_type, t.usage_mode,
				       t.status, t.consumed_intent_id, t.payment_method_id, t.display_summary, t.expires_at_utc,
				       pm.status, pm.expires_at_utc
				FROM vault.payment_method_tokens t
				LEFT JOIN vault.payment_methods pm ON pm.method_id = t.payment_method_id
				WHERE t.public_id = $1 AND t.tenant_id = $2
				FOR UPDATE OF t`
		}
		err := tx.QueryRow(ctx, q, req.TokenRef, req.Tenant.TenantID).
			Scan(&tokUUID, &env, &merchID, &methodType, &usageStr, &status, &consumedIntentID, &pmID, &summaryRaw, &exp, &pmStatus, &pmExp)
		if err != nil {
			return domain.ErrTokenNotFound
		}
		if env != req.Tenant.Environment || merchID != req.MerchantID {
			return domain.ErrScopeMismatch
		}
		if status == "REVOKED" || (pmStatus != nil && *pmStatus == "REVOKED") {
			return domain.ErrTokenRevoked
		}
		if pmStatus != nil && *pmStatus != "ACTIVE" {
			return domain.ErrTokenRevoked
		}
		if status == "CONSUMED" {
			// Same-intent idempotent confirm replay is permitted; cross-intent reuse is blocked.
			if req.ConsumeIntentID == "" || consumedIntentID == nil || *consumedIntentID != req.ConsumeIntentID {
				return domain.ErrTokenConsumed
			}
		}
		if status == "EXPIRED" || !exp.After(now) || (pmExp != nil && !pmExp.After(now)) {
			_, _ = tx.Exec(ctx, `UPDATE vault.payment_method_tokens SET status = 'EXPIRED' WHERE token_id = $1 AND status = 'ACTIVE'`, tokUUID)
			return domain.ErrTokenExpired
		}

		// Verify ciphertext envelope integrity (DEK unwrap + AAD check) without exposing primary secret.
		var envCT domain.EnvelopeCiphertext
		if err := tx.QueryRow(ctx, `
			SELECT kek_id, wrapped_dek, dek_nonce, ciphertext, payload_nonce, aad_digest
			FROM vault.encrypted_instruments WHERE token_id = $1`, tokUUID).
			Scan(&envCT.KEKID, &envCT.WrappedDEK, &envCT.DEKNonce, &envCT.Ciphertext, &envCT.PayloadNonce, &envCT.AADDigest); err != nil {
			return domain.ErrCryptoIntegrity
		}
		if _, err := s.Keys.Open(envCT, req.Tenant.TenantID, merchID, env, tokUUID); err != nil {
			return domain.ErrCryptoIntegrity
		}

		if req.ConsumeIntentID != "" && usageStr == string(domain.UsageSingleUse) && status == "ACTIVE" {
			if _, err := tx.Exec(ctx, `
				UPDATE vault.payment_method_tokens
				SET status = 'CONSUMED', consumed_intent_id = $1, consumed_at_utc = $2
				WHERE token_id = $3`, req.ConsumeIntentID, now, tokUUID); err != nil {
				return err
			}
		}

		var summary domain.InstrumentSummary
		_ = json.Unmarshal(summaryRaw, &summary)
		actor := req.ActorID
		if actor == "" {
			actor = "d2-execution"
		}
		eventName := "token.verified"
		if req.ConsumeIntentID != "" && usageStr == string(domain.UsageSingleUse) {
			eventName = "token.consumed"
		}
		if err := s.auditTx(ctx, tx, env, req.Tenant.TenantID, merchID, req.TokenRef, eventName, actor, envCT.KEKID,
			map[string]any{"method_type": methodType, "intent_id": req.ConsumeIntentID}); err != nil {
			return err
		}

		res = VerifyResponse{
			Valid:     true,
			TokenRef:  req.TokenRef,
			UsageMode: domain.UsageMode(usageStr),
			Summary:   summary,
			KEKID:     envCT.KEKID,
		}
		return nil
	})
	if err != nil {
		return VerifyResponse{}, err
	}
	return res, nil
}

// InstrumentRequest asks what a token is and, for an Apple Pay token, for its sealed paymentData.
type InstrumentRequest struct {
	Tenant     db.Tenant
	MerchantID string
	TokenRef   string // pmt_ or pm_
	IntentID   string // the payment intent that consumed the token
	// ReleaseWallet is true only for allowlisted processor workloads (cmd/execution's BC-04 connector).
	ReleaseWallet bool
	ActorID       string
}

// InstrumentResponse never carries card numbers. WalletPaymentData is Apple's still-encrypted paymentData,
// which only the payment processor can decrypt.
type InstrumentResponse struct {
	MethodType domain.MethodType `json:"method_type"`
	// SandboxBehavior is a documented TEST card's fixed simulated outcome (empty otherwise); TEST only.
	SandboxBehavior   string          `json:"sandbox_behavior,omitempty"`
	WalletPaymentData json.RawMessage `json:"wallet_payment_data,omitempty"`
}

// ErrWalletReleaseDenied means the caller may not receive sealed wallet payloads.
var ErrWalletReleaseDenied = errors.New("vault: wallet payload release is restricted to the processor workload")

// DescribeInstrument returns a token's method type and, for an Apple Pay token already consumed by IntentID and
// requested by an allowlisted processor workload, its sealed paymentData. Every release is audited.
func (s *Service) DescribeInstrument(ctx context.Context, req InstrumentRequest) (InstrumentResponse, error) {
	if req.Tenant.Environment != "TEST" {
		return InstrumentResponse{}, domain.ErrLiveBlocked
	}
	var res InstrumentResponse
	err := db.InTenantTx(ctx, s.Pool, req.Tenant, func(tx pgx.Tx) error {
		var tokUUID, env, merchID, methodType, status, behavior string
		var consumedIntent *string
		var q string
		if strings.HasPrefix(req.TokenRef, "pm_") {
			q = `SELECT t.token_id, t.environment, t.merchant_id, t.method_type, t.status, t.consumed_intent_id,
					coalesce(t.display_summary->>'sandbox_behavior', '')
				FROM vault.payment_method_tokens t JOIN vault.payment_methods pm ON pm.method_id = t.payment_method_id
				WHERE pm.public_id = $1 AND t.tenant_id = $2 ORDER BY t.created_at_utc DESC LIMIT 1`
		} else {
			q = `SELECT t.token_id, t.environment, t.merchant_id, t.method_type, t.status, t.consumed_intent_id,
					coalesce(t.display_summary->>'sandbox_behavior', '')
				FROM vault.payment_method_tokens t WHERE t.public_id = $1 AND t.tenant_id = $2`
		}
		if err := tx.QueryRow(ctx, q, req.TokenRef, req.Tenant.TenantID).
			Scan(&tokUUID, &env, &merchID, &methodType, &status, &consumedIntent, &behavior); err != nil {
			return domain.ErrTokenNotFound
		}
		if env != req.Tenant.Environment || merchID != req.MerchantID {
			return domain.ErrScopeMismatch
		}
		res.MethodType = domain.MethodType(methodType)
		if env == "TEST" && res.MethodType == domain.MethodCard {
			res.SandboxBehavior = behavior
		}
		if res.MethodType != domain.MethodApplePay {
			return nil
		}
		if !req.ReleaseWallet {
			return ErrWalletReleaseDenied
		}
		// Released only after BC-03 consumed the single-use token for this very intent.
		if status != "CONSUMED" || consumedIntent == nil || req.IntentID == "" || *consumedIntent != req.IntentID {
			return domain.ErrTokenConsumed
		}
		var envCT domain.EnvelopeCiphertext
		if err := tx.QueryRow(ctx, `
			SELECT kek_id, wrapped_dek, dek_nonce, ciphertext, payload_nonce, aad_digest
			FROM vault.encrypted_instruments WHERE token_id = $1`, tokUUID).
			Scan(&envCT.KEKID, &envCT.WrappedDEK, &envCT.DEKNonce, &envCT.Ciphertext, &envCT.PayloadNonce, &envCT.AADDigest); err != nil {
			return domain.ErrCryptoIntegrity
		}
		sealed, err := s.Keys.Open(envCT, req.Tenant.TenantID, merchID, env, tokUUID)
		if err != nil {
			return domain.ErrCryptoIntegrity
		}
		if len(sealed.WalletPaymentData) == 0 {
			return domain.ErrWalletInvalid
		}
		res.WalletPaymentData = sealed.WalletPaymentData
		actor := req.ActorID
		if actor == "" {
			actor = "d2-execution"
		}
		return s.auditTx(ctx, tx, env, req.Tenant.TenantID, merchID, req.TokenRef, "token.wallet_payload_released", actor, envCT.KEKID,
			map[string]any{"method_type": methodType, "intent_id": req.IntentID})
	})
	if err != nil {
		return InstrumentResponse{}, err
	}
	return res, nil
}

// SavedPaymentMethodView returns strictly masked saved method metadata.
type SavedPaymentMethodView struct {
	ID               string                   `json:"id"`
	MethodType       domain.MethodType        `json:"method_type"`
	Summary          domain.InstrumentSummary `json:"summary"`
	Status           string                   `json:"status"`
	ConsentGrantedAt time.Time                `json:"consent_granted_at"`
	ConsentPurpose   string                   `json:"consent_purpose"`
	ExpiresAt        time.Time                `json:"expires_at"`
}

func (s *Service) ListCustomerPaymentMethods(ctx context.Context, tenant db.Tenant, merchantID, customerRef string) ([]SavedPaymentMethodView, error) {
	var list []SavedPaymentMethodView
	err := db.InTenantTx(ctx, s.Pool, tenant, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT public_id, method_type, display_summary, status, consent_granted_at_utc, consent_purpose, expires_at_utc
			FROM vault.payment_methods
			WHERE tenant_id = $1 AND merchant_id = $2 AND customer_reference = $3 AND environment = $4
			ORDER BY created_at_utc DESC`, tenant.TenantID, merchantID, customerRef, tenant.Environment)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v SavedPaymentMethodView
			var rawSum []byte
			var mStr string
			if err := rows.Scan(&v.ID, &mStr, &rawSum, &v.Status, &v.ConsentGrantedAt, &v.ConsentPurpose, &v.ExpiresAt); err != nil {
				return err
			}
			v.MethodType = domain.MethodType(mStr)
			_ = json.Unmarshal(rawSum, &v.Summary)
			list = append(list, v)
		}
		return rows.Err()
	})
	return list, err
}

// UpdateExpiryRequest updates a saved card's expiry date.
type UpdateExpiryRequest struct {
	Tenant            db.Tenant
	MerchantID        string
	PaymentMethodID   string // pm_
	CustomerReference string
	ExpMonth          int
	ExpYear           int
	ActorID           string
}

// UpdatePaymentMethodExpiry changes only the expiry in the masked summaries of an ACTIVE saved card (and its
// active reusable tokens). The sealed instrument is never opened or re-sealed, and no card number is accepted.
// Repeating the same values returns the same view. Rows are locked, so concurrent updates serialize.
func (s *Service) UpdatePaymentMethodExpiry(ctx context.Context, req UpdateExpiryRequest) (SavedPaymentMethodView, error) {
	if req.Tenant.Environment != "TEST" {
		return SavedPaymentMethodView{}, domain.ErrLiveBlocked
	}
	if err := domain.ValidateExpiryUpdate(req.ExpMonth, req.ExpYear, s.now()); err != nil {
		return SavedPaymentMethodView{}, err
	}
	cust := strings.TrimSpace(req.CustomerReference)
	if cust == "" || !strings.HasPrefix(req.PaymentMethodID, "pm_") {
		return SavedPaymentMethodView{}, domain.ErrTokenNotFound
	}
	actor := req.ActorID
	if actor == "" {
		actor = "gateway"
	}
	var out SavedPaymentMethodView
	err := db.InTenantTx(ctx, s.Pool, req.Tenant, func(tx pgx.Tx) error {
		var pmUUID, mStr, status string
		var raw []byte
		err := tx.QueryRow(ctx, `
			SELECT method_id, method_type, status, display_summary, consent_granted_at_utc, consent_purpose, expires_at_utc
			FROM vault.payment_methods
			WHERE public_id = $1 AND tenant_id = $2 AND merchant_id = $3 AND customer_reference = $4 AND environment = $5
			FOR UPDATE`, req.PaymentMethodID, req.Tenant.TenantID, req.MerchantID, cust, req.Tenant.Environment).
			Scan(&pmUUID, &mStr, &status, &raw, &out.ConsentGrantedAt, &out.ConsentPurpose, &out.ExpiresAt)
		if err != nil {
			return domain.ErrTokenNotFound
		}
		if status != "ACTIVE" {
			return domain.ErrTokenRevoked
		}
		if domain.MethodType(mStr) != domain.MethodCard {
			return fmt.Errorf("%w: only saved cards have an expiry date", domain.ErrInvalidInput)
		}
		var summary domain.InstrumentSummary
		if err := json.Unmarshal(raw, &summary); err != nil {
			return err
		}
		changed := summary.ExpMonth != req.ExpMonth || summary.ExpYear != req.ExpYear
		if changed {
			prev := map[string]any{"exp_month": summary.ExpMonth, "exp_year": summary.ExpYear}
			patch, _ := json.Marshal(map[string]int{"exp_month": req.ExpMonth, "exp_year": req.ExpYear})
			if _, err := tx.Exec(ctx, `UPDATE vault.payment_methods SET display_summary = display_summary || $1::jsonb WHERE method_id = $2`, patch, pmUUID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				UPDATE vault.payment_method_tokens SET display_summary = display_summary || $1::jsonb
				WHERE payment_method_id = $2 AND status = 'ACTIVE'`, patch, pmUUID); err != nil {
				return err
			}
			if err := s.auditTx(ctx, tx, req.Tenant.Environment, req.Tenant.TenantID, req.MerchantID, req.PaymentMethodID, "payment_method.expiry_updated", actor, "",
				map[string]any{"previous": prev, "exp_month": req.ExpMonth, "exp_year": req.ExpYear}); err != nil {
				return err
			}
			summary.ExpMonth, summary.ExpYear = req.ExpMonth, req.ExpYear
		}
		out.ID = req.PaymentMethodID
		out.MethodType = domain.MethodType(mStr)
		out.Summary = summary
		out.Status = status
		return nil
	})
	if err != nil {
		return SavedPaymentMethodView{}, err
	}
	return out, nil
}

// RevokePaymentMethod irreversibly revokes a saved pm_ method and all linked tokens.
func (s *Service) RevokePaymentMethod(ctx context.Context, tenant db.Tenant, merchantID, pmPublicID, reason, actor string) error {
	now := s.now()
	if strings.TrimSpace(reason) == "" {
		reason = "customer_requested"
	}
	if actor == "" {
		actor = "gateway"
	}
	return db.InTenantTx(ctx, s.Pool, tenant, func(tx pgx.Tx) error {
		var pmUUID string
		err := tx.QueryRow(ctx, `
			SELECT method_id FROM vault.payment_methods
			WHERE public_id = $1 AND tenant_id = $2 AND merchant_id = $3 AND environment = $4
			FOR UPDATE`, pmPublicID, tenant.TenantID, merchantID, tenant.Environment).Scan(&pmUUID)
		if err != nil {
			return domain.ErrTokenNotFound
		}
		if _, err := tx.Exec(ctx, `
			UPDATE vault.payment_methods SET status = 'REVOKED', revoked_at_utc = $1, revoked_reason = $2
			WHERE method_id = $3`, now, reason, pmUUID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			UPDATE vault.payment_method_tokens SET status = 'REVOKED'
			WHERE payment_method_id = $1 AND status = 'ACTIVE'`, pmUUID); err != nil {
			return err
		}
		return s.auditTx(ctx, tx, tenant.Environment, tenant.TenantID, merchantID, pmPublicID, "payment_method.revoked", actor, "",
			map[string]any{"reason": reason})
	})
}

// RotateTenantDEKs rotates DEKs encrypted under older KEKs inside tenant scope to the current active KEK.
func (s *Service) RotateTenantDEKs(ctx context.Context, tenant db.Tenant, merchantID, actor string) (int, error) {
	if err := s.EnsureActiveKEK(ctx); err != nil {
		return 0, err
	}
	activeKEK := s.Keys.ActiveKEKID()
	now := s.now()
	count := 0
	err := db.InTenantTx(ctx, s.Pool, tenant, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			SELECT e.token_id, e.kek_id, e.wrapped_dek, e.dek_nonce, e.ciphertext, e.payload_nonce, e.aad_digest
			FROM vault.encrypted_instruments e
			WHERE e.tenant_id = $1 AND e.merchant_id = $2 AND e.kek_id <> $3 AND e.shredded_at_utc IS NULL
			FOR UPDATE`, tenant.TenantID, merchantID, activeKEK)
		if err != nil {
			return err
		}
		type item struct {
			tokID string
			ct    domain.EnvelopeCiphertext
		}
		var list []item
		for rows.Next() {
			var it item
			if err := rows.Scan(&it.tokID, &it.ct.KEKID, &it.ct.WrappedDEK, &it.ct.DEKNonce, &it.ct.Ciphertext, &it.ct.PayloadNonce, &it.ct.AADDigest); err != nil {
				rows.Close()
				return err
			}
			list = append(list, it)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, it := range list {
			next, err := s.Keys.RewrapDEK(it.ct, tenant.TenantID, merchantID, tenant.Environment, it.tokID)
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				UPDATE vault.encrypted_instruments
				SET kek_id = $1, wrapped_dek = $2, dek_nonce = $3, rotated_at_utc = $4
				WHERE token_id = $5`, next.KEKID, next.WrappedDEK, next.DEKNonce, now, it.tokID); err != nil {
				return err
			}
			count++
		}
		if count > 0 {
			return s.auditTx(ctx, tx, tenant.Environment, tenant.TenantID, merchantID, activeKEK, "vault.kek_rotated", actor, activeKEK,
				map[string]any{"rewrapped_count": count})
		}
		return nil
	})
	return count, err
}

func (s *Service) auditTx(ctx context.Context, tx pgx.Tx, env, tenantID, merchantID, subj, eventType, actor, kekID string, meta map[string]any) error {
	rawMeta, _ := json.Marshal(meta)
	_, err := tx.Exec(ctx, `
		INSERT INTO vault.token_audit_events (
			event_id, environment, tenant_id, merchant_id, subject_public_id,
			event_type, actor_id, kek_id, metadata, created_at_utc
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		s.IDs.NewInternal(), env, tenantID, merchantID, subj, eventType, actor, nullableText(kekID), rawMeta, s.now())
	return err
}

func sha256Hex(v string) string {
	sum := sha256.Sum256([]byte(v))
	return hex.EncodeToString(sum[:])
}

func nullableText(v string) *string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	t := strings.TrimSpace(v)
	return &t
}
