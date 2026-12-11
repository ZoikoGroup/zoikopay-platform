import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { deliverableUrl, signatureHeader, verifySignature, WebhookSender } from "../src/services/webhooks.js";
import { makeTestApp, ORIGIN, PASSWORD } from "./helpers.js";

type Row = { id: string; status: string; version: number; merchantId: string; fields: Record<string, unknown>; revealOnce?: string };
type Hit = { body: string; signature: string };

/** A shop's server on this computer: answers each POST with the next status in `answers` (then the last one). */
async function receiver(answers: number[]): Promise<{ url: string; hits: Hit[]; server: Server }> {
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => { body += c.toString("utf8"); });
    req.on("end", () => {
      hits.push({ body, signature: String(req.headers["zoikopay-signature"] ?? "") });
      res.writeHead(answers[Math.min(hits.length - 1, answers.length - 1)] ?? 200).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhooks`, hits, server };
}

const servers: Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function waitFor<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const v = await read();
    if (done(v)) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting for the webhook delivery");
}

/** App with real delivery, quick retries; a developer who re-entered their password. */
async function setup(answers: number[], opts: { deliver?: boolean } = {}) {
  const t = makeTestApp();
  if (opts.deliver !== false) t.services.screens.webhooks = { dispatch: new WebhookSender({ delaysMs: [0, 10, 10] }).dispatch, now: Date.now };
  const shop = await receiver(answers);
  servers.push(shop.server);
  const dev = request.agent(t.app);
  await dev.post("/auth/login").set("Origin", ORIGIN).send({ username: "merchant.dev", password: PASSWORD });
  expect((await dev.post("/auth/reauth").set("Origin", ORIGIN).send({ password: PASSWORD })).status).toBe(200);
  const sk = ((await dev.get("/api/v1/screens/ZP-STR-034")).body.data.items as Row[]).find((k) => k.fields.name === "Secret key" && k.status === "ACTIVE")!;
  const made = await dev.post("/api/v1/screens/ZP-BRW-013/records").set("Origin", ORIGIN)
    .send({ merchantId: sk.merchantId, values: { url: shop.url, name: "Orders", events: "All payment events" } });
  expect(made.status).toBe(201);
  const endpoint = made.body.data as Row;
  const secret = endpoint.revealOnce as string;
  const events = async () => (await dev.get("/api/v1/screens/ZP-STR-032")).body.data.items as Row[];
  return { t, dev, shop, endpoint, secret, sk, events };
}

describe("signed TEST webhooks (Stripe-like)", () => {
  it("signs with the endpoint secret and rejects a changed body or an old signature", () => {
    const body = '{"id":"evt_1"}';
    const now = 1_800_000_000;
    const header = signatureHeader("whsec_abc", body, now);
    expect(header).toMatch(/^t=1800000000,v1=[a-f0-9]{64}$/);
    expect(verifySignature(header, body, "whsec_abc", now)).toBe(true);
    expect(verifySignature(header, '{"id":"evt_2"}', "whsec_abc", now)).toBe(false);
    expect(verifySignature(header, body, "whsec_other", now)).toBe(false);
    expect(verifySignature(header, body, "whsec_abc", now + 301)).toBe(false);
  });

  it("only calls https addresses or http on this computer", () => {
    expect(deliverableUrl("https://shop.example/hook")).toBe(true);
    expect(deliverableUrl("http://localhost:4242/webhooks")).toBe(true);
    expect(deliverableUrl("http://127.0.0.1:4242/webhooks")).toBe(true);
    expect(deliverableUrl("http://shop.example/hook")).toBe(false);
    expect(deliverableUrl("https://user:pw@shop.example/hook")).toBe(false);
    expect(deliverableUrl("file:///etc/passwd")).toBe(false);
  });

  it("shows the signing secret once and POSTs a signed test event the shop can verify", async () => {
    const { dev, shop, endpoint, secret, events } = await setup([200]);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9]{32}$/);
    expect(endpoint.fields.signingSecret).toBe(`whsec_••••${secret.slice(-4)}`);
    expect(JSON.stringify((await dev.get(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}`)).body)).not.toContain(secret);

    const sent = await dev.post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/send_test`).set("Origin", ORIGIN).send({ version: endpoint.version });
    expect(sent.status).toBe(200);
    const evt = (await waitFor(events, (rows) => rows.some((r) => r.id.startsWith("evt_test_") && r.status === "DELIVERED"))).find((r) => r.id.startsWith("evt_test_"))!;
    expect(evt.fields).toMatchObject({ delivered: "200 OK", attempts: "1", endpoint: shop.url });

    expect(shop.hits).toHaveLength(1);
    const hit = shop.hits[0]!;
    expect(verifySignature(hit.signature, hit.body, secret, Math.floor(Date.now() / 1000))).toBe(true);
    expect(JSON.parse(hit.body)).toMatchObject({ id: evt.id, object: "event", type: "payment_intent.succeeded", livemode: false, data: { object: { id: "pi_test_webhook", object: "payment_intent" } } });
  });

  it("delivers the events a real TEST API payment raises", async () => {
    const { t, dev, shop, sk, secret, events } = await setup([200]);
    const rolled = await dev.post(`/api/v1/screens/ZP-STR-034/records/${sk.id}/actions/roll`).set("Origin", ORIGIN).send({ version: sk.version });
    const auth = { Authorization: `Bearer ${rolled.body.data.revealOnce as string}` };
    const pi = (await request(t.app).post("/v1/payment_intents").set(auth).send({ amount_minor: 2500 })).body.id as string;
    const paid = await request(t.app).post(`/v1/payment_intents/${pi}/confirm`).set(auth).send({ payment_method: "pm_card_visa" });
    expect(paid.body.status).toBe("SUCCEEDED");
    const paymentId = paid.body.payment_id as string;

    await waitFor(events, (rows) => rows.some((r) => r.fields.resource === paymentId && r.status === "DELIVERED"));
    const got = shop.hits.map((h) => JSON.parse(h.body) as { type: string; data: { object: { id: string } } });
    expect(got).toContainEqual(expect.objectContaining({ type: "payment_intent.succeeded", data: { object: { id: paymentId, object: "payment_intent" } } }));
    for (const h of shop.hits) expect(verifySignature(h.signature, h.body, secret, Math.floor(Date.now() / 1000))).toBe(true);
  });

  it("retries until the shop answers 2xx", async () => {
    const { dev, shop, endpoint, events } = await setup([500, 503, 200]);
    await dev.post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/send_test`).set("Origin", ORIGIN).send({ version: endpoint.version });
    const evt = (await waitFor(events, (rows) => rows.some((r) => r.id.startsWith("evt_test_") && r.status === "DELIVERED"))).find((r) => r.id.startsWith("evt_test_"))!;
    expect(evt.fields.attempts).toBe("3");
    expect(shop.hits).toHaveLength(3);
    // Every retry carries the same event.
    expect(new Set(shop.hits.map((h) => (JSON.parse(h.body) as { id: string }).id)).size).toBe(1);
  });

  it("marks the event FAILED and the endpoint FAILING after the last attempt; Resend sends it again", async () => {
    const answers = [500, 500, 500, 200];
    const { dev, shop, endpoint, events } = await setup(answers);
    await dev.post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/send_test`).set("Origin", ORIGIN).send({ version: endpoint.version });
    const failed = (await waitFor(events, (rows) => rows.some((r) => r.id.startsWith("evt_test_") && r.status === "FAILED"))).find((r) => r.id.startsWith("evt_test_"))!;
    expect(failed.fields).toMatchObject({ delivered: "500 from endpoint", attempts: "3" });
    expect((await dev.get(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}`)).body.data.status).toBe("FAILING");

    const resent = await dev.post(`/api/v1/screens/ZP-STR-032/records/${failed.id}/actions/resend`).set("Origin", ORIGIN).send({ version: failed.version });
    expect(resent.status).toBe(200);
    await waitFor(events, (rows) => rows.some((r) => r.id === failed.id && r.status === "DELIVERED"));
    expect(shop.hits).toHaveLength(4);
    expect((await dev.get(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}`)).body.data.status).toBe("ACTIVE");
  });

  it("rolling the signing secret needs the password and stops the old secret", async () => {
    const { t, dev, shop, endpoint, secret, events } = await setup([200]);
    const noStepUp = await request(t.app).post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/roll_secret`)
      .set("Cookie", t.loginAs("merchant.dev")).set("Origin", ORIGIN).send({ version: endpoint.version });
    expect(noStepUp.status).toBe(401);

    const rolled = await dev.post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/roll_secret`).set("Origin", ORIGIN).send({ version: endpoint.version });
    expect(rolled.status).toBe(200);
    const fresh = rolled.body.data.revealOnce as string;
    expect(fresh).toMatch(/^whsec_/);
    expect(fresh).not.toBe(secret);
    await dev.post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/send_test`).set("Origin", ORIGIN).send({ version: rolled.body.data.version });
    await waitFor(events, (rows) => rows.some((r) => r.id.startsWith("evt_test_") && r.status === "DELIVERED"));
    const hit = shop.hits[0]!;
    const now = Math.floor(Date.now() / 1000);
    expect(verifySignature(hit.signature, hit.body, fresh, now)).toBe(true);
    expect(verifySignature(hit.signature, hit.body, secret, now)).toBe(false);
  });

  it("sends nothing when delivery is off, and refuses plain http to other hosts", async () => {
    const { dev, shop, endpoint, sk, events } = await setup([200], { deliver: false });
    await dev.post(`/api/v1/screens/ZP-BRW-013/records/${endpoint.id}/actions/send_test`).set("Origin", ORIGIN).send({ version: endpoint.version });
    const evt = (await events()).find((r) => r.id.startsWith("evt_test_"))!;
    expect(evt.status).toBe("DELIVERED");
    expect(evt.fields.delivered).toContain("delivery is off");
    expect(shop.hits).toHaveLength(0);

    const insecure = await dev.post("/api/v1/screens/ZP-BRW-013/records").set("Origin", ORIGIN)
      .send({ merchantId: sk.merchantId, values: { url: "http://shop.example/hook", name: "Plain", events: "refund.succeeded" } });
    expect(insecure.status).toBe(409);
  });

  it("is always off in production", () => {
    const env = { OIDC_ISSUER: "http://idp.test/realms/z", OIDC_CLIENT_ID: "c", OIDC_CLIENT_SECRET: "s", SESSION_SECRET: "x".repeat(40), ACCOUNT_ADMIN_CLIENT_SECRET: "real-secret" };
    expect(loadConfig({ ...env, NODE_ENV: "development" }).webhookDelivery).toBe(true);
    expect(loadConfig({ ...env, NODE_ENV: "development", WEBHOOK_DELIVERY: "off" }).webhookDelivery).toBe(false);
    expect(loadConfig({ ...env, NODE_ENV: "production", WEBHOOK_DELIVERY: "on" }).webhookDelivery).toBe(false);
  });
});
