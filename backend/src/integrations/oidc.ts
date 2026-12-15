import * as client from "openid-client";
import type { Config } from "../config.js";
import { AppError } from "../types/errors.js";

export interface IdentityClaims {
  sub: string;
  username: string;
  displayName: string;
  authTime: number;
  refreshToken?: string;
  /** Kept server-side only; the console calls the Go gateway with it (Q39). Never logged. */
  accessToken?: string;
  /** Epoch ms. */
  accessTokenExpiresAt?: number;
  /** The account's email and whether the identity provider has verified it (Q42). */
  email?: string;
  emailVerified?: boolean;
  /** ISO 3166-1 alpha-2 country chosen on Register; absent when not set or not a valid code. */
  country?: string;
  /**
   * True when the person created this account themselves (Register), false for
   * accounts an administrator provisioned (staff, seeded personas, invitees):
   * Zoiko iD marks those with `zp_account_origin` = "provisioned", an attribute
   * only an administrator can set (Q42 42.15).
   */
  selfRegistered?: boolean;
}

/** A renewed access token, and the rotated refresh token when the provider issues one. */
export interface TokenSet {
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken?: string;
  /** From the renewed ID token, when the provider sends one: the email may have changed or been verified since sign-in. */
  email?: string;
  emailVerified?: boolean;
}

export interface AuthorizationRequest {
  url: string;
  state: string;
  nonce: string;
  codeVerifier: string;
}

/**
 * Why the console sends someone to the identity provider's page. Each sign-in
 * attempt is single use and lives in the server-side session only.
 */
export type AuthorizationIntent = "signin" | "register" | "reauth" | "password" | "verify-email" | "change-email";

/** Standard OIDC request options, plus Keycloak's application-initiated action. */
export interface AuthorizationOptions {
  /** "login": ask for the password again; "create": open the create-account page. */
  prompt?: "login" | "create";
  /** Seconds since the last password entry that are still acceptable (0: now). */
  maxAge?: number;
  /** Pre-fills the email on the provider's page; never trusted on return. */
  loginHint?: string;
  /** Keycloak application-initiated action. */
  kcAction?: "UPDATE_PASSWORD" | "VERIFY_EMAIL" | "UPDATE_EMAIL" | "webauthn-register-passwordless" | "webauthn-register" | "CONFIGURE_TOTP" | "generate-recovery-authn-codes";
}

export interface AuthorizationTransaction extends AuthorizationRequest {
  intent: AuthorizationIntent;
  redirectUri: string;
  /** Console path to return to; already checked to be same-origin. */
  returnTo: string;
  createdAt: number;
}

/** What the auth routes need from the identity provider. Swappable in tests. */
export interface IdentityProvider {
  /** Builds the provider URL to send the browser to (authorization code + PKCE). */
  authorizationRequest(redirectUri: string, options?: AuthorizationOptions): Promise<AuthorizationRequest>;
  /**
   * Exchanges the one-time code for tokens and verifies the ID token (state,
   * nonce, PKCE). Throws AppError 401 when anything does not verify.
   */
  authorizationCallback(url: URL, transaction: AuthorizationTransaction): Promise<IdentityClaims>;
  /**
   * Renews the access token with the refresh token. Throws AppError 401
   * SESSION_EXPIRED when the provider no longer accepts it, 503 when it cannot be reached.
   */
  refresh(refreshToken: string): Promise<TokenSet>;
  /** Ends the identity-provider session. Best effort. */
  logout(refreshToken: string | undefined): Promise<void>;
}

/**
 * Keycloak realm `zoikopay` (local stand-in for Zoiko iD).
 *
 * Everyone signs in on Zoiko iD's own page (the Zoiko Pay login theme) with
 * the authorization-code flow and PKCE; the console never sees a password
 * (ADR 0008, OPEN_QUESTIONS Q41). The backend is a confidential client and
 * keeps every token in the server-side session; none reaches the browser.
 * Only standard OIDC is used, except Keycloak's `kc_action` for password change,
 * email verification and email change.
 */
export class KeycloakProvider implements IdentityProvider {
  private config?: Promise<client.Configuration>;

  constructor(private readonly cfg: Config) {}

  private configuration(): Promise<client.Configuration> {
    this.config ??= client
      .discovery(new URL(this.cfg.oidc.issuer), this.cfg.oidc.clientId, this.cfg.oidc.clientSecret, undefined,
        // Local Keycloak is plain HTTP. Production issuers must be HTTPS.
        this.cfg.production ? {} : { execute: [client.allowInsecureRequests] })
      .catch((err: unknown) => {
        this.config = undefined; // retry discovery on the next attempt
        throw new AppError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "Sign-in is temporarily unavailable",
          `Could not reach the identity provider: ${(err as Error).message}`);
      });
    return this.config;
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    const config = await this.configuration();
    let tokens;
    try {
      tokens = await client.refreshTokenGrant(config, refreshToken);
    } catch (err) {
      if ((err as { error?: string }).error === "invalid_grant") {
        throw new AppError(401, "SESSION_EXPIRED", "Your session has expired", "Sign in again to continue.");
      }
      throw new AppError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "Sign-in is temporarily unavailable", "The identity provider could not renew the session.");
    }
    const at = accessTokenOf(tokens);
    if (!at.accessToken || at.accessTokenExpiresAt === undefined) {
      throw new AppError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "Sign-in is temporarily unavailable", "No access token was returned.");
    }
    const claims = tokens.claims();
    return { accessToken: at.accessToken, accessTokenExpiresAt: at.accessTokenExpiresAt, refreshToken: tokens.refresh_token ?? refreshToken,
      ...(claims ? emailOf(claims) : {}) };
  }

  async authorizationRequest(redirectUri: string, options: AuthorizationOptions = {}): Promise<AuthorizationRequest> {
    const configuration = await this.configuration();
    const codeVerifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: redirectUri, response_type: 'code', scope: 'openid profile email',
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier), code_challenge_method: 'S256', state, nonce,
      ...(options.prompt ? { prompt: options.prompt } : {}),
      ...(options.maxAge !== undefined ? { max_age: String(options.maxAge) } : {}),
      ...(options.loginHint ? { login_hint: options.loginHint } : {}),
      ...(options.kcAction ? { kc_action: options.kcAction } : {}),
    });
    return { url: url.href, codeVerifier, state, nonce };
  }

  async authorizationCallback(url: URL, transaction: AuthorizationTransaction): Promise<IdentityClaims> {
    try {
      const tokens = await client.authorizationCodeGrant(await this.configuration(), url, {
        pkceCodeVerifier: transaction.codeVerifier, expectedState: transaction.state,
        expectedNonce: transaction.nonce, idTokenExpected: true,
      });
      const claims = tokens.claims();
      if (!claims?.sub) throw new Error('Missing subject');
      const username = typeof claims.preferred_username === 'string' ? claims.preferred_username : claims.sub;
      return { sub: claims.sub, username, displayName: typeof claims.name === 'string' && claims.name ? claims.name : username,
        authTime: typeof claims.auth_time === 'number' ? claims.auth_time : Math.floor(Date.now() / 1000), refreshToken: tokens.refresh_token,
        ...accessTokenOf(tokens), ...emailOf(claims), ...countryOf(claims), selfRegistered: claims.zp_account_origin !== "provisioned" };
    } catch {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Sign-in could not be verified');
    }
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    try {
      await client.tokenRevocation(await this.configuration(), refreshToken, { token_type_hint: "refresh_token" });
    } catch {
      // Best effort: the console session is destroyed regardless.
    }
  }
}

/** The access token and its expiry. Without expires_in it counts as expired, so the next request renews it. */
function accessTokenOf(tokens: { access_token?: string; expires_in?: number }): Pick<IdentityClaims, "accessToken" | "accessTokenExpiresAt"> {
  if (!tokens.access_token) return {};
  return { accessToken: tokens.access_token, accessTokenExpiresAt: Date.now() + (tokens.expires_in ?? 0) * 1000 };
}

/** Email and its verified flag from ID token claims. Only a literal `true` counts as verified. */
function emailOf(claims: Record<string, unknown>): { email?: string; emailVerified: boolean } {
  const email = typeof claims.email === "string" && claims.email ? claims.email : undefined;
  return { ...(email ? { email } : {}), emailVerified: claims.email_verified === true };
}

/** The Register country (ID token only), kept when it is a two-letter code. */
function countryOf(claims: Record<string, unknown>): { country?: string } {
  return typeof claims.country === "string" && /^[A-Z]{2}$/.test(claims.country) ? { country: claims.country } : {};
}
