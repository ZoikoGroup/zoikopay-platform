import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withSession } from "../test/fixtures";
import { at, backend, context, iso, MER, TYPES, user, type Call } from "./testkit";
import type { WebhookEvent } from "./api";
import { WebhooksArea } from "./WebhooksArea";

/** Developers → Webhooks: the events log and the event catalogue (Q45 phase 3, commit 16). */
afterEach(() => { vi.unstubAllGlobals(); });

function event(n: number, over: Partial<WebhookEvent> = {}): WebhookEvent {
  const id = `evt_${String(n).repeat(32).slice(0, 32)}`;
  const type = over.type ?? "payment_intent.created";
  return {
    id, type, schema_version: "1.0", api_version: "2026-12-19", environment: "test", simulated: false, occurred_at: iso(n * 3_600_000),
    created_at: iso(n * 3_600_000), delivery_count: 2, ...over,
    body: { id, type, environment: "test", data: { object: "payment_intent", id: "pi_" + "a".repeat(32) } },
  };
}

describe("webhook events log", () => {
  it("lists every event with where it went, filters, pages, and opens the body", async () => {
    const first = [event(1), event(2, { type: "payment_intent.capture_confirmed", delivery_count: 0 }), event(3, { type: "webhook_endpoint.test", simulated: true, delivery_count: 1 })];
    const calls = backend([
      [/GET \/api\/v1\/webhooks\/context/, context(false)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/GET .*\/events\?limit=50&starting_after=/, { object: "list", data: [event(4, { type: "payment_intent.outcome_unknown" })], has_more: false }],
      [/GET .*\/events\?limit=50$/, { object: "list", data: first, has_more: true }],
      [/GET .*\/events\/evt_1+$/, event(1)],
    ]);
    render(withSession(<WebhooksArea />, user(["MFIN"]), at(`/developers?view=webhook-events&merchant=${MER}`)));
    const table = await screen.findByRole("table", { name: "Events" });
    expect(within(table).getByText("Sent to 2 endpoints")).toBeInTheDocument();
    expect(within(table).getByText("No endpoint listens").closest(".status")).toHaveAttribute("data-tone", "neutral");
    expect(within(table).getByText("Sent to 1 endpoint")).toBeInTheDocument();
    expect(within(table).getByText(/simulated/)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Events" })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await within(table).findByText("payment_intent.outcome_unknown")).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes(`starting_after=${first[2]?.id}`))).toBe(true);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Event type"), { target: { value: "payment_intent.capture_confirmed" } });
    expect(within(table).getAllByRole("row")).toHaveLength(2); // the header and one event
    fireEvent.change(screen.getByLabelText("Event type"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("Search by evt_ or event type"), { target: { value: "evt_1111" } });
    expect(within(table).getAllByRole("row")).toHaveLength(2);

    fireEvent.click(within(table).getByRole("button", { name: `Open event ${first[0]?.id}` }));
    const drawer = await screen.findByRole("dialog");
    await waitFor(() => expect(drawer).toHaveTextContent('"object": "payment_intent"'));
    expect(drawer).toHaveTextContent("The payment request was accepted.");
    expect(drawer).toHaveTextContent("Sent to 2 endpoints");
    expect(document.body.textContent).not.toMatch(/https?:\/\//);
    // Reading the log changes nothing.
    expect(calls.every((c: Call) => c.method === "GET")).toBe(true);
  });

  it("says so when there are no events yet", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/GET .*\/events\?limit=50$/, { object: "list", data: [], has_more: false }],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), at("/developers?view=webhook-events")));
    expect(await screen.findByText("No events yet")).toBeInTheDocument();
    expect(screen.getByText(/send a test event from an endpoint/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to endpoints" })).toHaveAttribute("href", `/developers?view=webhook-endpoints&merchant=${MER}`);
  });
});

describe("webhook event catalogue", () => {
  it("explains each event, greys out unavailable ones, and shows the receiver check", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(false)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOPS"]), at("/developers?view=webhook-catalog")));
    expect(await screen.findByText("3 of 4 available")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Provider result" })).toHaveTextContent("It does not mean: The money is not captured yet.");
    expect(screen.getByText("No internal event yet (OPEN_QUESTIONS Q30).")).toBeInTheDocument();
    expect(screen.getAllByText("Not available yet")).toHaveLength(1);
    expect(screen.getAllByText(/^Sample body/)).toHaveLength(3);
    expect(screen.queryByText(/View only/)).toBeNull();

    const code = screen.getByLabelText("Receiver check in Node.js");
    expect(code).toHaveTextContent("zoikopay.webhook.v1");
    expect(code).toHaveTextContent("timingSafeEqual");
    expect(screen.getByRole("table", { name: "Headers sent with every delivery" })).toHaveTextContent("ZoikoPay-Signature");
    expect(screen.getByText(/more than 5 minutes away/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search event types"), { target: { value: "unknown" } });
    expect(screen.queryByRole("region", { name: "Intent" })).toBeNull();
    expect(screen.getByText("payment_intent.outcome_unknown")).toBeInTheDocument();
  });

  it("scrolls to the signature check when the empty endpoints list links to it", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOWN"]), at(`/developers?view=webhook-catalog&merchant=${MER}#check-signature`)));
    const card = await screen.findByRole("region", { name: "Check the signature on your server" });
    expect(card).toHaveAttribute("id", "check-signature");
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.contexts[0]).toBe(card);
  });

  it("moves between the three views with the tabs", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
      [/GET .*\/events\?limit=50$/, { object: "list", data: [], has_more: false }],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), at()));
    expect(await screen.findByRole("tab", { name: "Endpoints" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Event catalogue" }));
    expect(await screen.findByText("Check the signature on your server")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Events" }));
    expect(await screen.findByText("No events yet")).toBeInTheDocument();
  });
});
