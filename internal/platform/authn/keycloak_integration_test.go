//go:build integration

package authn_test

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"

	"github.com/zoiko/zoikopay/internal/platform/authn"
	"github.com/zoiko/zoikopay/internal/platform/db/dbtest"
)

// keycloakImage is the Zoiko iD stand-in; keep it in sync with deploy/compose/compose.yaml.
const keycloakImage = "quay.io/keycloak/keycloak:26.4.7"

// realm is the part of deploy/compose/keycloak/zoikopay-realm.json the test
// reads, so no local credential is repeated in this file.
type realm struct {
	Clients []struct {
		ClientID string `json:"clientId"`
		Secret   string `json:"secret"`
	} `json:"clients"`
	Users []struct {
		ID          string `json:"id"`
		Username    string `json:"username"`
		Credentials []struct {
			Value string `json:"value"`
		} `json:"credentials"`
	} `json:"users"`
}

func (r realm) secret(t *testing.T, clientID string) string {
	t.Helper()
	for _, c := range r.Clients {
		if c.ClientID == clientID {
			return c.Secret
		}
	}
	t.Fatalf("client %s not in the realm import", clientID)
	return ""
}

func (r realm) user(t *testing.T, username string) (id, password string) {
	t.Helper()
	for _, u := range r.Users {
		if u.Username == username && len(u.Credentials) > 0 {
			return u.ID, u.Credentials[0].Value
		}
	}
	t.Fatalf("user %s not in the realm import", username)
	return "", ""
}

// TestKeycloakTokens runs the verifier against a real Keycloak (the local
// Zoiko iD stand-in) started from the same image and realm import as Docker
// Compose. Configuration is the only Keycloak-specific part.
func TestKeycloakTokens(t *testing.T) {
	ctx := context.Background()
	realmFile := filepath.Join(dbtest.RepoRoot(t), "deploy", "compose", "keycloak", "zoikopay-realm.json")
	themeDir := filepath.Join(dbtest.RepoRoot(t), "deploy", "compose", "keycloak", "themes", "zoikopay")
	raw, err := os.ReadFile(realmFile) //nolint:gosec // G304: repository file in a test.
	if err != nil {
		t.Fatal(err)
	}
	var rlm realm
	if err := json.Unmarshal(raw, &rlm); err != nil {
		t.Fatal(err)
	}

	ctr, err := testcontainers.Run(ctx, keycloakImage,
		testcontainers.WithCmd("start-dev", "--import-realm"),
		testcontainers.WithFiles(testcontainers.ContainerFile{
			HostFilePath: realmFile, ContainerFilePath: "/opt/keycloak/data/import/zoikopay-realm.json", FileMode: 0o644,
		}, testcontainers.ContainerFile{
			// The Zoiko Pay login theme, as Docker Compose mounts it (OPEN_QUESTIONS Q41).
			HostFilePath: themeDir, ContainerFilePath: "/opt/keycloak/themes/zoikopay", FileMode: 0o755,
		}),
		testcontainers.WithExposedPorts("8080/tcp"),
		// Keycloak can take over a minute while the rest of the integration
		// suite starts its containers. Both limits default to 60s: the overall
		// deadline (WithWaitStrategy) and the HTTP strategy's own startup timeout.
		testcontainers.WithWaitStrategyAndDeadline(4*time.Minute,
			wait.ForHTTP("/realms/zoikopay/.well-known/openid-configuration").WithPort("8080/tcp").
				WithStartupTimeout(4*time.Minute)),
	)
	testcontainers.CleanupContainer(t, ctr)
	if err != nil {
		t.Fatalf("start keycloak: %v", err)
	}
	base, err := ctr.PortEndpoint(ctx, "8080/tcp", "http")
	if err != nil {
		t.Fatal(err)
	}
	issuer := base + "/realms/zoikopay"
	jwksURL := issuer + "/protocol/openid-connect/certs"

	// The configuration documented in authn.Config matches what Keycloak publishes.
	var discovery struct {
		Issuer  string `json:"issuer"`
		JWKSURI string `json:"jwks_uri"`
	}
	getJSON(ctx, t, issuer+"/.well-known/openid-configuration", &discovery)
	if discovery.Issuer != issuer || discovery.JWKSURI != jwksURL {
		t.Fatalf("discovery = %+v; want issuer %s and jwks_uri %s", discovery, issuer, jwksURL)
	}

	v, err := authn.NewVerifier(authn.Config{
		Issuer: issuer, Audience: "zoikopay-gateway", JWKSURL: jwksURL,
		RequiredClaims: map[string]string{"typ": "Bearer"},
		// Loopback http is allowed by default; a remote Docker host needs this.
		AllowInsecureHTTP: true,
		// The production default is 5s; a busy CI host can be slower.
		HTTPClient: testClient,
	})
	if err != nil {
		t.Fatal(err)
	}

	consoleSecret := rlm.secret(t, "zoikopay-console")
	userID, password := rlm.user(t, "ops.agent")
	// The console signs people in on Zoiko iD's own page (authorization code
	// and PKCE); it never sends a password to the token endpoint (Q41).
	tokens := signInWithCode(ctx, t, issuer, "zoikopay-console", consoleSecret, "ops.agent", password)

	t.Run("the console client refuses the password grant", func(t *testing.T) {
		status := tokenStatus(ctx, t, issuer, url.Values{
			"grant_type": {"password"}, "client_id": {"zoikopay-console"}, "client_secret": {consoleSecret},
			"username": {"ops.agent"}, "password": {password}, "scope": {"openid"},
		})
		if status == http.StatusOK {
			t.Fatalf("password grant accepted; the console client must allow only the authorization-code flow")
		}
	})

	t.Run("an access token for the gateway verifies", func(t *testing.T) {
		id, err := v.Verify(ctx, tokens.Access)
		if err != nil {
			t.Fatalf("verify: %v", err)
		}
		if id.Issuer != issuer || id.Subject != userID || !slices.Contains(id.Audience, "zoikopay-gateway") {
			t.Errorf("identity = %+v; want issuer %s, subject %s, audience zoikopay-gateway", id, issuer, userID)
		}
		if id.SessionID == "" {
			t.Errorf("Keycloak's sid claim was not copied into SessionID")
		}
		if lifetime := id.ExpiresAt.Sub(id.IssuedAt); lifetime != 5*time.Minute {
			t.Errorf("token lifetime %s; want the realm's 5m", lifetime)
		}
	})

	t.Run("ID and refresh tokens are refused", func(t *testing.T) {
		_, err := v.Verify(ctx, tokens.ID) // aud zoikopay-console, typ ID
		wantInvalid(t, "ID token", err)
		_, err = v.Verify(ctx, tokens.Refresh) // HMAC-signed by Keycloak
		wantInvalid(t, "refresh token", err)
	})

	t.Run("a token minted for another client is refused", func(t *testing.T) {
		// The gateway's own service-account token has no zoikopay-gateway audience.
		svc := tokenRequest(ctx, t, issuer, url.Values{
			"grant_type": {"client_credentials"}, "client_id": {"zoikopay-gateway"},
			"client_secret": {rlm.secret(t, "zoikopay-gateway")},
		})
		_, err := v.Verify(ctx, svc.Access)
		wantInvalid(t, "client-credentials token without the gateway audience", err)
	})

	t.Run("a modified token is refused", func(t *testing.T) {
		parts := strings.Split(tokens.Access, ".")
		payload, _ := base64.RawURLEncoding.DecodeString(parts[1])
		forged := strings.Replace(string(payload), userID, "00000000-0000-4000-8000-000000000001", 1)
		parts[1] = base64.RawURLEncoding.EncodeToString([]byte(forged))
		_, err := v.Verify(ctx, strings.Join(parts, "."))
		wantInvalid(t, "subject changed to super.admin's", err)
	})

	t.Run("a verifier for another realm refuses the token", func(t *testing.T) {
		other, err := authn.NewVerifier(authn.Config{
			Issuer: base + "/realms/other", Audience: "zoikopay-gateway", JWKSURL: jwksURL, AllowInsecureHTTP: true,
			HTTPClient: testClient,
		})
		if err != nil {
			t.Fatal(err)
		}
		_, err = other.Verify(ctx, tokens.Access)
		wantInvalid(t, "issuer mismatch", err)
		if errors.Is(err, authn.ErrKeysUnavailable) {
			t.Errorf("issuer mismatch must not look like an outage")
		}
	})
}

type tokenSet struct {
	Access  string `json:"access_token"`
	ID      string `json:"id_token"`
	Refresh string `json:"refresh_token"`
}

// testClient talks to the Keycloak test container only.
var testClient = &http.Client{Timeout: 30 * time.Second}

// consoleCallback is the console's only registered redirect URI. The test
// never follows it: it reads the code from the redirect, as the console does.
const consoleCallback = "http://localhost:5173/auth/callback"

var loginFormAction = regexp.MustCompile(`<form[^>]*\bid="kc-form-login"[^>]*\baction="([^"]+)"`)

// signInWithCode signs a user in the way a browser and the console do: it
// opens Zoiko iD's sign-in page (the Zoiko Pay theme), posts the form, takes
// the one-time code from the redirect and exchanges it with the PKCE verifier.
func signInWithCode(ctx context.Context, t *testing.T, issuer, clientID, secret, username, password string) tokenSet {
	t.Helper()
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	browser := &http.Client{Timeout: 30 * time.Second, Jar: jar, CheckRedirect: func(req *http.Request, _ []*http.Request) error {
		if strings.HasPrefix(req.URL.String(), consoleCallback) {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		t.Fatal(err)
	}
	verifier := base64.RawURLEncoding.EncodeToString(buf)
	sum := sha256.Sum256([]byte(verifier))
	authorize := issuer + "/protocol/openid-connect/auth?" + url.Values{
		"client_id": {clientID}, "response_type": {"code"}, "scope": {"openid"}, "redirect_uri": {consoleCallback},
		"state": {"integration-state"}, "nonce": {"integration-nonce"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])}, "code_challenge_method": {"S256"},
	}.Encode()

	signInPage := browse(ctx, t, browser, http.MethodGet, authorize, nil)
	if signInPage.StatusCode != http.StatusOK {
		t.Fatalf("sign-in page: status %d", signInPage.StatusCode)
	}
	if !strings.Contains(signInPage.Body, `alt="Zoiko Pay"`) {
		t.Fatalf("the sign-in page is not the Zoiko Pay theme")
	}
	m := loginFormAction.FindStringSubmatch(signInPage.Body)
	if m == nil {
		t.Fatalf("the sign-in page has no sign-in form")
	}
	posted := browse(ctx, t, browser, http.MethodPost, html.UnescapeString(m[1]), url.Values{"username": {username}, "password": {password}})
	if posted.StatusCode != http.StatusFound {
		t.Fatalf("sign-in form: status %d; want a redirect to the console", posted.StatusCode)
	}
	back, err := url.Parse(posted.Location)
	if err != nil || !strings.HasPrefix(posted.Location, consoleCallback) || back.Query().Get("state") != "integration-state" {
		t.Fatalf("redirect is not the console callback with the same state")
	}
	return tokenRequest(ctx, t, issuer, url.Values{
		"grant_type": {"authorization_code"}, "client_id": {clientID}, "client_secret": {secret},
		"code": {back.Query().Get("code")}, "redirect_uri": {consoleCallback}, "code_verifier": {verifier},
	})
}

type page struct {
	StatusCode int
	Body       string
	Location   string
}

// browse sends one browser request (GET, or POST of a form) and keeps cookies in the client's jar.
func browse(ctx context.Context, t *testing.T, c *http.Client, method, u string, form url.Values) page {
	t.Helper()
	var body io.Reader
	if form != nil {
		body = strings.NewReader(form.Encode())
	}
	req, err := http.NewRequestWithContext(ctx, method, u, body)
	if err != nil {
		t.Fatal(err)
	}
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		t.Fatal(err)
	}
	return page{StatusCode: resp.StatusCode, Body: string(raw), Location: resp.Header.Get("Location")}
}

// tokenStatus posts to the token endpoint and returns only the status code.
func tokenStatus(ctx context.Context, t *testing.T, issuer string, form url.Values) int {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, issuer+"/protocol/openid-connect/token", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var ignored map[string]any
	return do(t, req, &ignored)
}

func tokenRequest(ctx context.Context, t *testing.T, issuer string, form url.Values) tokenSet {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, issuer+"/protocol/openid-connect/token", strings.NewReader(form.Encode()))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	var ts tokenSet
	status := do(t, req, &ts)
	if status != http.StatusOK || ts.Access == "" {
		t.Fatalf("token request (%s): status %d", form.Get("grant_type"), status)
	}
	return ts
}

func getJSON(ctx context.Context, t *testing.T, u string, out any) {
	t.Helper()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		t.Fatal(err)
	}
	if status := do(t, req, out); status != http.StatusOK {
		t.Fatalf("GET %s: status %d", u, status)
	}
}

// do sends req to the test container and decodes a JSON body into out.
func do(t *testing.T, req *http.Request, out any) int {
	t.Helper()
	resp, err := testClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusOK {
		if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
			t.Fatal(err)
		}
	}
	return resp.StatusCode
}
