import { describe, expect, it } from "vitest";
import type { Permission, SetupNeed } from "../types/api";
import { buildSetupGuide, businessFlow, screenExists, type GuideInput } from "./useSetupGuide";

/** The Setup guide's rules (OPEN_QUESTIONS Q42 42.17–42.21): one place, shared by the panel, the header button and the Next step card. */
const every = () => true;
/** What a sandbox made at Register really gets: the merchant owner role only. */
const sandboxOwnerRole = (p: Permission) => p === "overview.view" || p === "area.developers" || p === "area.merchants";

function guide(o: Partial<GuideInput> & { needs?: SetupNeed[]; emailVerified?: boolean; submitted?: boolean; developer?: boolean; staff?: boolean } = {}) {
  return buildSetupGuide({
    can: o.can ?? every,
    ...(o.staff ? {} : { sandbox: { emailVerified: o.emailVerified ?? true, setup: { state: "done", needs: o.needs ?? [], ...(o.developer ? { setupPath: "developer" as const } : {}) } } }),
    business: o.business ?? businessFlow({ submitted: o.submitted ?? false }),
    serverDone: o.serverDone ?? new Set(),
    manual: o.manual ?? [],
    hidden: o.hidden ?? [],
    ...(o.exists ? { exists: o.exists } : {}),
  });
}
const titles = (g: ReturnType<typeof guide>) => g.groups.map((x) => x.title);
const stepIn = (g: ReturnType<typeof guide>, group: string, key: string) => g.groups.find((x) => x.key === group)?.steps.find((s) => s.key === key);

describe("Setup guide groups", () => {
  it("nothing picked: Verify your account, Set up payments, Set up your live account, as before", () => {
    const g = guide();
    expect(titles(g)).toEqual(["Verify your account", "Set up payments", "Set up your live account"]);
    expect(g.total).toBe(9);
    expect(g.done).toBe(1); // email verified
    expect(g.next).toMatchObject({ key: "business", action: { kind: "link", to: "/verify" } });
  });

  it("adds a group per need between Verify your account and Set up your live account, in the wizard's order", () => {
    const g = guide({ needs: ["recurring_billing", "online_payments", "invoicing", "payment_links"] });
    expect(titles(g)).toEqual(["Verify your account", "Set up payments", "Payment links", "Invoicing", "Recurring billing", "Set up your live account"]);
    expect(g.groups.find((x) => x.key === "payment_links")!.steps.map((s) => s.label)).toEqual(["Create your first product", "Create a payment link", "Pay a link with a test card"]);
    expect(g.groups.find((x) => x.key === "invoicing")!.steps.map((s) => s.key)).toEqual(["customer", "invoice", "invoice_sent"]);
    expect(g.groups.find((x) => x.key === "recurring_billing")!.steps.map((s) => s.key)).toEqual(["recurring_product", "subscription"]);
    // "Create your first product" is in two groups but counted once: 2 + 6 + 2 + 3 + 2 + 1.
    expect(g.total).toBe(16);
  });

  it("a step in two groups is done in both and counted once", () => {
    const g = guide({ needs: ["payment_links"], serverDone: new Set(["product"]) });
    expect(stepIn(g, "payments", "product")?.state).toBe("done");
    expect(stepIn(g, "payment_links", "product")?.state).toBe("done");
    expect(g.done).toBe(2); // email + product
  });

  it("only links to screens the console has; one that doesn't exist is locked, 'Not available yet', and not counted", () => {
    const g = guide({ needs: ["payment_links"], exists: (to) => !to.includes("ZP-COM-003") });
    expect(stepIn(g, "payment_links", "link")).toMatchObject({ state: "locked", reason: "Not available yet", unavailable: true });
    expect(g.total).toBe(9 + 0); // product is already counted; link and link_paid are not counted
  });

  it("every step links to a screen that exists today", () => {
    const g = guide({ needs: ["online_payments", "payment_links", "invoicing", "recurring_billing"] });
    for (const s of g.groups.flatMap((x) => x.steps)) {
      if (s.action?.kind === "link") expect(screenExists(s.action.to), s.action.to).toBe(true);
      expect(s.reason).not.toBe("Not available yet");
    }
  });

  it("developer / API setup keeps the API key and the webhook first", () => {
    expect(guide({ developer: true }).groups[1]!.steps.slice(0, 2).map((s) => s.key)).toEqual(["apikey", "webhook"]);
  });
});

describe("role: a sandbox owner's role can't open Customers & Billing (decision 1b)", () => {
  it("steps in a group they picked are shown locked, with the reason, and left out of the count", () => {
    const g = guide({ can: sandboxOwnerRole, needs: ["payment_links"] });
    expect(stepIn(g, "payment_links", "link")).toMatchObject({ state: "locked", unavailable: true, reason: "Your sandbox role can't open this area yet" });
    // Set up payments was not picked: steps the role can't open stay hidden there, as before.
    expect(g.groups.find((x) => x.key === "payments")!.steps.map((s) => s.key)).toEqual(["details", "apikey", "webhook"]);
    expect(g.total).toBe(2 + 3 + 1);
  });

  it("with Online payments picked, Set up payments shows them locked too", () => {
    const g = guide({ can: sandboxOwnerRole, needs: ["online_payments"] });
    expect(stepIn(g, "payments", "product")).toMatchObject({ state: "locked", unavailable: true });
    expect(stepIn(g, "payments", "bank")).toMatchObject({ state: "locked", unavailable: true });
  });

  it("staff keep today's behaviour: steps they can't open are hidden, and there are no sandbox groups", () => {
    const g = guide({ staff: true, can: (p) => p === "overview.view" || p === "area.developers" });
    expect(titles(g)).toEqual(["Set up payments"]);
    expect(g.total).toBe(3);
  });
});

describe("the next step and hidden steps", () => {
  it("next is the first step that can be started: not done, not locked, not hidden", () => {
    expect(guide({ emailVerified: false }).next).toMatchObject({ key: "email", action: { kind: "verify-email" } });
    expect(guide({ submitted: true, hidden: ["details"] }).next?.key).toBe("product");
    expect(guide({ can: sandboxOwnerRole, needs: ["payment_links"], submitted: true, serverDone: new Set(["details", "apikey", "webhook"]) }).next).toBeUndefined();
  });

  it("nothing left to start (LIVE stays locked): no next step", () => {
    const g = guide({ submitted: true, serverDone: new Set(["details", "bank", "apikey", "webhook", "product", "payment"]) });
    expect(g.next).toBeUndefined();
    expect(stepIn(g, "live", "live")).toMatchObject({ state: "locked", reason: "Business review isn't available yet, so LIVE stays locked." });
  });

  it("hidden steps are not counted; Verify your email can't be hidden (decision G)", () => {
    const g = guide({ hidden: ["webhook", "email", "live"] });
    expect(stepIn(g, "account", "email")?.hidden).toBe(false);
    expect(stepIn(g, "payments", "webhook")?.hidden).toBe(true);
    expect(g.total).toBe(7);
    expect(g.hiddenCount).toBe(2);
  });

  it("Verify your business stays locked until the email is verified, whichever flow it uses", () => {
    const flow = businessFlow({ submitted: false, options: { databaseConfigured: true, tenantIds: ["t"] }, applications: [] });
    expect(stepIn(guide({ emailVerified: false, business: flow }), "account", "business")).toMatchObject({ state: "locked", reason: "Verify your email first" });
  });
});

describe("Verify your business: merchant onboarding when its database is configured (Q42 42.21)", () => {
  const options = { databaseConfigured: true, tenantIds: ["ten_x"] };
  const app = (state: string, updated: string, id = "a1") => ({ id, state, version: 1, updated }) as never;

  it("not configured, or the answer is missing: /verify, done once the TEST form was sent", () => {
    expect(businessFlow({ submitted: false })).toEqual({ to: "/verify", done: false, label: "Verify your business", merchantOnboarding: false });
    expect(businessFlow({ submitted: true, options: { databaseConfigured: false, tenantIds: [] } })).toMatchObject({ to: "/verify", done: true });
  });

  it("configured: opens merchant onboarding; a draft is continued; sent counts as done; rejected starts again", () => {
    expect(businessFlow({ submitted: true, options, applications: [] })).toMatchObject({ to: "/merchants?screen=ZP-BRW-002", done: false, merchantOnboarding: true });
    expect(businessFlow({ submitted: false, options, applications: [app("DRAFT", "2026-12-15T10:00:00Z", "abc")] }))
      .toMatchObject({ to: "/merchants?screen=ZP-BRW-002&application=abc", done: false, label: "Continue your application" });
    for (const s of ["VERIFICATION_PENDING", "INFORMATION_REQUIRED", "UNDER_REVIEW", "APPROVED"]) {
      expect(businessFlow({ submitted: false, options, applications: [app(s, "2026-12-15T10:00:00Z")] }).done).toBe(true);
    }
    expect(businessFlow({ submitted: false, options, applications: [app("REJECTED", "2026-12-15T10:00:00Z")] }).done).toBe(false);
    // The most recently updated application decides.
    expect(businessFlow({ submitted: false, options, applications: [app("UNDER_REVIEW", "2026-12-14T10:00:00Z"), app("DRAFT", "2026-12-15T10:00:00Z", "new")] }).label)
      .toBe("Continue your application");
  });

  it("screenExists knows the console's pages and screens", () => {
    expect(screenExists("/commerce?screen=ZP-COM-003")).toBe(true);
    expect(screenExists("/merchants?screen=ZP-BRW-002")).toBe(true);
    expect(screenExists("/commerce?screen=ZP-NOPE-1")).toBe(false);
    expect(screenExists("/nowhere")).toBe(false);
    expect(screenExists("/verify")).toBe(true);
  });
});
