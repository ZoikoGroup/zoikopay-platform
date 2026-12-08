import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN, PASSWORD } from "./helpers.js";

type Row = { id: string; status: string; version: number; merchantId: string; fields: Record<string, unknown>; revealOnce?: string };

/** A developer who has re-entered their password, so they may roll keys. */
async function developer(t: ReturnType<typeof makeTestApp>) {
  const agent = request.agent(t.app);
  await agent.post("/auth/login").set("Origin", ORIGIN).send({ username: "merchant.dev", password: PASSWORD });
  expect((await agent.post("/auth/reauth").set("Origin", ORIGIN).send({ password: PASSWORD })).status).toBe(200);
  return agent;
}

/** Rolls the first secret key merchant.dev can see and returns the new secret, shown once. */
async function rollSecret(t: ReturnType<typeof makeTestApp>, dev: Awaited<ReturnType<typeof developer>>) {
  const keys = (await dev.get("/api/v1/screens/ZP-STR-034")).body.data.items as Row[];
  const sk = keys.find((k) => k.fields.name === "Secret key" && k.status === "ACTIVE")!;
  const rolled = await dev.post(`/api/v1/screens/ZP-STR-034/records/${sk.id}/actions/roll`).set("Origin", ORIGIN).send({ version: sk.version });
  expect(rolled.status).toBe(200);
  const secret = rolled.body.data.revealOnce as string;
  expect(secret).toMatch(/^sk_test_[A-Za-z0-9]{24}$/);
  return { secret, merchantId: sk.merchantId, keyId: sk.id };
}

describe("TEST API with sk_test_ keys (Stripe-like)", () => {
  it("refuses calls without a usable secret key", async () => {
    const t = makeTestApp();
    const api = request(t.app);
    expect((await api.get("/v1/payment_intents")).body.code).toBe("API_KEY_INVALID");
    expect((await api.get("/v1/payment_intents").set("Authorization", "Bearer pk_test_northwind_uk4821")).body.detail).toMatch(/Publishable keys/);
    expect((await api.get("/v1/payment_intents").set("Authorization", "Bearer sk_live_abcdefghijklmnop")).body.detail).toMatch(/Live keys/);
    // Fixture and KYB-created secret keys are never shown in full, so no secret matches them until rolled.
    expect((await api.get("/v1/payment_intents").set("Authorization", "Bearer sk_test_madeUpKey123456789")).status).toBe(401);
  });

  it("creates, pays, reads and refunds a payment with a rolled secret key", async () => {
    const t = makeTestApp();
    const dev = await developer(t);
    const { secret, merchantId, keyId } = await rollSecret(t, dev);
    const auth = { Authorization: `Bearer ${secret}` };

    const made = await request(t.app).post("/v1/payment_intents").set(auth).send({ amount_minor: 5000, order_ref: "ORDER-1" });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ object: "payment_intent", status: "REQUIRES_PAYMENT_METHOD", amount_minor: "5000", merchant: merchantId, livemode: false });
    const id = made.body.id as string;

    const declined = await request(t.app).post(`/v1/payment_intents/${id}/confirm`).set(auth).send({ payment_method: "pm_card_chargeDeclined" });
    expect(declined.status).toBe(200);
    expect(declined.body.status).toBe("REQUIRES_PAYMENT_METHOD");
    expect(declined.body.last_payment_error.code).toBe("card_declined");

    const paid = await request(t.app).post(`/v1/payment_intents/${id}/confirm`).set(auth).send({ payment_method: "pm_card_visa" });
    expect(paid.body.status).toBe("SUCCEEDED");
    const paymentId = paid.body.payment_id as string;
    expect(t.services.data.payments("TEST").some((p) => p.id === paymentId && p.merchantId === merchantId)).toBe(true);

    expect((await request(t.app).get(`/v1/payment_intents/${id}`).set(auth)).body.payment_id).toBe(paymentId);
    expect((await request(t.app).get("/v1/payment_intents").set(auth)).body.data.map((x: { id: string }) => x.id)).toContain(id);

    const refund = await request(t.app).post("/v1/refunds").set(auth).send({ payment_intent: id, amount_minor: "1000" });
    expect(refund.status).toBe(201);
    expect(refund.body).toMatchObject({ object: "refund", status: "REQUESTED", amount_minor: "1000", payment: paymentId });
    expect((await request(t.app).get(`/v1/refunds/${refund.body.id}`).set(auth)).body.status).toBe("REQUESTED");

    // Audited as the key, and the key shows when it was last used.
    expect(t.services.audit.list({ action: "sandbox.payment_intent.confirm", outcome: "SUCCEEDED" })[0]?.actorUsername).toBe(`api_key:${keyId}`);
    expect(t.services.screens.rawRows("ZP-STR-034").find((k) => k.id === keyId)?.fields.lastUsed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("accepts curl-style form bodies and -u basic auth", async () => {
    const t = makeTestApp();
    const { secret } = await rollSecret(t, await developer(t));
    const res = await request(t.app).post("/v1/payment_intents").set("Authorization", `Basic ${Buffer.from(`${secret}:`).toString("base64")}`)
      .type("form").send("amount_minor=2500&capture_mode=manual");
    expect(res.status).toBe(201);
    expect(res.body.capture_mode).toBe("manual");
  });

  it("stops the old secret as soon as the key is rolled again", async () => {
    const t = makeTestApp();
    const dev = await developer(t);
    const first = await rollSecret(t, dev);
    expect((await request(t.app).get("/v1/payment_intents").set("Authorization", `Bearer ${first.secret}`)).status).toBe(200);
    const second = await rollSecret(t, dev);
    expect((await request(t.app).get("/v1/payment_intents").set("Authorization", `Bearer ${first.secret}`)).status).toBe(401);
    expect((await request(t.app).get("/v1/payment_intents").set("Authorization", `Bearer ${second.secret}`)).status).toBe(200);
  });

  it("lets a read-only restricted key read but not change anything", async () => {
    const t = makeTestApp();
    const dev = await developer(t);
    const keys = (await dev.get("/api/v1/screens/ZP-STR-034")).body.data.items as Row[];
    const made = await dev.post("/api/v1/screens/ZP-STR-034/records").set("Origin", ORIGIN)
      .send({ merchantId: keys[0]!.merchantId, values: { name: "Reporting", permissions: "Charges: read" } });
    const rk = made.body.data.revealOnce as string;
    expect(rk).toMatch(/^rk_test_/);
    expect((await request(t.app).get("/v1/payment_intents").set("Authorization", `Bearer ${rk}`)).status).toBe(200);
    const write = await request(t.app).post("/v1/payment_intents").set("Authorization", `Bearer ${rk}`).send({ amount_minor: "100" });
    expect(write.status).toBe(403);
    expect(write.body.code).toBe("API_KEY_PERMISSION");
  });

  it("shows each keyed call in Developers → Logs, errors included, without bodies or secrets", async () => {
    const t = makeTestApp();
    const dev = await developer(t);
    const { secret, keyId } = await rollSecret(t, dev);
    const auth = { Authorization: `Bearer ${secret}` };
    const made = await request(t.app).post("/v1/payment_intents").set(auth).send({ amount_minor: "700" });
    await request(t.app).post(`/v1/payment_intents/${made.body.id}/confirm`).set(auth).send({ card_number: "4242 4242 4242 4242" });
    const bad = await request(t.app).post("/v1/payment_intents").set(auth).send({ amount_minor: "-1" });
    expect(bad.status).toBe(400);

    const logs = ((await dev.get("/api/v1/screens/ZP-STR-033")).body.data.items as Row[]).filter((r) => r.id.startsWith("req_new_"));
    expect(logs.map((r) => [r.fields.method, r.fields.path, r.fields.code])).toEqual([
      ["POST", "/v1/payment_intents", "400"],
      ["POST", `/v1/payment_intents/${made.body.id}/confirm`, "200"],
      ["POST", "/v1/payment_intents", "201"],
    ]);
    expect(logs[0]?.status).toBe("FAILED");
    expect(String(logs[0]?.fields.error)).toMatch(/Invalid request/);
    expect(String(logs[1]?.fields.key)).toContain(keyId);
    const all = JSON.stringify(t.services.screens.rawRows("ZP-STR-033"));
    expect(all).not.toContain("4242 4242 4242 4242");
    expect(all).not.toContain("4242424242424242");
    expect(all).not.toContain(secret);

    // Calls without a known key belong to no merchant and are not logged.
    await request(t.app).get("/v1/payment_intents").set("Authorization", "Bearer sk_test_unknownKey12345678");
    expect(t.services.screens.rawRows("ZP-STR-033").filter((r) => r.id.startsWith("req_new_"))).toHaveLength(3);
  });

  it("is not served in production", async () => {
    const t = makeTestApp({ config: { production: true } });
    expect((await request(t.app).get("/v1/payment_intents").set("Authorization", "Bearer sk_test_whatever12345")).status).toBe(404);
  });
});
