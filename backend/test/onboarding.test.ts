import request from "supertest";
import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestApp, ORIGIN, PASSWORD } from "./helpers.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";

type Row = { id: string; status: string; version: number; merchantId?: string; fields: Record<string, unknown> };

function setup(testStateFile?: string) {
  const t = makeTestApp(testStateFile ? { config: { testStateFile } } : {});
  const list = (cookie: string, screen: string) => request(t.app).get(`/api/v1/screens/${screen}`).set("Cookie", cookie);
  const create = (cookie: string, screen: string, body: object) =>
    request(t.app).post(`/api/v1/screens/${screen}/records`).set("Cookie", cookie).set("Origin", ORIGIN).send(body);
  const act = (cookie: string, screen: string, id: string, action: string, body: object) =>
    request(t.app).post(`/api/v1/screens/${screen}/records/${id}/actions/${action}`).set("Cookie", cookie).set("Origin", ORIGIN).send(body);
  const signedInWithStepUp = async (username: string) => {
    const agent = request.agent(t.app);
    await agent.post("/auth/login").set("Origin", ORIGIN).send({ username, password: PASSWORD });
    expect((await agent.post("/auth/reauth").set("Origin", ORIGIN).send({ password: PASSWORD })).status).toBe(200);
    return agent;
  };
  return { ...t, list, create, act, signedInWithStepUp };
}

const APPLICATION = {
  businessName: "Software store", businessType: "Private limited company", registrationNumber: "12345678",
  ownerName: "Jane Tester", ownerEmail: "jane@acme.example", idDocument: "Passport (TEST)", addressProof: "Utility bill (TEST)", methods: "Card + bank transfer",
};

describe("TEST onboarding: KYB application → capabilities → payments", () => {
  it("onboards a merchant that can take payments only once card is active", async () => {
    const t = setup();
    const comp = t.loginAs("compliance.officer");
    const risk = t.loginAs("risk.analyst");

    // 1. Submit; the submitter cannot approve; a duplicate registration number is refused.
    const app = (await t.create(comp, "ZP-BRW-002", { merchantId: FIXTURE_IDS.merchants.northwindUk, values: APPLICATION })).body.data as Row;
    expect(app.status).toBe("SUBMITTED");
    expect((await t.create(comp, "ZP-BRW-002", { merchantId: FIXTURE_IDS.merchants.northwindUk, values: APPLICATION })).status).toBe(409);
    expect((await t.act(comp, "ZP-BRW-002", app.id, "approve", { version: app.version })).status).toBe(403);

    // 2. An independent reviewer approves: a new merchant and PROPOSED capabilities appear.
    const approved = (await t.act(risk, "ZP-BRW-002", app.id, "approve", { version: app.version })).body.data as Row;
    expect(approved.status).toBe("APPROVED");
    expect(approved.fields.merchantAccount).toBe("mer_new_1");
    const caps = ((await t.list(risk, "ZP-BRW-003")).body.data.items as Row[]).filter((c) => c.merchantId === "mer_new_1");
    expect(caps.map((c) => `${String(c.fields.method)}:${c.status}`).sort()).toEqual(["bank_transfer:PROPOSED", "card:PROPOSED"]);
    const scope = (await request(t.app).get("/api/v1/scope").set("Cookie", risk)).body.data;
    expect(JSON.stringify(scope)).toContain("mer_new_1");

    // 3. Before activation, a checkout for the new merchant is refused.
    const fin = t.loginAs("merchant.finance");
    const checkout = { merchantId: "mer_new_1", values: { mode: "Payment", amount: "25.00" } };
    const early = await t.create(fin, "ZP-STR-015", checkout);
    expect(early.status).toBe(409);
    expect(early.body.detail).toContain("Card payments are not enabled for Software store");

    // 4. Activate card (step-up; the submitter's own request is not theirs to activate).
    const card = caps.find((c) => c.fields.method === "card")!;
    const agent = await t.signedInWithStepUp("risk.analyst");
    const active = await agent.post(`/api/v1/screens/ZP-BRW-003/records/${card.id}/actions/activate`).set("Origin", ORIGIN).send({ version: card.version });
    expect(active.status).toBe(200);
    expect(active.body.data.status).toBe("ACTIVE");

    // 4b. The new merchant has TEST API keys from the start; its developer adds a webhook endpoint.
    const owner = t.loginAs("merchant.owner");
    const keys = ((await t.list(owner, "ZP-STR-034")).body.data.items as Row[]).filter((k) => k.merchantId === "mer_new_1");
    expect(keys.map((k) => k.fields.name).sort()).toEqual(["Publishable key", "Secret key"]);
    expect(String(keys.find((k) => k.fields.name === "Secret key")!.fields.token)).toContain("••••");
    const hook = await t.create(owner, "ZP-BRW-013", { merchantId: "mer_new_1", values: { url: "https://bookshop.example/webhooks", name: "Shop backend", events: "All payment events" } });
    expect(hook.status).toBe(201);

    // 5. Now a successful and a declined test payment land in Transactions.
    const session = (await t.create(fin, "ZP-STR-015", checkout)).body.data as Row;
    expect(session.status).toBe("OPEN");
    const declined = (await t.act(fin, "ZP-STR-015", session.id, "simulate_decline", { version: session.version })).body.data as Row;
    expect(declined.status).toBe("OPEN");
    const paid = (await t.act(fin, "ZP-STR-015", session.id, "simulate_payment", { version: declined.version })).body.data as Row;
    expect(paid.status).toBe("COMPLETE");
    const payments = t.services.data.payments("TEST").filter((p) => p.merchantId === "mer_new_1");
    expect(payments.map((p) => `${p.status}:${p.method.last4}`).sort()).toEqual(["FAILED:0002", "SUCCEEDED:4242"]);

    // 6. Refund 10.00 of the succeeded payment: requested by finance, approved by operations (step-up), then sent.
    const succeeded = payments.find((p) => p.status === "SUCCEEDED")!;
    const refundReq = (amount: string) => t.create(fin, "ZP-BRW-008", { merchantId: "mer_new_1", values: { paymentId: succeeded.id, amount, reason: "requested_by_customer" } });
    expect((await refundReq("25.01")).status).toBe(409); // more than was paid
    const refund = (await refundReq("10")).body.data as Row;
    expect(refund.status).toBe("REQUESTED");
    const ops = await t.signedInWithStepUp("ops.agent");
    const approvedRefund = await ops.post(`/api/v1/screens/ZP-BRW-008/records/${refund.id}/actions/approve`).set("Origin", ORIGIN).send({ version: refund.version });
    expect(approvedRefund.body.data.status).toBe("APPROVED");
    const sent = await ops.post(`/api/v1/screens/ZP-BRW-008/records/${refund.id}/actions/simulate_refunded`).set("Origin", ORIGIN).send({ version: approvedRefund.body.data.version });
    expect(sent.body.data.status).toBe("SUCCEEDED");
    const second = (await refundReq("15")).body.data as Row; // the rest; shows the 10.00 already refunded
    expect(second.fields.refunded).toEqual({ minor: "1000", currency: "GBP" });
    expect((await refundReq("0.01")).status).toBe(409); // nothing left to refund
    await t.act(t.loginAs("ops.agent"), "ZP-BRW-008", second.id, "reject", { version: second.version, reason: "Customer kept the item after all" });
    expect(t.services.data.payments("TEST").find((p) => p.id === succeeded.id)!.timeline.some((e) => e.type === "refund.succeeded")).toBe(true);

    // 7. Payout: needs a verified bank account, and at most the available balance (25.00 − 0.58 fee − 10.00 refunded = 14.42).
    const payout = (amount: string) => t.create(fin, "ZP-BRW-010", { merchantId: "mer_new_1", values: { amount } });
    expect((await payout("10")).body.detail).toContain("no verified bank account");
    const bank = (await t.create(fin, "ZP-STR-027", { merchantId: "mer_new_1", values: { institution: "Test Bank", last4: "1234" } })).body.data as Row;
    expect(bank.status).toBe("PENDING_VERIFICATION");
    expect((await t.act(fin, "ZP-STR-027", bank.id, "verify", { version: bank.version })).status).toBe(403); // the linker cannot verify
    const controller = t.loginAs("fin.controller.a");
    expect((await t.act(controller, "ZP-STR-027", bank.id, "verify", { version: bank.version })).body.data.status).toBe("ACTIVE");
    expect((await payout("14.43")).body.detail).toContain("Only 14.42 GBP is available");
    const po = (await payout("14.42")).body.data as Row;
    expect(po.status).toBe("REQUIRES_APPROVAL");
    expect(po.fields.beneficiary).toBe("Test Bank •••• 1234");
    expect((await payout("0.01")).status).toBe(409); // nothing left once requested

    // 8. A finance controller approves (step-up), then the TEST bank payment completes it.
    const fc = await t.signedInWithStepUp("fin.controller.a");
    const ready = await fc.post(`/api/v1/screens/ZP-BRW-010/records/${po.id}/actions/approve`).set("Origin", ORIGIN).send({ version: po.version });
    expect(ready.body.data.status).toBe("READY");
    const done = await fc.post(`/api/v1/screens/ZP-BRW-010/records/${po.id}/actions/simulate_paid`).set("Origin", ORIGIN).send({ version: ready.body.data.version });
    expect(done.body.data.status).toBe("SUCCEEDED");

    // 9. Reports → Balance summary adds it all up, with the same rule as the payout check.
    const report = await request(t.app).get("/api/v1/reports/balance-summary?merchantId=mer_new_1").set("Cookie", fin);
    expect(report.status).toBe(200);
    expect(report.body.data.items).toEqual([expect.objectContaining({
      merchant: "Software store", currency: "GBP", payments: 1, failedPayments: 1,
      grossMinor: "2500", feesMinor: "58", netMinor: "2442", refundedMinor: "1000", payoutsPaidMinor: "1442", payoutsInProgressMinor: "0", availableMinor: "0",
    })]);
    expect((await request(t.app).get("/api/v1/reports/balance-summary").set("Cookie", t.loginAs("merchant.dev"))).status).toBe(403);

    // 10. Every step raised an event, delivered to the shop's webhook (recorded only; nothing sent).
    const events = ((await t.list(owner, "ZP-STR-032")).body.data.items as Row[]).filter((e) => e.merchantId === "mer_new_1");
    expect(events.map((e) => String(e.fields.type)).sort()).toEqual(["charge.refunded", "payment_intent.payment_failed", "payment_intent.succeeded", "payout.paid"]);
    expect(events.every((e) => e.status === "DELIVERED" && e.fields.endpoint === "https://bookshop.example/webhooks")).toBe(true);
  });

  it("keeps onboarded merchants, payments and records after a restart (state file)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zp-state-"));
    const file = join(dir, "state.json");
    try {
      const a = setup(file);
      const comp = a.loginAs("compliance.officer");
      const app = (await a.create(comp, "ZP-BRW-002", { merchantId: FIXTURE_IDS.merchants.northwindUk, values: { ...APPLICATION, businessName: "Book shop", registrationNumber: "55556666", methods: "Card" } })).body.data as Row;
      await a.act(a.loginAs("risk.analyst"), "ZP-BRW-002", app.id, "approve", { version: app.version });
      await new Promise((r) => setTimeout(r, 500)); // the save is debounced

      const b = setup(file); // a fresh backend reading the same file
      const risk = b.loginAs("risk.analyst");
      const kyb = ((await b.list(risk, "ZP-BRW-002")).body.data.items as Row[]).find((r) => r.id === app.id);
      expect(kyb?.status).toBe("APPROVED");
      const caps = ((await b.list(risk, "ZP-BRW-003")).body.data.items as Row[]).filter((c) => c.merchantId === String(kyb?.fields.merchantAccount));
      expect(caps.map((c) => c.status)).toEqual(["PROPOSED"]);
      // Numbering continues instead of reusing ids.
      const next = (await b.create(b.loginAs("compliance.officer"), "ZP-BRW-002", { merchantId: FIXTURE_IDS.merchants.northwindUk, values: { ...APPLICATION, registrationNumber: "99990000" } })).body.data as Row;
      expect(next.id).not.toBe(app.id);
      // The duplicate check still sees the saved application.
      expect((await b.create(b.loginAs("compliance.officer"), "ZP-BRW-002", { merchantId: FIXTURE_IDS.merchants.northwindUk, values: { ...APPLICATION, registrationNumber: "55556666" } })).status).toBe(409);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs a dispute: opened by the customer's bank, answered with evidence, then won or lost", async () => {
    const t = setup();
    const fin = t.loginAs("merchant.finance");
    const ops = t.loginAs("ops.agent");
    const M = FIXTURE_IDS.merchants.northwindUk;
    // The available balance, read from the payout refusal message.
    const available = async () => String((await t.create(fin, "ZP-BRW-010", { merchantId: M, values: { amount: "99999999" } })).body.detail).match(/Only ([\d.]+) GBP/)?.[1];
    const pay = async () => {
      const s = (await t.create(fin, "ZP-STR-015", { merchantId: M, values: { mode: "Payment", amount: "40" } })).body.data as Row;
      return (await t.act(fin, "ZP-STR-015", s.id, "simulate_payment", { version: s.version })).body.data as Row;
    };
    const dispute = async (session: Row) => {
      const res = (await t.act(fin, "ZP-STR-015", session.id, "simulate_dispute", { version: session.version })).body.data as Row;
      const id = String(res.fields.disputeId);
      const rows = (await t.list(fin, "ZP-BRW-008")).body.data.items as Row[];
      return { session: res, dispute: rows.find((r) => r.id === id)! };
    };

    const a = await pay();
    const before = Number(await available());
    const { session, dispute: d1 } = await dispute(a);
    expect(d1.status).toBe("OPEN");
    expect(d1.fields.amount).toEqual({ minor: "4000", currency: "GBP" });
    expect(Number(await available())).toBe(Math.round((before - 40) * 100) / 100); // held
    expect((await t.act(fin, "ZP-STR-015", session.id, "simulate_dispute", { version: session.version })).status).toBe(409); // once only
    // A disputed payment cannot also be refunded.
    const refund = await t.create(fin, "ZP-BRW-008", { merchantId: M, values: { paymentId: String(a.fields.paymentId), amount: "1", reason: "duplicate" } });
    expect(refund.body.detail).toContain("disputed");

    // Evidence needs a written description; then the network (operations, in TEST) decides.
    expect((await t.act(fin, "ZP-BRW-008", d1.id, "submit_evidence", { version: d1.version })).status).toBe(400);
    const review = (await t.act(fin, "ZP-BRW-008", d1.id, "submit_evidence", { version: d1.version, reason: "Tracking number TEST123 shows delivered" })).body.data as Row;
    expect(review.status).toBe("UNDER_REVIEW");
    expect((await t.act(fin, "ZP-BRW-008", d1.id, "simulate_won", { version: review.version })).status).toBe(403); // not the merchant's call
    const won = (await t.act(ops, "ZP-BRW-008", d1.id, "simulate_won", { version: review.version })).body.data as Row;
    expect(won.status).toBe("WON");
    expect(Number(await available())).toBe(before); // released

    // Accepting a second dispute loses it; the amount stays gone.
    const b = await pay();
    const afterSecond = Number(await available());
    const { dispute: d2 } = await dispute(b);
    const lost = (await t.act(fin, "ZP-BRW-008", d2.id, "accept_dispute", { version: d2.version, reason: "Item was never sent, customer is right" })).body.data as Row;
    expect(lost.status).toBe("LOST");
    expect(Number(await available())).toBe(Math.round((afterSecond - 40) * 100) / 100);
    const p = t.services.data.payments("TEST").find((x) => x.id === String(b.fields.paymentId))!;
    expect(p.timeline.map((e) => e.type)).toContain("dispute.lost");
  });
});
