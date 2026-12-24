import { createHmac, randomUUID } from "node:crypto";
import { MemoryStore } from "express-session";
import { pino, type Logger } from "pino";
import type request from "supertest";
import { createApp, SESSION_COOKIE } from "../src/app.js";
import type { Environment } from "../src/types/domain.js";
import type { Config } from "../src/config.js";
import type { MembershipDirectory } from "../src/integrations/directory.js";
import type { SandboxProvisioner } from "../src/integrations/sandboxes.js";
import type { AuthorizationOptions, AuthorizationRequest, AuthorizationTransaction, IdentityClaims, IdentityProvider, TokenSet } from "../src/integrations/oidc.js";
import { HealthMonitor } from "../src/services/health.js";
import { AppError } from "../src/types/errors.js";
import { LOCAL_USERS, TestDirectory } from "./memberships.js";

export class FakeAccounts {async securityMethods(_sub:string):Promise<string[]>{return [];}}
export const ORIGIN = "http://localhost:5173";
type Agent = ReturnType<typeof request.agent>;
const SECRET = "test-only-session-secret-0123456789abcdef";
const TOKEN_TTL_MS = 5 * 60 * 1000;
export const IDP_AUTHORIZE = "http://idp.test/realms/zoikopay/protocol/openid-connect/auth";

export const testConfig: Config = {
  port: 0,
  production: false,
  logLevel: "silent",
  publicOrigin: ORIGIN,
  oidc: { issuer: "http://idp.test/realms/zoikopay", clientId: "zoikopay-console", clientSecret: "test" },
  sessionSecret: SECRET,
  goServices: [],
  gatewayUrl: "http://gateway.test",
  dataSource: "fixtures",
  soloApprovalLimitMinor: 0, // two people for every approval; solo.test.ts turns the TEST limit on
  webhookDelivery: false, // nothing leaves the process; webhooks.test.ts attaches its own sender
  webhooksBackend: "fixture", // merchant webhook screens on TEST fixtures (Q45 phase 3); never a network call
};

/** A fake access token for a user: opaque to the console, which never reads it. */
export const accessTokenFor = (username: string, n = 0) => `at-${username}-${n}`;

/**
 * Stands in for Zoiko iD's own sign-in page (Keycloak). The console never
 * sees a password: it redirects to the provider and receives a one-time code.
 * In these tests the code `code-for:<username>` means "this user signed in".
 */
export class FakeIdp implements IdentityProvider {
  loggedOut: (string | undefined)[] = [];
  refreshed: string[] = [];
  /** Refresh tokens Keycloak no longer accepts (session ended or revoked). */
  deadRefreshTokens = new Set<string>();
  extraUsers = new Map<string, IdentityClaims>();
  /**
   * What Zoiko iD knows about a user's email and Register country. Local users
   * without an entry are provisioned accounts (staff, seeded personas) with a
   * verified `<username>@example.test`. A user with an entry registered
   * themselves unless `selfRegistered` is false.
   */
  profiles = new Map<string, { email?: string; emailVerified?: boolean; country?: string; selfRegistered?: boolean }>();
  /** Every authorization request the console started, as the provider received it. */
  requests: { redirectUri: string; options: AuthorizationOptions }[] = [];
  /** Every transaction whose code the console exchanged. */
  exchanged: AuthorizationTransaction[] = [];
  /** Makes the next code exchanges fail (bad nonce, expired code, …). */
  fail = false;
  /** Makes the provider unreachable when a sign-in starts. */
  unavailable = false;
  /** How long ago the user last typed their password, as auth_time reports it. */
  authAgeSeconds = 0;
  private issued = 0;
  private started = 0;
  constructor(private readonly now: () => number = Date.now) {}

  async authorizationRequest(redirectUri: string, options: AuthorizationOptions = {}): Promise<AuthorizationRequest> {
    if (this.unavailable) throw new AppError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "Sign-in is temporarily unavailable");
    this.requests.push({ redirectUri, options });
    this.started += 1;
    const state = `state-${this.started}`;
    const url = new URL(IDP_AUTHORIZE);
    url.search = new URLSearchParams({
      response_type: "code", client_id: "zoikopay-console", redirect_uri: redirectUri, state,
      code_challenge: "challenge", code_challenge_method: "S256",
      ...(options.prompt ? { prompt: options.prompt } : {}),
      ...(options.maxAge !== undefined ? { max_age: String(options.maxAge) } : {}),
      ...(options.loginHint ? { login_hint: options.loginHint } : {}),
      ...(options.kcAction ? { kc_action: options.kcAction } : {}),
    }).toString();
    return { url: url.href, state, nonce: `nonce-${this.started}`, codeVerifier: `server-only-verifier-${this.started}` };
  }

  async authorizationCallback(url: URL, transaction: AuthorizationTransaction): Promise<IdentityClaims> {
    this.exchanged.push(transaction);
    const code = url.searchParams.get("code") ?? "";
    if (this.fail || !code.startsWith("code-for:")) throw new AppError(401, "INVALID_CREDENTIALS", "Sign-in could not be verified");
    return this.claimsFor(code.slice("code-for:".length));
  }

  claimsFor(username: string): IdentityClaims {
    const extra = this.extraUsers.get(username);
    if (extra) return extra;
    const u = LOCAL_USERS.find((x) => x.username === username);
    if (!u) throw new AppError(401, "INVALID_CREDENTIALS", "Sign-in could not be verified");
    this.issued += 1;
    const profile = this.profiles.get(username);
    return {
      sub: u.sub, username: u.username, displayName: u.displayName, authTime: Math.floor(this.now() / 1000) - this.authAgeSeconds,
      refreshToken: `rt-${username}`, accessToken: accessTokenFor(username, this.issued), accessTokenExpiresAt: this.now() + TOKEN_TTL_MS,
      email: profile?.email ?? `${username}@example.test`, emailVerified: profile?.emailVerified ?? true,
      ...(profile?.country ? { country: profile.country } : {}),
      selfRegistered: profile ? profile.selfRegistered !== false : false,
    };
  }

  async refresh(refreshToken: string): Promise<TokenSet> {
    this.refreshed.push(refreshToken);
    if (this.deadRefreshTokens.has(refreshToken)) throw new AppError(401, "SESSION_EXPIRED", "Your session has expired");
    this.issued += 1;
    const username = refreshToken.replace(/^rt-/, "").replace(/#\d+$/, "");
    const profile = this.profiles.get(username);
    return { accessToken: accessTokenFor(username, this.issued), accessTokenExpiresAt: this.now() + TOKEN_TTL_MS, refreshToken: `rt-${username}#${this.issued}`,
      ...(profile ? { email: profile.email, emailVerified: profile.emailVerified === true } : {}) };
  }

  async logout(refreshToken: string | undefined) {
    this.loggedOut.push(refreshToken);
  }
}

/** The `state` the console put in the provider URL it redirected to. */
export const stateOf = (location: string | undefined) => new URL(location ?? "http://invalid/").searchParams.get("state") ?? "";

/**
 * Signs in through the real redirect flow: the console's sign-in button
 * (same-origin POST), then the provider's callback with a one-time code.
 */
export async function signIn(agent: Agent, username: string) {
  const start = await agent.post("/auth/signin").set("Origin", ORIGIN);
  return agent.get("/auth/callback").query({ state: stateOf(start.headers.location), code: `code-for:${username}` });
}

/**
 * Step-up ("confirm it's you"): the console sends the user back to the
 * provider for a fresh sign-in, then returns to `returnTo`.
 */
export async function stepUp(agent: Agent, username: string, returnTo = "/") {
  const start = await agent.post("/auth/reauth").set("Origin", ORIGIN).type("form").send({ return_to: returnTo });
  return agent.get("/auth/callback").query({ state: stateOf(start.headers.location), code: `code-for:${username}` });
}

export function makeTestApp<D extends MembershipDirectory = TestDirectory>(
  opts: { now?: () => number; config?: Partial<Config>; idp?: FakeIdp; log?: Logger; directory?: D; sandboxes?: SandboxProvisioner } = {},
) {
  const accounts = new FakeAccounts();
  const store = new MemoryStore();
  const idp = opts.idp ?? new FakeIdp(opts.now);
  const config = { ...testConfig, ...opts.config };
  const log = opts.log ?? pino({ level: "silent" });
  const health = new HealthMonitor([], config.oidc.issuer, log);
  const directory = (opts.directory ?? new TestDirectory()) as D;
  const { app, services } = createApp({ accounts, legacyKycExercises:true, config, log, idp, sessionStore: store, health, now: opts.now, directory, sandboxes: opts.sandboxes });

  /** Creates a real server-side session for a local user and returns its signed cookie. */
  function loginAs(username: string, o: { environment?: Environment; loginAgoMs?: number; tokenExpiresInMs?: number } = {}): string {
    const u = LOCAL_USERS.find((x) => x.username === username);
    if (!u) throw new Error(`unknown test user ${username}`);
    const now = services.now();
    const sid = randomUUID();
    const sess = {
      // The session store expires cookies by the real clock, so a test on a fixed fake date would otherwise get 401
      // once that date is in the past. The app's own session rules use loginAt/authTime on the injected clock.
      cookie: { originalMaxAge: 1_800_000, expires: new Date(Date.now() + 1_800_000).toISOString(), httpOnly: true, path: "/" },
      user: {
        sub: u.sub, username: u.username, displayName: u.displayName,
        loginAt: now - (o.loginAgoMs ?? 0), authTime: Math.floor(now / 1000),
        refreshToken: `rt-${username}`, accessToken: accessTokenFor(username), accessTokenExpiresAt: now + (o.tokenExpiresInMs ?? TOKEN_TTL_MS),
        environment: o.environment ?? "TEST",
      },
    };
    store.set(sid, sess as never, () => undefined);
    const sig = createHmac("sha256", SECRET).update(sid).digest("base64").replace(/=+$/, "");
    return `${SESSION_COOKIE}=${encodeURIComponent(`s:${sid}.${sig}`)}`;
  }

  return { app, services, idp, accounts, store, loginAs, directory };
}
