import { ChevronDown, Circle, CircleCheck, Lock, Minus } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useApi } from "../hooks/useApi";
import { useOnboarding } from "../hooks/useOnboarding";
import { useSession } from "../hooks/useSession";
import { api } from "../services/api";
import type { Permission } from "../types/api";

/**
 * The Setup guide (OPEN_QUESTIONS Q42, decision 6A): one floating panel at
 * the bottom right for everyone with setup steps. It has a progress bar and
 * groups that open and close. The owner of a sandbox made at Register also
 * sees "Verify your account" and "Set up your live account". A locked step
 * shows a lock and a tooltip that says why. The panel minimises to a pill;
 * that choice is remembered in this browser. The header's Setup guide button
 * opens and closes the same panel.
 */
export interface Step { key: string; label: string; to: string; permission: Permission }
/** First steps in a sandbox ("Set up payments"); the header's Setup guide button counts the same list. */
export const STEPS: Step[] = [
  { key: "details", label: "Add your contact details", to: "/settings", permission: "overview.view" },
  { key: "bank", label: "Link a bank account", to: "/treasury?screen=ZP-STR-027&create=1", permission: "area.finance" },
  { key: "apikey", label: "Create an API key", to: "/workbench?screen=ZP-STR-034&create=1", permission: "area.developers" },
  { key: "webhook", label: "Add a webhook endpoint", to: "/developers?screen=ZP-BRW-013&create=1", permission: "area.developers" },
  { key: "product", label: "Create your first product", to: "/commerce?screen=ZP-COM-002&create=1", permission: "area.payment_operations" },
  { key: "payment", label: "Try a test payment", to: "/payments?screen=ZP-BRW-004", permission: "area.payment_operations" },
];

/** Steps the person ticked themselves, remembered in this browser (the server only sees some of them). */
const DONE_KEY = "zp.console.setupGuide";
function readDone(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const MODE_KEY = "zp.console.setupGuidePanel";
const TOGGLE = "zp:setup-guide-toggle";
type Mode = "open" | "min";

/** The header's Setup guide button: opens the panel, or minimises it again. */
export function toggleSetupGuide(): void {
  window.dispatchEvent(new Event(TOGGLE));
}

function readMode(): Mode | undefined {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "open" || v === "min" ? v : undefined;
  } catch {
    return undefined;
  }
}
function storeMode(m: Mode) {
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    // convenience only
  }
}

const GUIDED = ["details", "product", "payment", "bank", "apikey", "webhook"];
const DEVELOPER = ["apikey", "webhook", "payment", "product", "details", "bank"];

type Item =
  | { key: string; label: string; state: "done"; toggle?: () => void }
  | { key: string; label: string; state: "todo"; action: ReactNode; toggle?: () => void }
  | { key: string; label: string; state: "locked"; reason: string };
type Group = { key: string; title: string; items: Item[] };

export function SetupGuidePanel() {
  const { me, can } = useSession();
  const { pathname } = useLocation();
  const owner = me?.environment === "TEST" && me.personas.includes("MOWN");
  const onboarding = useOnboarding(owner);
  const progress = useApi((signal) => api.setupProgress(signal), "setup-progress-guide");
  // First visit: open on the dashboard, minimised elsewhere.
  const [mode, setMode] = useState<Mode>(() => readMode() ?? (pathname === "/" ? "open" : "min"));
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const [manual, setManual] = useState<string[]>(readDone);
  const mark = (key: string) => setManual((old) => {
    const next = old.includes(key) ? old.filter((k) => k !== key) : [...old, key];
    try {
      localStorage.setItem(DONE_KEY, JSON.stringify(next));
    } catch {
      // convenience only
    }
    return next;
  });

  useEffect(() => {
    const on = () => setMode((m) => {
      const next = m === "open" ? "min" : "open";
      storeMode(next);
      return next;
    });
    window.addEventListener(TOGGLE, on);
    return () => window.removeEventListener(TOGGLE, on);
  }, []);
  const show = (m: Mode) => {
    storeMode(m);
    setMode(m);
  };

  const o = owner ? onboarding.data : undefined;
  const mine = o?.sandbox ? o : undefined;
  const serverDone = new Set(Object.entries(progress.data ?? {}).filter(([, v]) => v).map(([k]) => k));
  const order = mine?.setup?.setupPath === "developer" ? DEVELOPER : GUIDED;
  const payments: Item[] = STEPS.filter((s) => can(s.permission))
    .sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key))
    .map((s) => serverDone.has(s.key)
      ? { key: s.key, label: s.label, state: "done" }
      : manual.includes(s.key)
        ? { key: s.key, label: s.label, state: "done", toggle: () => mark(s.key) }
        : { key: s.key, label: s.label, state: "todo", action: <Link to={s.to}>{s.label}</Link>, toggle: () => mark(s.key) });

  const groups: Group[] = [];
  if (mine) {
    groups.push({ key: "account", title: "Verify your account", items: [
      mine.emailVerified
        ? { key: "email", label: "Verify your email", state: "done" }
        : { key: "email", label: "Verify your email", state: "todo", action: (
          <form method="post" action="/auth/verify-email" className="zp-guide-form">
            <button type="submit" className="zp-guide-link">Verify your email</button>
          </form>
        ) },
      mine.verification
        ? { key: "business", label: "Verify your business", state: "done" }
        : mine.emailVerified
          ? { key: "business", label: "Verify your business", state: "todo", action: <Link to="/verify">Verify your business</Link> }
          : { key: "business", label: "Verify your business", state: "locked", reason: "Verify your email first" },
    ] });
  }
  if (payments.length) groups.push({ key: "payments", title: "Set up payments", items: payments });
  if (mine) {
    groups.push({ key: "live", title: "Set up your live account", items: [{
      key: "live", label: "Activate live payments", state: "locked",
      reason: mine.verification ? "Business review isn't available yet, so LIVE stays locked." : "Verify your business first",
    }] });
  }
  if (!groups.length) return null;

  const all = groups.flatMap((g) => g.items);
  const done = all.filter((i) => i.state === "done").length;
  const firstOpen = groups.find((g) => g.items.some((i) => i.state !== "done"))?.key ?? groups[0]?.key;
  const isOpen = (g: Group) => opened[g.key] ?? g.key === firstOpen;
  const name = mine ? mine.setup?.businessName ?? mine.sandbox?.businessName : undefined;

  if (mode === "min") {
    return (
      <button type="button" className="zp-guide-pill" onClick={() => show("open")}>
        Setup guide <span className="zp-guide-pill-count">{done}/{all.length}</span>
      </button>
    );
  }
  return (
    <aside className="zp-guide-float" aria-labelledby="zp-guide-float-title">
      <header className="zp-guide-float-head">
        <h2 id="zp-guide-float-title">Setup guide</h2>
        <button type="button" className="icon-btn" aria-label="Minimise setup guide" onClick={() => show("min")}><Minus size={16} aria-hidden="true" /></button>
      </header>
      <div className="zp-setup-progress" role="progressbar" aria-label="Setup guide progress" aria-valuemin={0} aria-valuemax={all.length} aria-valuenow={done}>
        <span style={{ width: `${all.length ? (done / all.length) * 100 : 0}%` }} />
      </div>
      <p className="zp-guide-count">{done} of {all.length} done{name ? ` · ${name} (TEST)` : ""}</p>
      <div className="zp-guide-groups">
        {groups.map((g) => (
          <GroupView key={g.key} group={g} open={isOpen(g)} onToggle={() => setOpened((old) => ({ ...old, [g.key]: !isOpen(g) }))} />
        ))}
      </div>
      <Link className="zp-guide-more" to="/?view=guide">Full test walkthrough (every step, every login) →</Link>
    </aside>
  );
}

function GroupView({ group, open, onToggle }: { group: Group; open: boolean; onToggle: () => void }) {
  const id = useId();
  const done = group.items.filter((i) => i.state === "done").length;
  return (
    <section className="zp-guide-group">
      <h3>
        <button type="button" className="zp-guide-group-btn" aria-expanded={open} aria-controls={`${id}-list`} onClick={onToggle}>
          <span className="zp-group-title">{group.title}</span>
          <span className="zp-group-count">{done}/{group.items.length}</span>
          <ChevronDown size={16} aria-hidden="true" className="zp-group-chevron" />
        </button>
      </h3>
      {open && (
        <ul id={`${id}-list`} className="zp-guide-items" aria-label={group.title}>
          {group.items.map((i) => <ItemView key={i.key} item={i} />)}
        </ul>
      )}
    </section>
  );
}

function ItemView({ item }: { item: Item }) {
  const tip = useId();
  if (item.state === "done") {
    const icon = <CircleCheck size={18} aria-label={item.toggle ? undefined : "Done"} aria-hidden={item.toggle ? true : undefined} />;
    return (
      <li data-state="done">
        {item.toggle ? <button type="button" className="icon-btn zp-guide-mark" aria-pressed="true" aria-label={`Mark “${item.label}” as not done`} onClick={item.toggle}>{icon}</button> : icon}
        <span>{item.label}</span>
      </li>
    );
  }
  if (item.state === "locked") {
    return (
      <li data-state="locked">
        <Lock size={16} aria-hidden="true" />
        <span className="zp-tip-wrap">
          <button type="button" className="zp-guide-locked" aria-disabled="true" aria-describedby={tip}>{item.label}</button>
          <span role="tooltip" id={tip} className="zp-tip">{item.reason}</span>
        </span>
      </li>
    );
  }
  return (
    <li data-state="todo">
      {item.toggle
        ? <button type="button" className="icon-btn zp-guide-mark" aria-pressed="false" aria-label={`Mark “${item.label}” as done`} onClick={item.toggle}><Circle size={18} aria-hidden="true" /></button>
        : <Circle size={18} aria-label="To do" />}
      {item.action}
    </li>
  );
}
