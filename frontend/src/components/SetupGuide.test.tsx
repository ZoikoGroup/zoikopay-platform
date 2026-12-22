import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupProgressChanged } from "../hooks/useSetupGuide";
import { SetupGuide } from "../layouts/ShellExtras";
import { me, withSession } from "../test/fixtures";
import { Dialog, Drawer } from "./Overlay";
import { NextStepCard, SandboxToday } from "./SandboxHome";
import { SetupGuidePanel } from "./SetupGuidePanel";

/**
 * The Setup guide panel, the header's Setup guide button and the dashboard's
 * "Next step" card share one hook, so they always agree (Q42 42.17–42.21).
 * Today shows real TEST figures only (decisions E and F).
 */
const envelope = (data: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { data, meta: { source: "console", asOf: "2026-12-15T00:00:00Z" } } : { title: "Nope" }), { status });
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => localStorage.clear());

const SUBMITTED = { status: "SUBMITTED", submittedAt: "2026-12-10T00:00:00Z", legalName: "Dana's Bakery Ltd", payoutAccountLast4: "5555" };
const onboarding = (o: { emailVerified?: boolean; verification?: unknown; needs?: string[] } = {}) => ({
  hasAccess: true, canCreateSandbox: false, email: "dana@example.test", emailVerified: o.emailVerified ?? false,
  canVerifyBusiness: false, live: { available: false, reason: "LIVE stays locked." },
  sandbox: { tenantId: "ten_x", merchantId: "mer_x", businessName: "Dana's sandbox", environment: "TEST", products: [],
    createdAt: "2026-12-10T00:00:00Z", grantExpiresAt: "2027-03-10T00:00:00Z" },
  setup: { state: "done", needs: o.needs ?? [] }, verification: o.verification ?? null,
});
const NONE = { details: false, bank: false, apikey: false, webhook: false, product: false, payment: false };
type Answers = { onboarding?: unknown; progress?: unknown; options?: unknown; applications?: unknown; today?: unknown; todayStatus?: number };
function stub(a: Answers) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes("/setup-progress")) return envelope(typeof a.progress === "function" ? (a.progress as () => unknown)() : a.progress ?? NONE);
    if (url.includes("/onboarding/options")) return a.options ? envelope(a.options) : envelope(null, 503);
    if (url.includes("/onboarding/applications")) return envelope(a.applications ?? []);
    if (url.includes("/sandbox/today")) return envelope(a.today ?? null, a.todayStatus ?? 200);
    if (url.includes("/onboarding")) return envelope(a.onboarding ?? onboarding());
    return envelope([]);
  }));
  return calls;
}
/** The owner of a sandbox, with enough permissions to open every step (the role rules are unit-tested in useSetupGuide.test.ts). */
const owner = me(["overview.view", "area.developers", "area.payment_operations", "area.finance", "area.merchants"], { personas: ["MOWN"] });
const all = () => render(withSession(<><SetupGuide /><NextStepCard /><SetupGuidePanel /></>, owner));
const panel = () => screen.findByRole("complementary", { name: "Setup guide" });
const headerButton = () => screen.getAllByRole("button", { name: /Setup guide/ }).find((b) => b.classList.contains("setup-guide-btn"))!;

describe("Next step card", () => {
  it("shows the first unfinished step with the same action as the guide: verify your email", async () => {
    stub({});
    all();
    const card = (await screen.findByRole("heading", { name: "Next, verify your email" })).closest("section")!;
    const button = within(card).getByRole("button", { name: "Verify your email" });
    expect(button).toHaveClass("btn-primary");
    expect(button.closest("form")).toHaveAttribute("action", "/auth/verify-email");
    expect(card).toHaveTextContent("Setup guide · 0 of 9 done");
  });

  it("moves on when a step is ticked in the guide; the header button counts the same", async () => {
    stub({ onboarding: onboarding({ emailVerified: true, verification: SUBMITTED }) });
    all();
    expect(await screen.findByRole("heading", { name: "Next, add your contact details" })).toBeInTheDocument();
    await vi.waitFor(() => expect(headerButton()).toHaveAccessibleName("Setup guide, 2 of 9 done"));
    fireEvent.click(within(await panel()).getByRole("button", { name: "Mark “Add your contact details” as done" }));
    const card = (await screen.findByRole("heading", { name: "Next, create your first product" })).closest("section")!;
    expect(within(card).getByRole("link", { name: "Create your first product" })).toHaveAttribute("href", "/commerce?screen=ZP-COM-002&create=1");
    expect(headerButton()).toHaveAccessibleName("Setup guide, 3 of 9 done");
    expect(within(await panel()).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "3");
  });

  it("is hidden when every step that can be done is done (LIVE stays locked)", async () => {
    stub({ onboarding: onboarding({ emailVerified: true, verification: SUBMITTED }),
      progress: { details: true, bank: true, apikey: true, webhook: true, product: true, payment: true } });
    all();
    await vi.waitFor(() => expect(headerButton()).toHaveAccessibleName("Setup guide, 8 of 9 done"));
    expect(screen.queryByRole("heading", { name: /^Next,/ })).toBeNull();
  });

  it("follows the needs picked in the setup wizard", async () => {
    stub({ onboarding: onboarding({ emailVerified: true, verification: SUBMITTED, needs: ["invoicing"] }),
      progress: { details: true, bank: true, apikey: true, webhook: true, product: true, payment: true } });
    all();
    expect(await screen.findByRole("heading", { name: "Next, add a customer" })).toBeInTheDocument();
    const p = await panel();
    expect(within(p).getByRole("button", { name: /Invoicing/ })).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "Invoicing" })).getByRole("link", { name: "Create a test invoice" }))
      .toHaveAttribute("href", "/commerce?screen=ZP-COM-005&create=1");
  });
});

describe("a step done on the page you are on", () => {
  it("ticks \"Add a webhook endpoint\" as soon as Developers → Webhooks says so, without a page change", async () => {
    let added = false;
    stub({ onboarding: onboarding({ emailVerified: true }), progress: () => ({ ...NONE, webhook: added }) });
    all();
    await vi.waitFor(() => expect(headerButton()).toHaveAccessibleName("Setup guide, 1 of 9 done"));
    added = true; // the endpoint was just added on this page
    act(() => setupProgressChanged());
    await vi.waitFor(() => expect(headerButton()).toHaveAccessibleName("Setup guide, 2 of 9 done"));
  });
});

describe("Setup guide top bar: Edit, Expand, Close", () => {
  it("Edit hides steps; hidden steps aren't counted anywhere; Show all steps brings them back", async () => {
    stub({ onboarding: onboarding({ emailVerified: true }) });
    all();
    const p = await panel();
    await vi.waitFor(() => expect(within(p).getByRole("progressbar")).toHaveAttribute("aria-valuemax", "9"));
    fireEvent.click(within(p).getByRole("button", { name: "Edit" }));
    expect(within(p).getByRole("checkbox", { name: /Verify your email/ })).toBeDisabled();
    fireEvent.click(within(p).getByRole("checkbox", { name: "Verify your business" }));
    fireEvent.click(within(p).getByRole("checkbox", { name: "Add a webhook endpoint" }));
    fireEvent.click(within(p).getByRole("button", { name: "Done" }));

    expect(within(p).getByRole("progressbar")).toHaveAttribute("aria-valuemax", "7");
    expect(headerButton()).toHaveAccessibleName("Setup guide, 1 of 7 done");
    expect(within(p).queryByRole("link", { name: "Verify your business" })).toBeNull();
    // The card skips hidden steps too.
    expect(screen.getByRole("heading", { name: "Next, add your contact details" })).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("zp.console.setupGuideHidden") ?? "[]")).toEqual(["business", "webhook"]);

    fireEvent.click(within(p).getByRole("button", { name: "Show all steps (2 hidden)" }));
    expect(within(p).getByRole("progressbar")).toHaveAttribute("aria-valuemax", "9");
    expect(screen.getByRole("heading", { name: "Next, verify your business" })).toBeInTheDocument();
  });

  it("Expand makes the panel bigger, remembered in this browser", async () => {
    stub({});
    const view = all();
    fireEvent.click(within(await panel()).getByRole("button", { name: "Expand setup guide" }));
    expect(await panel()).toHaveClass("zp-guide-float--wide");
    expect(localStorage.getItem("zp.console.setupGuideExpanded")).toBe("1");
    view.unmount();
    all();
    expect(await panel()).toHaveClass("zp-guide-float--wide");
    fireEvent.click(within(await panel()).getByRole("button", { name: "Make setup guide smaller" }));
    expect(await panel()).not.toHaveClass("zp-guide-float--wide");
  });

  it("Close hides the panel and the pill; the header's Setup guide button opens it again", async () => {
    stub({});
    const view = all();
    fireEvent.click(within(await panel()).getByRole("button", { name: "Close setup guide" }));
    expect(screen.queryByRole("complementary", { name: "Setup guide" })).toBeNull();
    expect(document.querySelector(".zp-guide-pill")).toBeNull();
    expect(localStorage.getItem("zp.console.setupGuidePanel")).toBe("closed");
    view.unmount();
    all();
    expect(screen.queryByRole("complementary", { name: "Setup guide" })).toBeNull();
    fireEvent.click(headerButton());
    expect(await panel()).toBeInTheDocument();
  });
});

describe("the Setup guide never covers a side panel's or dialog's buttons", () => {
  /** A page with a side panel (like Add a webhook endpoint) and a confirmation dialog, beside the guide. */
  function Page() {
    const [open, setOpen] = useState<"panel" | "dialog" | null>(null);
    return (
      <>
        <button type="button" onClick={() => setOpen("panel")}>Open side panel</button>
        <button type="button" onClick={() => setOpen("dialog")}>Open dialog</button>
        {open === "panel" && (
          <Drawer title="Add a webhook endpoint" onClose={() => setOpen(null)} footer={<button type="button">Next</button>}>
            <p>Where</p>
          </Drawer>
        )}
        {open === "dialog" && <Dialog title="Delete this endpoint?" onClose={() => setOpen(null)} footer={<button type="button">Delete</button>} />}
        <SetupGuidePanel />
      </>
    );
  }
  const pill = () => document.querySelector(".zp-guide-pill");

  it("the pill steps aside while a side panel is open and comes back when it closes", async () => {
    stub({});
    localStorage.setItem("zp.console.setupGuidePanel", "min");
    render(withSession(<Page />, owner));
    await vi.waitFor(() => expect(pill()).toHaveTextContent(/^Setup guide \d+\/\d+$/));

    fireEvent.click(screen.getByRole("button", { name: "Open side panel" }));
    expect(screen.getByRole("button", { name: "Next" })).toBeInTheDocument();
    await vi.waitFor(() => expect(pill()).toBeNull());

    fireEvent.keyDown(document, { key: "Escape" });
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await vi.waitFor(() => expect(pill()).not.toBeNull());
    expect(localStorage.getItem("zp.console.setupGuidePanel")).toBe("min");
  });

  it("the open guide steps aside for a dialog and comes back open, with its groups as they were", async () => {
    stub({ onboarding: onboarding({ emailVerified: true }) });
    localStorage.setItem("zp.console.setupGuidePanel", "open");
    render(withSession(<Page />, owner));
    const p = await panel();
    const group = within(p).getByRole("button", { name: /Verify your account/ });
    fireEvent.click(group); // close the first group, so we can see it stays closed
    expect(group).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(screen.getByRole("button", { name: "Open dialog" }));
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.queryByRole("complementary", { name: "Setup guide" })).toBeNull());

    fireEvent.keyDown(document, { key: "Escape" });
    const back = await panel();
    expect(within(back).getByRole("button", { name: /Verify your account/ })).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem("zp.console.setupGuidePanel")).toBe("open");
  });

  it("sits below the dimmed background, side panels and dialogs, so a panel always covers it (CSS)", () => {
    const css = readFileSync(join(__dirname, "../styles/components.css"), "utf8");
    const z = (selector: string) => {
      const rule = new RegExp(`(?:^|\\n)${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
      const value = /z-index:\s*(\d+)/.exec(rule)?.[1];
      expect(value, `${selector} has a z-index`).toBeDefined();
      return Number(value);
    };
    const lowestModal = Math.min(z(".overlay"), z(".drawer"), z(".dialog"));
    expect(z(".zp-guide-float")).toBeLessThan(lowestModal);
    expect(z(".zp-guide-pill")).toBeLessThan(lowestModal);
  });
});

describe("Verify your business follows merchant onboarding when its database is configured", () => {
  it("configured: the guide and the card open merchant onboarding; a draft is continued", async () => {
    stub({ onboarding: onboarding({ emailVerified: true }), options: { databaseConfigured: true, tenantIds: ["ten_x"] },
      applications: [{ id: "app_1", state: "DRAFT", version: 2, updated: "2026-12-15T09:00:00Z" }] });
    all();
    const card = (await screen.findByRole("heading", { name: "Next, continue your application" })).closest("section")!;
    expect(within(card).getByRole("link", { name: "Continue your application" })).toHaveAttribute("href", "/merchants?screen=ZP-BRW-002&application=app_1");
    expect(within(await panel()).getByRole("link", { name: "Continue your application" })).toHaveAttribute("href", "/merchants?screen=ZP-BRW-002&application=app_1");
  });

  it("an application under review counts as done", async () => {
    stub({ onboarding: onboarding({ emailVerified: true }), options: { databaseConfigured: true, tenantIds: ["ten_x"] },
      applications: [{ id: "app_1", state: "UNDER_REVIEW", version: 3, updated: "2026-12-15T09:00:00Z" }] });
    all();
    expect(await screen.findByRole("heading", { name: "Next, add your contact details" })).toBeInTheDocument();
  });

  it("not configured (or merchant onboarding doesn't answer): /verify, as before; the email lock stays either way", async () => {
    const calls = stub({ onboarding: onboarding({ emailVerified: true }) });
    all();
    const card = (await screen.findByRole("heading", { name: "Next, verify your business" })).closest("section")!;
    expect(within(card).getByRole("link", { name: "Verify your business" })).toHaveAttribute("href", "/verify");
    expect(calls.some((u) => u.includes("/onboarding/applications"))).toBe(false);
  });
});

describe("Today on the sandbox dashboard", () => {
  const today = (o: Partial<{ grossMinor: string; yesterday: string; balance: string; hourly: string[] }> = {}) => ({
    currency: "GBP", timeZone: "Europe/London",
    today: { grossMinor: o.grossMinor ?? "0", payments: o.grossMinor && o.grossMinor !== "0" ? 2 : 0 },
    yesterday: { grossMinor: o.yesterday ?? "0", payments: 0 },
    hourly: o.hourly ?? new Array(24).fill("0"),
    balance: { availableMinor: o.balance ?? "0", note: "TEST balance worked out from this sandbox's records: payments minus fees, refunds, disputes and payouts. Not a ledger balance; no money moves." },
  });
  const figure = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling!;

  it("shows 0.00 when the sandbox has no TEST payments yet, and says where the figures come from", async () => {
    const calls = stub({ today: today() });
    render(withSession(<SandboxToday />, owner));
    await vi.waitFor(() => expect(figure("Gross volume")).toHaveTextContent("£0.00"));
    expect(figure("Yesterday")).toHaveTextContent("£0.00");
    expect(figure("GBP balance")).toHaveTextContent("£0.00");
    expect(screen.getByText(/Not a ledger balance/)).toBeInTheDocument();
    expect(screen.getByRole("img", { name: /Gross volume per hour today: £0.00 from 0 TEST payments/ })).toBeInTheDocument();
    expect(calls.find((u) => u.includes("/sandbox/today"))).toMatch(/\?tz=/);
  });

  it("fills in from the sandbox's TEST payments", async () => {
    const hourly = new Array(24).fill("0");
    hourly[9] = "2000";
    stub({ today: today({ grossMinor: "2000", yesterday: "1500", balance: "1910", hourly }) });
    render(withSession(<SandboxToday />, owner));
    await vi.waitFor(() => expect(figure("Gross volume")).toHaveTextContent("£20.00"));
    expect(figure("Yesterday")).toHaveTextContent("£15.00");
    expect(figure("GBP balance")).toHaveTextContent("£19.10");
    expect(document.querySelectorAll(".cc-today-bar:not([data-empty])")).toHaveLength(1);
  });

  it("never invents a number: if the figures can't be loaded they show — and say so", async () => {
    stub({ todayStatus: 500 });
    render(withSession(<SandboxToday />, owner));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load today's figures");
    expect(figure("Gross volume")).toHaveTextContent("—");
    expect(figure("Balance")).toHaveTextContent("—");
    expect(screen.queryByText(/0\.00/)).toBeNull();
  });
});
