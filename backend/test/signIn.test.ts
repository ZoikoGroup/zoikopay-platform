import request from "supertest";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { IDP_AUTHORIZE, makeTestApp, ORIGIN, signIn, stateOf } from "./helpers.js";

/**
 * One sign-in page for everyone (OPEN_QUESTIONS Q41, ADR 0008): the console
 * redirects to Zoiko iD (Keycloak) with the authorization-code flow and PKCE.
 * Passwords are typed only on Zoiko iD's page; the console never sees one.
 */
function setup(now?: () => number) {
  const t = makeTestApp({ now });
  const agent = request.agent(t.app);
  const begin = (path = "/auth/signin", body?: object) => {
    const r = agent.post(path).set("Origin", ORIGIN);
    return body ? r.send(body) : r;
  };
  const finish = (state: string, query: Record<string, string> = { code: "code-for:ops.agent" }) => agent.get("/auth/callback").query({ state, ...query });
  return { ...t, agent, begin, finish };
}

describe("one sign-in page: starting sign-in", () => {
  it("redirects to the identity provider's sign-in page with a same-origin POST", async () => {
    const t = setup();
    const res = await t.begin();
    expect(res.status).toBe(303);
    expect(res.headers.location?.startsWith(IDP_AUTHORIZE)).toBe(true);
    expect(t.idp.requests).toEqual([{ redirectUri: ORIGIN + "/auth/callback", options: {} }]);
    // The PKCE verifier stays in the server-side session.
    expect(JSON.stringify(res.headers) + res.text).not.toContain("server-only-verifier");
  });

  it("refuses GET and cross-site requests to start sign-in", async () => {
    const t = setup();
    expect((await t.agent.get("/auth/signin")).status).toBe(404);
    expect((await t.agent.post("/auth/signin")).status).toBe(403);
    expect((await t.agent.post("/auth/signin").set("Origin", "https://evil.test")).status).toBe(403);
    expect(t.idp.requests).toHaveLength(0);
  });

  it("fixes the callback and options on the server, whatever the request says", async () => {
    const t = setup();
    await t.begin("/auth/signin", { redirectUri: "https://evil.test/cb", prompt: "none", kc_idp_hint: "attacker", login_hint: "x" });
    expect(t.idp.requests).toEqual([{ redirectUri: ORIGIN + "/auth/callback", options: {} }]);
  });

  it("opens the provider's create-account page for Create account", async () => {
    const t = setup();
    const res = await t.begin("/auth/register");
    expect(res.status).toBe(303);
    expect(t.idp.requests).toEqual([{ redirectUri: ORIGIN + "/auth/callback", options: { prompt: "create" } }]);
  });

  it("reports an unreachable identity provider on the console page, without a redirect loop", async () => {
    const t = setup();
    t.idp.unavailable = true;
    const res = await t.begin();
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("/?auth_error=SIGN_IN_UNAVAILABLE");
  });

  it("limits how often sign-in can be started from one address", async () => {
    const t = setup();
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await t.begin()).status);
    expect(codes.slice(0, 30).every((c) => c === 303)).toBe(true);
    expect(codes.slice(30)).toEqual([429, 429]);
  });

  it("has no endpoint that accepts a password", async () => {
    const t = setup();
    const password = { username: "ops.agent", password: "Zoiko@123", currentPassword: "Zoiko@123", newPassword: "Other#Pass1" };
    for (const path of ["/auth/login", "/auth/change-password", "/auth/sso/google"]) {
      expect((await t.agent.post(path).set("Origin", ORIGIN).send(password)).status, path).toBe(404);
    }
    for (const path of ["/auth/providers", "/auth/sso/callback"]) expect((await t.agent.get(path)).status, path).toBe(404);
    // Create account ignores any posted password and opens the provider's page.
    const reg = await t.begin("/auth/register", password);
    expect(reg.status).toBe(303);
    expect(t.idp.requests.at(-1)?.options).toEqual({ prompt: "create" });
    expect((await t.agent.get("/api/v1/me")).status).toBe(401);
  });
});

describe("one sign-in page: the callback", () => {
  it("rotates the session, reads roles from memberships and keeps tokens server-side", async () => {
    const t = setup();
    const start = await t.begin();
    const done = await t.finish(stateOf(start.headers.location));
    expect(done.status).toBe(303);
    expect(done.headers.location).toBe("/");
    const cookie = done.headers["set-cookie"]?.[0] ?? "";
    expect(cookie).toMatch(/^zp_console_sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toBe(start.headers["set-cookie"]?.[0]);
    const me = await t.agent.get("/api/v1/me");
    expect(me.body.data).toMatchObject({ username: "ops.agent", personas: ["POR"], environment: "TEST" });
    expect(JSON.stringify(me.body)).not.toMatch(/rt-ops\.agent|at-ops\.agent/);
    expect(t.idp.exchanged[0]?.codeVerifier).toBe("server-only-verifier-1");
    expect(t.services.audit.list({ action: "auth.login", outcome: "SUCCEEDED" })).toHaveLength(1);
  });

  it("lets merchants and staff use the same page; the role decides what they see", async () => {
    const t = makeTestApp();
    const merchant = request.agent(t.app);
    await signIn(merchant, "merchant.ops");
    expect((await merchant.get("/api/v1/me")).body.data).toMatchObject({ hasAccess: true, personas: ["MOPS"] });
    const staff = request.agent(t.app);
    await signIn(staff, "fin.controller.a");
    expect((await staff.get("/api/v1/me")).body.data).toMatchObject({ hasAccess: true, personas: ["PFIN"] });
    expect(t.idp.requests.map((r) => r.options)).toEqual([{}, {}]); // the same request for both
  });

  it("gives a new account no access until a grant is approved (Q36 36.5, 36.10)", async () => {
    const t = setup();
    t.idp.extraUsers.set("new.person@example.test", { sub: "a-new-subject", username: "new.person@example.test", displayName: "New Person", authTime: Math.floor(Date.now() / 1000) });
    const start = await t.begin("/auth/register");
    await t.finish(stateOf(start.headers.location), { code: "code-for:new.person@example.test" });
    const me = await t.agent.get("/api/v1/me");
    expect(me.body.data).toMatchObject({ username: "new.person@example.test", hasAccess: false, personas: [], permissions: [] });
    expect((await t.agent.get("/api/v1/overview/kpis")).status).toBe(403);
    expect((await t.agent.get("/api/v1/payments")).status).toBe(403);
    expect(t.services.audit.list({ action: "auth.login", outcome: "SUCCEEDED" })[0]?.detail).toMatchObject({ membership: "none" });
  });

  it("rejects a missing, foreign or malformed state without exchanging a code", async () => {
    const t = setup();
    expect((await t.finish("state-1")).headers.location).toBe("/?auth_error=SIGN_IN_EXPIRED");
    await t.begin();
    for (const state of ["wrong-state", "é".repeat(17), ""]) expect((await t.finish(state)).headers.location).toBe("/?auth_error=SIGN_IN_EXPIRED");
    expect(t.idp.exchanged).toHaveLength(0);
    expect((await t.agent.get("/api/v1/me")).status).toBe(401);
  });

  it("expires a sign-in attempt after five minutes", async () => {
    let now = Date.now();
    const t = setup(() => now);
    const start = await t.begin();
    now += 5 * 60 * 1000 + 1;
    expect((await t.finish(stateOf(start.headers.location))).headers.location).toBe("/?auth_error=SIGN_IN_EXPIRED");
    expect(t.idp.exchanged).toHaveLength(0);
  });

  it("uses each attempt once (no replay)", async () => {
    const t = setup();
    const state = stateOf((await t.begin()).headers.location);
    expect((await t.finish(state)).headers.location).toBe("/");
    expect((await t.finish(state)).headers.location).toBe("/?auth_error=SIGN_IN_EXPIRED");
    expect(t.idp.exchanged).toHaveLength(1);
  });

  it("fails closed when the code cannot be verified, and consumes the attempt", async () => {
    const t = setup();
    t.idp.fail = true;
    const state = stateOf((await t.begin()).headers.location);
    expect((await t.finish(state)).headers.location).toBe("/?auth_error=SIGN_IN_FAILED");
    expect((await t.agent.get("/api/v1/me")).status).toBe(401);
    expect((await t.finish(state)).headers.location).toBe("/?auth_error=SIGN_IN_EXPIRED");
    const failed = t.services.audit.list({ action: "auth.login", outcome: "FAILED" });
    expect(failed).toHaveLength(1);
    expect(JSON.stringify(failed)).not.toMatch(/code-for|state-1|verifier/);
  });

  it("returns to the console page when the user cancels on the provider's page", async () => {
    const t = setup();
    const state = stateOf((await t.begin()).headers.location);
    const res = await t.finish(state, { error: "access_denied" });
    expect(res.headers.location).toBe("/?auth_error=SIGN_IN_CANCELED");
    expect(t.idp.exchanged).toHaveLength(0);
  });

  it("does not create a session when roles cannot be read, and ends the provider session", async () => {
    const t = setup();
    t.directory.down = true;
    const state = stateOf((await t.begin()).headers.location);
    expect((await t.finish(state)).headers.location).toBe("/?auth_error=SIGN_IN_UNAVAILABLE");
    expect(t.idp.loggedOut).toEqual(["rt-ops.agent"]);
    expect((await t.agent.get("/api/v1/me")).status).toBe(401);
  });

  it("keeps codes, state and referrers out of the request log", async () => {
    const logs: string[] = [];
    const log = pino({ level: "info" }, { write: (line: string) => { logs.push(line); } });
    const t = makeTestApp({ log });
    await request(t.app).get("/auth/callback?code=private-authorization-code&state=private-state").set("Referer", "https://idp.test/?state=private-referrer");
    const output = logs.join("");
    expect(output).toContain("/auth/callback");
    for (const value of ["private-authorization-code", "private-state", "private-referrer"]) expect(output).not.toContain(value);
  });
});

describe("signing out", () => {
  it("ends the console session and the identity-provider session", async () => {
    const t = makeTestApp();
    const agent = request.agent(t.app);
    await signIn(agent, "ops.agent");
    expect((await agent.post("/auth/logout")).status).toBe(403); // origin required
    const out = await agent.post("/auth/logout").set("Origin", ORIGIN);
    expect(out.status).toBe(200);
    expect(t.idp.loggedOut).toEqual(["rt-ops.agent"]);
    expect((await agent.get("/api/v1/me")).status).toBe(401);
  });
});

describe("configuration", () => {
  const env = { NODE_ENV: "production", OIDC_ISSUER: "https://idp.test/realms/zoikopay", OIDC_CLIENT_ID: "zoikopay-console",
    OIDC_CLIENT_SECRET: "rotated-test-only-secret", SESSION_SECRET: "a-valid-testing-secret-of-at-least-32-characters", GATEWAY_URL: "https://gateway.test" };

  it("needs only the one console client: no account-admin client and no SSO switches", () => {
    const config = loadConfig(env);
    expect(config.oidc.clientId).toBe("zoikopay-console");
    expect(Object.keys(config)).not.toEqual(expect.arrayContaining(["accountAdmin"]));
    expect(Object.keys(config)).not.toEqual(expect.arrayContaining(["sso"]));
  });

  it("refuses local development secrets in production", () => {
    expect(() => loadConfig({ ...env, OIDC_CLIENT_SECRET: "local-dev-only-console-secret" })).toThrow(/OIDC_CLIENT_SECRET/);
    expect(() => loadConfig({ ...env, SESSION_SECRET: "local-dev-only-session-secret-0123456789" })).toThrow(/SESSION_SECRET/);
  });
});
