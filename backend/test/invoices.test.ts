import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN } from "./helpers.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";

type Row = { id: string; status: string; version: number; merchantId?: string; fields: Record<string, unknown> };
const M = FIXTURE_IDS.merchants.northwindUk;

describe("Customers & Invoices (TEST)", () => {
  it("links an invoice to its customer, survives a declined card and is paid", async () => {
    const t = makeTestApp();
    const fin = t.loginAs("merchant.finance");
    const list = async (screen: string) => (await request(t.app).get(`/api/v1/screens/${screen}`).set("Cookie", fin)).body.data.items as Row[];
    const create = (screen: string, values: Record<string, string>) =>
      request(t.app).post(`/api/v1/screens/${screen}/records`).set("Cookie", fin).set("Origin", ORIGIN).send({ merchantId: M, values });
    const act = async (screen: string, r: Row, action: string) =>
      (await request(t.app).post(`/api/v1/screens/${screen}/records/${r.id}/actions/${action}`).set("Cookie", fin).set("Origin", ORIGIN).send({ version: r.version })).body.data as Row;

    const customer = (await create("ZP-COM-001", { name: "Ravi Kumar", email: "ravi@bookshop.example" })).body.data as Row;
    // A new name needs an email; an existing customer does not.
    expect((await create("ZP-COM-005", { customer: "Nobody Yet", amountDue: "30", dueDate: "2026-12-31" })).status).toBe(409);
    const draft = (await create("ZP-COM-005", { customer: "  ravi KUMAR ", description: "3 × Children's books", amountDue: "30", dueDate: "2026-12-31" })).body.data as Row;
    expect(draft.fields).toMatchObject({ customer: "Ravi Kumar", customerId: customer.id, email: customer.fields.email, description: "3 × Children's books", issued: "—" });

    const open = await act("ZP-COM-005", draft, "finalize");
    expect(open.status).toBe("OPEN");
    expect(open.fields.issued).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    const declined = await act("ZP-COM-005", open, "pay_declined");
    expect(declined.status).toBe("OPEN");
    expect(t.services.data.payments("TEST").find((p) => p.id === String(declined.fields.paymentId))?.status).toBe("FAILED");

    const paid = await act("ZP-COM-005", declined, "pay_by_card");
    expect(paid.status).toBe("PAID");
    expect(paid.fields.amountPaid).toEqual({ minor: "3000", currency: "GBP" });
    const after = (await list("ZP-COM-001")).find((c) => c.id === customer.id)!;
    expect(after.fields).toMatchObject({ payments: 1, totalSpent: { minor: "3000", currency: "GBP" } }); // the declined try does not count
    const events = (await request(t.app).get("/api/v1/screens/ZP-STR-032").set("Cookie", fin)).body.data.items as Row[];
    expect(events.filter((e) => e.fields.resource === paid.fields.paymentId).map((e) => e.fields.type)).toEqual(["payment_intent.succeeded"]);
  });
});
