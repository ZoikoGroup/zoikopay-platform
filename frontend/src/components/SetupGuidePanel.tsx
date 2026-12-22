import { ChevronDown, Circle, CircleCheck, Lock, Maximize2, Minimize2, Minus, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Link, useLocation } from "react-router";
import { useSetupGuide, type GuideGroup, type GuideStep } from "../hooks/useSetupGuide";

/**
 * The Setup guide (OPEN_QUESTIONS Q42, decision 6A): one floating panel at
 * the bottom right for everyone with setup steps. It has a progress bar and
 * groups that open and close. The owner of a sandbox made at Register also
 * sees "Verify your account", a group for each need picked in the setup
 * wizard, and "Set up your live account". A locked step shows a lock and a
 * tooltip that says why.
 *
 * The top bar has Edit (hide steps; hidden steps aren't counted), Expand (a
 * bigger view), Minimise (a pill) and Close (the header's Setup guide button
 * opens it again). These choices are remembered in this browser. The steps
 * themselves come from useSetupGuide, shared with the header button and the
 * dashboard's "Next step" card.
 */
export { STEPS } from "../hooks/useSetupGuide";

const MODE_KEY = "zp.console.setupGuidePanel";
const WIDE_KEY = "zp.console.setupGuideExpanded";
const TOGGLE = "zp:setup-guide-toggle";
type Mode = "open" | "min" | "closed";

/** The header's Setup guide button: opens the panel (also after Close), or minimises it again. */
export function toggleSetupGuide(): void {
  window.dispatchEvent(new Event(TOGGLE));
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // convenience only
  }
}
function readMode(): Mode | undefined {
  const v = read(MODE_KEY);
  return v === "open" || v === "min" || v === "closed" ? v : undefined;
}

/**
 * True while a side panel or dialog is open (anything marked aria-modal="true": Drawer, Dialog,
 * the setup panel). The guide steps aside then, so it never covers that panel's buttons.
 */
function useModalOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const check = () => setOpen(!!document.querySelector('[aria-modal="true"]'));
    check();
    const watch = new MutationObserver(check);
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-modal"] });
    return () => watch.disconnect();
  }, []);
  return open;
}

export function SetupGuidePanel() {
  const { pathname } = useLocation();
  const guide = useSetupGuide();
  const modal = useModalOpen();
  // First visit: open on the dashboard, minimised elsewhere.
  const [mode, setMode] = useState<Mode>(() => readMode() ?? (pathname === "/" ? "open" : "min"));
  const [wide, setWide] = useState(() => read(WIDE_KEY) === "1");
  const [editing, setEditing] = useState(false);
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const on = () => setMode((m) => {
      const next = m === "open" ? "min" : "open";
      store(MODE_KEY, next);
      return next;
    });
    window.addEventListener(TOGGLE, on);
    return () => window.removeEventListener(TOGGLE, on);
  }, []);
  const show = (m: Mode) => {
    store(MODE_KEY, m);
    setMode(m);
    if (m !== "open") setEditing(false);
  };
  const widen = (on: boolean) => {
    store(WIDE_KEY, on ? "1" : "0");
    setWide(on);
  };

  // Hidden, not closed: minimised, open, Edit and the open groups come back as they were.
  if (!guide.groups.length || mode === "closed" || modal) return null;
  if (mode === "min") {
    return (
      <button type="button" className="zp-guide-pill" onClick={() => show("open")}>
        Setup guide <span className="zp-guide-pill-count">{guide.done}/{guide.total}</span>
      </button>
    );
  }

  const groups = editing
    ? guide.groups
    : guide.groups.map((g) => ({ ...g, steps: g.steps.filter((s) => !s.hidden) })).filter((g) => g.steps.length);
  const firstOpen = groups.find((g) => g.steps.some((s) => s.state !== "done"))?.key ?? groups[0]?.key;
  const isOpen = (g: GuideGroup) => editing || (opened[g.key] ?? g.key === firstOpen);
  return (
    <aside className={"zp-guide-float" + (wide ? " zp-guide-float--wide" : "")} aria-labelledby="zp-guide-float-title">
      <header className="zp-guide-float-head">
        <h2 id="zp-guide-float-title">Setup guide</h2>
        <div className="zp-guide-tools">
          <button type="button" className="btn btn-sm btn-ghost" aria-pressed={editing} onClick={() => setEditing((e) => !e)}>{editing ? "Done" : "Edit"}</button>
          <button type="button" className="icon-btn" aria-label={wide ? "Make setup guide smaller" : "Expand setup guide"} aria-pressed={wide} onClick={() => widen(!wide)}>
            {wide ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}
          </button>
          <button type="button" className="icon-btn" aria-label="Minimise setup guide" onClick={() => show("min")}><Minus size={16} aria-hidden="true" /></button>
          <button type="button" className="icon-btn" aria-label="Close setup guide" onClick={() => show("closed")}><X size={16} aria-hidden="true" /></button>
        </div>
      </header>
      <div className="zp-setup-progress" role="progressbar" aria-label="Setup guide progress" aria-valuemin={0} aria-valuemax={guide.total} aria-valuenow={guide.done}>
        <span style={{ width: `${guide.total ? (guide.done / guide.total) * 100 : 0}%` }} />
      </div>
      <p className="zp-guide-count">{guide.done} of {guide.total} done{guide.name ? ` · ${guide.name} (TEST)` : ""}</p>
      {editing && <p className="zp-guide-note">Choose the steps to show. Hidden steps aren't counted.</p>}
      <div className="zp-guide-groups">
        {groups.map((g) => (
          <GroupView key={g.key} group={g} open={isOpen(g)} editing={editing} prefs={guide.prefs}
            onToggle={() => setOpened((old) => ({ ...old, [g.key]: !isOpen(g) }))} />
        ))}
      </div>
      {!groups.length && <p className="zp-guide-note">All steps are hidden.</p>}
      {guide.hiddenCount > 0 && (
        <button type="button" className="zp-guide-link zp-guide-showall" onClick={guide.prefs.showAll}>
          Show all steps ({guide.hiddenCount} hidden)
        </button>
      )}
      <Link className="zp-guide-more" to="/?view=guide">Full test walkthrough (every step, every login) →</Link>
    </aside>
  );
}

type Prefs = ReturnType<typeof useSetupGuide>["prefs"];

function GroupView({ group, open, editing, prefs, onToggle }: { group: GuideGroup; open: boolean; editing: boolean; prefs: Prefs; onToggle: () => void }) {
  const id = useId();
  const counted = group.steps.filter((s) => !s.hidden && !s.unavailable);
  const done = counted.filter((s) => s.state === "done").length;
  return (
    <section className="zp-guide-group">
      <h3>
        <button type="button" className="zp-guide-group-btn" aria-expanded={open} aria-controls={`${id}-list`} onClick={onToggle} disabled={editing}>
          <span className="zp-group-title">{group.title}</span>
          <span className="zp-group-count">{done}/{counted.length}</span>
          <ChevronDown size={16} aria-hidden="true" className="zp-group-chevron" />
        </button>
      </h3>
      {open && (
        <ul id={`${id}-list`} className="zp-guide-items" aria-label={group.title}>
          {group.steps.map((s) => (editing ? <EditItem key={s.key} step={s} prefs={prefs} /> : <ItemView key={s.key} step={s} prefs={prefs} />))}
        </ul>
      )}
    </section>
  );
}

function EditItem({ step, prefs }: { step: GuideStep; prefs: Prefs }) {
  return (
    <li data-state="edit">
      <label className="zp-guide-edit">
        <input type="checkbox" checked={!step.hidden} disabled={!step.hideable} onChange={() => prefs.toggleHidden(step.key)} />
        <span>{step.label}</span>
        {!step.hideable && <small>Always shown</small>}
      </label>
    </li>
  );
}

/** A step's own action: a link to the screen, or the form that sends the verification email. Shared with the "Next step" card. */
export function StepAction({ step, primary = false }: { step: GuideStep; primary?: boolean }) {
  if (step.action?.kind === "verify-email") {
    return (
      <form method="post" action="/auth/verify-email" className="zp-guide-form">
        <button type="submit" className={primary ? "btn btn-primary" : "zp-guide-link"}>{step.label}</button>
      </form>
    );
  }
  if (step.action?.kind === "link") return <Link className={primary ? "btn btn-primary" : undefined} to={step.action.to}>{step.label}</Link>;
  return <span>{step.label}</span>;
}

function ItemView({ step, prefs }: { step: GuideStep; prefs: Prefs }) {
  const tip = useId();
  const toggle = step.markable ? () => prefs.toggleDone(step.key) : undefined;
  if (step.state === "done") {
    const icon = <CircleCheck size={18} aria-label={toggle ? undefined : "Done"} aria-hidden={toggle ? true : undefined} />;
    return (
      <li data-state="done">
        {toggle ? <button type="button" className="icon-btn zp-guide-mark" aria-pressed="true" aria-label={`Mark “${step.label}” as not done`} onClick={toggle}>{icon}</button> : icon}
        <span>{step.label}</span>
      </li>
    );
  }
  if (step.state === "locked") {
    return (
      <li data-state="locked">
        <Lock size={16} aria-hidden="true" />
        <span className="zp-tip-wrap">
          <button type="button" className="zp-guide-locked" aria-disabled="true" aria-describedby={tip}>{step.label}</button>
          <span role="tooltip" id={tip} className="zp-tip">{step.reason}</span>
        </span>
      </li>
    );
  }
  return (
    <li data-state="todo">
      {toggle
        ? <button type="button" className="icon-btn zp-guide-mark" aria-pressed="false" aria-label={`Mark “${step.label}” as done`} onClick={toggle}><Circle size={18} aria-hidden="true" /></button>
        : <Circle size={18} aria-label="To do" />}
      <StepAction step={step} />
    </li>
  );
}
