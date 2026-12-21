import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { me, withSession } from "../test/fixtures";
import type { Delivery, Endpoint, EventType } from "./api";
import { successRate } from "./EndpointsList";
import { WebhooksArea } from "./WebhooksArea";

/**
 * Developers → Webhooks (Q45 phase 3) against a fake console backend that
 * answers like the TEST fixtures: the contract's bodies in the envelope.
 */
const MER = "mer_019a0000010170008000000000000101";
const SECRET = `whsec_${"A".repeat(43)}`;
const now = Date.now();
const iso = (ago: number) => new Date(now - ago).toISOString();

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

type Call = { method: string; url: string; body?: unknown; headers: Record<string, string> };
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

afterEach(() => { vi.unstubAllGlobals(); });

describe("webhook endpoints list", () => {
  it("shows hosts, never URLs, says when nothing is sent, and hides changes from a view-only role", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(false)],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [endpoint(), endpoint({ id: "we_" + "4".repeat(32), url_host: "ledger.shop-one.com", status: "suspended", description: undefined })] }],
      [/GET .*\/deliveries/, { object: "list", data: [delivery()], has_more: false }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOPS"]), at()));
    expect(await screen.findByText("orders.shop-one.com")).toBeInTheDocument();
    expect(screen.getByText(/Nothing is sent to your servers yet/)).toBeInTheDocument();
    expect(screen.getByText(/View only/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add endpoint/ })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("ledger.shop-one.com is suspended");
    await waitFor(() => expect(screen.getAllByText("Delivered").length).toBeGreaterThan(0));
    expect(document.body.textContent).not.toMatch(/https?:\/\//);
  });

  it("counts only finished deliveries of the last 24 hours, and never shows a rate without data", () => {
    expect(successRate([])).toBe("No data");
    expect(successRate([delivery({ status: "retry_scheduled", last_outcome: "no_answer" })])).toBe("No data");
    expect(successRate([delivery(), delivery({ status: "quarantined" }), delivery({ created_at: iso(2 * 86_400_000) })])).toBe("50% of 2");
  });
});

describe("add a webhook endpoint", () => {
  it("checks the URL in words, picks only available events, shows the secret once, then verifies with a test event", async () => {
    const created = endpoint({ status: "pending_verification", verified: false, url_host: "hooks.shop-one.com", version: 1, description: undefined });
    const calls = backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
      [/POST .*\/webhook_endpoints\/validate/, (c: Call) => (String((c.body as { url: string }).url).startsWith("https://hooks.")
        ? { object: "webhook_url_check", allowed: true, host: "hooks.shop-one.com" }
        : { object: "webhook_url_check", allowed: false, reason: "The URL is not allowed: use https on an allowed port." })],
      [/POST .*\/webhook_endpoints$/, [201, { object: "webhook_endpoint_created", endpoint: created,
        signing_secret: { id: "kid_" + "5".repeat(32), object: "webhook_signing_secret", endpoint_id: created.id, state: "active", secret: SECRET } }]],
      [/POST .*\/test_events$/, [202, { object: "webhook_test_event", event_id: "evt_" + "6".repeat(32), delivery_id: "dlv_" + "7".repeat(32) }]],
      [/GET .*\/webhook_deliveries\/dlv_7+$/, delivery({ id: "dlv_" + "7".repeat(32), kind: "test", attempts: [{ id: "dlat_" + "8".repeat(32), attempt_number: 1, started_at: iso(0), finished_at: iso(0), outcome: "acknowledged", http_status: 200 }] })],
      [/GET .*\/webhook_endpoints\/we_1+$/, { ...created, status: "active", verified: true, version: 2 }],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), at()));
    fireEvent.click(await screen.findByRole("button", { name: /Add your first endpoint/ }));
    const panel = await screen.findByRole("dialog");
    const next = within(panel).getByRole("button", { name: "Next" });

    fireEvent.change(within(panel).getByLabelText("Endpoint URL"), { target: { value: "https://10.0.0.1/in" } });
    expect(await within(panel).findByText(/The URL is not allowed/, undefined, { timeout: 2000 })).toBeInTheDocument();
    expect(next).toBeDisabled();
    fireEvent.change(within(panel).getByLabelText("Endpoint URL"), { target: { value: "https://hooks.shop-one.com/private/in" } });
    expect(await within(panel).findByText(/Events will go to/, undefined, { timeout: 2000 })).toBeInTheDocument();
    expect(next).toBeEnabled();
    fireEvent.click(next);

    // A group picks today's available events only; an unavailable one cannot be chosen and says why.
    fireEvent.click(await within(panel).findByRole("checkbox", { name: /Provider result/ }));
    expect(within(panel).getByRole("checkbox", { name: "payment_intent.authorization_confirmed" })).toBeChecked();
    expect(within(panel).getByRole("checkbox", { name: "payment_intent.outcome_unknown" })).toBeChecked();
    expect(within(panel).getByRole("checkbox", { name: "payment_intent.failed" })).toBeDisabled();
    expect(within(panel).getByText(/No internal event yet/)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Next" }));

    fireEvent.click(within(panel).getByRole("button", { name: "Add endpoint" }));
    const secretBox = await within(panel).findByRole("group", { name: "Signing secret" });
    expect(within(secretBox).getByDisplayValue(SECRET)).toBeInTheDocument();
    const create = calls.find((c) => c.method === "POST" && /webhook_endpoints$/.test(c.url))!;
    expect(create.headers["Idempotency-Key"]).toMatch(/^"[0-9a-f-]{36}"$/);
    expect(create.body).toEqual({ url: "https://hooks.shop-one.com/private/in", enabled_events: ["payment_intent.authorization_confirmed", "payment_intent.outcome_unknown"] });
    expect(within(panel).getByRole("button", { name: "Done" })).toBeDisabled();

    // Closing before storing the secret explains why it stays open.
    fireEvent.click(within(panel).getByRole("button", { name: "Close details" }));
    expect(within(panel).getByText(/Store the secret first/)).toBeInTheDocument();
    const cont = within(secretBox).getByRole("button", { name: "Continue" });
    expect(cont).toBeDisabled();
    fireEvent.click(within(secretBox).getByRole("checkbox", { name: /I have stored the secret/ }));
    fireEvent.click(cont);
    expect(document.body.textContent).not.toContain(SECRET);
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();

    expect(within(panel).getByText("Needs verification")).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: /Send test event/ }));
    expect(await within(panel).findByText("Test event acknowledged.")).toBeInTheDocument();
    expect(within(panel).getAllByText("Active").length).toBeGreaterThan(0);
    expect(within(panel).getByRole("button", { name: "Done" })).toBeEnabled();
  });
});
