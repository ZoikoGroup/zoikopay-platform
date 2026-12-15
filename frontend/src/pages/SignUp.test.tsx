import { fireEvent, render, screen, within } from "@testing-library/react";
import { useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupGuidePanel } from "../components/SetupGuidePanel";
import { SetupPanel } from "../components/SetupPanel";
import { SetupWizard } from "../components/SetupWizard";
import { COUNTRIES } from "../data/countries";
import { SandboxBanner, SetupGuide } from "../layouts/ShellExtras";
import { me, withSession } from "../test/fixtures";
import { ChangeEmailPage, EmailVerifiedPage } from "./EmailPages";
import { SandboxGate } from "./SandboxGate";
import { VerifyBusinessPage } from "./VerifyBusinessPage";

/**
 * Register lands on a TEST sandbox; the email and the business are verified
 * from the dashboard (OPEN_QUESTIONS Q42, changed 2026-12-10). Zoiko Pay's own
 * words only.
 */
const envelope = (data: unknown, status = 200) =>
  new Response(JSON.stringify(status < 400 ? { data, meta: { source: "console", asOf: "2026-12-10T00:00:00Z" } } : data), { status });
afterEach(() => vi.unstubAllGlobals());

type Call = { url: string; method: string; body?: unknown };
function stubFetch(answer: (c: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return answer(c);
  }));
  return calls;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const SUBMITTED = { status: "SUBMITTED", submittedAt: "2026-12-10T00:00:00Z", legalName: "Dana's Bakery Ltd", payoutAccountLast4: "5555" };
const ONBOARDING = (o: { emailVerified?: boolean; verification?: unknown; sandbox?: boolean; setup?: unknown } = {}) => ({
  setup: o.setup === undefined ? (o.sandbox === false ? null : { state: "done", needs: [] }) : o.setup,
  hasAccess: true, canCreateSandbox: false, live: { available: false, reason: "Verify your business to go live." },
  email: "dana@gmail.com", emailVerified: o.emailVerified ?? false, canVerifyBusiness: (o.emailVerified ?? false) && !o.verification,
  sandbox: o.sandbox === false ? null : { tenantId: "ten_x", merchantId: "mer_x", businessName: "Dana Tester's sandbox", environment: "TEST",
    country: "GB", products: [], createdAt: "2026-12-10T00:00:00Z", grantExpiresAt: "2027-03-10T00:00:00Z" },
  verification: o.verification ?? null,
});
const owner = me(["overview.view", "area.developers", "area.payment_operations", "area.finance"], { personas: ["MOWN"] });

describe("countries", () => {
  it("lists every ISO 3166-1 country once, with English names", () => {
    expect(COUNTRIES).toHaveLength(249);
    expect(new Set(COUNTRIES.map((c) => c.code)).size).toBe(249);
    expect(COUNTRIES.find((c) => c.code === "GB")?.name).toBe("United Kingdom");
  });
});

describe("no access after sign-in", () => {
  it("someone who registered but has no sandbox yet can try again", async () => {
    const onCreated = vi.fn();
    const calls = stubFetch((c) => c.method === "POST" ? envelope({ sandbox: ONBOARDING().sandbox, next: "/" }, 201)
      : envelope({ ...ONBOARDING({ sandbox: false }), hasAccess: false, canCreateSandbox: true }));
    render(withSession(<SandboxGate onCreated={onCreated} />, me([], { hasAccess: false, personas: [] }), "/?sandbox_error=RATE_LIMITED"));
    expect(await screen.findByRole("heading", { name: "We couldn't create your sandbox yet" })).toBeInTheDocument();
    expect(screen.getByText(/Too many sandboxes were created today/)).toBeInTheDocument();
    click("Try again");
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/v1/onboarding/sandbox", body: {} });
  });

  it("someone who registered but has no sandbox (no error to show) gets Create my sandbox", async () => {
    const onCreated = vi.fn();
    const calls = stubFetch((c) => c.method === "POST" ? envelope({ sandbox: ONBOARDING().sandbox, next: "/" }, 201)
      : envelope({ ...ONBOARDING({ sandbox: false }), hasAccess: false, canCreateSandbox: true }));
    render(withSession(<SandboxGate onCreated={onCreated} />, me([], { hasAccess: false, personas: [] })));
    expect(await screen.findByRole("heading", { name: "Create your TEST sandbox" })).toBeInTheDocument();
    click("Create my sandbox");
    await vi.waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(calls.filter((c) => c.method === "POST")).toEqual([{ url: "/api/v1/onboarding/sandbox", method: "POST", body: {} }]);
  });

  it("staff and invited people who did not register see 'You don't have access yet'", async () => {
    stubFetch(() => envelope({ ...ONBOARDING({ sandbox: false }), hasAccess: false, canCreateSandbox: false }));
    render(withSession(<SandboxGate onCreated={vi.fn()} />, me([], { hasAccess: false, personas: [] })));
    expect(await screen.findByRole("heading", { name: "You don't have access yet" })).toBeInTheDocument();
  });
});

describe("sandbox bar: Verify your business at the top right", () => {
  it("is locked until the email is verified", async () => {
    stubFetch(() => envelope(ONBOARDING()));
    render(withSession(<SandboxBanner />, owner));
    const bar = screen.getByRole("note");
    const locked = await within(bar).findByRole("link", { name: /Verify your business/ });
    expect(locked).toHaveAttribute("aria-disabled", "true");
    expect(locked).not.toHaveAttribute("href");
    expect(bar).toHaveTextContent("Verify your email first");
  });

  it("opens Verify your business once the email is verified", async () => {
    stubFetch(() => envelope(ONBOARDING({ emailVerified: true })));
    render(withSession(<SandboxBanner />, owner));
    expect(await within(screen.getByRole("note")).findByRole("link", { name: /Verify your business/ })).toHaveAttribute("href", "/verify");
  });

  it("says the details were submitted afterwards", async () => {
    stubFetch(() => envelope(ONBOARDING({ emailVerified: true, verification: SUBMITTED })));
    render(withSession(<SandboxBanner />, owner));
    expect(await within(screen.getByRole("note")).findByText("Business details submitted (TEST)")).toBeInTheDocument();
    expect(within(screen.getByRole("note")).queryByRole("link")).toBeNull();
  });

  it("is not shown to people who are not owners", () => {
    const calls = stubFetch(() => envelope(ONBOARDING()));
    render(withSession(<SandboxBanner />, me(["overview.view"], { personas: ["MOPS"] })));
    expect(screen.getByRole("note")).not.toHaveTextContent("Verify your business");
    expect(calls).toHaveLength(0);
  });
});

/** Shows where the router is, so a test can see where a button went. */
function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search}</output>;
}
const where = () => screen.getByTestId("where").textContent;

describe("sandbox bar: the business name from the setup wizard (decision 1A)", () => {
  it("shows the business name typed in the wizard; the sandbox itself keeps its name", async () => {
    stubFetch(() => envelope(ONBOARDING({ setup: { state: "done", businessName: "Dana's Bakery", needs: [] } })));
    render(withSession(<SandboxBanner />, owner));
    expect(await within(screen.getByRole("note")).findByText("Dana's Bakery")).toBeInTheDocument();
  });
});

describe("setup panel: one look for every setup screen", () => {
  it("a large panel over the blurred dashboard: logo, thin progress bar, one column, bold first sentence, Back / Skip / Continue", () => {
    const onBack = vi.fn();
    const onSkip = vi.fn();
    const onContinue = vi.fn();
    render(
      <SetupPanel title="Welcome to Zoiko Pay." lead="Tell us a bit about your business." progress={0.2} progressLabel="Setup progress"
        onBack={onBack} onSkip={onSkip} onContinue={onContinue}>
        <label htmlFor="x">Business name</label><input id="x" />
      </SetupPanel>,
    );
    const dialog = screen.getByRole("dialog", { name: /Welcome to Zoiko Pay\./ });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.closest(".zp-setup-overlay")).not.toBeNull();
    expect(within(dialog).getByRole("img", { name: "Zoiko Pay" })).toBeInTheDocument();
    expect(within(dialog).getByRole("progressbar", { name: "Setup progress" })).toHaveAttribute("aria-valuenow", "20");
    const heading = within(dialog).getByRole("heading", { level: 1 });
    expect(heading.querySelector("strong")).toHaveTextContent("Welcome to Zoiko Pay.");
    expect(heading.querySelector(".zp-setup-lead")).toHaveTextContent("Tell us a bit about your business.");
    const foot = dialog.querySelector(".zp-setup-foot");
    expect(foot?.firstElementChild).toHaveTextContent("Back");
    expect(foot?.querySelector(".zp-setup-foot-right")?.textContent).toMatch(/Skip.*Continue/);
    click(/Back/);
    click("Skip");
    click("Continue");
    expect(onBack).toHaveBeenCalledOnce();
    expect(onSkip).toHaveBeenCalledOnce();
    expect(onContinue).toHaveBeenCalledOnce();
  });
});

describe("setup wizard after Register (Q42 42.16): before the dashboard, saves answers only", () => {
  const PENDING = ONBOARDING({ setup: { state: "pending", country: "IE", needs: [] } });
  const wizard = (answer?: (c: Call) => Response, who = owner) => {
    const calls = stubFetch(answer ?? ((c) => envelope(c.method === "PATCH" ? { setup: { state: "pending", needs: [] } } : PENDING)));
    render(withSession(<><SetupWizard /><Where /></>, who));
    return calls;
  };
  const patches = (calls: Call[]) => calls.filter((c) => c.method === "PATCH").map((c) => { expect(c.url).toBe("/api/v1/onboarding/setup"); return c.body; });
  const fill = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const heading = (name: RegExp) => screen.findByRole("heading", { level: 1, name });

  it("Continue saves each screen; Go to sandbox finishes and lands on the dashboard", async () => {
    const calls = wizard();
    expect(await heading(/^Welcome to Zoiko Pay\./)).toBeInTheDocument();
    expect(screen.getByLabelText("Business location")).toHaveValue("IE");
    click("Continue");
    expect(screen.getByRole("alert")).toHaveTextContent(/business name/i);
    fill("Business name", "Dana's Bakery");
    fireEvent.change(screen.getByLabelText("Business location"), { target: { value: "GB" } });
    click("Continue");

    expect(await heading(/^Describe your business in a few words\./)).toBeInTheDocument();
    fill("Website", "danasbakery.example");
    fill("What does your business do?", "Bread and cakes");
    click("Continue");

    expect(await heading(/^What do you need to get started\?/)).toBeInTheDocument();
    const cards = screen.getAllByRole("checkbox");
    expect(cards.map((c) => c.closest("label")?.querySelector("strong")?.textContent)).toEqual(
      ["Online payments", "Payment links", "Invoicing", "Recurring billing", "I need something else"]);
    fireEvent.click(screen.getByRole("checkbox", { name: /Online payments/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Invoicing/ }));
    expect(screen.queryByLabelText("What else do you need?")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /I need something else/ }));
    fill("What else do you need?", "Gift cards");
    click("Continue");

    expect(await heading(/^Choose how to set up\./)).toBeInTheDocument();
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")?.querySelector("strong")?.textContent)).toEqual(
      ["Guided dashboard setup", "Developer / API setup"]);
    fireEvent.click(screen.getByRole("radio", { name: /Guided dashboard setup/ }));
    click("Continue");

    expect(await heading(/^Get started in your sandbox\./)).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "First steps" })).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("img", { name: "Preview of your TEST dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Get your live account now" })).toBeInTheDocument();
    click("Go to sandbox");

    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patches(calls)).toEqual([
      { businessName: "Dana's Bakery", country: "GB" },
      { website: "danasbakery.example", description: "Bread and cakes" },
      { needs: ["online_payments", "invoicing"], otherNeed: "Gift cards" },
      { setupPath: "guided" },
      { complete: true },
    ]);
    expect(where()).toBe("/");
  });

  it("Skip always works: skipping every screen only closes the wizard; Back goes back", async () => {
    const calls = wizard();
    await heading(/^Welcome to Zoiko Pay\./);
    click("Skip");
    await heading(/^Describe your business/);
    click(/Back/);
    await heading(/^Welcome to Zoiko Pay\./);
    for (const next of [/^Describe your business/, /^What do you need/, /^Choose how to set up/, /^Get started in your sandbox/]) {
      click("Skip");
      await heading(next);
    }
    click("Go to sandbox");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(patches(calls)).toEqual([{ complete: true }]);
  });

  it("a failed save says so, and Skip still moves on; a failed finish still lets the person in", async () => {
    wizard((c) => c.method === "PATCH" ? envelope({ title: "Service unavailable", status: 503, code: "UNAVAILABLE" }, 503) : envelope(PENDING));
    await heading(/^Welcome to Zoiko Pay\./);
    fill("Business name", "Dana's Bakery");
    click("Continue");
    expect(await screen.findByRole("alert")).toHaveTextContent(/couldn't save/i);
    click("Skip");
    await heading(/^Describe your business/);
    for (let i = 0; i < 3; i += 1) click("Skip");
    await heading(/^Get started in your sandbox/);
    click("Go to sandbox");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("developer / API setup: Go to sandbox opens Developers", async () => {
    wizard();
    await heading(/^Welcome to Zoiko Pay\./);
    for (let i = 0; i < 3; i += 1) click("Skip");
    await heading(/^Choose how to set up/);
    fireEvent.click(screen.getByRole("radio", { name: /Developer \/ API setup/ }));
    click("Continue");
    await heading(/^Get started in your sandbox/);
    click("Go to sandbox");
    await vi.waitFor(() => expect(where()).toBe("/developers"));
  });

  it("Get your live account now finishes the wizard and opens Verify your business (LIVE stays refused)", async () => {
    const calls = wizard();
    await heading(/^Welcome to Zoiko Pay\./);
    for (let i = 0; i < 4; i += 1) click("Skip");
    await heading(/^Get started in your sandbox/);
    click("Get your live account now");
    await vi.waitFor(() => expect(where()).toBe("/verify"));
    expect(patches(calls)).toEqual([{ complete: true }]);
  });

  it("Get your live account now opens merchant onboarding when its database is configured (Q42 42.21)", async () => {
    wizard((c) => envelope(c.method === "PATCH" ? { setup: { state: "pending", needs: [] } }
      : c.url.includes("/onboarding/options") ? { databaseConfigured: true, tenantIds: ["ten_x"] }
        : c.url.includes("/onboarding/applications") ? [] : PENDING));
    await heading(/^Welcome to Zoiko Pay\./);
    for (let i = 0; i < 4; i += 1) click("Skip");
    await heading(/^Get started in your sandbox/);
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes("/onboarding/applications"))).toBe(true));
    click("Get your live account now");
    await vi.waitFor(() => expect(where()).toBe("/merchants?screen=ZP-BRW-002"));
  });

  it("is not shown once finished, or to anyone who is not the owner of a sandbox made here", async () => {
    stubFetch(() => envelope(ONBOARDING()));
    const { unmount } = render(withSession(<SetupWizard />, owner));
    await vi.waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();
    const calls = stubFetch(() => envelope(PENDING));
    render(withSession(<SetupWizard />, me(["overview.view"], { personas: ["MOPS"] })));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("Setup guide: a floating panel at the bottom right", () => {
  const PROGRESS = { details: false, bank: false, apikey: true, webhook: false, product: false, payment: false };
  const guide = (o: ReturnType<typeof ONBOARDING>, who = owner) => {
    const calls = stubFetch((c) => envelope(c.url.includes("/setup-progress") ? PROGRESS : o));
    render(withSession(<SetupGuidePanel />, who));
    return calls;
  };
  const group = (name: RegExp) => screen.getByRole("button", { name });
  beforeEach(() => localStorage.clear());

  it("groups the steps under a progress bar; Verify your business is locked, with a tooltip saying why", async () => {
    guide(ONBOARDING());
    const panel = await screen.findByRole("complementary", { name: "Setup guide" });
    expect(panel).toHaveClass("zp-guide-float");
    await within(panel).findByRole("button", { name: /Verify your account/ });
    expect(within(panel).getAllByRole("button", { expanded: true }).concat(within(panel).getAllByRole("button", { expanded: false }))
      .map((b) => b.querySelector(".zp-group-title")?.textContent).sort()).toEqual(["Set up payments", "Set up your live account", "Verify your account"]);
    expect(group(/Verify your account/)).toHaveAttribute("aria-expanded", "true");

    const items = within(screen.getByRole("list", { name: "Verify your account" })).getAllByRole("listitem");
    expect(within(items[0]!).getByRole("button", { name: "Verify your email" }).closest("form")).toHaveAttribute("action", "/auth/verify-email");
    const locked = within(items[1]!).getByRole("button", { name: /Verify your business/ });
    expect(locked).toHaveAttribute("aria-disabled", "true");
    expect(items[1]!.querySelector("svg.lucide-lock")).not.toBeNull();
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(locked).toHaveAttribute("aria-describedby", tip.id);
    expect(tip).toHaveTextContent("Verify your email first");
    await vi.waitFor(() => expect(within(panel).getByRole("progressbar", { name: "Setup guide progress" })).toHaveAttribute("aria-valuenow", "1"));
    expect(within(panel).getByRole("progressbar")).toHaveAttribute("aria-valuemax", "9");
  });

  it("opens Verify your business once the email is verified; Go live stays locked and says why", async () => {
    guide(ONBOARDING({ emailVerified: true }));
    await screen.findByRole("button", { name: /Verify your account/ });
    expect(within(screen.getByRole("list", { name: "Verify your account" })).getByRole("link", { name: "Verify your business" })).toHaveAttribute("href", "/verify");
    fireEvent.click(group(/Set up your live account/));
    const live = within(screen.getByRole("list", { name: "Set up your live account" })).getByRole("button", { name: /Activate live payments/ });
    expect(live).toHaveAttribute("aria-disabled", "true");
    expect(document.getElementById(live.getAttribute("aria-describedby") ?? "")).toHaveTextContent("Verify your business first");
  });

  it("after the business is submitted: LIVE still locked because review is not available", async () => {
    guide(ONBOARDING({ emailVerified: true, verification: SUBMITTED }));
    await screen.findByRole("button", { name: /Verify your account/ });
    fireEvent.click(group(/Set up your live account/));
    const live = within(screen.getByRole("list", { name: "Set up your live account" })).getByRole("button", { name: /Activate live payments/ });
    expect(document.getElementById(live.getAttribute("aria-describedby") ?? "")).toHaveTextContent(/Business review isn't available yet/);
  });

  it("groups open and close; the panel minimises to a pill, remembered in this browser", async () => {
    guide(ONBOARDING());
    await screen.findByRole("button", { name: /Verify your account/ });
    fireEvent.click(group(/Verify your account/));
    expect(group(/Verify your account/)).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Verify your account" })).toBeNull();
    click("Minimise setup guide");
    expect(screen.queryByRole("complementary", { name: "Setup guide" })).toBeNull();
    const pill = screen.getByRole("button", { name: /Setup guide/ });
    expect(pill).toHaveClass("zp-guide-pill");
    expect(localStorage.getItem("zp.console.setupGuidePanel")).toBe("min");
    fireEvent.click(pill);
    expect(screen.getByRole("complementary", { name: "Setup guide" })).toBeInTheDocument();
  });

  it("developer / API setup puts the API key and the webhook first", async () => {
    guide(ONBOARDING({ setup: { state: "done", setupPath: "developer", needs: [] } }));
    await screen.findByRole("button", { name: /Set up payments/ });
    fireEvent.click(group(/Set up payments/));
    const items = within(screen.getByRole("list", { name: "Set up payments" })).getAllByRole("listitem");
    expect(items.slice(0, 2).map((i) => i.textContent)).toEqual(["Create an API key", "Add a webhook endpoint"]);
  });

  it("someone without a sandbox of their own sees only Set up payments", async () => {
    const calls = guide(ONBOARDING(), me(["overview.view", "area.developers"], { personas: ["MOPS"] }));
    const panel = await screen.findByRole("complementary", { name: "Setup guide" });
    await vi.waitFor(() => expect(within(panel).getByRole("progressbar")).toHaveAttribute("aria-valuemax", "3"));
    expect(within(panel).queryByRole("button", { name: /Verify your account/ })).toBeNull();
    expect(calls.some((c) => c.url.includes("/onboarding"))).toBe(false);
  });

  it("the header's Setup guide button opens the same panel", async () => {
    localStorage.setItem("zp.console.setupGuidePanel", "min");
    stubFetch((c) => envelope(c.url.includes("/setup-progress") ? PROGRESS : ONBOARDING()));
    render(withSession(<><SetupGuide /><SetupGuidePanel /></>, owner));
    expect(screen.queryByRole("complementary", { name: "Setup guide" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: /Setup guide/ }).find((b) => b.classList.contains("setup-guide-btn"))!);
    expect(await screen.findByRole("complementary", { name: "Setup guide" })).toBeInTheDocument();
  });
});

describe("email pages", () => {
  it("Email verified: a small top bar with ✕, the address and a Done button back to the dashboard", async () => {
    stubFetch(() => envelope(ONBOARDING({ emailVerified: true })));
    render(withSession(<EmailVerifiedPage />, owner, "/email-verified"));
    expect(await screen.findByRole("heading", { level: 1, name: "Email verified" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Close" })).toHaveAttribute("href", "/");
    expect(document.querySelector(".zp-email-top")).toHaveTextContent("Email verified");
    expect(screen.getByText("dana@gmail.com")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Done" })).toHaveAttribute("href", "/");
  });

  it("Change your email: the same top bar; continues on Zoiko iD's page with the console's own form", () => {
    render(withSession(<ChangeEmailPage />, owner, "/change-email"));
    expect(screen.getByRole("heading", { level: 1, name: "Change your email" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Close" })).toHaveAttribute("href", "/");
    const form = screen.getByRole("button", { name: "Continue" }).closest("form");
    expect(form).toHaveAttribute("action", "/auth/change-email");
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", "/");
  });
});

describe("Verify your business: cards; each opens its questions in the setup panel", () => {
  const fill = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const pick = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const card = (name: RegExp) => screen.getByRole("button", { name });
  /** One or two fields per screen (check boxes aside). */
  const fewFields = () => {
    const d = screen.getByRole("dialog");
    expect(d.querySelectorAll("input:not([type=checkbox]), select, textarea").length).toBeLessThanOrEqual(2);
  };
  const next = () => { fewFields(); click("Continue"); };
  const page = (o = ONBOARDING({ emailVerified: true })) => {
    const calls = stubFetch((c) => c.method === "POST" ? envelope({ verification: SUBMITTED }, 201) : envelope(o));
    const view = render(withSession(<VerifyBusinessPage />, owner, "/verify"));
    return { calls, view };
  };

  it("stays locked until the email is verified", async () => {
    page(ONBOARDING());
    expect(await screen.findByRole("heading", { level: 1, name: "Verify your business" })).toBeInTheDocument();
    expect(screen.getByText(/Verify your email first/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verify your email" }).closest("form")).toHaveAttribute("action", "/auth/verify-email");
    expect(screen.queryByRole("button", { name: /Business details/ })).toBeNull();
  });

  it("shows the five steps as cards with their status; Review waits for the other four", async () => {
    page();
    await screen.findByRole("heading", { level: 1, name: "Verify your business" });
    const list = screen.getByRole("list", { name: "Verification steps" });
    const cards = within(list).getAllByRole("listitem");
    expect(cards.map((c) => c.querySelector("h2")?.textContent)).toEqual(["Business details", "Representative", "Public details", "Payout account", "Review and submit"]);
    for (const c of cards.slice(0, 4)) expect(c).toHaveTextContent("Not started");
    expect(card(/Review and submit/)).toBeDisabled();
  });

  it("a card opens its questions in the panel, a few fields per screen; Skip goes back to the cards and keeps what was typed", async () => {
    page();
    await screen.findByRole("heading", { level: 1, name: "Verify your business" });
    fireEvent.click(card(/Business details/));
    const dialog = screen.getByRole("dialog", { name: /Business details/ });
    expect(dialog.closest(".zp-setup-overlay")).not.toBeNull();
    expect(within(dialog).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
    fewFields();
    click("Continue");
    expect(screen.getByRole("alert")).toHaveTextContent(/Business type is required/);
    pick("Business type", "company");
    fill("Legal business name", "Dana's Bakery Ltd");
    next();
    expect(screen.getByLabelText("Registration number")).toBeInTheDocument();
    click(/Back/);
    expect(screen.getByLabelText("Legal business name")).toHaveValue("Dana's Bakery Ltd");
    click("Skip");
    expect(screen.queryByRole("dialog")).toBeNull();
    const cards = within(screen.getByRole("list", { name: "Verification steps" })).getAllByRole("listitem");
    expect(cards[0]).toHaveTextContent("Not started");
    fireEvent.click(card(/Business details/));
    expect(screen.getByLabelText("Legal business name")).toHaveValue("Dana's Bakery Ltd");
    click(/Back/);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("completes every card, reviews and submits once", async () => {
    const { calls, view } = page();
    await screen.findByRole("heading", { level: 1, name: "Verify your business" });
    fireEvent.click(card(/Business details/));
    pick("Business type", "company");
    fill("Legal business name", "Dana's Bakery Ltd");
    next();
    fill("Registration number", "TEST-12345678");
    pick("Industry", "Food and drink");
    next();
    fill("Address", "1 Test Street");
    fill("Town or city", "London");
    next();
    fill("Postcode", "SW1A 1AA");
    pick("Country", "GB");
    next();
    fill("What you sell", "Bread and cakes sold in shop and online");
    next();

    fireEvent.click(card(/Representative/));
    fill("First name", "Dana");
    fill("Last name", "Tester");
    next();
    fill("Email", "dana@example.test");
    fill("Phone", "+44 20 7946 0000");
    next();
    fill("Date of birth", "1990-04-01");
    fill("Job title", "Director");
    next();
    fireEvent.click(screen.getByLabelText(/owns 25% or more/));
    next();

    fireEvent.click(card(/Public details/));
    fill("Statement descriptor", "DANAS BAKERY");
    next();
    fill("Support email", "help@example.test");
    next();

    fireEvent.click(card(/Payout account/));
    fill("Account holder name", "Dana's Bakery Ltd");
    next();
    fill("Account number or IBAN", "GB33BUKB20201555555555");
    next();

    // Back on the cards: four done, Review now open.
    const cards = within(screen.getByRole("list", { name: "Verification steps" })).getAllByRole("listitem");
    for (const c of cards.slice(0, 4)) expect(c).toHaveTextContent("Done");
    fireEvent.click(card(/Review and submit/));
    expect(screen.getByRole("dialog", { name: /Review and submit/ })).toBeInTheDocument();
    expect(screen.getByText(/•••• 5555/)).toBeInTheDocument();
    expect(screen.queryByText("GB33BUKB20201555555555")).toBeNull();
    const submit = screen.getByRole("button", { name: "Submit for review" });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/every value I entered is TEST data/));
    fireEvent.click(screen.getByLabelText(/details are correct/));
    fireEvent.click(submit);

    expect(await screen.findByRole("heading", { name: /submitted/i })).toBeInTheDocument();
    expect(screen.getByText(/LIVE stays locked/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === "POST");
    expect(post?.url).toBe("/api/v1/onboarding/verification");
    expect(post?.body).toMatchObject({ confirmTestData: true, confirmAccurate: true, business: { legalName: "Dana's Bakery Ltd", country: "GB" },
      representative: { isOwner: true, dateOfBirth: "1990-04-01" }, payout: { accountNumber: "GB33BUKB20201555555555" } });
    expect(view.container.querySelector('input[type="file"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/stripe/i);
  });

  it("an already submitted business shows its status instead of the cards", async () => {
    page(ONBOARDING({ emailVerified: true, verification: SUBMITTED }));
    expect(await screen.findByRole("heading", { name: /submitted/i })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Verification steps" })).toBeNull();
  });
});
