import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { FixtureDataSource } from "../src/database/dataSource.js";
import { GatewayDirectory } from "../src/integrations/directory.js";
import { GatewaySandboxes } from "../src/integrations/sandboxes.js";
import { FakeGateway, subOf } from "./fakeGateway.js";
import { FakeIdp, makeTestApp, ORIGIN, stateOf, testConfig } from "./helpers.js";

/**
 * A real merchant's webhook journey with a self-registered account, no demo
 * role (Q42 + Q45 phase 3): Register → their own TEST sandbox → Developers →
 * Webhooks → add an endpoint → send a test event → see it in the events log.
 * The username is only the fake Zoiko iD identity; the person's one role is
 * the owner grant of the sandbox the gateway made at Register.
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
  const post = (path: string, body?: object) => {
    const r = agent.post(path).set("Origin", ORIGIN).set("Idempotency-Key", `"${crypto.randomUUID()}"`);
    return body ? r.send(body) : r;
  };
  async function register(username: string) {
    idp.profiles.set(username, { email: `${username}@example.test`, emailVerified: false, selfRegistered: true });
    const start = await agent.post("/auth/register").set("Origin", ORIGIN);
    return agent.get("/auth/callback").query({ state: stateOf(start.headers.location), code: `code-for:${username}` });
  }
  async function verifyEmail(username: string) {
    idp.profiles.set(username, { ...idp.profiles.get(username), emailVerified: true });
    const start = await agent.post("/auth/verify-email").set("Origin", ORIGIN);
    return agent.get("/auth/callback").query({ state: stateOf(start.headers.location), kc_action_status: "success", code: `code-for:${username}` });
  }
  return { ...t, agent, get, post, register, verifyEmail };
}

const PERSON = "merchant.ops";

describe("webhooks for a self-registered merchant (no demo account)", () => {
  it("starts empty, waits for a verified email, then adds an endpoint, sends a test event and shows it; LIVE stays refused", async () => {
    const t = setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect((await t.register(PERSON)).headers.location).toBe("/");
    expect((await t.get("/api/v1/me")).body.data).toMatchObject({ personas: ["MOWN"], environments: ["TEST"] });

    // Only the person's own sandbox, empty: no demo endpoints or events.
    const ctx = (await t.get("/api/v1/webhooks/context")).body.data;
    expect(ctx).toMatchObject({ can_manage: true, email_verified: false, environment: "TEST" });
    expect(ctx.merchants).toHaveLength(1);
    const merchant: string = ctx.merchants[0].id;
    expect(ctx.merchants[0]).toMatchObject({ own_sandbox: true, display_name: expect.stringContaining("sandbox") });
    const base = `/api/v1/merchants/${merchant}`;
    expect((await t.get(`${base}/webhook_endpoints`)).body.data.data).toEqual([]);
    expect((await t.get(`${base}/events`)).body.data.data).toEqual([]);

    // Changes wait for a verified email, as the sandbox's API keys do; looking around does not.
    const early = await t.post(`${base}/webhook_endpoints`, { url: "https://hooks.my-shop.co.uk/zoikopay", enabled_events: ["payment_intent.created"] });
    expect(early.status).toBe(403);
    expect(early.body.code).toBe("EMAIL_NOT_VERIFIED");
    expect(t.services.audit.list({ actorSub: subOf(PERSON) }).find((e) => e.action === "webhooks.createWebhookEndpoint")?.outcome).toBe("DENIED");
    expect((await t.get("/api/v1/event_types")).status).toBe(200);

    // Email verified; the business is not: TEST webhooks do not wait for business verification.
    expect((await t.verifyEmail(PERSON)).headers.location).toBe("/email-verified");
    expect((await t.get("/api/v1/onboarding")).body.data).toMatchObject({ emailVerified: true, verification: null });
    expect((await t.get("/api/v1/webhooks/context")).body.data.email_verified).toBe(true);

    expect((await t.get("/api/v1/setup-progress")).body.data.webhook).toBe(false);
    const created = await t.post(`${base}/webhook_endpoints`, { url: "https://hooks.my-shop.co.uk/zoikopay", description: "My shop", enabled_events: ["payment_intent.created"] });
    expect(created.status).toBe(201);
    // The Setup guide's "Add a webhook endpoint" ticks itself.
    expect((await t.get("/api/v1/setup-progress")).body.data.webhook).toBe(true);
    expect(created.body.data.endpoint).toMatchObject({ url_host: "hooks.my-shop.co.uk", status: "pending_verification" });
    expect(created.body.data.signing_secret.secret).toMatch(/^whsec_/);
    const endpoint: string = created.body.data.endpoint.id;
    const listed = await t.get(`${base}/webhook_endpoints`);
    expect(JSON.stringify(listed.body)).not.toMatch(/whsec_|https:\/\/|zoikopay"/);

    const sent = await t.post(`${base}/webhook_endpoints/${endpoint}/test_events`);
    expect(sent.status).toBe(202);
    expect((await t.get(`${base}/webhook_endpoints/${endpoint}`)).body.data).toMatchObject({ status: "active", verified: true });
    const events = (await t.get(`${base}/events`)).body.data.data;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: sent.body.data.event_id, type: "webhook_endpoint.test", simulated: true, delivery_count: 1 });
    const deliveries = (await t.get(`${base}/webhook_endpoints/${endpoint}/deliveries`)).body.data.data;
    expect(deliveries[0]).toMatchObject({ id: sent.body.data.delivery_id, kind: "test", status: "acknowledged" });
    // The endpoint page's charts count that one attempt, delivered, with a simulated response time.
    const summary = (await t.get(`${base}/webhook_endpoints/${endpoint}/delivery_summary`)).body.data;
    expect(summary).toMatchObject({ window: "24h", simulated: true, delivered: 1, refused: 0, no_answer: 0, response_time_ms: { answered: 1 } });
    expect(summary.buckets.at(-1)).toMatchObject({ delivered: 1 });

    // Nothing reached the network, and LIVE stays refused.
    expect(fetchSpy.mock.calls.map(([u]) => String(u)).filter((u) => u.includes("my-shop"))).toEqual([]);
    const live = await t.agent.put("/api/v1/session/environment").set("Origin", ORIGIN).send({ environment: "LIVE" });
    expect(live.status).toBe(403);
    fetchSpy.mockRestore();
  });

  it("keeps the demo merchants' sample webhooks for demo accounts, without the email rule", async () => {
    const t = makeTestApp();
    const cookie = t.loginAs("merchant.dev");
    const ctx = (await request(t.app).get("/api/v1/webhooks/context").set("Cookie", cookie)).body.data;
    expect(ctx.merchants.some((m: { own_sandbox?: boolean }) => m.own_sandbox)).toBe(false);
    const list = await request(t.app).get(`/api/v1/merchants/${ctx.merchants[0].id}/webhook_endpoints`).set("Cookie", cookie);
    expect(list.body.data.data.length).toBeGreaterThan(0);
  });
});
