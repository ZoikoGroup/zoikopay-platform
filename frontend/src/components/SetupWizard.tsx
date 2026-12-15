import { useState, type JSX } from "react";
import { useNavigate } from "react-router";
import { COUNTRIES } from "../data/countries";
import { onboardingChanged, useOnboarding } from "../hooks/useOnboarding";
import { useSession } from "../hooks/useSession";
import { useBusinessFlow } from "../hooks/useSetupGuide";
import { api } from "../services/api";
import type { SetupAnswers, SetupBody, SetupNeed, SetupPath } from "../types/api";
import { SetupPanel } from "./SetupPanel";
import { DashboardPreview, DeveloperPicture, GuidedPicture } from "./SetupPictures";

/**
 * The setup wizard after Register (OPEN_QUESTIONS Q42 42.16, pending lead
 * review). The TEST sandbox already exists: it was made at Register. The
 * wizard opens over the new dashboard, saves each screen's answers (the
 * sandbox keeps its name, decision 1A) and can always be skipped. LIVE stays
 * refused: "Get your live account now" opens Verify your business: merchant
 * onboarding when its database is configured, otherwise /verify (Q42 42.21).
 */
const NEEDS: { key: SetupNeed; title: string; text: string }[] = [
  { key: "online_payments", title: "Online payments", text: "Take card payments on a hosted Checkout page." },
  { key: "payment_links", title: "Payment links", text: "Share a link and get paid, no website needed." },
  { key: "invoicing", title: "Invoicing", text: "Send invoices that customers pay online." },
  { key: "recurring_billing", title: "Recurring billing", text: "Charge customers on a schedule with subscriptions." },
];
const PATHS: { key: SetupPath; title: string; text: string; picture: () => JSX.Element }[] = [
  { key: "guided", title: "Guided dashboard setup", text: "Set up step by step in the dashboard. No code needed.", picture: GuidedPicture },
  { key: "developer", title: "Developer / API setup", text: "Start with API keys, webhooks and the TEST API.", picture: DeveloperPicture },
];
const FIRST_STEPS = [
  { title: "Verify your email", text: "So we can reach you about your account." },
  { title: "Try a test payment", text: "Use a test card on the hosted Checkout page. No real money moves." },
  { title: "Verify your business", text: "Tell us about your business to prepare for live payments." },
];
const SCREENS = 5;
/** The same check as the console's server (validators/onboarding.ts). */
const WEBSITE = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,24}(:[0-9]{2,5})?(\/\S*)?$/i;
const SAVE_FAILED = "We couldn't save this. Try again, or select Skip.";

export function SetupWizard() {
  const { me } = useSession();
  const owner = me?.environment === "TEST" && me.personas.includes("MOWN");
  const status = useOnboarding(owner);
  const [closed, setClosed] = useState(false);
  const o = status.data;
  if (!owner || closed || !o?.sandbox || o.setup?.state !== "pending") return null;
  return <Wizard setup={o.setup} country={o.setup.country ?? o.sandbox.country ?? ""} submitted={!!o.verification} onClosed={() => setClosed(true)} />;
}

function Wizard({ setup, country, submitted, onClosed }: { setup: SetupAnswers; country: string; submitted: boolean; onClosed: () => void }) {
  const { can } = useSession();
  const business = useBusinessFlow(true, submitted);
  const navigate = useNavigate();
  const [screen, setScreen] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [a, setA] = useState({
    businessName: setup.businessName ?? "", country, website: setup.website ?? "", description: setup.description ?? "",
    needs: setup.needs, other: !!setup.otherNeed, otherNeed: setup.otherNeed ?? "", setupPath: setup.setupPath,
  });
  const set = <K extends keyof typeof a>(k: K, v: (typeof a)[K]) => setA((old) => ({ ...old, [k]: v }));

  const go = (next: number) => {
    setProblems([]);
    setScreen(next);
  };
  /** Saves this screen's answers, then moves on. Nothing to save: just moves on. */
  const save = async (body: SetupBody) => {
    if (Object.keys(body).length === 0) return go(screen + 1);
    setBusy(true);
    setProblems([]);
    try {
      await api.saveSetup(body);
      go(screen + 1);
    } catch {
      setProblems([SAVE_FAILED]);
    } finally {
      setBusy(false);
    }
  };
  /** The last screen: the wizard is done, even if saving that fails (it then shows again next time). */
  const finish = async (to: string) => {
    setBusy(true);
    try {
      await api.saveSetup({ complete: true });
    } catch {
      // Skip always works: the person still gets to their sandbox.
    }
    onboardingChanged();
    onClosed();
    void navigate(to);
  };

  const progress = (screen + 1) / SCREENS;
  const common = { progress, progressLabel: "Setup progress", problems, busy, screenKey: String(screen),
    onBack: screen > 0 ? () => go(screen - 1) : undefined, onSkip: () => go(screen + 1) };

  if (screen === 0) {
    const next = () => {
      const name = a.businessName.trim();
      if (!name) return setProblems(["Enter your business name, or select Skip."]);
      void save({ businessName: name, ...(a.country ? { country: a.country } : {}) });
    };
    return (
      <SetupPanel {...common} title="Welcome to Zoiko Pay." lead="Tell us a bit about your business so we can set up your sandbox." onContinue={next}>
        <div className="field">
          <label htmlFor="zp-w-name">Business name</label>
          <input id="zp-w-name" className="input" autoComplete="organization" maxLength={200} value={a.businessName}
            onChange={(e) => set("businessName", e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="zp-w-country">Business location</label>
          <select id="zp-w-country" className="input" value={a.country} onChange={(e) => set("country", e.target.value)}>
            <option value="">Choose…</option>
            {COUNTRIES.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </div>
      </SetupPanel>
    );
  }

  if (screen === 1) {
    const next = () => {
      const website = a.website.trim();
      if (website && !WEBSITE.test(website)) return setProblems(["Enter a website such as example.com, or leave it empty."]);
      const description = a.description.trim();
      void save({ ...(website ? { website } : {}), ...(description ? { description } : {}) });
    };
    return (
      <SetupPanel {...common} title="Describe your business in a few words." lead="It helps us suggest the right first steps. You can change it later."
        onContinue={next}>
        <div className="field">
          <label htmlFor="zp-w-website">Website</label>
          <input id="zp-w-website" className="input" type="url" inputMode="url" autoComplete="url" placeholder="example.com" maxLength={200}
            value={a.website} onChange={(e) => set("website", e.target.value)} />
          <small className="subtle">Optional. No website yet? Leave it empty.</small>
        </div>
        <div className="field">
          <label htmlFor="zp-w-description">What does your business do?</label>
          <textarea id="zp-w-description" className="input" rows={3} maxLength={500} value={a.description}
            onChange={(e) => set("description", e.target.value)} />
        </div>
      </SetupPanel>
    );
  }

  if (screen === 2) {
    const toggle = (k: SetupNeed) => set("needs", a.needs.includes(k) ? a.needs.filter((x) => x !== k) : [...a.needs, k]);
    const next = () => {
      const other = a.other ? a.otherNeed.trim() : "";
      const needs = NEEDS.map((n) => n.key).filter((k) => a.needs.includes(k));
      void save(needs.length || other ? { needs, ...(other ? { otherNeed: other } : {}) } : {});
    };
    return (
      <SetupPanel {...common} wide title="What do you need to get started?" lead="Choose everything that applies. You can add more later." onContinue={next}>
        <fieldset className="zp-setup-cards">
          <legend className="sr-only">What do you need?</legend>
          {NEEDS.map((n) => (
            <label key={n.key} className="zp-setup-option" data-checked={a.needs.includes(n.key)}>
              <input type="checkbox" checked={a.needs.includes(n.key)} onChange={() => toggle(n.key)} />
              <span><strong>{n.title}</strong><small>{n.text}</small></span>
            </label>
          ))}
        </fieldset>
        <label className="zp-setup-option zp-setup-other" data-checked={a.other}>
          <input type="checkbox" checked={a.other} onChange={(e) => set("other", e.target.checked)} />
          <span><strong>I need something else</strong></span>
        </label>
        {a.other && (
          <div className="field">
            <label htmlFor="zp-w-other">What else do you need?</label>
            <input id="zp-w-other" className="input" maxLength={200} value={a.otherNeed} onChange={(e) => set("otherNeed", e.target.value)} />
          </div>
        )}
      </SetupPanel>
    );
  }

  if (screen === 3) {
    return (
      <SetupPanel {...common} wide title="Choose how to set up." lead="Pick where to start. You can switch at any time."
        onContinue={() => void save(a.setupPath ? { setupPath: a.setupPath } : {})}>
        <fieldset className="zp-setup-cards zp-setup-cards--pictures">
          <legend className="sr-only">How do you want to set up?</legend>
          {PATHS.map((p) => (
            <label key={p.key} className="zp-setup-option zp-setup-picture" data-checked={a.setupPath === p.key}>
              <p.picture />
              <input type="radio" name="zp-w-path" checked={a.setupPath === p.key} onChange={() => set("setupPath", p.key)} />
              <span><strong>{p.title}</strong><small>{p.text}</small></span>
            </label>
          ))}
        </fieldset>
      </SetupPanel>
    );
  }

  const home = a.setupPath === "developer" && can("area.developers") ? "/developers" : "/";
  return (
    <SetupPanel {...common} wide title="Get started in your sandbox." lead="Your sandbox is ready. Try Zoiko Pay with TEST data before you go live."
      actions={(
        <>
          <button type="button" className="btn" onClick={() => void finish(business.to)} disabled={busy}>Get your live account now</button>
          <button type="button" className="btn btn-primary" onClick={() => void finish(home)} disabled={busy}>Go to sandbox</button>
        </>
      )}>
      <div className="zp-setup-start">
        <ol className="zp-setup-steps" aria-label="First steps">
          {FIRST_STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="zp-setup-num" aria-hidden="true">{i + 1}</span>
              <span><strong>{s.title}</strong><small>{s.text}</small></span>
            </li>
          ))}
        </ol>
        <DashboardPreview />
      </div>
    </SetupPanel>
  );
}
