import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN } from "./helpers.js";

type Row = { id: string; status: string; version: number; fields: Record<string, unknown> };

describe("Send test webhook (TEST fixtures, nothing sent over the internet)", () => {
  it("records the test delivery in Developers → Events", async () => {
    const t = makeTestApp();
    const dev = t.loginAs("merchant.dev");
    const endpoints = (await request(t.app).get("/api/v1/screens/ZP-BRW-013?q=Webhook%20endpoint").set("Cookie", dev)).body.data.items as Row[];
    const ep = endpoints.find((r) => r.fields.kind === "Webhook endpoint")!;
    expect(ep).toBeDefined();
    const before = (await request(t.app).get("/api/v1/screens/ZP-STR-032").set("Cookie", dev)).body.data.items as Row[];

    const res = await request(t.app).post(`/api/v1/screens/ZP-BRW-013/records/${ep.id}/actions/send_test`)
      .set("Cookie", dev).set("Origin", ORIGIN).send({ version: ep.version });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe("ACTIVE");

    const after = (await request(t.app).get("/api/v1/screens/ZP-STR-032").set("Cookie", dev)).body.data.items as Row[];
    expect(after.length).toBe(before.length + 1);
    const evt = after.find((r) => r.id.startsWith("evt_test_"))!;
    expect(evt.status).toBe("DELIVERED");
    expect(evt.fields.endpoint).toBe(ep.fields.value);
    expect(evt.fields.delivered).toContain("not sent");

    // A second test gets its own id.
    const again = await request(t.app).post(`/api/v1/screens/ZP-BRW-013/records/${ep.id}/actions/send_test`)
      .set("Cookie", dev).set("Origin", ORIGIN).send({ version: res.body.data.version });
    expect(again.status).toBe(200);
    const ids = ((await request(t.app).get("/api/v1/screens/ZP-STR-032").set("Cookie", dev)).body.data.items as Row[]).filter((r) => r.id.startsWith("evt_test_")).map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
  });

  it("adds nothing when the role may not send test events", async () => {
    const t = makeTestApp();
    const owner = t.loginAs("merchant.owner");
    const viewer = t.loginAs("merchant.viewer");
    const ep = ((await request(t.app).get("/api/v1/screens/ZP-BRW-013?q=Webhook%20endpoint").set("Cookie", owner)).body.data.items as Row[]).find((r) => r.fields.kind === "Webhook endpoint")!;
    const count = async () => ((await request(t.app).get("/api/v1/screens/ZP-STR-032").set("Cookie", owner)).body.data.items as Row[]).length;
    const before = await count();
    const res = await request(t.app).post(`/api/v1/screens/ZP-BRW-013/records/${ep.id}/actions/send_test`)
      .set("Cookie", viewer).set("Origin", ORIGIN).send({ version: ep.version });
    expect([403, 404]).toContain(res.status);
    expect(await count()).toBe(before);
  });
});
