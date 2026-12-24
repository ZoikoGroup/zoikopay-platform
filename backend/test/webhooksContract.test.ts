import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { FIXTURE_IDS } from "../src/database/fixtures.js";
import { OPERATIONS } from "../src/webhooks/backend.js";
import { CATALOG, URL_REFUSED } from "../src/webhooks/contract.js";
import { ROUTES } from "../src/webhooks/routes.js";
import { makeTestApp, ORIGIN, signIn, stepUp } from "./helpers.js";

/**
 * The console's webhook fixtures are shaped exactly like the Go API (Q45
 * phase 3; docs/plans/webhooks.md §5): every answer is validated against the
 * response schema of api/openapi/public.v1.yaml, so switching to real data
 * (ADR 0009) is configuration. The catalog and the refused-URL text are kept
 * equal to the Go sources.
 */
const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
interface Operation { operationId: string; tags?: string[]; responses: Record<string, { content?: Record<string, { schema: { $ref?: string } }> }> }
const spec = parse(read("api/openapi/public.v1.yaml")) as { paths: Record<string, Record<string, Operation>>; components: object };

const DOC = "https://zoikopay.test/public.v1.json";
const ajv = new Ajv2020({ strict: false, allErrors: true });
ajv.addFormat("date-time", { type: "string", validate: (s: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)) });
ajv.addFormat("int64", { type: "number", validate: (n: number) => Number.isSafeInteger(n) });
ajv.addSchema({ $id: DOC, components: spec.components });

const webhookOps = new Map<string, { method: string; path: string; op: Operation }>();
for (const [path, methods] of Object.entries(spec.paths)) {
  for (const [method, op] of Object.entries(methods)) {
    if (op.tags?.includes("webhooks")) webhookOps.set(op.operationId, { method: method.toUpperCase(), path, op });
  }
}

/** Validates one console answer's `data` against the contract's schema for that operation and status. */
function check(operationId: string, status: number, data: unknown): void {
  const entry = webhookOps.get(operationId);
  const schema = entry?.op.responses[String(status)]?.content?.["application/json"]?.schema;
  expect(schema?.$ref, `${operationId} ${status} has a JSON schema in the contract`).toMatch(/^#\/components\/schemas\//);
  const validate = ajv.getSchema(`${DOC}${schema!.$ref}`) ?? ajv.compile({ $ref: `${DOC}${schema!.$ref}` });
  const valid = validate(data);
  expect(valid, `${operationId} ${status}: ${ajv.errorsText(validate.errors)}`).toBe(true);
}

describe("webhook fixtures against the OpenAPI contract", () => {
  it("serves exactly the contract's webhook operations", () => {
    expect([...webhookOps.keys()].sort()).toEqual([...OPERATIONS].sort());
    const routes = ROUTES.map((r) => `${r.method} ${r.path.replace(/:([a-z_]+)/g, "{$1}")} ${r.op}`).sort();
    const contract = [...webhookOps].map(([id, e]) => `${e.method} ${e.path} ${id}`).sort();
    expect(routes).toEqual(contract);
  });

  it("keeps the catalog and the refused-URL text equal to the Go sources", () => {
    const go = read("internal/notify/domain/catalog.go");
    const names = [...go.matchAll(/Name: "([^"]+)"|unavailable\("[^"]+", "([^"]+)"/g)].map((m) => m[1] ?? m[2]);
    expect(CATALOG.map((e) => e.name)).toEqual(names);
    for (const e of CATALOG) {
      if (e.reason) expect(go, e.name).toContain(`"${e.name}", "${e.group}", "${e.reason}"`);
      else for (const text of [`Name: "${e.name}", Group: "${e.group}"`, `"${e.meaning}"`, `"${e.notMeaning}"`]) expect(go, e.name).toContain(text);
    }
    const handler = read("internal/notify/http/handler.go");
    const goText = /const urlRefused = "([^"]*)" \+\s*"([^"]*)"/.exec(handler);
    expect(goText && goText[1]! + goText[2]!).toBe(URL_REFUSED);
  });

  it("answers every operation with a body the contract accepts", async () => {
    const t = makeTestApp();
    const agent = request.agent(t.app);
    await signIn(agent, "merchant.dev");
    await stepUp(agent, "merchant.dev");
    const m = `/api/v1/merchants/${FIXTURE_IDS.merchants.northwindUk}`;
    const seen = new Set<string>();
    const call = async (op: string, method: "get" | "post" | "patch" | "delete", path: string, body?: object, headers: Record<string, string> = {}) => {
      let r = agent[method](path).set("Origin", ORIGIN);
      if (method === "post") r = r.set("Idempotency-Key", `"${randomUUID()}"`);
      for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
      const res = await (body ? r.send(body) : r);
      expect(res.status, `${op}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
      expect(res.body.meta.source).toBe("fixture");
      check(op, res.status, res.body.data);
      seen.add(op);
      return res;
    };

    const types = await call("listWebhookEventTypes", "get", "/api/v1/event_types");
    expect(types.body.data.data.filter((x: { available: boolean }) => x.available)).toHaveLength(4);
    await call("validateWebhookEndpointUrl", "post", `${m}/webhook_endpoints/validate`, { url: "https://hooks.shop-three.com/in" });
    await call("validateWebhookEndpointUrl", "post", `${m}/webhook_endpoints/validate`, { url: "https://10.1.2.3/in" });
    const created = await call("createWebhookEndpoint", "post", `${m}/webhook_endpoints`,
      { url: "https://hooks.shop-three.com/in", description: "Contract", enabled_events: ["payment_intent.created", "payment_intent.outcome_unknown"] });
    const we = created.body.data.endpoint.id as string;
    await call("listWebhookEndpoints", "get", `${m}/webhook_endpoints`);
    await call("sendWebhookTestEvent", "post", `${m}/webhook_endpoints/${we}/test_events`);
    // Verification changed the endpoint: read it (and its ETag) after the test event.
    const got = await call("getWebhookEndpoint", "get", `${m}/webhook_endpoints/${we}`);
    expect(got.body.data.status).toBe("active");
    await call("updateWebhookEndpoint", "patch", `${m}/webhook_endpoints/${we}`, { description: "Contract check" }, { "If-Match": String(got.headers.etag) });
    await call("listWebhookSigningSecrets", "get", `${m}/webhook_endpoints/${we}/signing_secrets`);
    const next = (await call("rollWebhookSigningSecret", "post", `${m}/webhook_endpoints/${we}/signing_secrets`, { mode: "planned" })).body.data.id;
    await call("sendWebhookRollTestEvent", "post", `${m}/webhook_endpoints/${we}/signing_secrets/${next}/test_events`);
    await call("activateWebhookSigningSecret", "post", `${m}/webhook_endpoints/${we}/signing_secrets/${next}/activate`);
    const retired = (await agent.get(`${m}/webhook_endpoints/${we}/signing_secrets`)).body.data.data.find((k: { state: string }) => k.state === "retired").id;
    await call("revokeWebhookSigningSecret", "post", `${m}/webhook_endpoints/${we}/signing_secrets/${retired}/revoke`);
    await call("rollWebhookSigningSecret", "post", `${m}/webhook_endpoints/${we}/signing_secrets`, { mode: "emergency", reason: "Contract check" });

    const endpoints = (await agent.get(`${m}/webhook_endpoints`)).body.data.data;
    const orders = endpoints.find((e: { description?: string }) => e.description === "Order service").id;
    const deliveries = await call("listWebhookDeliveries", "get", `${m}/webhook_endpoints/${orders}/deliveries?limit=100`);
    for (const d of deliveries.body.data.data) await call("getWebhookDelivery", "get", `${m}/webhook_deliveries/${d.id}`);
    const done = deliveries.body.data.data.find((d: { status: string }) => d.status === "exhausted");
    await call("resendWebhookDelivery", "post", `${m}/webhook_deliveries/${done.id}/resend`);
    const now = Date.now();
    await call("resendWebhookDeliveries", "post", `${m}/webhook_deliveries/resend`,
      { endpoint_id: orders, from: new Date(now - 2 * 86_400_000).toISOString(), to: new Date(now).toISOString() });
    const events = await call("listWebhookEvents", "get", `${m}/events?limit=100`);
    for (const e of events.body.data.data) await call("getWebhookEvent", "get", `${m}/events/${e.id}`);
    await call("disableWebhookEndpoint", "post", `${m}/webhook_endpoints/${we}/disable`);
    await call("enableWebhookEndpoint", "post", `${m}/webhook_endpoints/${we}/enable`);
    await call("deleteWebhookEndpoint", "delete", `${m}/webhook_endpoints/${we}?confirm_host=hooks.shop-three.com`);

    expect([...seen].sort()).toEqual([...OPERATIONS].sort());
  });
});
