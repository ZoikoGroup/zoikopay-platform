import { describe, expect, it, vi } from "vitest";
import { buildPrincipal, type SessionUser } from "../src/authorization/principal.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";
import { AppError } from "../src/types/errors.js";
import type { Caller, WebhookRequest } from "../src/webhooks/backend.js";
import { FixtureWebhooks, simulatedMs, summarize } from "../src/webhooks/fixture.js";
import { GatewayWebhooks } from "../src/webhooks/gateway.js";
import { FakeIdp } from "./helpers.js";

/** The two webhook backends behind the console screens (Q45 phase 3), without HTTP routes. */
const MER = FIXTURE_IDS.merchants.northwindUk;
const user = (environment: "TEST" | "LIVE" = "TEST"): SessionUser => ({
  sub: "u-1", username: "merchant.dev", displayName: "Noa Sato", loginAt: 0, authTime: 0, environment,
  accessToken: "at-merchant.dev-0", accessTokenExpiresAt: Date.now() + 600_000, refreshToken: "rt-merchant.dev",
});
const caller = (environment: "TEST" | "LIVE" = "TEST"): Caller => {
  const u = user(environment);
  return { user: u, requestId: "req-1", principal: buildPrincipal(u, { sub: u.sub, username: u.username, displayName: u.displayName, personas: ["MDEV"],
    scope: { kind: "merchant", legalEntityIds: ["cell_uk_01"], tenantIds: ["ten_x"], merchantIds: [MER], environments: [environment] } }) };
};
const req = (r: Partial<WebhookRequest> & Pick<WebhookRequest, "op" | "method" | "path">): WebhookRequest =>
  ({ merchantId: MER, params: { merchant_id: MER }, query: {}, ...r });

describe("FixtureWebhooks", () => {
  it("keeps no signing secret and no full URL in memory, and makes no network call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const f = new FixtureWebhooks();
    const url = "https://hooks.shop-four.com/very/private/path?token=zz";
    const created = await f.handle(caller(), req({ op: "createWebhookEndpoint", method: "POST", path: `/merchants/${MER}/webhook_endpoints`,
      body: { url }, idempotencyKey: '"0d6f7a52-3c1f-4c55-9d43-1f0b7a1f9c10"' }));
    const body = created.body as { endpoint: { id: string }; signing_secret: { secret: string } };
    const we = body.endpoint.id;
    await f.handle(caller(), req({ op: "sendWebhookTestEvent", method: "POST", path: `/merchants/${MER}/webhook_endpoints/${we}/test_events`,
      params: { merchant_id: MER, endpoint_id: we }, idempotencyKey: '"5b0b6c1e-7a39-4b0e-9a37-2f6f3c3c2a11"' }));
    const rolled = await f.handle(caller(), req({ op: "rollWebhookSigningSecret", method: "POST", path: `/merchants/${MER}/webhook_endpoints/${we}/signing_secrets`,
      params: { merchant_id: MER, endpoint_id: we }, body: { mode: "planned" }, idempotencyKey: '"9a1e2b3c-4d5e-4f60-8a71-b2c3d4e5f607"' }));
    const state = JSON.stringify([...(f as unknown as { merchants: Map<string, unknown> }).merchants.values(),
      ...(f as unknown as { recorded: Map<string, unknown> }).recorded.values()]);
    expect(state).not.toContain(body.signing_secret.secret);
    expect(state).not.toContain((rolled.body as { secret: string }).secret);
    expect(state).not.toMatch(/whsec_/);
    expect(state).not.toContain("private/path");
    expect(state).not.toContain("https://");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("summarizes attempts into delivered, refused and no answer yet, and times answers only", () => {
    const now = Date.parse("2026-12-21T15:20:00Z");
    const attempt = (id: string, at: number, outcome: "acknowledged" | "retryable" | "rejected" | "no_answer" | "egress_blocked") => ({ id, n: 1, at, outcome });
    const delivery = (endpointId: string, attempts: ReturnType<typeof attempt>[]) =>
      ({ id: "dlv_x", endpointId, eventId: "evt_x", eventType: "payment_intent.created", kind: "event" as const, status: "acknowledged" as const,
        expiresAt: now, createdAt: now, attempts });
    const s = summarize([
      delivery("we_a", [attempt("dlat_1", now - 1_000, "acknowledged"), attempt("dlat_2", now - 2 * 3_600_000, "acknowledged")]),
      delivery("we_a", [attempt("dlat_3", now - 3_600_000, "no_answer"), attempt("dlat_4", now - 3_000, "retryable"), attempt("dlat_5", now - 4_000, "rejected")]),
      delivery("we_a", [attempt("dlat_6", now - 5_000, "egress_blocked"), attempt("dlat_7", now - 30 * 3_600_000, "acknowledged")]),
      delivery("we_b", [attempt("dlat_8", now - 1_000, "acknowledged")]),
    ] as never, "we_a", "24h", now);
    expect(s.buckets).toHaveLength(24);
    expect(s.buckets[0]?.start).toBe("2026-12-20T16:00:00.000Z");
    expect(s.to).toBe("2026-12-21T16:00:00.000Z");
    // Another endpoint's attempt and one older than the window are left out; a timeout is "no answer", never refused.
    expect(s).toMatchObject({ delivered: 2, refused: 3, no_answer: 1, timeout_ms: 15_000 });
    expect(s.buckets[23]).toMatchObject({ start: "2026-12-21T15:00:00.000Z", delivered: 1, refused: 3, no_answer: 0 });
    expect(s.buckets[22]).toMatchObject({ no_answer: 1 });
    expect(s.buckets[21]).toMatchObject({ delivered: 1 });
    // Answers only: two acknowledged, the 503 and the 4xx; not the timeout, not the blocked address.
    expect(s.response_time_ms.answered).toBe(4);
    const times = ["dlat_1", "dlat_2", "dlat_4", "dlat_5"].map((id, i) => simulatedMs({ id, outcome: (["acknowledged", "acknowledged", "retryable", "rejected"] as const)[i] ?? "acknowledged" }))
      .sort((a, b) => a - b);
    expect(s.response_time_ms).toMatchObject({ typical: times[1], p95: times[3], slowest: times[3] });

    const week = summarize([delivery("we_a", [attempt("dlat_7", now - 30 * 3_600_000, "acknowledged")])] as never, "we_a", "7d", now);
    expect(week.buckets).toHaveLength(7);
    expect(week.buckets[6]?.start).toBe("2026-12-21T00:00:00.000Z");
    expect(week.delivered).toBe(1);
    expect(summarize([], "we_a", "24h", now).response_time_ms).toEqual({ answered: 0 });
  });

  it("simulates the same response time for the same attempt, and the full timeout for no answer", () => {
    expect(simulatedMs({ id: "dlat_1", outcome: "acknowledged" })).toBe(simulatedMs({ id: "dlat_1", outcome: "acknowledged" }));
    for (let i = 0; i < 50; i++) {
      const ms = simulatedMs({ id: `dlat_${i}`, outcome: "acknowledged" });
      expect(ms).toBeGreaterThanOrEqual(80);
      expect(ms).toBeLessThanOrEqual(1480);
    }
    expect(simulatedMs({ id: "dlat_1", outcome: "no_answer" })).toBe(15_000);
  });

  it("serves the summary in TEST only", async () => {
    await expect(new FixtureWebhooks().summary(caller("LIVE"), MER, `we_${"1".repeat(32)}`, "24h")).rejects.toMatchObject({ code: "LIVE_DATA_UNAVAILABLE" });
  });

  it("serves TEST only", async () => {
    const f = new FixtureWebhooks();
    await expect(f.handle(caller("LIVE"), req({ op: "listWebhookEndpoints", method: "GET", path: `/merchants/${MER}/webhook_endpoints` })))
      .rejects.toMatchObject({ status: 503, code: "LIVE_DATA_UNAVAILABLE" });
  });
});

describe("GatewayWebhooks", () => {
  const setup = (answers: Response[]) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      const next = answers.shift();
      if (!next) throw new TypeError("network down");
      return next;
    }) as unknown as typeof globalThis.fetch;
    const idp = new FakeIdp();
    return { calls, idp, gw: new GatewayWebhooks({ baseUrl: "http://gateway.test/", idp, fetch }) };
  };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  it("forwards the contract request with the user's own token, key and If-Match", async () => {
    const t = setup([json(200, { object: "webhook_endpoint", id: "we_1" }, { etag: '"webhook-endpoint-v2"' })]);
    const out = await t.gw.handle(caller(), req({ op: "updateWebhookEndpoint", method: "PATCH", path: `/merchants/${MER}/webhook_endpoints/we_1`,
      body: { description: "x" }, ifMatch: '"webhook-endpoint-v1"', query: { limit: 5 } }));
    expect(out).toEqual({ status: 200, body: { object: "webhook_endpoint", id: "we_1" }, etag: '"webhook-endpoint-v2"' });
    const [c] = t.calls;
    expect(c?.url).toBe(`http://gateway.test/v1/merchants/${MER}/webhook_endpoints/we_1?limit=5`);
    expect(c?.init.method).toBe("PATCH");
    expect(c?.init.redirect).toBe("error");
    expect(c?.init.headers).toMatchObject({ authorization: "Bearer at-merchant.dev-0", "if-match": '"webhook-endpoint-v1"', "content-type": "application/json" });
    expect(c?.init.body).toBe(JSON.stringify({ description: "x" }));
  });

  it("renews the token once on 401, then gives up", async () => {
    const t = setup([json(401, {}), json(200, { object: "list", data: [] })]);
    await t.gw.handle(caller(), req({ op: "listWebhookEndpoints", method: "GET", path: `/merchants/${MER}/webhook_endpoints` }));
    expect(t.idp.refreshed).toEqual(["rt-merchant.dev"]);
    const again = setup([json(401, {}), json(401, {})]);
    await expect(again.gw.handle(caller(), req({ op: "listWebhookEndpoints", method: "GET", path: `/merchants/${MER}/webhook_endpoints` })))
      .rejects.toMatchObject({ code: "SESSION_EXPIRED" });
  });

  it("turns the Go API's problems into console errors, and an unreachable gateway into 503", async () => {
    const cases: [number, string][] = [[404, "NOT_FOUND"], [409, "INVALID_STATE"], [422, "VALIDATION_FAILED"], [403, "FORBIDDEN"], [428, "STALE_VERSION"], [500, "INTERNAL"]];
    for (const [status, code] of cases) {
      const t = setup([json(status, { detail: "public detail" })]);
      const err = await t.gw.handle(caller(), req({ op: "listWebhookEndpoints", method: "GET", path: `/merchants/${MER}/webhook_endpoints` })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AppError);
      expect(err, String(status)).toMatchObject({ code });
    }
    const down = setup([]);
    await expect(down.gw.handle(caller(), req({ op: "listWebhookEndpoints", method: "GET", path: `/merchants/${MER}/webhook_endpoints` })))
      .rejects.toMatchObject({ status: 503 });
  });
});
