import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withSession } from "../test/fixtures";
import { successRate } from "./EndpointsList";
import { at, backend, context, delivery, endpoint, iso, MER, SECRET, TYPES, user, type Call } from "./testkit";
import { WebhooksArea } from "./WebhooksArea";

/**
 * Developers → Webhooks (Q45 phase 3) against a fake console backend that
 * answers like the TEST fixtures: the contract's bodies in the envelope.
 */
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
    const ticked = vi.fn();
    window.addEventListener("zp:setup-progress", ticked);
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
    const steps = within(panel).getByRole("list", { name: "Steps" });
    expect(steps).toHaveTextContent("2. What · 2 events");
    expect(within(steps).getByText(/^4\. Store secret and test$/)).toBeInTheDocument();
    // A finished step opens again, with what was typed kept.
    fireEvent.click(within(steps).getByRole("button", { name: "1. Where" }));
    expect(within(panel).getByLabelText("Endpoint URL")).toHaveValue("https://hooks.shop-one.com/private/in");
    expect(within(panel).getByLabelText(/^Description/)).toBeInTheDocument();
    fireEvent.click(within(panel).getByRole("button", { name: "Next" }));
    expect(within(panel).getByRole("checkbox", { name: "payment_intent.outcome_unknown" })).toBeChecked();
    fireEvent.click(within(panel).getByRole("button", { name: "Next" }));

    fireEvent.click(within(panel).getByRole("button", { name: "Add endpoint" }));
    const secretBox = await within(panel).findByRole("group", { name: "Signing secret" });
    // After "Add endpoint" the last step is current and nothing goes back.
    expect(within(steps).queryAllByRole("button")).toHaveLength(0);
    expect(within(steps).getByText(/^4\. Store secret and test$/)).toHaveAttribute("aria-current", "step");
    expect(within(secretBox).getByDisplayValue(SECRET)).toBeInTheDocument();
    expect(ticked).toHaveBeenCalledTimes(1); // the Setup guide reloads its ticks now
    window.removeEventListener("zp:setup-progress", ticked);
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
    expect(within(steps).getByText(/^4\. Store secret and test$/)).toHaveAttribute("data-done", "true");
    expect(within(panel).getAllByText("Active").length).toBeGreaterThan(0);
    expect(within(panel).getByRole("button", { name: "Done" })).toBeEnabled();
  });
});

describe("a sandbox made at Register", () => {
  const own = (verified: boolean) => ({ ...context(true), email_verified: verified, merchants: [{ id: MER, display_name: "My shop's sandbox", own_sandbox: true }] });

  it("asks for a verified email before endpoints can be added, and still shows the screens", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, own(false)],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOWN"]), at()));
    const gate = (await screen.findByText("Verify your email to add webhook endpoints.")).closest("[role=status]")!;
    // Nothing has been sent yet at Register: the button sends the link (no "the email we sent you").
    expect(gate).toHaveTextContent("Select Verify email and we'll send you a link.");
    expect(gate).not.toHaveTextContent(/email we sent/i);
    const verify = screen.getByRole("button", { name: "Verify email" });
    expect(verify.closest("form")).toHaveAttribute("action", "/auth/verify-email");
    expect(verify.closest("form")).toHaveAttribute("method", "post");
    expect(await screen.findByText("No endpoints yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add (your first )?endpoint/ })).toBeNull();
    expect(screen.getByText(/Verify your email first/)).toBeInTheDocument();
  });

  it("starts an empty list with three steps, the first one the add button, and links to the signature check", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, own(true)],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOWN"]), at()));
    const start = await screen.findByRole("region", { name: "No endpoints yet" });
    const steps = within(start).getAllByRole("listitem");
    expect(steps.map((s) => s.querySelector("strong")?.textContent)).toEqual(["Add an endpoint", "Check the signature on your server", "Send a test event"]);
    const [add, check, test] = steps as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(add).getByRole("button", { name: /Add your first endpoint/ })).toBeInTheDocument();
    expect(within(add).getByText(/signing secret is shown once/)).toBeInTheDocument();
    expect(within(check).getByRole("link", { name: /See the signature check/ }))
      .toHaveAttribute("href", `/developers?view=webhook-catalog&merchant=${MER}#check-signature`);
    expect(test).toHaveTextContent("In TEST nothing is really sent");
  });

  it("tells a view-only role who can add the first endpoint", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, context(false)],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOPS"]), at()));
    expect(await screen.findByText("A developer or the account owner can add one.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add (your first )?endpoint/ })).toBeNull();
  });

  it("lets the owner add endpoints once the email is verified, with no business verification", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, own(true)],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOWN"]), at()));
    expect(await screen.findByRole("button", { name: "Add endpoint" })).toBeInTheDocument();
    expect(screen.queryByText(/Verify your email/)).toBeNull();
  });

  it("opens the add panel from the Setup guide's link (&add=1), only for someone who may add", async () => {
    backend([
      [/GET \/api\/v1\/webhooks\/context/, own(true)],
      [/GET \/api\/v1\/event_types/, { object: "list", data: TYPES }],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    const { unmount } = render(withSession(<WebhooksArea />, user(["MOWN"]), at("/developers?view=webhook-endpoints&add=1")));
    expect(await screen.findByRole("dialog", { name: /Add a webhook endpoint/ })).toBeInTheDocument();
    unmount();
    backend([
      [/GET \/api\/v1\/webhooks\/context/, own(false)],
      [/GET .*\/webhook_endpoints$/, { object: "list", data: [] }],
    ]);
    render(withSession(<WebhooksArea />, user(["MOWN"]), at("/developers?view=webhook-endpoints&add=1")));
    expect(await screen.findByText("No endpoints yet")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
