import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN, signIn, stateOf, stepUp } from "./helpers.js";

/**
 * Step-up ("confirm it's you", 02-02 §2.4) and password change go through
 * Zoiko iD's own page as well (Q41): the console never receives a password.
 */
async function signedIn(username = "ops.agent", now?: () => number) {
  const t = makeTestApp({ now });
  const agent = request.agent(t.app);
  await signIn(agent, username);
  const startStepUp = (returnTo: string) => agent.post("/auth/reauth").set("Origin", ORIGIN).type("form").send({ return_to: returnTo });
  const callback = (state: string, query: Record<string, string>) => agent.get("/auth/callback").query({ state, ...query });
  return { ...t, agent, startStepUp, callback };
}
const stepUpUntil = async (agent: ReturnType<typeof request.agent>) => (await agent.get("/api/v1/me")).body.data.stepUpValidUntil as string | null;

describe("step-up: confirm it's you", () => {
  it("sends the user to the provider for a forced, fresh sign-in", async () => {
    const t = await signedIn();
    const res = await t.startStepUp("/payouts?view=queue");
    expect(res.status).toBe(303);
    expect(t.idp.requests.at(-1)).toEqual({ redirectUri: ORIGIN + "/auth/callback", options: { prompt: "login", maxAge: 0, loginHint: "ops.agent" } });
  });

  it("allows sensitive actions for five minutes after a fresh sign-in by the same person, and returns to the page", async () => {
    const now = Date.now();
    const t = await signedIn("ops.agent", () => now);
    expect(await stepUpUntil(t.agent)).toBeNull();
    const done = await stepUp(t.agent, "ops.agent", "/payouts?view=queue");
    expect(done.status).toBe(303);
    expect(done.headers.location).toBe("/payouts?view=queue");
    expect(Date.parse((await stepUpUntil(t.agent))!)).toBe((Math.floor(now / 1000) + 300) * 1000);
    expect((await t.agent.get("/api/v1/me")).body.data.username).toBe("ops.agent");
    expect(t.services.audit.list({ action: "auth.step_up", outcome: "SUCCEEDED" })).toHaveLength(1);
  });

  it("needs a signed-in session and a same-origin POST", async () => {
    const t = makeTestApp();
    expect((await request(t.app).post("/auth/reauth").set("Origin", ORIGIN)).status).toBe(401);
    const s = await signedIn();
    expect((await s.agent.post("/auth/reauth")).status).toBe(403);
    expect((await s.agent.get("/auth/reauth")).status).toBe(404);
    expect(t.idp.requests).toHaveLength(0);
  });

  it("refuses a sign-in by a different person and keeps the session without step-up", async () => {
    const t = await signedIn();
    const state = stateOf((await t.startStepUp("/payouts")).headers.location);
    const res = await t.callback(state, { code: "code-for:merchant.owner" });
    expect(res.headers.location).toBe("/payouts?auth_error=STEP_UP_FAILED");
    expect((await t.agent.get("/api/v1/me")).body.data).toMatchObject({ username: "ops.agent", stepUpValidUntil: null });
    expect(t.idp.loggedOut).toContain("rt-merchant.owner"); // the other person's provider session is ended
    expect(t.services.audit.list({ action: "auth.step_up", outcome: "FAILED" })[0]?.detail).toMatchObject({ reason: "subject_mismatch" });
  });

  it("refuses an old sign-in: the password must be typed now", async () => {
    const t = await signedIn();
    t.idp.authAgeSeconds = 600;
    const state = stateOf((await t.startStepUp("/")).headers.location);
    expect((await t.callback(state, { code: "code-for:ops.agent" })).headers.location).toBe("/?auth_error=STEP_UP_FAILED");
    expect(await stepUpUntil(t.agent)).toBeNull();
    expect(t.services.audit.list({ action: "auth.step_up", outcome: "FAILED" })[0]?.detail).toMatchObject({ reason: "stale_authentication" });
  });

  it("returns to the page when the user cancels", async () => {
    const t = await signedIn();
    const state = stateOf((await t.startStepUp("/refunds")).headers.location);
    expect((await t.callback(state, { error: "access_denied" })).headers.location).toBe("/refunds?auth_error=STEP_UP_CANCELED");
    expect(await stepUpUntil(t.agent)).toBeNull();
  });

  it("never sends the user to another site afterwards", async () => {
    for (const target of ["https://evil.test/x", "//evil.test", "/\\evil.test", "javascript:alert(1)", "", "/" + "a".repeat(600)]) {
      const t = await signedIn();
      const done = await stepUp(t.agent, "ops.agent", target);
      expect(done.headers.location, target).toBe("/");
    }
  });

  it("ignores a posted password: it no longer checks passwords itself", async () => {
    const t = await signedIn();
    const res = await t.agent.post("/auth/reauth").set("Origin", ORIGIN).send({ password: "Zoiko@123" });
    expect(res.status).toBe(303);
    expect(await stepUpUntil(t.agent)).toBeNull();
  });
});

describe("change password", () => {
  it("opens the provider's own password page for the signed-in user", async () => {
    const t = await signedIn();
    const res = await t.agent.post("/auth/password").set("Origin", ORIGIN);
    expect(res.status).toBe(303);
    expect(t.idp.requests.at(-1)?.options).toEqual({ kcAction: "UPDATE_PASSWORD", loginHint: "ops.agent" });
  });

  it("returns to Settings with a notice and audits the change", async () => {
    const t = await signedIn();
    const state = stateOf((await t.agent.post("/auth/password").set("Origin", ORIGIN)).headers.location);
    const done = await t.callback(state, { code: "code-for:ops.agent", kc_action_status: "success" });
    expect(done.headers.location).toBe("/settings?auth_notice=PASSWORD_CHANGED");
    expect(t.services.audit.list({ action: "account.password_change", outcome: "SUCCEEDED" })).toHaveLength(1);
    expect((await t.agent.get("/api/v1/me")).body.data.username).toBe("ops.agent");
  });

  it("reports a cancelled change without auditing a success", async () => {
    const t = await signedIn();
    const state = stateOf((await t.agent.post("/auth/password").set("Origin", ORIGIN)).headers.location);
    const done = await t.callback(state, { code: "code-for:ops.agent", kc_action_status: "cancelled" });
    expect(done.headers.location).toBe("/settings?auth_error=PASSWORD_CHANGE_CANCELED");
    expect(t.services.audit.list({ action: "account.password_change", outcome: "SUCCEEDED" })).toHaveLength(0);
  });

  it("needs a signed-in session", async () => {
    const t = makeTestApp();
    expect((await request(t.app).post("/auth/password").set("Origin", ORIGIN)).status).toBe(401);
  });
});
