import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { NAV } from "../navigation/navConfig";
import { api } from "../services/api";
import type { MerchantApplicationSummary, MerchantOnboardingOptions, Permission, SetupAnswers, SetupNeed } from "../types/api";
import { useApi } from "./useApi";
import { useOnboarding } from "./useOnboarding";
import { useSession } from "./useSession";

/**
 * One source for the Setup guide (OPEN_QUESTIONS Q42): the floating panel,
 * the header's Setup guide button and the dashboard's "Next step" card all use
 * this, so they never disagree about which steps there are, which are done,
 * hidden or locked, and what comes next.
 */

export interface StepDef { key: string; label: string; to: string; permission: Permission }

/** First steps in a sandbox ("Set up payments"). */
export const STEPS: StepDef[] = [
  { key: "details", label: "Add your contact details", to: "/settings", permission: "overview.view" },
  { key: "bank", label: "Link a bank account", to: "/treasury?screen=ZP-STR-027&create=1", permission: "area.finance" },
  { key: "apikey", label: "Create an API key", to: "/workbench?screen=ZP-STR-034&create=1", permission: "area.developers" },
  { key: "webhook", label: "Add a webhook endpoint", to: "/developers?view=webhook-endpoints&add=1", permission: "area.developers" },
  { key: "product", label: "Create your first product", to: "/commerce?screen=ZP-COM-002&create=1", permission: "area.payment_operations" },
  { key: "payment", label: "Try a test payment", to: "/payments?screen=ZP-BRW-004", permission: "area.payment_operations" },
];

/** Steps for the needs picked in the setup wizard (Q42 42.18). Only screens that exist in the console. */
const NEED_STEPS: StepDef[] = [
  { key: "customer", label: "Add a customer", to: "/commerce?screen=ZP-COM-001&create=1", permission: "area.payment_operations" },
  { key: "link", label: "Create a payment link", to: "/commerce?screen=ZP-COM-003&create=1", permission: "area.payment_operations" },
  { key: "link_paid", label: "Pay a link with a test card", to: "/commerce?screen=ZP-COM-003", permission: "area.payment_operations" },
  { key: "invoice", label: "Create a test invoice", to: "/commerce?screen=ZP-COM-005&create=1", permission: "area.payment_operations" },
  { key: "invoice_sent", label: "Finalise and send your test invoice", to: "/commerce?screen=ZP-COM-005", permission: "area.payment_operations" },
  { key: "recurring_product", label: "Create a product with a recurring price", to: "/commerce?screen=ZP-COM-002&create=1", permission: "area.payment_operations" },
  { key: "subscription", label: "Start a test subscription", to: "/commerce?screen=ZP-COM-004&create=1", permission: "area.payment_operations" },
];
const DEFS = new Map([...STEPS, ...NEED_STEPS].map((d) => [d.key, d]));

/** One group per need, in the wizard's order. "Online payments" is the "Set up payments" group itself (decision A). */
export const NEED_GROUPS: { need: SetupNeed; title: string; steps: string[] }[] = [
  { need: "payment_links", title: "Payment links", steps: ["product", "link", "link_paid"] },
  { need: "invoicing", title: "Invoicing", steps: ["customer", "invoice", "invoice_sent"] },
  { need: "recurring_billing", title: "Recurring billing", steps: ["recurring_product", "subscription"] },
];

const GUIDED = ["details", "product", "payment", "bank", "apikey", "webhook"];
const DEVELOPER = ["apikey", "webhook", "payment", "product", "details", "bank"];

/** One short sentence per step, for the dashboard's "Next step" card. */
export const STEP_HINTS: Record<string, string> = {
  email: "Confirm your email address to see your TEST API keys and to verify your business.",
  business: "Tell us about your business. LIVE stays locked until business review is available.",
  details: "Add your name and phone number in Settings.",
  bank: "Add a TEST bank account for payouts. No money moves.",
  apikey: "Create a TEST secret key for your server.",
  webhook: "Add the address on your server that receives TEST notifications.",
  product: "Add something you sell, with its price.",
  payment: "Pay with a test card. No money moves.",
  customer: "Add a test customer to bill.",
  link: "Make a TEST link that takes payment for a product.",
  link_paid: "Open your payment link and pay it with a test card. No money moves.",
  invoice: "Bill a test customer for an amount due.",
  invoice_sent: "Finalise your draft invoice to send it. Nothing is emailed in TEST.",
  recurring_product: "Add a product that is billed monthly or yearly.",
  subscription: "Subscribe a test customer to a recurring product.",
};

export type StepAction = { kind: "link"; to: string } | { kind: "verify-email" };
export interface GuideStep {
  key: string;
  label: string;
  state: "done" | "todo" | "locked";
  action?: StepAction;
  /** Why a locked step is locked. */
  reason?: string;
  /** Not counted: the screen does not exist, or the person's role can't open it. */
  unavailable?: boolean;
  /** Ticked by hand in this browser, so it can be unticked (or ticked). */
  markable: boolean;
  /** Can be hidden with Edit ("Verify your email" can't: decision G). */
  hideable: boolean;
  hidden: boolean;
}
export interface GuideGroup { key: string; title: string; steps: GuideStep[] }
export interface SetupGuideModel {
  /** Every group with every step, hidden ones included (the panel's Edit view shows them). */
  groups: GuideGroup[];
  /** Counted once each, even if a step is in two groups; hidden and unavailable steps are not counted. */
  done: number;
  total: number;
  /** The first step that can be started now: not done, not locked, not hidden. */
  next?: GuideStep;
  hiddenCount: number;
  /** The sandbox's business name, for the owner of a sandbox made at Register. */
  name?: string;
}

/** Where "Verify your business" goes: Naresh's merchant onboarding when its database is configured, otherwise /verify. */
export interface BusinessFlow { to: string; done: boolean; label: string; merchantOnboarding: boolean }
const ONBOARDING_SCREEN = "/merchants?screen=ZP-BRW-002";

export function businessFlow(o: { submitted: boolean; options?: MerchantOnboardingOptions; applications?: MerchantApplicationSummary[] }): BusinessFlow {
  if (o.options?.databaseConfigured !== true) return { to: "/verify", done: o.submitted, label: "Verify your business", merchantOnboarding: false };
  const latest = [...(o.applications ?? [])].sort((a, b) => b.updated.localeCompare(a.updated))[0];
  if (latest?.state === "DRAFT") {
    return { to: `${ONBOARDING_SCREEN}&application=${encodeURIComponent(latest.id)}`, done: false, label: "Continue your application", merchantOnboarding: true };
  }
  // Sent (verification pending, information required, under review, approved, suspended) counts as done; a rejected one starts again.
  const sent = !!latest && latest.state !== "REJECTED";
  return { to: ONBOARDING_SCREEN, done: sent, label: "Verify your business", merchantOnboarding: true };
}

/** True if the console has this page and, when it names a screen, that screen. */
export function screenExists(to: string): boolean {
  const url = new URL(to, "http://console.local");
  if (url.pathname === "/" || url.pathname === "/verify" || url.pathname === "/settings") return true;
  const item = NAV.find((n) => n.path === url.pathname);
  if (!item) return false;
  const screen = url.searchParams.get("screen");
  return !screen || item.screens.includes(screen);
}

export interface GuideInput {
  can: (p: Permission) => boolean;
  /** Present only for the owner of a sandbox made at Register. */
  sandbox?: { emailVerified: boolean; setup: SetupAnswers | null; name?: string };
  business: BusinessFlow;
  serverDone: ReadonlySet<string>;
  manual: readonly string[];
  hidden: readonly string[];
  exists?: (to: string) => boolean;
}

const ROLE_LOCKED = "Your sandbox role can't open this area yet";
const NOT_YET = "Not available yet";

export function buildSetupGuide(input: GuideInput): SetupGuideModel {
  const { can, sandbox, business, serverDone, manual, hidden } = input;
  const exists = input.exists ?? screenExists;
  const needs = sandbox?.setup?.needs ?? [];
  const step = (s: Omit<GuideStep, "hidden">): GuideStep => ({ ...s, hidden: s.hideable && hidden.includes(s.key) });

  /** A step that opens a console screen. `picked`: in a group the person chose, so a step their role can't open is shown locked. */
  const linkStep = (key: string, picked: boolean): GuideStep | null => {
    const d = DEFS.get(key);
    if (!d) return null;
    if (!exists(d.to)) return step({ key, label: d.label, state: "locked", reason: NOT_YET, unavailable: true, markable: false, hideable: true });
    if (!can(d.permission)) {
      return picked ? step({ key, label: d.label, state: "locked", reason: ROLE_LOCKED, unavailable: true, markable: false, hideable: true }) : null;
    }
    if (serverDone.has(key)) return step({ key, label: d.label, state: "done", markable: false, hideable: true });
    if (manual.includes(key)) return step({ key, label: d.label, state: "done", markable: true, hideable: true });
    return step({ key, label: d.label, state: "todo", action: { kind: "link", to: d.to }, markable: true, hideable: true });
  };
  const some = (steps: (GuideStep | null)[]) => steps.filter((s): s is GuideStep => s !== null);

  const groups: GuideGroup[] = [];
  if (sandbox) {
    groups.push({ key: "account", title: "Verify your account", steps: [
      step(sandbox.emailVerified
        ? { key: "email", label: "Verify your email", state: "done", markable: false, hideable: false }
        : { key: "email", label: "Verify your email", state: "todo", action: { kind: "verify-email" }, markable: false, hideable: false }),
      step(!sandbox.emailVerified
        ? { key: "business", label: "Verify your business", state: "locked", reason: "Verify your email first", markable: false, hideable: true }
        : business.done
          ? { key: "business", label: "Verify your business", state: "done", markable: false, hideable: true }
          : { key: "business", label: business.label, state: "todo", action: { kind: "link", to: business.to }, markable: false, hideable: true }),
    ] });
  }
  const order = sandbox?.setup?.setupPath === "developer" ? DEVELOPER : GUIDED;
  const payments = some([...STEPS].sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key))
    .map((d) => linkStep(d.key, !!sandbox && needs.includes("online_payments"))));
  if (payments.length) groups.push({ key: "payments", title: "Set up payments", steps: payments });
  if (sandbox) {
    for (const g of NEED_GROUPS) {
      if (!needs.includes(g.need)) continue;
      const steps = some(g.steps.map((k) => linkStep(k, true)));
      if (steps.length) groups.push({ key: g.need, title: g.title, steps });
    }
    groups.push({ key: "live", title: "Set up your live account", steps: [step({
      key: "live", label: "Activate live payments", state: "locked", markable: false, hideable: true,
      reason: business.done ? "Business review isn't available yet, so LIVE stays locked." : "Verify your business first",
    })] });
  }

  const unique = new Map<string, GuideStep>();
  for (const g of groups) for (const s of g.steps) if (!unique.has(s.key)) unique.set(s.key, s);
  const counted = [...unique.values()].filter((s) => !s.hidden && !s.unavailable);
  const next = groups.flatMap((g) => g.steps).find((s) => s.state === "todo" && !s.hidden);
  return {
    groups,
    done: counted.filter((s) => s.state === "done").length,
    total: counted.length,
    ...(next ? { next } : {}),
    hiddenCount: [...unique.values()].filter((s) => s.hidden).length,
    ...(sandbox?.name ? { name: sandbox.name } : {}),
  };
}

// ------------------------------------------------ progress made on the same page
const PROGRESS = "zp:setup-progress";
/**
 * Tells every Setup guide view that a step may just have been done on this
 * page (an endpoint added in Developers → Webhooks), so it reloads its ticks
 * now instead of on the next page change.
 */
export function setupProgressChanged() {
  window.dispatchEvent(new Event(PROGRESS));
}
function useProgressSignal(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    const on = () => setN((x) => x + 1);
    window.addEventListener(PROGRESS, on);
    return () => window.removeEventListener(PROGRESS, on);
  }, []);
  return n;
}

// ------------------------------------------------ choices kept in this browser
const DONE_KEY = "zp.console.setupGuide";
const HIDDEN_KEY = "zp.console.setupGuideHidden";
const PREFS = "zp:setup-guide-prefs";
/** Used only when this browser refuses storage, so a choice still lasts until the page is reloaded. */
const memory: Record<string, string[]> = {};

function readList(key: string): string[] {
  try {
    const raw = localStorage.getItem(key);
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return memory[key] ?? [];
  }
}
function writeList(key: string, list: string[]) {
  memory[key] = list;
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // convenience only
  }
  window.dispatchEvent(new Event(PREFS));
}
const flip = (list: string[], key: string) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);

/** Steps ticked by hand and steps hidden with Edit; every view updates together. */
export function useGuidePrefs() {
  const [manual, setManual] = useState(() => readList(DONE_KEY));
  const [hidden, setHidden] = useState(() => readList(HIDDEN_KEY));
  useEffect(() => {
    const on = () => {
      setManual(readList(DONE_KEY));
      setHidden(readList(HIDDEN_KEY));
    };
    window.addEventListener(PREFS, on);
    return () => window.removeEventListener(PREFS, on);
  }, []);
  return {
    manual, hidden,
    toggleDone: (key: string) => writeList(DONE_KEY, flip(readList(DONE_KEY), key)),
    toggleHidden: (key: string) => writeList(HIDDEN_KEY, flip(readList(HIDDEN_KEY), key)),
    showAll: () => writeList(HIDDEN_KEY, []),
  };
}

/**
 * Where "Verify your business" goes for this sandbox owner. Asks merchant
 * onboarding whether its database is configured; any error means it is not.
 */
export function useBusinessFlow(enabled: boolean, submitted: boolean): BusinessFlow {
  const options = useApi(enabled ? (signal) => api.merchantOnboardingOptions(signal) : null, "merchant-onboarding-options");
  const configured = options.data?.databaseConfigured === true;
  const tenant = configured ? options.data?.tenantIds[0] : undefined;
  const apps = useApi(tenant ? (signal) => api.merchantApplications(tenant, signal) : null, `merchant-applications-${tenant ?? "none"}`);
  return businessFlow({ submitted, ...(options.data ? { options: options.data } : {}), ...(Array.isArray(apps.data) ? { applications: apps.data } : {}) });
}

export function useSetupGuide() {
  const { me, can } = useSession();
  const { pathname } = useLocation();
  const owner = me?.environment === "TEST" && !!me.personas.includes("MOWN");
  const onboarding = useOnboarding(owner);
  const mine = owner && onboarding.data?.sandbox ? onboarding.data : undefined;
  // Loaded again on every page change, so a step done on the page just left shows as done everywhere,
  // and when a page says a step was just done (setupProgressChanged).
  const signal = useProgressSignal();
  const progress = useApi((s) => api.setupProgress(s), `setup-progress-${pathname}-${signal}`);
  const prefs = useGuidePrefs();
  const business = useBusinessFlow(!!mine, !!mine?.verification);
  const name = mine ? mine.setup?.businessName ?? mine.sandbox?.businessName : undefined;
  const model = buildSetupGuide({
    can: (p) => can(p),
    ...(mine ? { sandbox: { emailVerified: mine.emailVerified, setup: mine.setup, ...(name ? { name } : {}) } } : {}),
    business,
    serverDone: new Set(Object.entries(progress.data ?? {}).filter(([, v]) => v).map(([k]) => k)),
    manual: prefs.manual,
    hidden: prefs.hidden,
  });
  return { ...model, prefs };
}
