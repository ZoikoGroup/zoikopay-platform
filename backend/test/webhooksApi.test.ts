import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";
import { URL_REFUSED } from "../src/webhooks/contract.js";
import { makeTestApp, ORIGIN, signIn, stepUp } from "./helpers.js";

/**
 * Merchant webhooks in the console (Q45 phase 3), TEST fixtures: who may see
 * and change what, the signing secret shown once, no full URL anywhere, step-up,
 * idempotent replays, and never a network call.
 */
const M = FIXTURE_IDS.merchants;
const UK = M.northwindUk;
const base = (merchant: string = UK) => `/api/v1/merchants/${merchant}`;
const key = () => `"${randomUUID()}"`;
const URL_WITH_PATH = "https://hooks.shop-one.com/private/path?token=abc123";

type Agent = ReturnType<typeof request.agent>;
type Res = Awaited<ReturnType<Agent["get"]>>;

function setup() {
  const t = makeTestApp();
  const as = (username: string) => {
    const cookie = t.loginAs(username);
    return {
      get: (path: string) => request(t.app).get(path).set("Cookie", cookie),
      post: (path: string, body?: object, k: string | null = key()) => {
        const r = request(t.app).post(path).set("Cookie", cookie).set("Origin", ORIGIN);
        if (k) r.set("Idempotency-Key", k);
        return body ? r.send(body) : r;
      },
      patch: (path: string, body: object, ifMatch?: string) => {
        const r = request(t.app).patch(path).set("Cookie", cookie).set("Origin", ORIGIN);
        if (ifMatch) r.set("If-Match", ifMatch);
        return r.send(body);
      },
      del: (path: string) => request(t.app).delete(path).set("Cookie", cookie).set("Origin", ORIGIN),
    };
  };
  /** Signed in through the real redirect flow, with a fresh password re-entry. */
  const steppedUp = async (username: string) => {
    const agent = request.agent(t.app);
    await signIn(agent, username);
    await stepUp(agent, username);
    return agent;
  };
  return { ...t, as, steppedUp };
}

/** Nothing a response returns may hold a full URL or a signing secret, except the one create or roll answer. */
function expectNoUrlOrSecret(res: Res) {
  const text = JSON.stringify(res.body);
  expect(text).not.toMatch(/whsec_/);
  expect(text).not.toMatch(/https?:\/\//);
  expect(text).not.toContain("private/path");
}

afterEach(() => { vi.restoreAllMocks(); });

describe("merchant webhooks: access", () => {
  it("shows the screens to the Developers area only, and lets only MDEV and MOWN change them", async () => {
    const t = setup();
    for (const [user, manage] of [["merchant.dev", true], ["merchant.owner", true], ["merchant.ops", false], ["merchant.finance", false]] as const) {
      const ctx = await t.as(user).get("/api/v1/webhooks/context");
      expect(ctx.status, user).toBe(200);
      expect(ctx.body.data.can_manage, user).toBe(manage);
      expect(ctx.body.data.mode).toBe("fixture");
      expect(ctx.body.meta.source).toBe("fixture");
      expect((await t.as(user).get(`${base()}/webhook_endpoints`)).status, user).toBe(200);
      expect((await t.as(user).get(`${base()}/events`)).status, user).toBe(200);
      const created = await t.as(user).post(`${base()}/webhook_endpoints`, { url: `https://hooks-${user.replace(".", "-")}.shop-one.com/in` });
      expect(created.status, user).toBe(manage ? 201 : 403);
    }
    for (const user of ["merchant.viewer", "ops.agent", "super.admin", "fin.controller.a", "security.officer"]) {
      expect((await t.as(user).get("/api/v1/webhooks/context")).status, user).toBe(403);
      expect((await t.as(user).get(`${base()}/webhook_endpoints`)).status, user).toBe(403);
      expect((await t.as(user).get("/api/v1/event_types")).status, user).toBe(403);
    }
  });

  it("answers 404 for a merchant outside the caller's scope, and for malformed IDs", async () => {
    const t = setup();
    const ctx = await t.as("merchant.dev").get("/api/v1/webhooks/context");
    expect(ctx.body.data.merchants.map((m: { id: string }) => m.id)).toEqual([UK]);
    expect((await t.as("merchant.dev").get(`${base(M.northwindEu)}/webhook_endpoints`)).status).toBe(404);
    // Another tenant's merchant (Alder), for a Northwind owner.
    expect((await t.as("merchant.owner").get(`${base(M.alderBooks)}/webhook_endpoints`)).status).toBe(404);
    expect((await t.as("merchant.owner").post(`${base(M.alderBooks)}/webhook_endpoints`, { url: "https://a.shop-one.com/x" })).status).toBe(404);
    expect((await t.as("merchant.dev").get(`${base("mer_nope")}/webhook_endpoints`)).status).toBe(404);
    expect((await t.as("merchant.dev").get(`${base()}/webhook_endpoints/we_nope`)).status).toBe(404);
    // Another merchant's endpoint, by its real ID, is just as unknown.
    const other = await t.as("merchant.owner").get(`${base(M.northwindEu)}/webhook_endpoints`);
    const foreign = other.body.data.data[0].id as string;
    expect((await t.as("merchant.dev").get(`${base()}/webhook_endpoints/${foreign}`)).status).toBe(404);
    const denied = t.services.audit.list({ outcome: "DENIED" }).filter((e) => e.action.startsWith("webhooks."));
    expect(denied.length).toBeGreaterThan(0);
  });
});

describe("merchant webhooks: endpoints", () => {
  it("shows the signing secret once, keeps no full URL, and replays without the secret", async () => {
    const t = setup();
    const dev = t.as("merchant.dev");
    const k = key();
    const created = await dev.post(`${base()}/webhook_endpoints`, { url: URL_WITH_PATH, description: "Orders", enabled_events: ["payment_intent.created"] }, k);
    expect(created.status).toBe(201);
    const { endpoint, signing_secret } = created.body.data;
    expect(signing_secret.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(endpoint).toMatchObject({ status: "pending_verification", verified: false, url_host: "hooks.shop-one.com", enabled_events: ["payment_intent.created"] });
    expect(JSON.stringify(created.body)).not.toContain("private/path");
    expect(created.headers.etag).toBe('"webhook-endpoint-v1"');

    const replay = await dev.post(`${base()}/webhook_endpoints`, { url: URL_WITH_PATH, description: "Orders", enabled_events: ["payment_intent.created"] }, k);
    expect(replay.status).toBe(201);
    expect(replay.body.data.endpoint.id).toBe(endpoint.id);
    expect(replay.body.data.signing_secret.secret).toBeUndefined();
    expectNoUrlOrSecret(replay);
    expect((await dev.post(`${base()}/webhook_endpoints`, { url: URL_WITH_PATH, description: "Other" }, k)).status).toBe(422);

    for (const path of [`/webhook_endpoints`, `/webhook_endpoints/${endpoint.id}`, `/webhook_endpoints/${endpoint.id}/signing_secrets`, `/events`]) {
      expectNoUrlOrSecret(await dev.get(`${base()}${path}`));
    }
    // A second endpoint with the same URL is refused.
    expect((await dev.post(`${base()}/webhook_endpoints`, { url: URL_WITH_PATH })).status).toBe(409);
    // The audit names the endpoint, never its URL or secret.
    const entries = JSON.stringify(t.services.audit.list().filter((e) => e.action.startsWith("webhooks.")));
    expect(entries).toContain(endpoint.id);
    expect(entries).not.toMatch(/whsec_|https?:\/\/|shop-one/);
  });

  it("checks URLs with the Go rules and refuses unavailable events", async () => {
    const t = setup();
    const dev = t.as("merchant.dev");
    for (const url of ["http://hooks.shop-one.com/x", "https://user:pw@hooks.shop-one.com/", "https://10.0.0.1/x", "https://intranet/x",
      "https://hooks.shop-one.com:8443/x", "https://shop.internal/x", "https://hooks.example/x", "https://2130706433/"]) {
      const check = await dev.post(`${base()}/webhook_endpoints/validate`, { url });
      expect(check.status, url).toBe(200);
      expect(check.body.data.allowed, url).toBe(false);
      expect(check.body.data.reason).toMatch(/^The URL is not allowed/);
      // Only a reserved name, decided from the URL alone, is named; every other refusal is generic.
      const reserved = /\.(internal|example)\//.exec(url)?.[1];
      expect(check.body.data.reason, url).toBe(reserved
        ? `The URL is not allowed: names ending in .${reserved} are reserved and never reach the public internet. Use your server's public host name.`
        : URL_REFUSED);
      expect((await dev.post(`${base()}/webhook_endpoints`, { url })).status, url).toBe(422);
    }
    const exact = await dev.post(`${base()}/webhook_endpoints/validate`, { url: "https://home.arpa/x" });
    expect(exact.body.data.reason).toBe("The URL is not allowed: home.arpa is a reserved name and never reaches the public internet. Use your server's public host name.");
    const testName = await dev.post(`${base()}/webhook_endpoints`, { url: "https://hooks.shop.test/x" });
    expect(testName.status).toBe(422);
    expect(JSON.stringify(testName.body)).toContain("names ending in .test are reserved");
    const good = await dev.post(`${base()}/webhook_endpoints/validate`, { url: "https://hooks.shop-one.com/in" });
    expect(good.body.data).toEqual({ object: "webhook_url_check", allowed: true, host: "hooks.shop-one.com" });
    expect((await dev.post(`${base()}/webhook_endpoints`, { url: "https://a.shop-one.com/", enabled_events: ["refund.confirmed"] })).status).toBe(422);
    expect((await dev.post(`${base()}/webhook_endpoints`, { url: "https://a.shop-one.com/", extra: true })).status).toBe(422);
    expect((await dev.post(`${base()}/webhook_endpoints`, { url: "https://a.shop-one.com/" }, null)).status).toBe(400);
    expect((await dev.post(`${base()}/webhook_endpoints`, { url: "https://a.shop-one.com/" }, "not-a-uuid")).status).toBe(400);
  });

  it("verifies with a simulated test event, edits with If-Match, pauses and deletes with step-up", async () => {
    const t = setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const dev = t.as("merchant.dev");
    const ep = (await dev.post(`${base()}/webhook_endpoints`, { url: "https://hooks.shop-one.com/in" })).body.data.endpoint;
    const test = await dev.post(`${base()}/webhook_endpoints/${ep.id}/test_events`);
    expect(test.status).toBe(202);
    const delivery = await dev.get(`${base()}/webhook_deliveries/${test.body.data.delivery_id}`);
    expect(delivery.body.data).toMatchObject({ kind: "test", status: "acknowledged", attempt_count: 1 });
    expect(delivery.body.data.attempts[0]).toMatchObject({ outcome: "acknowledged", http_status: 200 });
    const got = await dev.get(`${base()}/webhook_endpoints/${ep.id}`);
    expect(got.body.data).toMatchObject({ status: "active", verified: true });

    // A host whose first label is "reject" answers 400 in the simulation: the endpoint stays unverified.
    const rejecting = (await dev.post(`${base()}/webhook_endpoints`, { url: "https://reject.shop-one.com/in" })).body.data.endpoint;
    const failed = await dev.post(`${base()}/webhook_endpoints/${rejecting.id}/test_events`);
    expect((await dev.get(`${base()}/webhook_deliveries/${failed.body.data.delivery_id}`)).body.data).toMatchObject({ status: "quarantined", last_outcome: "rejected" });
    expect((await dev.get(`${base()}/webhook_endpoints/${rejecting.id}`)).body.data.status).toBe("pending_verification");

    expect((await dev.patch(`${base()}/webhook_endpoints/${ep.id}`, { description: "x" })).status).toBe(428);
    expect((await dev.patch(`${base()}/webhook_endpoints/${ep.id}`, { description: "x" }, '"webhook-endpoint-v1"')).status).toBe(409);
    const edited = await dev.patch(`${base()}/webhook_endpoints/${ep.id}`, { url: "https://hooks2.shop-one.com/in" }, got.headers.etag);
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ url_host: "hooks2.shop-one.com", status: "pending_verification", verified: false });

    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/disable`)).body.data.status).toBe("disabled");
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/disable`)).status).toBe(409);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/test_events`)).status).toBe(409);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/enable`)).body.data.status).toBe("pending_verification");

    expect((await dev.del(`${base()}/webhook_endpoints/${ep.id}?confirm_host=hooks2.shop-one.com`)).status).toBe(401);
    const agent = await t.steppedUp("merchant.dev");
    expect((await agent.delete(`${base()}/webhook_endpoints/${ep.id}?confirm_host=hooks.shop-one.com`).set("Origin", ORIGIN)).status).toBe(422);
    expect((await agent.delete(`${base()}/webhook_endpoints/${ep.id}`).set("Origin", ORIGIN)).status).toBe(422);
    const deleted = await agent.delete(`${base()}/webhook_endpoints/${ep.id}?confirm_host=hooks2.shop-one.com`).set("Origin", ORIGIN);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data).toMatchObject({ status: "revoked" });
    expect(deleted.body.data.deleted_at).toBeTruthy();
    // History stays readable.
    expect((await dev.get(`${base()}/webhook_deliveries/${test.body.data.delivery_id}`)).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("merchant webhooks: signing secrets", () => {
  it("rolls in two phases, confirms with a roll test, and needs step-up and a reason for an emergency roll", async () => {
    const t = setup();
    const dev = t.as("merchant.dev");
    const ep = (await dev.post(`${base()}/webhook_endpoints`, { url: "https://hooks.shop-two.com/in" })).body.data.endpoint;
    const first = (await dev.get(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`)).body.data.data[0];
    expect(first.state).toBe("active");

    const k = key();
    const roll = await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`, { mode: "planned" }, k);
    expect(roll.status).toBe(201);
    expect(roll.body.data).toMatchObject({ state: "next", endpoint_id: ep.id });
    expect(roll.body.data.secret).toMatch(/^whsec_/);
    const replay = await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`, { mode: "planned" }, k);
    expect(replay.body.data.id).toBe(roll.body.data.id);
    expect(replay.body.data.secret).toBeUndefined();

    const next = roll.body.data.id as string;
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`, { mode: "planned" })).status).toBe(409);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`, { mode: "planned", reason: "x" })).status).toBe(422);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets/${next}/activate`)).status).toBe(409);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets/${first.id}/test_events`)).status).toBe(409);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets/${next}/test_events`)).status).toBe(202);
    const activated = await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets/${next}/activate`);
    expect(activated.body.data).toMatchObject({ id: next, state: "active" });
    const keys = (await dev.get(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`)).body.data.data;
    expect(keys.find((x: { id: string }) => x.id === first.id).state).toBe("retired");
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets/${next}/revoke`)).status).toBe(409);
    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets/${first.id}/revoke`)).body.data.state).toBe("revoked");

    expect((await dev.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`, { mode: "emergency", reason: "Leaked" })).status).toBe(401);
    const agent = await t.steppedUp("merchant.dev");
    const post = (body: object) => agent.post(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`).set("Origin", ORIGIN).set("Idempotency-Key", key()).send(body);
    expect((await post({ mode: "emergency" })).status).toBe(422);
    const emergency = await post({ mode: "emergency", reason: "Secret pasted in a ticket" });
    expect(emergency.status).toBe(201);
    expect(emergency.body.data.state).toBe("active");
    const after = (await dev.get(`${base()}/webhook_endpoints/${ep.id}/signing_secrets`)).body.data.data;
    expect(after.filter((x: { state: string }) => x.state === "active").map((x: { id: string }) => x.id)).toEqual([emergency.body.data.id]);
    // The reason is checked, never stored or audited (45.L10).
    expect(JSON.stringify(t.services.audit.list())).not.toContain("ticket");
  });
});

describe("merchant webhooks: deliveries and events", () => {
  it("lists and pages deliveries and events, resends within the limits, and bulk resends with step-up", async () => {
    const t = setup();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const owner = t.as("merchant.owner");
    const endpoints = (await owner.get(`${base()}/webhook_endpoints`)).body.data.data;
    const orders = endpoints.find((e: { description?: string }) => e.description === "Order service");
    expect(orders.status).toBe("active");
    const ledger = endpoints.find((e: { status: string }) => e.status === "disabled");
    expect(ledger).toBeTruthy();

    const all = await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?limit=100`);
    expect(all.body.data.has_more).toBe(false);
    const statuses = all.body.data.data.map((d: { status: string }) => d.status);
    expect(statuses).toEqual(expect.arrayContaining(["acknowledged", "retry_scheduled", "quarantined", "exhausted"]));
    const first = await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?limit=3`);
    expect(first.body.data.data).toHaveLength(3);
    expect(first.body.data.has_more).toBe(true);
    const second = await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?limit=3&starting_after=${first.body.data.data[2].id}`);
    expect(second.body.data.data[0].id).toBe(all.body.data.data[3].id);
    expect((await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?limit=101`)).status).toBe(422);
    expect((await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?limit=x`)).status).toBe(422);
    expect((await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?limit=0`)).body.data.data.length).toBe(Math.min(20, all.body.data.data.length));
    expect((await owner.get(`${base()}/webhook_endpoints/${orders.id}/deliveries?starting_after=evt_x`)).status).toBe(422);

    const events = await owner.get(`${base()}/events?limit=100`);
    expect(events.body.data.data.some((e: { delivery_count: number }) => e.delivery_count === 0)).toBe(true); // "no endpoint listens"
    const one = events.body.data.data[0];
    expect((await owner.get(`${base()}/events/${one.id}`)).body.data.body).toMatchObject({ id: one.id, type: one.type, environment: "test" });

    const quarantined = all.body.data.data.find((d: { status: string }) => d.status === "quarantined");
    const pending = all.body.data.data.find((d: { status: string }) => d.status === "retry_scheduled");
    const resent = await owner.post(`${base()}/webhook_deliveries/${quarantined.id}/resend`);
    expect(resent.status).toBe(202);
    expect(resent.body.data).toMatchObject({ object: "webhook_resend", resend_of: quarantined.id });
    expect((await owner.post(`${base()}/webhook_deliveries/${pending.id}/resend`)).status).toBe(409);
    expect((await t.as("merchant.ops").post(`${base()}/webhook_deliveries/${quarantined.id}/resend`)).status).toBe(403);
    // At most five resends of one event to one endpoint.
    for (let i = 0; i < 4; i++) expect((await owner.post(`${base()}/webhook_deliveries/${quarantined.id}/resend`)).status).toBe(202);
    expect((await owner.post(`${base()}/webhook_deliveries/${quarantined.id}/resend`)).status).toBe(409);
    // Paused endpoints cannot resend.
    const held = (await owner.get(`${base()}/webhook_endpoints/${ledger.id}/deliveries`)).body.data.data.find((d: { status: string }) => d.status === "acknowledged");
    if (held) expect((await owner.post(`${base()}/webhook_deliveries/${held.id}/resend`)).status).toBe(409);

    const now = Date.now();
    const range = { endpoint_id: orders.id, from: new Date(now - 3 * 86_400_000).toISOString(), to: new Date(now).toISOString() };
    expect((await owner.post(`${base()}/webhook_deliveries/resend`, range)).status).toBe(401);
    const agent = await t.steppedUp("merchant.owner");
    const bulk = (body: object) => agent.post(`${base()}/webhook_deliveries/resend`).set("Origin", ORIGIN).set("Idempotency-Key", key()).send(body);
    expect((await bulk({ ...range, from: new Date(now - 9 * 86_400_000).toISOString() })).status).toBe(422);
    const done = await bulk(range);
    expect(done.status).toBe(202);
    expect(done.body.data.queued.length + done.body.data.skipped).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("re-queues held deliveries when a paused endpoint is enabled again (45.16)", async () => {
    const t = setup();
    const owner = t.as("merchant.owner");
    const ledger = (await owner.get(`${base()}/webhook_endpoints`)).body.data.data.find((e: { status: string }) => e.status === "disabled");
    const before = (await owner.get(`${base()}/webhook_endpoints/${ledger.id}/deliveries?limit=100`)).body.data.data;
    const held = before.filter((d: { status: string }) => d.status === "held").map((d: { id: string }) => d.id);
    expect(held.length).toBeGreaterThan(0);
    expect((await owner.post(`${base()}/webhook_endpoints/${ledger.id}/enable`)).body.data.status).toBe("active");
    const after = (await owner.get(`${base()}/webhook_endpoints/${ledger.id}/deliveries?limit=100`)).body.data.data;
    for (const id of held) expect(after.find((d: { id: string }) => d.id === id).status).toBe("acknowledged");
  });

  it("gives the events log newest first, in pages, with where each event went and no URL or secret", async () => {
    const t = setup();
    const owner = t.as("merchant.owner");
    const all = await owner.get(`${base()}/events?limit=100`);
    expectNoUrlOrSecret(all);
    const events: { id: string; type: string; created_at: string; delivery_count: number; simulated: boolean }[] = all.body.data.data;
    expect(events.map((e) => e.created_at)).toEqual([...events.map((e) => e.created_at)].sort().reverse());
    expect(events.filter((e) => e.type === "payment_intent.capture_confirmed").every((e) => e.delivery_count === 0)).toBe(true);
    expect(events.filter((e) => e.type === "payment_intent.created").every((e) => e.delivery_count === 2)).toBe(true);

    const first = await owner.get(`${base()}/events?limit=5`);
    expect(first.body.data.has_more).toBe(true);
    const second = await owner.get(`${base()}/events?limit=5&starting_after=${first.body.data.data[4].id}`);
    expect(second.body.data.data.map((e: { id: string }) => e.id)).toEqual(events.slice(5, 10).map((e) => e.id));
    expect((await owner.get(`${base()}/events?starting_after=dlv_x`)).status).toBe(422);
    expect((await owner.get(`${base()}/events/evt_${"0".repeat(32)}`)).status).toBe(404);

    // A test event shows up as simulated, sent to that one endpoint.
    const orders = (await owner.get(`${base()}/webhook_endpoints`)).body.data.data.find((e: { status: string }) => e.status === "active");
    const sent = await owner.post(`${base()}/webhook_endpoints/${orders.id}/test_events`);
    const logged = await owner.get(`${base()}/events/${sent.body.data.event_id}`);
    expect(logged.body.data).toMatchObject({ type: "webhook_endpoint.test", simulated: true, delivery_count: 1 });
    expect(logged.body.meta.source).toBe("fixture");
    for (const user of ["merchant.ops", "merchant.finance", "merchant.dev"]) {
      expect((await t.as(user).get(`${base()}/events/${sent.body.data.event_id}`)).status, user).toBe(200);
    }
  });
});

describe("merchant webhooks: configuration", () => {
  const env = { OIDC_ISSUER: "http://idp.test/realms/zoikopay", OIDC_CLIENT_ID: "c", OIDC_CLIENT_SECRET: "s", SESSION_SECRET: "x".repeat(32) };
  it("uses fixtures in development, is off in production, and refuses fixtures in production", () => {
    expect(loadConfig(env).webhooksBackend).toBe("fixture");
    expect(loadConfig({ ...env, WEBHOOKS_BACKEND: "gateway" }).webhooksBackend).toBe("gateway");
    const prod = { ...env, NODE_ENV: "production", GATEWAY_URL: "https://gateway.zoikopay.test", SESSION_SECRET: "p".repeat(40), OIDC_CLIENT_SECRET: "real" };
    expect(loadConfig(prod).webhooksBackend).toBe("off");
    expect(() => loadConfig({ ...prod, WEBHOOKS_BACKEND: "fixture" })).toThrow(/TEST only/);
  });

  it("mounts nothing when off", async () => {
    const t = makeTestApp({ config: { webhooksBackend: "off" } });
    expect((await request(t.app).get("/api/v1/webhooks/context").set("Cookie", t.loginAs("merchant.dev"))).status).toBe(404);
  });
});

describe("merchant webhooks: delivery summary (console-only, Q45 45.L13)", () => {
  const ordersOf = async (t: ReturnType<typeof setup>) =>
    (await t.as("merchant.ops").get(`${base()}/webhook_endpoints`)).body.data.data.find((e: { description?: string }) => e.description === "Order service").id as string;
  type Counts = { delivered: number; refused: number; no_answer: number };

  it("gives anyone who may view the endpoint its attempts by hour or day, and response times of answers only", async () => {
    const t = setup();
    const orders = await ordersOf(t);
    const day = await t.as("merchant.ops").get(`${base()}/webhook_endpoints/${orders}/delivery_summary`);
    expect(day.status).toBe(200);
    expect(day.body.meta.source).toBe("fixture");
    const s = day.body.data;
    expect(s).toMatchObject({ object: "webhook_delivery_summary", endpoint_id: orders, window: "24h", simulated: true, timeout_ms: 15_000 });
    expect(s.buckets).toHaveLength(24);
    expect(Date.parse(s.buckets[1].start) - Date.parse(s.buckets[0].start)).toBe(3_600_000);
    const sum = (k: keyof Counts) => s.buckets.reduce((n: number, b: Counts) => n + b[k], 0);
    for (const k of ["delivered", "refused", "no_answer"] as const) expect(sum(k), k).toBe(s[k]);
    // The seeded Order service has a delivery with no answer yet in the last day: it is not counted as refused.
    expect(s.no_answer).toBeGreaterThan(0);
    expect(s.delivered).toBeGreaterThan(0);
    const rt = s.response_time_ms;
    expect(rt.answered).toBe(s.delivered + s.refused);
    expect(rt.typical).toBeLessThanOrEqual(rt.p95);
    expect(rt.p95).toBeLessThanOrEqual(rt.slowest);
    expect(rt.slowest).toBeLessThan(s.timeout_ms);
    expectNoUrlOrSecret(day);

    const week = (await t.as("merchant.dev").get(`${base()}/webhook_endpoints/${orders}/delivery_summary?window=7d`)).body.data;
    expect(week.buckets).toHaveLength(7);
    expect(week.delivered + week.refused + week.no_answer).toBeGreaterThan(s.delivered + s.refused + s.no_answer);
    expect((await t.as("merchant.dev").get(`${base()}/webhook_endpoints/${orders}/delivery_summary?window=30d`)).status).toBe(422);
  });

  it("is denied by default: Developers area, the caller's merchants and real IDs only", async () => {
    const t = setup();
    const orders = await ordersOf(t);
    expect((await t.as("merchant.viewer").get(`${base()}/webhook_endpoints/${orders}/delivery_summary`)).status).toBe(403);
    expect((await t.as("merchant.owner").get(`${base(M.alderBooks)}/webhook_endpoints/${orders}/delivery_summary`)).status).toBe(404);
    expect(t.services.audit.list({ outcome: "DENIED" }).some((e) => e.action === "webhooks.getWebhookDeliverySummary")).toBe(true);
    expect((await t.as("merchant.dev").get(`${base()}/webhook_endpoints/we_nope/delivery_summary`)).status).toBe(404);
    expect((await t.as("merchant.dev").get(`${base()}/webhook_endpoints/we_${"0".repeat(32)}/delivery_summary`)).status).toBe(404);
  });

  it("says it is not available yet when the console uses Zoiko Pay's API, which has no summary", async () => {
    const t = makeTestApp({ config: { webhooksBackend: "gateway" } });
    const res = await request(t.app).get(`${base()}/webhook_endpoints/we_${"1".repeat(32)}/delivery_summary`).set("Cookie", t.loginAs("merchant.dev"));
    expect(res.status).toBe(404);
    expect(res.body.title).toBe("Not available yet");
    expect(res.body.detail).toMatch(/Q45 45.L13/);
  });
});
