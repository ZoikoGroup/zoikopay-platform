import request from "supertest";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { makeTestApp, ORIGIN, PASSWORD } from "./helpers.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";

type Row = { id: string; status: string; version: number; fields: Record<string, unknown>; actions: { name: string; allowed: boolean }[] };
type Pay = { id: string; merchantId: string; amountMinor: string; status: string; currency: string };

/** TEST single-person limit of £1,000.00: smaller requests can be finished by the requester alone (Stripe-like). */
function setup() {
  const t = makeTestApp({ config: { soloApprovalLimitMinor: 100_000 } });
  const create = (cookie: string, screen: string, body: object) =>
    request(t.app).post(`/api/v1/screens/${screen}/records`).set("Cookie", cookie).set("Origin", ORIGIN).send(body);
  const signedIn = async (username: string) => {
    const agent = request.agent(t.app);
    await agent.post("/auth/login").set("Origin", ORIGIN).send({ username, password: PASSWORD });
    expect((await agent.post("/auth/reauth").set("Origin", ORIGIN).send({ password: PASSWORD })).status).toBe(200);
    return agent;
  };
  return { ...t, create, signedIn };
}

describe("single-person limit (TEST, Stripe-like)", () => {
  it("lets the requester approve their own small top-up, but not a large one", async () => {
    const t = setup();
    const a = await t.signedIn("fin.controller.a");
    const approve = (r: Row) => a.post(`/api/v1/screens/ZP-STR-010/records/${r.id}/actions/approve`).set("Origin", ORIGIN).send({ version: r.version });

    const small = (await a.post("/api/v1/screens/ZP-STR-010/records").set("Origin", ORIGIN)
      .send({ merchantId: FIXTURE_IDS.merchants.northwindUk, values: { amount: "1000.00", source: "Bank transfer (TEST)" } })).body.data as Row;
    expect(small.actions.find((x) => x.name === "approve")?.allowed).toBe(true);
    const done = await approve(small);
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe("SUCCEEDED");
    expect(t.services.audit.list({ action: "screen.ZP-STR-010.approve", outcome: "SUCCEEDED" })[0]?.detail).toMatchObject({ solo: true });

    const large = (await a.post("/api/v1/screens/ZP-STR-010/records").set("Origin", ORIGIN)
      .send({ merchantId: FIXTURE_IDS.merchants.northwindUk, values: { amount: "1000.01", source: "Bank transfer (TEST)" } })).body.data as Row;
    expect((await approve(large)).body.code).toBe("SELF_APPROVAL_PROHIBITED");
  });

  it("lets merchant finance finish its own small refund without ops.agent, and nobody else's", async () => {
    const t = setup();
    const fin = await t.signedIn("merchant.finance");
    const pays = (await fin.get("/api/v1/payments?pageSize=100")).body.data.items as Pay[];
    const withCases = new Set(t.services.screens.rawRows("ZP-BRW-008").map((r) => r.fields.paymentId));
    const p = pays.find((x) => x.status === "SUCCEEDED" && !withCases.has(x.id))!;

    const made = await fin.post("/api/v1/screens/ZP-BRW-008/records").set("Origin", ORIGIN)
      .send({ merchantId: p.merchantId, values: { paymentId: p.id, amount: "0.50", reason: "requested_by_customer" } });
    expect(made.status).toBe(201);
    let r = made.body.data as Row;
    for (const action of ["approve", "simulate_refunded"]) {
      const res = await fin.post(`/api/v1/screens/ZP-BRW-008/records/${r.id}/actions/${action}`).set("Origin", ORIGIN).send({ version: r.version });
      expect(res.status, action).toBe(200);
      r = res.body.data as Row;
    }
    expect(r.status).toBe("SUCCEEDED");

    // Someone else's refund request: merchant finance still cannot decide it (ops.agent's role).
    const other = t.services.screens.rawRows("ZP-BRW-008").find((x) => x.status === "REQUESTED" && x.merchantId === p.merchantId)!;
    if (other) {
      const res = await fin.post(`/api/v1/screens/ZP-BRW-008/records/${other.id}/actions/approve`).set("Origin", ORIGIN).send({ version: other.version });
      expect(res.status).toBe(403);
    }
  });

  it("keeps two people for records without an amount, such as a bank account check", async () => {
    const t = setup();
    const a = await t.signedIn("fin.controller.a");
    const linked = (await a.post("/api/v1/screens/ZP-STR-027/records").set("Origin", ORIGIN)
      .send({ merchantId: FIXTURE_IDS.merchants.northwindUk, values: { institution: "Test Bank", last4: "1234" } })).body.data as Row;
    const res = await a.post(`/api/v1/screens/ZP-STR-027/records/${linked.id}/actions/verify`).set("Origin", ORIGIN).send({ version: linked.version });
    expect(res.body.code).toBe("SELF_APPROVAL_PROHIBITED");
  });

  it("is never on in production", () => {
    const base = { OIDC_ISSUER: "http://idp.test/realms/z", OIDC_CLIENT_ID: "c", OIDC_CLIENT_SECRET: "s", SESSION_SECRET: "x".repeat(40), ACCOUNT_ADMIN_CLIENT_SECRET: "real-secret" };
    expect(loadConfig({ ...base, NODE_ENV: "development" }).soloApprovalLimitMinor).toBe(100_000);
    // Production also requires an https gateway address (Q39).
    expect(loadConfig({ ...base, NODE_ENV: "production", GATEWAY_URL: "https://gateway.test", SOLO_APPROVAL_LIMIT: "5000" }).soloApprovalLimitMinor).toBe(0);
  });
});
