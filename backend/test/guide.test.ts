import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN } from "./helpers.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";

type Step = { key: string; done: boolean; login: string };

describe("Test walkthrough (GET /sandbox/guide)", () => {
  it("starts with nothing done and ticks steps as records are made", async () => {
    const t = makeTestApp();
    const fin = t.loginAs("merchant.finance");
    const steps = async () => (await request(t.app).get("/api/v1/sandbox/guide").set("Cookie", fin)).body.data.steps as Step[];
    const before = await steps();
    expect(before).toHaveLength(12);
    expect(before.every((s) => !s.done)).toBe(true); // fixtures alone do not count
    expect(before[0]).toMatchObject({ key: "kyb_apply", login: "compliance.officer" });

    const post = (path: string, body: object) => request(t.app).post(`/api/v1${path}`).set("Cookie", fin).set("Origin", ORIGIN).send(body);
    const M = FIXTURE_IDS.merchants.northwindUk;
    await post("/screens/ZP-COM-001/records", { merchantId: M, values: { name: "Guide Person", email: "guide@example.com" } });
    const draft = (await post("/screens/ZP-COM-005/records", { merchantId: M, values: { customer: "Guide Person", amountDue: "12", dueDate: "2026-12-31" } })).body.data;
    const open = (await post(`/screens/ZP-COM-005/records/${draft.id}/actions/finalize`, { version: draft.version })).body.data;
    await post(`/screens/ZP-COM-005/records/${open.id}/actions/pay_by_card`, { version: open.version });

    const done = (await steps()).filter((s) => s.done).map((s) => s.key);
    expect(done).toEqual(["payment", "invoice"]);
  });

  it("sends the webhook step to Developers → Webhooks and ticks it when an endpoint is added there", async () => {
    const t = makeTestApp();
    const owner = t.loginAs("merchant.owner");
    const webhook = async () => ((await request(t.app).get("/api/v1/sandbox/guide").set("Cookie", owner)).body.data.steps as (Step & { to: string })[])
      .find((s) => s.key === "webhook");
    expect(await webhook()).toMatchObject({ to: "/developers?view=webhook-endpoints", done: false });
    const made = await request(t.app).post(`/api/v1/merchants/${FIXTURE_IDS.merchants.northwindUk}/webhook_endpoints`).set("Cookie", owner).set("Origin", ORIGIN)
      .set("Idempotency-Key", `"${crypto.randomUUID()}"`).send({ url: "https://hooks.guide-test.co.uk/in", enabled_events: ["payment_intent.created"] });
    expect(made.status).toBe(201);
    expect((await webhook())?.done).toBe(true);
  });
});
