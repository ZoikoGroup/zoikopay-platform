import request from "supertest";
import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "../src/app.js";
import { FixtureDataSource } from "../src/database/dataSource.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";
import { GatewayDirectory } from "../src/integrations/directory.js";
import { GatewaySandboxes } from "../src/integrations/sandboxes.js";
import { FakeGateway, subOf, wireGrant } from "./fakeGateway.js";
import { FakeIdp, makeTestApp, ORIGIN, stateOf, testConfig } from "./helpers.js";

/**
 * Register lands on a TEST sandbox (OPEN_QUESTIONS Q42, pending lead review;
 * changed 2026-12-10). The console never creates tenants or grants itself: it
 * asks the Go gateway (POST /v1/test_sandboxes) with the person's own token
 * right after Register, then reads the owner grant back like any other (Q39).
 * The email is verified later, on Zoiko iD's own page; "Verify your business"
 * waits for it.
 */
function setup() {
  const gateway = new FakeGateway();
  const idp = new FakeIdp();
  const data = new FixtureDataSource(Date.now());
  const directory = new GatewayDirectory({ baseUrl: testConfig.gatewayUrl, issuer: testConfig.oidc.issuer, idp, data, fetch: gateway.fetch });
  const sandboxes = new GatewaySandboxes({ baseUrl: testConfig.gatewayUrl, idp, fetch: gateway.fetch });
  const t = makeTestApp({ directory, idp, sandboxes });
  const agent = request.agent(t.app);
  const get = (path: string) => agent.get(path);
  const post = (path: string, body: object = {}) => agent.post(path).set("Origin", ORIGIN).send(body);
  /** Register on Zoiko iD's page, then come back through the callback. */
  async function register(username: string, profile: { email?: string; emailVerified?: boolean; country?: string; selfRegistered?: boolean } = {}) {
    idp.profiles.set(username, { email: `${username}@example.test`, emailVerified: false, ...profile });
    const start = await agent.post("/auth/register").set("Origin", ORIGIN);
    return agent.get("/auth/callback").query({ state: stateOf(start.headers.location), code: `code-for:${username}` });
  }
  async function signInAs(username: string) {
    const start = await agent.post("/auth/signin").set("Origin", ORIGIN);
    return agent.get("/auth/callback").query({ state: stateOf(start.headers.location), code: `code-for:${username}` });
  }
  /** Starts a Keycloak action (verify or change email) and returns with this status. */
  async function emailAction(path: string, username: string, status: "success" | "cancelled") {
    const start = await agent.post(path).set("Origin", ORIGIN);
    const query: Record<string, string> = { state: stateOf(start.headers.location), kc_action_status: status };
    if (status === "success") query.code = `code-for:${username}`;
    return { start, back: await agent.get("/auth/callback").query(query) };
  }
  const posts = () => gateway.calls.filter((c) => c.method === "POST");
  return { ...t, gateway, agent, get, post, register, signInAs, emailAction, posts };
}

const VERIFICATION = {
  business: { type: "company", legalName: "Dana's Bakery Ltd", registrationNumber: "TEST-12345678", industry: "Food and drink",
    addressLine1: "1 Test Street", city: "London", postcode: "SW1A 1AA", country: "GB", productDescription: "Bread and cakes sold in shop and online" },
  representative: { firstName: "Dana", lastName: "Tester", email: "dana@example.test", phone: "+44 20 7946 0000",
    dateOfBirth: "1990-04-01", title: "Director", isOwner: true },
  publicDetails: { statementDescriptor: "DANAS BAKERY", supportEmail: "help@example.test", supportPhone: "+44 20 7946 0001" },
  payout: { accountHolderName: "Dana's Bakery Ltd", accountNumber: "GB33BUKB20201555555555", routingCode: "" },
  confirmTestData: true, confirmAccurate: true,
};

describe("Register lands on the TEST dashboard with a sandbox (Q42)", () => {
  it("creates the sandbox right after Register, named after the person and in their country, before the email is verified", async () => {
    const t = setup();
    const back = await t.register("merchant.ops", { country: "GB" });
    expect(back.status).toBe(303);
    expect(back.headers.location).toBe("/");

    // What the gateway received: the person's own token and an Idempotency-Key. Never a tenant or role.
    const call = t.posts()[0];
    expect(call?.url).toBe(`${testConfig.gatewayUrl}/v1/test_sandboxes`);
    expect(call?.headers.authorization).toMatch(/^Bearer at-merchant\.ops-/);
    expect(call?.headers["idempotency-key"]).toMatch(/^"[0-9a-f-]{36}"$/);
    expect(t.gateway.sandboxBodies[0]).toEqual({ business_name: "Emery Holt's sandbox", country: "GB", products: [] });

    const me = await t.get("/api/v1/me");
    expect(me.body.data).toMatchObject({ hasAccess: true, personas: ["MOWN"], environment: "TEST", environments: ["TEST"] });
    const status = await t.get("/api/v1/onboarding");
    expect(status.body.data).toMatchObject({
      hasAccess: true, canCreateSandbox: false, email: "merchant.ops@example.test", emailVerified: false,
      canVerifyBusiness: false, verification: null, live: { available: false },
    });
    expect(status.body.data.sandbox).toMatchObject({ businessName: "Emery Holt's sandbox", country: "GB", environment: "TEST" });

    const entry = t.services.audit.list({ actorSub: subOf("merchant.ops") }).find((e) => e.action === "onboarding.sandbox.create");
    expect(entry).toMatchObject({ outcome: "SUCCEEDED" });
    expect(entry?.detail).toMatchObject({ trigger: "register" });
  });

  it("leaves out a country that is not an ISO code", async () => {
    const t = setup();
    await t.register("merchant.ops", { country: "Narnia" });
    expect(t.gateway.sandboxBodies[0]).toEqual({ business_name: "Emery Holt's sandbox", products: [] });
  });

  it("gives no sandbox on a plain sign-in: staff and invited people keep 'no access yet'", async () => {
    const t = setup();
    await t.signInAs("merchant.ops");
    expect(t.posts()).toHaveLength(0);
    expect((await t.get("/api/v1/me")).body.data.hasAccess).toBe(false);
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ canCreateSandbox: false, sandbox: null });
    const retry = await t.post("/api/v1/onboarding/sandbox");
    expect(retry.status).toBe(409);
    expect(retry.body.code).toBe("SANDBOX_NOT_AVAILABLE");
    expect(t.posts()).toHaveLength(0);
  });

  it("creates nothing when the person who registers already has access", async () => {
    const t = setup();
    t.gateway.set("merchant.owner", [wireGrant(FIXTURE_IDS.tenants.northwind, undefined, "mown")]);
    const back = await t.register("merchant.owner");
    expect(back.headers.location).toBe("/");
    expect(t.posts()).toHaveLength(0);
  });

  it("when the sandbox cannot be made yet, says so and lets the person try again", async () => {
    const t = setup();
    t.gateway.sandboxStatus = { status: 429, code: "rate_limit_exceeded" };
    const back = await t.register("merchant.ops", { country: "GB" });
    expect(back.status).toBe(303);
    expect(back.headers.location).toBe("/?sandbox_error=RATE_LIMITED");
    expect((await t.get("/api/v1/me")).body.data.hasAccess).toBe(false);
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ canCreateSandbox: true, sandbox: null });
    expect(t.services.audit.list({ actorSub: subOf("merchant.ops") }).find((e) => e.action === "onboarding.sandbox.create")?.outcome).toBe("DENIED");

    t.gateway.sandboxStatus = undefined;
    const retry = await t.post("/api/v1/onboarding/sandbox");
    expect(retry.status).toBe(201);
    expect(t.gateway.sandboxBodies[1]).toEqual({ business_name: "Emery Holt's sandbox", country: "GB", products: [] });
    expect((await t.get("/api/v1/me")).body.data).toMatchObject({ hasAccess: true, personas: ["MOWN"] });
    expect((await t.get("/api/v1/onboarding")).body.data.canCreateSandbox).toBe(false);
  });

  it("renews the session ID when the sandbox gives the person access", async () => {
    const t = setup();
    t.gateway.sandboxStatus = { status: 503, code: "temporarily_unavailable" };
    await t.register("merchant.ops");
    t.gateway.sandboxStatus = undefined;
    const retry = await t.post("/api/v1/onboarding/sandbox");
    const renewed = (retry.headers["set-cookie"] as unknown as string[] | undefined)?.find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(renewed).toBeDefined();
  });

  it("maps the gateway's refusals on a retry and fails closed when it is down", async () => {
    for (const [status, code, want] of [
      [409, "operation_state_conflict", 409], [403, "permission_denied", 403], [429, "rate_limit_exceeded", 429], [503, "temporarily_unavailable", 503],
    ] as const) {
      const t = setup();
      t.gateway.sandboxStatus = { status, code };
      await t.register("merchant.ops");
      const res = await t.post("/api/v1/onboarding/sandbox");
      expect(res.status, code).toBe(want);
      expect((await t.get("/api/v1/me")).body.data.hasAccess).toBe(false);
    }
  });

  it("bug 2026-12-10: Register from the sign-in page's Register tab (a sign-in attempt) still gets the sandbox", async () => {
    const t = setup();
    // Zoiko iD created the account during this attempt: it has no "provisioned" marker.
    t.idp.profiles.set("merchant.ops", { email: "merchant.ops@example.test", emailVerified: false, country: "GB" });
    const back = await t.signInAs("merchant.ops");
    expect(back.headers.location).toBe("/");
    expect(t.gateway.sandboxBodies[0]).toEqual({ business_name: "Emery Holt's sandbox", country: "GB", products: [] });
    expect((await t.get("/api/v1/me")).body.data).toMatchObject({ hasAccess: true, personas: ["MOWN"] });
    const entry = t.services.audit.list({ actorSub: subOf("merchant.ops") }).find((e) => e.action === "onboarding.sandbox.create");
    expect(entry).toMatchObject({ outcome: "SUCCEEDED", detail: { trigger: "sign-in" } });
  });

  it("a sign-in started in another tab does not cancel a Register in progress", async () => {
    const t = setup();
    t.idp.profiles.set("merchant.ops", { email: "merchant.ops@example.test", emailVerified: false, country: "GB" });
    const register = await t.agent.post("/auth/register").set("Origin", ORIGIN);
    await t.agent.post("/auth/signin").set("Origin", ORIGIN); // the console's sign-in page opened again
    const back = await t.agent.get("/auth/callback").query({ state: stateOf(register.headers.location), code: "code-for:merchant.ops" });
    expect(back.headers.location).toBe("/");
    expect(t.gateway.sandboxBodies).toHaveLength(1);
  });

  it("Register, then Log in with an existing provisioned account: no sandbox", async () => {
    const t = setup();
    const back = await t.register("merchant.ops", { selfRegistered: false });
    expect(back.headers.location).toBe("/");
    expect(t.posts()).toHaveLength(0);
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ hasAccess: false, canCreateSandbox: false });
  });

  it("Create my sandbox: a self-registered person without one gets exactly one", async () => {
    const t = setup();
    t.gateway.sandboxStatus = { status: 503, code: "temporarily_unavailable" };
    t.idp.profiles.set("merchant.ops", { email: "merchant.ops@example.test", emailVerified: true, country: "IE" });
    expect((await t.signInAs("merchant.ops")).headers.location).toBe("/?sandbox_error=SANDBOX_UNAVAILABLE");
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ hasAccess: false, canCreateSandbox: true, sandbox: null });
    t.gateway.sandboxStatus = undefined;
    const created = await t.post("/api/v1/onboarding/sandbox");
    expect(created.status).toBe(201);
    expect(t.gateway.sandboxBodies.at(-1)).toEqual({ business_name: "Emery Holt's sandbox", country: "IE", products: [] });
    expect((await t.post("/api/v1/onboarding/sandbox")).status).toBe(409);
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ hasAccess: true, canCreateSandbox: false });
  });

  it("LIVE stays refused: only a verified business goes live", async () => {
    const t = setup();
    await t.register("merchant.ops");
    const live = await t.agent.put("/api/v1/session/environment").set("Origin", ORIGIN).send({ environment: "LIVE" });
    expect(live.status).toBe(403);
    expect(live.body.code).toBe("ENVIRONMENT_NOT_PERMITTED");
  });

  it("the retry is rate limited, needs the console's origin and a session", async () => {
    const t = setup();
    t.gateway.sandboxStatus = { status: 409, code: "operation_state_conflict" };
    await t.register("merchant.ops");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await t.post("/api/v1/onboarding/sandbox")).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(409));
    expect(statuses[10]).toBe(429);
    expect((await t.agent.post("/api/v1/onboarding/sandbox").send({})).status).toBe(403);
    expect((await request(t.app).post("/api/v1/onboarding/sandbox").set("Origin", ORIGIN).send({})).status).toBe(401);
  });
});

describe("Verify your email on Zoiko iD's own page (Q42)", () => {
  it("opens Keycloak's verify-email action for the signed-in person and comes back to 'Email verified'", async () => {
    const t = setup();
    await t.register("merchant.ops");
    t.idp.profiles.set("merchant.ops", { ...t.idp.profiles.get("merchant.ops"), emailVerified: true });
    const { start, back } = await t.emailAction("/auth/verify-email", "merchant.ops", "success");
    expect(start.status).toBe(303);
    expect(t.idp.requests.at(-1)?.options).toMatchObject({ kcAction: "VERIFY_EMAIL", loginHint: "merchant.ops" });
    expect(back.status).toBe(303);
    expect(back.headers.location).toBe("/email-verified");
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ emailVerified: true, canVerifyBusiness: true });
    expect(t.services.audit.list({ actorSub: subOf("merchant.ops") }).find((e) => e.action === "account.email_verify")?.outcome).toBe("SUCCEEDED");
  });

  it("goes back to the dashboard when the person leaves the page, and refuses someone else's account", async () => {
    const t = setup();
    await t.register("merchant.ops");
    const cancelled = await t.emailAction("/auth/verify-email", "merchant.ops", "cancelled");
    expect(cancelled.back.headers.location).toBe("/");
    const other = await t.emailAction("/auth/verify-email", "merchant.viewer", "success");
    expect(other.back.headers.location).toBe("/?auth_error=EMAIL_VERIFY_FAILED");
    expect((await t.get("/api/v1/onboarding")).body.data.emailVerified).toBe(false);
  });

  it("change your email: opens Keycloak's update-email action; the new address must be verified again", async () => {
    const t = setup();
    await t.register("merchant.ops", { emailVerified: true });
    t.idp.profiles.set("merchant.ops", { email: "emery.new@example.test", emailVerified: false });
    const { back } = await t.emailAction("/auth/change-email", "merchant.ops", "success");
    expect(t.idp.requests.at(-1)?.options).toMatchObject({ kcAction: "UPDATE_EMAIL" });
    expect(back.headers.location).toBe("/?auth_notice=EMAIL_CHANGED");
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ email: "emery.new@example.test", emailVerified: false });
  });

  it("notices an email verified in another browser on the next status check", async () => {
    const t = setup();
    await t.register("merchant.ops");
    t.idp.profiles.set("merchant.ops", { ...t.idp.profiles.get("merchant.ops"), emailVerified: true });
    expect((await t.get("/api/v1/onboarding")).body.data.emailVerified).toBe(true);
  });

  it("needs a signed-in person and the console's own form", async () => {
    const t = setup();
    expect((await t.post("/auth/verify-email")).status).toBe(401);
    expect((await t.post("/auth/change-email")).status).toBe(401);
    await t.register("merchant.ops");
    expect((await t.agent.post("/auth/verify-email")).status).toBe(403);
    expect((await t.agent.get("/auth/verify-email")).status).toBe(404);
  });
});

describe("Verify your business (TEST form; KYB review is not built)", () => {
  async function owner(emailVerified = true) {
    const t = setup();
    await t.register("merchant.ops", { emailVerified });
    return t;
  }

  it("stays locked until the email is verified", async () => {
    const t = await owner(false);
    const res = await t.post("/api/v1/onboarding/verification", VERIFICATION);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("EMAIL_NOT_VERIFIED");
    const entry = t.services.audit.list({ actorSub: subOf("merchant.ops") }).find((e) => e.action === "onboarding.verification.submit");
    expect(entry).toMatchObject({ outcome: "DENIED", detail: { reason: "email_not_verified" } });
  });

  it("the sandbox owner submits it once; only the last 4 of the account are kept; LIVE stays locked", async () => {
    const t = await owner();
    const res = await t.post("/api/v1/onboarding/verification", VERIFICATION);
    expect(res.status).toBe(201);
    expect(res.body.data.verification).toMatchObject({ status: "SUBMITTED", payoutAccountLast4: "5555", legalName: "Dana's Bakery Ltd" });
    expect(JSON.stringify(res.body)).not.toContain("GB33BUKB20201555555555");
    expect(JSON.stringify(t.services.onboarding)).not.toContain("GB33BUKB20201555555555");
    expect(JSON.stringify(t.services.onboarding)).not.toContain("1990-04-01");

    const status = await t.get("/api/v1/onboarding");
    expect(status.body.data.verification.status).toBe("SUBMITTED");
    expect(status.body.data.live).toMatchObject({ available: false });
    expect((await t.post("/api/v1/onboarding/verification", VERIFICATION)).status).toBe(409);

    const entry = t.services.audit.list({ actorSub: subOf("merchant.ops") }).find((e) => e.action === "onboarding.verification.submit");
    expect(entry?.outcome).toBe("SUCCEEDED");
    expect(JSON.stringify(entry)).not.toMatch(/Dana|Tester|1990|5555/);
  });

  it("checks every field and refuses anything that is not plainly TEST", async () => {
    const t = await owner();
    const young = new Date();
    young.setFullYear(young.getFullYear() - 17);
    for (const bad of [
      { ...VERIFICATION, confirmTestData: false },
      { ...VERIFICATION, confirmAccurate: false },
      { ...VERIFICATION, business: { ...VERIFICATION.business, type: "empire" } },
      { ...VERIFICATION, business: { ...VERIFICATION.business, country: "gb" } },
      { ...VERIFICATION, representative: { ...VERIFICATION.representative, email: "not-an-email" } },
      { ...VERIFICATION, representative: { ...VERIFICATION.representative, dateOfBirth: young.toISOString().slice(0, 10) } },
      { ...VERIFICATION, publicDetails: { ...VERIFICATION.publicDetails, statementDescriptor: "ABC" } },
      { ...VERIFICATION, payout: { ...VERIFICATION.payout, accountNumber: "12" } },
      { ...VERIFICATION, idDocument: "passport.png" },
    ]) {
      const res = await t.post("/api/v1/onboarding/verification", bad);
      expect(res.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
  });

  it("only the owner of a sandbox made here can submit it", async () => {
    const t = setup();
    t.gateway.set("merchant.owner", [wireGrant(FIXTURE_IDS.tenants.northwind, undefined, "mown")]);
    const owner = request(t.app);
    const cookieOwner = t.loginAs("merchant.owner");
    expect((await owner.post("/api/v1/onboarding/verification").set("Cookie", cookieOwner).set("Origin", ORIGIN).send(VERIFICATION)).status).toBe(409);
    expect((await owner.post("/api/v1/onboarding/verification").set("Cookie", t.loginAs("merchant.viewer")).set("Origin", ORIGIN).send(VERIFICATION)).status).toBe(403);
  });
});

describe("Setup wizard after Register (Q42 42.16): the sandbox exists already; the wizard only saves answers", () => {
  const patch = (t: ReturnType<typeof setup>, body: object) => t.agent.patch("/api/v1/onboarding/setup").set("Origin", ORIGIN).send(body);

  it("Register opens the wizard with the Register country; each screen saves; Skip saves nothing; finishing closes it", async () => {
    const t = setup();
    await t.register("merchant.ops", { country: "IE" });
    const first = await t.get("/api/v1/onboarding");
    expect(first.body.data.setup).toEqual({ state: "pending", country: "IE", needs: [] });

    const a = await patch(t, { businessName: "Dana's Bakery", country: "GB" });
    expect(a.status).toBe(200);
    expect(a.body.data.setup).toMatchObject({ state: "pending", businessName: "Dana's Bakery", country: "GB" });
    expect((await patch(t, { website: "danasbakery.example", description: "Bread and cakes" })).status).toBe(200);
    expect((await patch(t, { needs: ["online_payments", "invoicing"], otherNeed: "Gift cards" })).status).toBe(200);
    expect((await patch(t, { setupPath: "developer" })).status).toBe(200);
    const done = await patch(t, { complete: true });
    expect(done.body.data.setup).toEqual({ state: "done", businessName: "Dana's Bakery", country: "GB", website: "danasbakery.example",
      description: "Bread and cakes", needs: ["online_payments", "invoicing"], otherNeed: "Gift cards", setupPath: "developer" });

    // The sandbox keeps its name (decision 1A): nothing went to the gateway.
    expect(t.posts()).toHaveLength(1);
    expect(t.gateway.calls.filter((c) => c.method === "PATCH" || c.method === "PUT")).toHaveLength(0);
    const status = await t.get("/api/v1/onboarding");
    expect(status.body.data.sandbox.businessName).toBe("Emery Holt's sandbox");
    expect(status.body.data.setup.state).toBe("done");

    // The audit names the screens saved, never what was typed.
    const entries = t.services.audit.list({ actorSub: subOf("merchant.ops") }).filter((e) => e.action === "onboarding.setup.save");
    expect(entries).toHaveLength(5);
    expect(entries.every((e) => e.outcome === "SUCCEEDED")).toBe(true);
    expect(JSON.stringify(entries)).not.toMatch(/Dana|Bakery|danasbakery|Bread|Gift/);
    expect(entries.map((e) => e.detail?.fields)).toEqual(expect.arrayContaining(["businessName,country", "complete"]));
  });

  it("skipping every screen just closes the wizard; the sandbox stays", async () => {
    const t = setup();
    await t.register("merchant.ops");
    const done = await patch(t, { complete: true });
    expect(done.status).toBe(200);
    expect(done.body.data.setup).toEqual({ state: "done", needs: [] });
    expect((await t.get("/api/v1/me")).body.data.personas).toEqual(["MOWN"]);
  });

  it("checks every answer", async () => {
    const t = setup();
    await t.register("merchant.ops");
    for (const bad of [
      {},
      { businessName: "" },
      { businessName: "x".repeat(201) },
      { country: "gb" },
      { website: "javascript:alert(1)" },
      { website: "not a website" },
      { description: "eyJhbGciOiJIUzI1NiJ9.e30.x" },
      { needs: ["everything"] },
      { needs: ["invoicing", "invoicing"] },
      { setupPath: "both" },
      { complete: false },
      { businessName: "Dana's Bakery", tenantId: "ten_other" },
    ]) {
      const res = await patch(t, bad);
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect((await t.get("/api/v1/onboarding")).body.data.setup).toEqual({ state: "pending", needs: [] });
    // An empty website clears it; https:// is fine.
    expect((await patch(t, { website: "https://danas.example/shop" })).status).toBe(200);
    expect((await patch(t, { website: "" })).body.data.setup.website).toBeUndefined();
  });

  it("is only for the owner of a sandbox made here, needs a session and the console's origin", async () => {
    const t = setup();
    t.gateway.set("merchant.owner", [wireGrant(FIXTURE_IDS.tenants.northwind, undefined, "mown")]);
    const app = request(t.app);
    const send = (cookie: string) => app.patch("/api/v1/onboarding/setup").set("Cookie", cookie).set("Origin", ORIGIN).send({ complete: true });
    const staff = await send(t.loginAs("merchant.owner"));
    expect(staff.status).toBe(409);
    expect(staff.body.code).toBe("SETUP_NOT_AVAILABLE");
    expect((await send(t.loginAs("merchant.viewer"))).status).toBe(403);
    expect((await app.patch("/api/v1/onboarding/setup").set("Origin", ORIGIN).send({ complete: true })).status).toBe(401);

    await t.register("merchant.ops");
    expect((await t.agent.patch("/api/v1/onboarding/setup").set("Origin", "https://evil.example").send({ complete: true })).status).toBe(403);
    // Staff and seeded people never see the wizard.
    const status = await app.get("/api/v1/onboarding").set("Cookie", t.loginAs("merchant.owner"));
    expect(status.body.data.setup).toBeNull();
  });
});
