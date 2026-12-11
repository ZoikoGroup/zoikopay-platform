import { BadgeCheck, ChevronDown, ChevronUp, Lock, Plus, ShieldCheck, SquareTerminal } from "lucide-react";
import { useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { STEPS, toggleSetupGuide } from "../components/SetupGuidePanel";
import { useDismiss } from "../hooks/ui";
import { useApi } from "../hooks/useApi";
import { useOnboarding } from "../hooks/useOnboarding";
import { api } from "../services/api";
import { useSession } from "../hooks/useSession";
import type { OnboardingStatus, Permission } from "../types/api";

/**
 * The navy strip across the top while the workspace is in TEST (sandbox).
 * An owner of a sandbox made at Register sees the business name from the
 * setup wizard and "Verify your business" at its right; that opens once the
 * email is verified (OPEN_QUESTIONS Q42).
 */
export function SandboxBanner() {
  const { me } = useSession();
  if (me?.environment !== "TEST") return null;
  return (
    <div className="sandbox-strip" role="note">
      <strong>Sandbox</strong>
      {me.personas.includes("MOWN") ? <OwnerStrip /> : <StripText />}
    </div>
  );
}

const StripText = () => <span>You're testing in a sandbox. Changes you make here don't affect real customers or payments.</span>;

function OwnerStrip() {
  const o = useOnboarding().data;
  const name = o?.sandbox ? o.setup?.businessName : undefined;
  return (
    <>
      {name && <span className="zp-strip-name">{name}</span>}
      <StripText />
      {o?.sandbox && <VerifyBusinessAction o={o} />}
    </>
  );
}

function VerifyBusinessAction({ o }: { o: OnboardingStatus }) {
  if (o.verification) {
    return <span className="zp-strip-action" data-state="done"><BadgeCheck size={14} aria-hidden="true" />Business details submitted (TEST)</span>;
  }
  if (!o.emailVerified) {
    return (
      <span className="zp-strip-action">
        <span role="link" aria-disabled="true" className="zp-strip-button" aria-describedby="zp-strip-locked">
          <Lock size={13} aria-hidden="true" />Verify your business
        </span>
        <span id="zp-strip-locked" className="zp-strip-hint">Verify your email first</span>
      </span>
    );
  }
  return (
    <span className="zp-strip-action">
      <Link className="zp-strip-button" to="/verify"><ShieldCheck size={13} aria-hidden="true" />Verify your business</Link>
    </span>
  );
}

// --------------------------------------------------------------- Setup guide
function Ring({ done, total }: { done: number; total: number }) {
  const c = 2 * Math.PI * 7;
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" fill="none" stroke="var(--line)" strokeWidth="2.5" />
      <circle cx="9" cy="9" r="7" fill="none" stroke="var(--brand)" strokeWidth="2.5" strokeDasharray={`${total ? (done / total) * c : 0} ${c}`} transform="rotate(-90 9 9)" />
    </svg>
  );
}

/** The header's Setup guide button: opens or minimises the floating Setup guide (SetupGuidePanel). */
export function SetupGuide() {
  const { can } = useSession();
  const progress = useApi((signal) => api.setupProgress(signal), "setup-progress-button");
  const steps = STEPS.filter((s) => can(s.permission));
  if (!steps.length) return null;
  const finished = steps.filter((s) => progress.data?.[s.key] === true).length;
  return (
    <button type="button" className="btn btn-sm setup-guide-btn hide-phone" onClick={toggleSetupGuide}>
      Setup guide <Ring done={finished} total={steps.length} />
    </button>
  );
}

// ------------------------------------------------------------- "+" create
const CREATE_LINKS: { label: string; to: string; permission: Permission }[] = [
  { label: "Payment", to: "/payments?screen=ZP-BRW-004", permission: "area.payment_operations" },
  { label: "Customer", to: "/commerce?screen=ZP-COM-001&create=1", permission: "area.payment_operations" },
  { label: "Product", to: "/commerce?screen=ZP-COM-002&create=1", permission: "area.payment_operations" },
  { label: "Payment link", to: "/commerce?screen=ZP-COM-003&create=1", permission: "area.payment_operations" },
  { label: "Subscription", to: "/commerce?screen=ZP-COM-004&create=1", permission: "area.payment_operations" },
  { label: "Invoice", to: "/commerce?screen=ZP-COM-005&create=1", permission: "area.payment_operations" },
  { label: "Coupon", to: "/commerce?screen=ZP-STR-001&create=1", permission: "area.payment_operations" },
  { label: "Add funds", to: "/money?screen=ZP-STR-010&create=1", permission: "area.finance" },
];

/** The round "+" button: quick links to every create form the role can use. */
export function QuickCreateMenu() {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const links = CREATE_LINKS.filter((l) => can(l.permission));
  if (!links.length) return null;
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button className="icon-btn quick-create-btn" aria-label="Create" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <Plus size={17} />
      </button>
      {open && (
        <div className="popover" role="menu" aria-label="Create">
          <div className="popover-head"><strong>Create</strong></div>
          <ul className="menu-list">
            {links.map((l) => <li key={l.label}><Link role="menuitem" className="menu-item" to={l.to} onClick={() => setOpen(false)}>{l.label}</Link></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------- Developers bar
const DEV_LINKS: { section: string; links: { label: string; to: string }[] }[] = [
  { section: "Workbench", links: [
    { label: "Overview", to: "/developers" }, { label: "Webhooks", to: "/developers?view=webhooks" },
    { label: "Events", to: "/workbench?screen=ZP-STR-032" }, { label: "Logs", to: "/workbench?screen=ZP-STR-033" },
  ] },
  { section: "Build", links: [
    { label: "API keys", to: "/developers?screen=ZP-BRW-013" }, { label: "Test a payment", to: "/payments?screen=ZP-BRW-004" },
  ] },
];

/** Stripe's bottom "Developers" bar, for roles with the Developers area. */
export function DeveloperBar() {
  const { me, can } = useSession();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  // The empty dashboard of a sandbox made at Register (OverviewPage) shows only the Setup guide.
  const sandbox = useOnboarding(pathname === "/" && me?.environment === "TEST" && !!me.personas.includes("MOWN")).data?.sandbox;
  if (!can("area.developers") || (pathname === "/" && sandbox)) return null;
  return (
    <div ref={ref} className="dev-bar">
      {open && (
        <nav className="dev-bar-panel" aria-label="Developers">
          {DEV_LINKS.map((g) => (
            <div key={g.section}>
              <span className="eyebrow">{g.section}</span>
              <ul className="menu-list">
                {g.links.map((l) => <li key={l.label}><Link className="menu-item" to={l.to} onClick={() => setOpen(false)}>{l.label}</Link></li>)}
              </ul>
            </div>
          ))}
        </nav>
      )}
      <button className="dev-bar-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <SquareTerminal size={15} aria-hidden="true" /> Developers {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronUp size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}
