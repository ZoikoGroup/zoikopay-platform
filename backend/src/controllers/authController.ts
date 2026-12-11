import { timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { buildPrincipal, type SessionUser } from "../authorization/principal.js";
import type { Config } from "../config.js";
import type { AuthorizationIntent, AuthorizationOptions, AuthorizationTransaction, IdentityClaims, IdentityProvider } from "../integrations/oidc.js";
import type { Services } from "../services/context.js";
import { establishLogin } from "../services/loginSession.js";
import { createSandbox } from "../services/onboarding.js";
import { AppError } from "../types/errors.js";

/** A sign-in attempt is valid for five minutes and can be used once. */
export const ATTEMPT_TTL_MS = 5 * 60 * 1000;
/** Attempts kept per session (several tabs); the oldest is dropped first. */
const MAX_ATTEMPTS = 5;
/** Clock difference tolerated between Zoiko iD's auth_time and the console. */
const AUTH_TIME_SKEW_SECONDS = 5;
const MAX_RETURN_TO = 512;

/** The audit action for each provider round trip. */
const AUDIT_ACTION: Record<AuthorizationIntent, string> = {
  signin: "auth.login", register: "auth.login", reauth: "auth.step_up", password: "account.password_change",
  "verify-email": "account.email_verify", "change-email": "account.email_change",
};

const save = (req: Request) => new Promise<void>((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
const sameState = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

/**
 * A console path to come back to after the provider's page. Anything that is
 * not a plain same-origin path (another site, `//host`, `/\host`, a scheme,
 * control characters or an over-long value) becomes "/".
 */
export function safeReturnTo(value: unknown, publicOrigin: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_RETURN_TO) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || hasControlCharacter(value)) return "/";
  try {
    const url = new URL(value, publicOrigin);
    if (url.origin !== new URL(publicOrigin).origin) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

/** Adds one query parameter to a console path (already made safe). */
function withParam(path: string, key: string, value: string): string {
  const url = new URL(path, "http://console.invalid");
  url.searchParams.set(key, value);
  return url.pathname + url.search + url.hash;
}

/**
 * One sign-in page for everyone (ADR 0008, OPEN_QUESTIONS Q41).
 *
 * Every route here only redirects the browser to Zoiko iD (Keycloak) and
 * back: the console never receives a password. The page used never decides
 * access; the memberships read after sign-in do (Q36, Q39).
 */
export function authController(s: Services, idp: IdentityProvider, config: Config) {
  const redirectUri = new URL("/auth/callback", config.publicOrigin).href;

  const audit = (req: Request, action: string, outcome: "SUCCEEDED" | "FAILED", actor?: { sub: string; username: string }, detail?: Record<string, string | number | boolean>) =>
    s.audit.append({ actorSub: actor?.sub ?? "anonymous", actorUsername: actor?.username ?? "anonymous", action, outcome, requestId: req.requestId, ...(detail ? { detail } : {}) });

  /** Starts one attempt: the PKCE verifier, state and nonce stay in the server-side session. */
  async function begin(req: Request, res: Response, intent: AuthorizationIntent, options: AuthorizationOptions, returnTo: string, failure: string) {
    let request;
    try {
      request = await idp.authorizationRequest(redirectUri, options);
    } catch {
      audit(req, AUDIT_ACTION[intent], "FAILED", req.session.user, { reason: "provider_unavailable" });
      res.redirect(303, withParam(returnTo, "auth_error", failure));
      return;
    }
    const now = s.now();
    const live = (req.session.oidcAttempts ?? []).filter((a) => now - a.createdAt <= ATTEMPT_TTL_MS);
    req.session.oidcAttempts = [...live, { ...request, intent, redirectUri, returnTo, createdAt: now }].slice(-MAX_ATTEMPTS);
    await save(req);
    res.redirect(303, request.url);
  }

  function signedInUser(req: Request) {
    const user = req.session.user;
    if (!user) throw new AppError(401, "UNAUTHENTICATED", "Sign in required");
    return user;
  }

  /** The callback URL as the provider sent it, rebuilt on the registered redirect URI. */
  function callbackUrl(req: Request, pending: AuthorizationTransaction): URL {
    const url = new URL(pending.redirectUri);
    url.search = new URL(req.originalUrl, config.publicOrigin).search;
    return url;
  }

  async function exchange(req: Request, pending: AuthorizationTransaction): Promise<IdentityClaims | undefined> {
    try {
      return await idp.authorizationCallback(callbackUrl(req, pending), pending);
    } catch {
      return undefined;
    }
  }

  async function finishSignIn(req: Request, res: Response, pending: AuthorizationTransaction) {
    if (req.query.error !== undefined) {
      audit(req, "auth.login", "FAILED", undefined, { reason: "provider_refused", intent: pending.intent });
      res.redirect(303, "/?auth_error=SIGN_IN_CANCELED");
      return;
    }
    const claims = await exchange(req, pending);
    if (!claims) {
      audit(req, "auth.login", "FAILED", undefined, { reason: "verification_failed", intent: pending.intent });
      res.redirect(303, "/?auth_error=SIGN_IN_FAILED");
      return;
    }
    let login;
    try {
      login = await establishLogin(req, claims, s, idp, pending.intent === "register" ? "register" : undefined);
      await save(req);
    } catch {
      // establishLogin has audited the failure and ended the provider session.
      res.redirect(303, "/?auth_error=SIGN_IN_UNAVAILABLE");
      return;
    }
    // A person who created their account lands on the TEST dashboard: the sandbox is made now, before the
    // email is verified (Q42). Zoiko iD says who registered themselves (no "provisioned" marker), whichever
    // button or tab they used; provisioned staff and invited people keep "no access yet".
    if (!login.membership && login.user.selfRegistered === true && !s.onboarding.sandboxFor(login.user.sub)) {
      res.redirect(303, await sandboxAtSignIn(req, login.user, pending.intent === "register" ? "register" : "sign-in"));
      return;
    }
    res.redirect(303, "/");
  }

  /** Asks the gateway for the new person's sandbox. On failure the dashboard explains it and offers Try again. */
  async function sandboxAtSignIn(req: Request, user: SessionUser, trigger: "register" | "sign-in"): Promise<string> {
    try {
      await createSandbox(s, { principal: buildPrincipal(user, undefined), requestId: req.requestId }, user, trigger);
    } catch (err) {
      return `/?sandbox_error=${err instanceof AppError ? err.code : "SANDBOX_UNAVAILABLE"}`;
    }
    // The person's access just changed: issue a new session ID (no fixation across privilege changes).
    await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.user = user;
    await save(req);
    return "/";
  }

  async function finishStepUp(req: Request, res: Response, pending: AuthorizationTransaction) {
    const user = req.session.user;
    const back = (code: string) => res.redirect(303, withParam(pending.returnTo, "auth_error", code));
    if (!user) {
      res.redirect(303, "/?auth_error=SESSION_EXPIRED");
      return;
    }
    if (req.query.error !== undefined) {
      audit(req, "auth.step_up", "FAILED", user, { reason: "provider_refused" });
      back("STEP_UP_CANCELED");
      return;
    }
    const claims = await exchange(req, pending);
    if (!claims) {
      audit(req, "auth.step_up", "FAILED", user, { reason: "verification_failed" });
      back("STEP_UP_FAILED");
      return;
    }
    if (claims.sub !== user.sub) {
      // Someone else signed in on the provider's page: end that session and keep ours unchanged.
      await idp.logout(claims.refreshToken);
      audit(req, "auth.step_up", "FAILED", user, { reason: "subject_mismatch" });
      back("STEP_UP_FAILED");
      return;
    }
    if (claims.authTime + AUTH_TIME_SKEW_SECONDS < Math.floor(pending.createdAt / 1000)) {
      audit(req, "auth.step_up", "FAILED", user, { reason: "stale_authentication" });
      back("STEP_UP_FAILED");
      return;
    }
    adoptTokens(user, claims);
    user.authTime = claims.authTime;
    user.stepUpAt = Math.floor(s.now() / 1000);
    await save(req);
    audit(req, "auth.step_up", "SUCCEEDED", user);
    res.redirect(303, pending.returnTo);
  }

  async function finishPasswordChange(req: Request, res: Response, pending: AuthorizationTransaction) {
    const user = req.session.user;
    if (!user) {
      res.redirect(303, "/?auth_error=SESSION_EXPIRED");
      return;
    }
    const status = req.query.kc_action_status;
    if (req.query.error !== undefined || status === "cancelled") {
      res.redirect(303, withParam(pending.returnTo, "auth_error", "PASSWORD_CHANGE_CANCELED"));
      return;
    }
    const claims = status === "success" ? await exchange(req, pending) : undefined;
    if (!claims || claims.sub !== user.sub) {
      if (claims) await idp.logout(claims.refreshToken);
      audit(req, "account.password_change", "FAILED", user, { reason: !claims ? "not_confirmed" : "subject_mismatch" });
      res.redirect(303, withParam(pending.returnTo, "auth_error", "PASSWORD_CHANGE_FAILED"));
      return;
    }
    adoptTokens(user, claims);
    await save(req);
    audit(req, "account.password_change", "SUCCEEDED", user);
    res.redirect(303, withParam(pending.returnTo, "auth_notice", "PASSWORD_CHANGED"));
  }

  /**
   * Back from Zoiko iD's verify-email or change-email page. The result is read
   * from the new ID token (email, email_verified), never from the query string.
   */
  async function finishEmailAction(req: Request, res: Response, pending: AuthorizationTransaction) {
    const user = req.session.user;
    const verify = pending.intent === "verify-email";
    const action = AUDIT_ACTION[pending.intent];
    const failed = verify ? "EMAIL_VERIFY_FAILED" : "EMAIL_CHANGE_FAILED";
    if (!user) {
      res.redirect(303, "/?auth_error=SESSION_EXPIRED");
      return;
    }
    if (req.query.error !== undefined || req.query.kc_action_status === "cancelled" || req.query.code === undefined) {
      res.redirect(303, "/");
      return;
    }
    const claims = await exchange(req, pending);
    if (!claims || claims.sub !== user.sub) {
      if (claims) await idp.logout(claims.refreshToken);
      audit(req, action, "FAILED", user, { reason: !claims ? "not_confirmed" : "subject_mismatch" });
      res.redirect(303, withParam("/", "auth_error", failed));
      return;
    }
    adoptTokens(user, claims);
    if (claims.email) user.email = claims.email;
    user.emailVerified = claims.emailVerified === true;
    user.emailCheckedAt = s.now();
    await save(req);
    audit(req, action, "SUCCEEDED", user, { emailVerified: user.emailVerified });
    if (!verify) res.redirect(303, "/?auth_notice=EMAIL_CHANGED");
    else res.redirect(303, user.emailVerified ? "/email-verified" : "/");
  }

  return {
    /** POST /auth/signin: everyone (merchants and Zoiko staff) starts here. */
    signIn: (req: Request, res: Response) => begin(req, res, "signin", {}, "/", "SIGN_IN_UNAVAILABLE"),

    /** POST /auth/register: the provider's create-account page. A new account has no grants (Q36 36.5, 36.10). */
    register: (req: Request, res: Response) => begin(req, res, "register", { prompt: "create" }, "/", "SIGN_IN_UNAVAILABLE"),

    /** POST /auth/reauth (form field return_to): step-up by a forced, fresh sign-in (02-02 §2.4). */
    reauth: async (req: Request, res: Response) => {
      const user = signedInUser(req);
      const returnTo = safeReturnTo((req.body as { return_to?: unknown } | undefined)?.return_to, config.publicOrigin);
      await begin(req, res, "reauth", { prompt: "login", maxAge: 0, loginHint: user.username }, returnTo, "STEP_UP_FAILED");
    },

    /** POST /auth/password: the provider's own change-password page for the signed-in user. */
    changePassword: async (req: Request, res: Response) => {
      const user = signedInUser(req);
      await begin(req, res, "password", { kcAction: "UPDATE_PASSWORD", loginHint: user.username }, "/settings", "PASSWORD_CHANGE_FAILED");
    },

    /** POST /auth/verify-email: Zoiko iD's own "Verify your email" page for the signed-in person (Q42). */
    verifyEmail: async (req: Request, res: Response) => {
      const user = signedInUser(req);
      await begin(req, res, "verify-email", { kcAction: "VERIFY_EMAIL", loginHint: user.username }, "/", "EMAIL_VERIFY_FAILED");
    },

    /** POST /auth/change-email: Zoiko iD's own page to change the address; the new one must be verified again. */
    changeEmail: async (req: Request, res: Response) => {
      const user = signedInUser(req);
      await begin(req, res, "change-email", { kcAction: "UPDATE_EMAIL", loginHint: user.username }, "/", "EMAIL_CHANGE_FAILED");
    },

    /** GET /auth/callback: the provider's redirect. The attempt is consumed before the code is exchanged. */
    callback: async (req: Request, res: Response) => {
      const state = req.query.state;
      const attempts = req.session.oidcAttempts ?? [];
      const pending = typeof state === "string" ? attempts.find((a) => sameState(state, a.state)) : undefined;
      if (!pending) {
        audit(req, "auth.callback", "FAILED", undefined, { reason: "invalid_state" });
        res.redirect(303, "/?auth_error=SIGN_IN_EXPIRED");
        return;
      }
      req.session.oidcAttempts = attempts.filter((a) => a !== pending);
      await save(req);
      const age = s.now() - pending.createdAt;
      if (age < 0 || age > ATTEMPT_TTL_MS) {
        audit(req, "auth.login", "FAILED", undefined, { reason: "expired_attempt", intent: pending.intent });
        res.redirect(303, "/?auth_error=SIGN_IN_EXPIRED");
        return;
      }
      if (pending.intent === "reauth") return finishStepUp(req, res, pending);
      if (pending.intent === "password") return finishPasswordChange(req, res, pending);
      if (pending.intent === "verify-email" || pending.intent === "change-email") return finishEmailAction(req, res, pending);
      return finishSignIn(req, res, pending);
    },

    /** POST /auth/logout: ends the console session and the provider session. */
    logout: async (req: Request, res: Response) => {
      const user = req.session.user;
      if (user) {
        await idp.logout(user.refreshToken);
        audit(req, "auth.logout", "SUCCEEDED", user);
      }
      await new Promise<void>((resolve) => req.session.destroy(() => resolve()));
      res.clearCookie("zp_console_sid", { path: "/" });
      res.json({ data: { signedOut: true }, meta: { requestId: req.requestId, source: "console" } });
    },
  };
}

/** Keeps the newest tokens from a fresh sign-in by the same person (server-side only). */
function adoptTokens(user: NonNullable<Request["session"]["user"]>, claims: IdentityClaims) {
  if (claims.refreshToken) user.refreshToken = claims.refreshToken;
  if (claims.accessToken) {
    user.accessToken = claims.accessToken;
    user.accessTokenExpiresAt = claims.accessTokenExpiresAt;
  }
}
