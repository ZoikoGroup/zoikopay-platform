import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN } from "./helpers.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";

type Row = { id: string; status: string; version: number; merchantId?: string; fields: Record<string, unknown> };
const M = FIXTURE_IDS.merchants.northwindUk;
const SUBS = "ZP-COM-004";

describe("Subscriptions (TEST)", () => {
  it("bills each period with a test card, goes past due on a decline, pauses and cancels", async () => {
    const t = makeTestApp();
    const fin = t.loginAs("merchant.finance");
    const list = async (screen: string) => (await request(t.app).get(`/api/v1/screens/${screen}`).set("Cookie", fin)).body.data.items as Row[];
    const create = (screen: string, values: Record<string, string>) =>
      request(t.app).post(`/api/v1/screens/${screen}/records`).set("Cookie", fin).set("Origin", ORIGIN).send({ merchantId: M, values });
    const act = async (r: Row, action: string, reason?: string) => {
      const res = await request(t.app).post(`/api/v1/screens/${SUBS}/records/${r.id}/actions/${action}`).set("Cookie", fin).set("Origin", ORIGIN).send({ version: r.version, reason });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.data as Row;
    };

    const customer = (await create("ZP-COM-001", { name: "Ravi Kumar", email: "ravi@bookshop.example" })).body.data as Row;
    expect((await create("ZP-COM-002", { name: "Book Club", price: "9.99", billing: "Recurring · monthly" })).status).toBe(201);
    await create("ZP-COM-002", { name: "Bookmark", price: "2.00", billing: "One-off" });

    // Checks: new customers need an email; one-off products and missing prices are refused.
    expect((await create(SUBS, { customer: "Nobody Yet", product: "Book Club" })).status).toBe(409);
    expect((await create(SUBS, { customer: "Ravi Kumar", product: "Bookmark" })).status).toBe(409);
    expect((await create(SUBS, { customer: "Ravi Kumar", product: "Something new" })).status).toBe(409);

    // A catalogue product fills in its price and interval.
    const made = await create(SUBS, { customer: "ravi kumar", product: "book club" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const sub = made.body.data as Row;
    expect(sub.status).toBe("ACTIVE");
    expect(sub.fields).toMatchObject({ customer: "Ravi Kumar", customerId: customer.id, product: "Book Club", amount: { minor: "999", currency: "GBP" }, interval: "Monthly", invoicesPaid: 0 });

    const first = await act(sub, "renew");
    expect(first.fields).toMatchObject({ invoicesPaid: 1, failedAttempts: 0 });
    expect(first.fields.currentPeriodEnd).not.toBe(sub.fields.currentPeriodEnd);
    const invoice = (await list("ZP-COM-005")).find((i) => i.fields.paymentId === first.fields.paymentId)!;
    expect(invoice).toMatchObject({ status: "PAID", merchantId: M, fields: { customerId: customer.id, source: "Subscription", amountPaid: { minor: "999", currency: "GBP" } } });

    const failed = await act(first, "renew_declined");
    expect(failed.status).toBe("PAST_DUE");
    expect(failed.fields.failedAttempts).toBe(1);
    expect(failed.fields.currentPeriodEnd).toBe(first.fields.currentPeriodEnd); // a failed renewal does not move the period
    expect(t.services.data.payments("TEST").find((p) => p.id === String(failed.fields.paymentId))?.status).toBe("FAILED");

    const retried = await act(failed, "renew");
    expect(retried).toMatchObject({ status: "ACTIVE", fields: { invoicesPaid: 2, failedAttempts: 0 } });
    const after = (await list("ZP-COM-001")).find((c) => c.id === customer.id)!;
    expect(after.fields).toMatchObject({ payments: 2, totalSpent: { minor: "1998", currency: "GBP" } }); // the declined try does not count

    const paused = await act(retried, "pause");
    expect(paused.status).toBe("PAUSED");
    expect((await request(t.app).post(`/api/v1/screens/${SUBS}/records/${paused.id}/actions/renew`).set("Cookie", fin).set("Origin", ORIGIN).send({ version: paused.version })).status).toBe(409);
    const resumed = await act(paused, "resume");
    const canceled = await act(resumed, "cancel", "Customer asked to stop the book club");
    expect(canceled).toMatchObject({ status: "CANCELED", fields: { currentPeriodEnd: "—" } });

    const events = (await list("ZP-STR-032")).filter((e) => e.fields.resource === sub.id).map((e) => e.fields.type).reverse();
    expect(events).toEqual(["invoice.paid", "invoice.payment_failed", "invoice.paid", "customer.subscription.paused", "customer.subscription.resumed", "customer.subscription.deleted"]);
  });

  it("a free trial bills nothing until the trial ends", async () => {
    const t = makeTestApp();
    const fin = t.loginAs("merchant.finance");
    const res = await request(t.app).post(`/api/v1/screens/${SUBS}/records`).set("Cookie", fin).set("Origin", ORIGIN)
      .send({ merchantId: M, values: { customer: "Trial Person", email: "trial@example.com", product: "Reading Box", amount: "15", interval: "Monthly", trialDays: "14" } });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: "TRIALING", fields: { invoicesPaid: 0, customerId: "— (added at first payment)" } });
  });
});
