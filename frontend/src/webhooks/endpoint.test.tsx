import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withSession } from "../test/fixtures";
import type { Secret } from "./api";
import { at, backend, context, delivery, endpoint, iso, SECRET, TYPES, user, type Call } from "./testkit";
import { WebhooksArea } from "./WebhooksArea";

/** One endpoint's page (Q45 phase 3): the two-phase roll, deliveries with attempts, and delete by typing the host. */
const WE = "we_" + "1".repeat(32);
const KID_ACTIVE = "kid_" + "a".repeat(32);
const KID_NEXT = "kid_" + "b".repeat(32);
const page = (tab?: string) => at(`/developers?view=webhook-endpoints&endpoint=${WE}${tab ? `&tab=${tab}` : ""}`);
const key = (id: string, state: Secret["state"]): Secret => ({ id, state, created_at: iso(3_600_000), ...(state === "next" ? { expires_at: iso(-86_400_000) } : { activated_at: iso(3_600_000) }) });

afterEach(() => { vi.unstubAllGlobals(); });

describe("endpoint page: signing secret", () => {
  it("rolls in three steps: the next secret once, a test signed with it, then the switch", async () => {
    let keys: Secret[] = [key(KID_ACTIVE, "active")];
    const calls = backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
      [/GET .*\/signing_secrets$/, () => ({ object: "list", data: keys })],
      [/POST .*\/signing_secrets$/, () => { keys = [key(KID_NEXT, "next"), ...keys]; return [201, { object: "webhook_signing_secret", id: KID_NEXT, endpoint_id: WE, state: "next", secret: SECRET }]; }],
      [/POST .*\/signing_secrets\/kid_b+\/test_events$/, [202, { object: "webhook_test_event", event_id: "evt_" + "3".repeat(32), delivery_id: "dlv_" + "9".repeat(32) }]],
      [/GET .*\/webhook_deliveries\/dlv_9+$/, delivery({ id: "dlv_" + "9".repeat(32), kind: "test", attempts: [{ id: "dlat_" + "1".repeat(32), attempt_number: 1, signing_secret_id: KID_NEXT, started_at: iso(0), finished_at: iso(0), outcome: "acknowledged", http_status: 200 }] })],
      [/POST .*\/signing_secrets\/kid_b+\/activate$/, () => { keys = [key(KID_NEXT, "active"), { ...key(KID_ACTIVE, "retired"), retired_at: iso(0) }]; return { object: "webhook_signing_secret", ...keys[0] }; }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOWN"]), page("secret")));
    fireEvent.click(await screen.findByRole("button", { name: /Start a roll/ }));
    const once = await screen.findByRole("group", { name: "Next signing secret" });
    expect(within(once).getByDisplayValue(SECRET)).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST" && /signing_secrets$/.test(c.url))?.body).toEqual({ mode: "planned" });
    expect(await screen.findByRole("button", { name: "Switch to the next secret" })).toBeDisabled();
    fireEvent.click(within(once).getByRole("checkbox"));
    fireEvent.click(within(once).getByRole("button", { name: "Continue" }));
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);

    fireEvent.click(await screen.findByRole("button", { name: /Send test event with the next secret/ }));
    expect(await screen.findByText("Test event acknowledged.")).toBeInTheDocument();
    const switchButton = screen.getByRole("button", { name: "Switch to the next secret" });
    await waitFor(() => expect(switchButton).toBeEnabled());
    fireEvent.click(switchButton);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && /kid_b+\/activate$/.test(c.url))).toBe(true));
    expect(await screen.findByText("Retired")).toBeInTheDocument();
    // The details panel follows the switch: the new key's ID, never a secret.
    const details = screen.getByRole("complementary", { name: "Details" });
    await waitFor(() => expect(details).toHaveTextContent(KID_NEXT));
    expect(details).not.toHaveTextContent("A new key is waiting");
  });

  it("asks for a reason and the password again before an emergency roll", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
      [/GET .*\/signing_secrets$/, { object: "list", data: [key(KID_ACTIVE, "active")] }],
      [/POST .*\/signing_secrets$/, [401, { code: "STEP_UP_REQUIRED", title: "Confirm your password", detail: "This action needs your password again within the last 5 minutes." }]],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), page("secret")));
    const go = await screen.findByRole("button", { name: "Replace the secret now" });
    expect(go).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Why (required)"), { target: { value: "Secret pasted in a ticket" } });
    fireEvent.click(go);
    expect(await screen.findByRole("alertdialog", { name: "Confirm it's you" })).toBeInTheDocument();
  });
});

describe("endpoint page: deliveries", () => {
  it("shows statuses in words, opens every attempt, and offers a resend only for finished event deliveries", async () => {
    const noAnswer = delivery({ id: "dlv_" + "4".repeat(32), status: "retry_scheduled", last_outcome: "no_answer", attempt_count: 2, next_attempt_at: iso(-60_000) });
    const gaveUp = delivery({ id: "dlv_" + "5".repeat(32), status: "exhausted", last_outcome: "no_answer", attempt_count: 10, created_at: iso(7_200_000), completed_at: iso(3_600_000) });
    const calls = backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
      [/GET .*\/deliveries/, { object: "list", data: [noAnswer, gaveUp], has_more: false }],
      [/GET .*\/webhook_deliveries\/dlv_4+$/, { ...noAnswer, attempts: [1, 2].map((n) => ({ id: `dlat_${String(n).repeat(32)}`, attempt_number: n, signing_secret_id: KID_ACTIVE, signed_at: iso(0), started_at: iso(10_000), finished_at: iso(0), outcome: "no_answer", transport_error: "timeout" })) }],
      [/GET .*\/webhook_deliveries\/dlv_5+$/, { ...gaveUp, attempts: [] }],
      [/GET .*\/events\/evt_/, { id: "evt_" + "3".repeat(32), type: "payment_intent.created", schema_version: "1.0", api_version: "2026-12-19", environment: "test", simulated: false, occurred_at: iso(0), created_at: iso(0), delivery_count: 1, body: { id: "evt_" + "3".repeat(32), type: "payment_intent.created" } }],
      [/POST .*\/webhook_deliveries\/dlv_5+\/resend$/, [202, { object: "webhook_resend", delivery_id: "dlv_" + "6".repeat(32), resend_of: gaveUp.id }]],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), page("deliveries")));
    const table = await screen.findByRole("table", { name: "Deliveries" });
    expect(within(table).getByText("No answer yet")).toBeInTheDocument();
    expect(within(table).getByText("Gave up")).toBeInTheDocument();
    // Unknown is not failed: no answer yet is neutral, never the attention colour.
    expect(within(table).getByText("No answer yet").closest(".status")).toHaveAttribute("data-tone", "neutral");

    fireEvent.click(screen.getByRole("button", { name: `Open delivery ${noAnswer.id}` }));
    const drawer = await screen.findByRole("dialog");
    expect(await within(drawer).findAllByText("No answer (timed out): will retry")).toHaveLength(2);
    expect(within(drawer).getByText(/ZoikoPay-Signature: v1,t=\d+,kid=kid_a+,sig=…/)).toBeInTheDocument();
    expect(within(drawer).queryByRole("button", { name: /Resend/ })).toBeNull();
    // A delivery still retrying gives up later; it has not given up.
    expect(within(drawer).getByText("Gives up at")).toBeInTheDocument();
    expect(within(drawer).getByText("(24 hours after it was created)")).toBeInTheDocument();
    expect(within(drawer).queryByText(/Given up at|Gave up at/)).toBeNull();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close details" }));

    fireEvent.click(screen.getByRole("button", { name: `Open delivery ${gaveUp.id}` }));
    const gaveUpDrawer = await screen.findByRole("dialog");
    expect(await within(gaveUpDrawer).findByText("Gave up at")).toBeInTheDocument();
    expect(within(gaveUpDrawer).queryByText(/Gives up at|24 hours after/)).toBeNull();
    fireEvent.click(await within(gaveUpDrawer).findByRole("button", { name: /Resend this event/ }));
    expect(await screen.findByText(`Resent as dlv_${"6".repeat(32)}.`)).toBeInTheDocument();
    const resend = calls.find((c) => c.method === "POST" && /resend$/.test(c.url));
    expect(resend?.headers["Idempotency-Key"]).toMatch(/^"[0-9a-f-]{36}"$/);
  });

  it("filters by status and finds a delivery by its ID", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(false)],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
      [/GET .*\/deliveries/, { object: "list", data: [delivery(), delivery({ id: "dlv_" + "7".repeat(32), status: "quarantined", last_outcome: "rejected" })], has_more: false }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOPS"]), page("deliveries")));
    const rows = () => within(screen.getByRole("table", { name: "Deliveries" }));
    await screen.findByRole("table", { name: "Deliveries" });
    expect(rows().getByText("Rejected by endpoint")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "delivered" } });
    expect(rows().queryByText("Rejected by endpoint")).toBeNull();
    expect(rows().getByText("Delivered")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "all" } });
    fireEvent.change(screen.getByPlaceholderText("evt_… or dlv_…"), { target: { value: "dlv_777" } });
    expect(rows().getByText("Rejected by endpoint")).toBeInTheDocument();
    expect(rows().queryByText("Delivered")).toBeNull();
    // View only: no bulk resend, no header actions.
    expect(screen.queryByText("Resend a range")).toBeNull();
    expect(screen.queryByRole("button", { name: /Pause/ })).toBeNull();
  });
});

describe("endpoint page: settings", () => {
  it("edits with the endpoint's version and deletes only after the host is typed", async () => {
    const calls = backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/PATCH .*\/webhook_endpoints\/we_1+$/, (c: Call) => endpoint({ id: WE, description: (c.body as { description: string }).description, version: 4 })],
      [/DELETE .*\/webhook_endpoints\/we_1+\?confirm_host=orders\.shop-one\.com$/, endpoint({ id: WE, status: "revoked", deleted_at: iso(0) })],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), page("settings")));
    fireEvent.change(await screen.findByLabelText(/^Description/), { target: { value: "Orders v2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.headers["If-Match"]).toBe('"webhook-endpoint-v3"');
    expect(patch?.body).toEqual({ description: "Orders v2" });

    const del = await screen.findByRole("button", { name: "Delete endpoint" });
    expect(del).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Type the host/), { target: { value: "orders.shop-one" } });
    expect(del).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Type the host/), { target: { value: "orders.shop-one.com" } });
    fireEvent.click(del);
    expect(await screen.findByText("No endpoints yet")).toBeInTheDocument();
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("confirm_host=orders.shop-one.com"))).toBe(true);
  });

  it("shows a view-only role the settings without any change", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(false)],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE })],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
    ]);
    render(withSession(<WebhooksArea />, user(["MFIN"]), page("settings")));
    expect(await screen.findByText(/A developer or the account owner can change this endpoint/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete endpoint" })).toBeNull();
  });
});

describe("endpoint page: details", () => {
  it("shows the endpoint's details beside every tab, with the key ID and never a secret or URL", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(true)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/GET .*\/webhook_endpoints\/we_1+$/, endpoint({ id: WE, verified_at: iso(3_600_000), enabled_events: ["payment_intent.created", "payment_intent.outcome_unknown"] })],
      [/GET .*\/signing_secrets$/, { object: "list", data: [key(KID_NEXT, "next"), key(KID_ACTIVE, "active")] }],
      [/GET .*\/deliveries/, { object: "list", data: [delivery()], has_more: false }],
    ]);
    render(withSession(<WebhooksArea />, user(["MDEV"]), page()));
    const details = await screen.findByRole("complementary", { name: "Details" });
    expect(details).toHaveTextContent(WE);
    expect(details).toHaveTextContent("TEST");
    expect(details).toHaveTextContent("2 events");
    expect(details).toHaveTextContent("2026-12-19");
    await waitFor(() => expect(details).toHaveTextContent(KID_ACTIVE));
    expect(details).toHaveTextContent("A new key is waiting to be switched in.");
    expect(details).not.toHaveTextContent(KID_NEXT);
    expect(details.textContent).not.toMatch(/whsec_|https?:\/\//);

    fireEvent.click(within(details).getByRole("button", { name: "Copy endpoint ID" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(WE));
    expect(await within(details).findByRole("button", { name: "endpoint ID copied" })).toBeInTheDocument();

    // Still there on another tab.
    fireEvent.click(screen.getByRole("tab", { name: "Deliveries" }));
    expect(screen.getByRole("complementary", { name: "Details" })).toHaveTextContent(WE);
  });
});
