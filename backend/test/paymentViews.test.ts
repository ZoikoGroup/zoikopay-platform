import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp } from "./helpers.js";

type Pay = { id: string; status: string; risk: { outcome: string } | null };
type Case = { status: string; fields: { caseType: string; paymentId: string; refunded: { minor: string } } };

/** All rows of one Stripe quick filter, across every page. */
async function all(app: Parameters<typeof request>[0], cookie: string, view: string): Promise<{ status: number; items: Pay[] }> {
  const items: Pay[] = [];
  for (let page = 1; ; page++) {
    const res = await request(app).get(`/api/v1/payments?view=${view}&pageSize=100&page=${page}`).set("Cookie", cookie);
    if (res.status !== 200) return { status: res.status, items };
    items.push(...(res.body.data.items as Pay[]));
    if (page * 100 >= res.body.data.total) return { status: 200, items };
  }
}

describe("Transactions quick filters (Stripe parity, TEST fixtures)", () => {
  it("filters by payment state", async () => {
    const t = makeTestApp();
    const ops = t.loginAs("ops.agent");
    for (const [view, status] of [["succeeded", "SUCCEEDED"], ["failed", "FAILED"], ["uncaptured", "REQUIRES_CAPTURE"]] as const) {
      const res = await all(t.app, ops, view);
      expect(res.status).toBe(200);
      expect(res.items.length).toBeGreaterThan(0);
      expect(res.items.every((p) => p.status === status)).toBe(true);
    }
    const everything = await all(t.app, ops, "all");
    const succeeded = await all(t.app, ops, "succeeded");
    expect(everything.items.length).toBeGreaterThan(succeeded.items.length);
  });

  it("shows blocked payments from risk screening", async () => {
    const t = makeTestApp();
    const res = await all(t.app, t.loginAs("ops.agent"), "blocked");
    expect(res.status).toBe(200);
    expect(res.items.every((p) => p.risk?.outcome === "blocked")).toBe(true);
  });

  it("matches Refunded and Disputed to the Refunds & Disputes cases", async () => {
    const t = makeTestApp();
    const ops = t.loginAs("ops.agent");
    const cases = (await request(t.app).get("/api/v1/screens/ZP-BRW-008").set("Cookie", ops)).body.data.items as Case[];
    const disputed = new Set(cases.filter((c) => c.fields.caseType === "DISPUTE").map((c) => c.fields.paymentId));
    const refunded = new Set(cases.filter((c) => c.fields.caseType === "REFUND" && (c.status === "SUCCEEDED" || c.fields.refunded.minor !== "0")).map((c) => c.fields.paymentId));

    const d = await all(t.app, ops, "disputed");
    expect(d.items.length).toBeGreaterThan(0);
    expect(new Set(d.items.map((p) => p.id))).toEqual(disputed);

    const r = await all(t.app, ops, "refunded");
    expect(r.items.length).toBeGreaterThan(0);
    expect(new Set(r.items.map((p) => p.id))).toEqual(refunded);
  });

  it("refuses case and risk filters to roles that may not see them", async () => {
    const t = makeTestApp();
    const viewer = t.loginAs("merchant.viewer");
    expect((await request(t.app).get("/api/v1/payments?view=succeeded").set("Cookie", viewer)).status).toBe(200);
    expect((await request(t.app).get("/api/v1/payments?view=blocked").set("Cookie", viewer)).status).toBe(403);
    expect((await request(t.app).get("/api/v1/payments?view=disputed").set("Cookie", viewer)).status).toBe(403);
    expect((await request(t.app).get("/api/v1/payments?view=nonsense").set("Cookie", t.loginAs("ops.agent"))).status).toBe(400);
  });
});
