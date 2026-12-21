import { vi } from "vitest";
import { me } from "../test/fixtures";
import type { Delivery, Endpoint, EventType } from "./api";

/** Test kit for Developers → Webhooks: sample records and a fake console backend answering like the TEST fixtures. */
export const MER = "mer_019a0000010170008000000000000101";
export const SECRET = `whsec_${"A".repeat(43)}`;
export const now = Date.now();
export const iso = (ago: number) => new Date(now - ago).toISOString();

export const TYPES: EventType[] = [
  { name: "payment_intent.created", group: "Intent", object_type: "payment_intent", meaning: "The payment request was accepted.", not_meaning: "Nothing has reached a provider yet.", available: true, schema_version: "1.0" },
  { name: "payment_intent.authorization_confirmed", group: "Provider result", object_type: "payment_intent", meaning: "The provider confirmed the authorization.", not_meaning: "The money is not captured yet.", available: true, schema_version: "1.0" },
  { name: "payment_intent.outcome_unknown", group: "Provider result", object_type: "payment_intent", meaning: "The provider's answer is not known yet.", not_meaning: "Not a failure.", available: true, schema_version: "1.0" },
  { name: "payment_intent.failed", group: "Provider result", object_type: "", meaning: "", not_meaning: "", available: false, unavailable_reason: "No internal event yet (OPEN_QUESTIONS Q30).", schema_version: "1.0" },
];

export function endpoint(over: Partial<Endpoint> = {}): Endpoint {
  return { id: "we_" + "1".repeat(32), merchant_id: MER, environment: "test", status: "active", verified: true, url_host: "orders.shop-one.com",
    description: "Order service", enabled_events: ["payment_intent.created"], api_version: "2026-12-19", version: 3, created_at: iso(86_400_000), updated_at: iso(3_600_000), ...over };
}
export function delivery(over: Partial<Delivery> = {}): Delivery {
  return { id: "dlv_" + "2".repeat(32), endpoint_id: "we_" + "1".repeat(32), event_id: "evt_" + "3".repeat(32), event_type: "payment_intent.created", kind: "event",
    status: "acknowledged", attempt_count: 1, last_outcome: "acknowledged", expires_at: iso(-86_400_000), created_at: iso(60_000), ...over };
}

export type Call = { method: string; url: string; body?: unknown; headers: Record<string, string> };
/** A fake console backend. `routes` maps "METHOD /path-suffix" (regex) to a body or [status, body]. */
export function backend(routes: [RegExp, unknown | ((call: Call) => unknown)][]) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const call: Call = { method: init?.method ?? "GET", url, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: (init?.headers ?? {}) as Record<string, string> };
    calls.push(call);
    const hit = routes.find(([re]) => re.test(`${call.method} ${url}`));
    if (!hit) return new Response(JSON.stringify({ code: "NOT_FOUND", title: "Not found" }), { status: 404 });
    const out = typeof hit[1] === "function" ? (hit[1] as (c: Call) => unknown)(call) : hit[1];
    const [status, body] = Array.isArray(out) && typeof out[0] === "number" ? out as [number, unknown] : [200, out];
    if (status >= 400) return new Response(JSON.stringify(body), { status });
    return new Response(JSON.stringify({ data: body, meta: { source: "fixture", asOf: new Date().toISOString() } }), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

export const context = (canManage: boolean) => ({ mode: "fixture", simulated: true, environment: "TEST", can_manage: canManage, step_up_fresh: false, merchants: [{ id: MER, display_name: "Northwind UK" }] });
export const user = (personas: string[]) => me(["area.developers"], { personas });
export const at = (path = "/developers?view=webhook-endpoints") => path;

