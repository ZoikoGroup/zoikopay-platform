import { ArrowRight, BadgeCheck, Building2, CircleCheck, Circle, ClipboardCheck, Landmark, Lock, Megaphone, UserRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { SetupPanel } from "../components/SetupPanel";
import { ErrorState, Skeleton } from "../components/States";
import { COUNTRIES, countryName } from "../data/countries";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { ApiError } from "../services/http";
import type { VerificationBody, VerificationSummary } from "../types/api";

/**
 * "Verify your business" (OPEN_QUESTIONS Q42): one card per step on a clean
 * page. Each card opens its questions in the setup panel (the same look as
 * the setup wizard), one or two fields per screen: Back, Skip (back to the
 * cards, keeping what was typed) and Continue. Then review and submit.
 * Progress is kept in this page only. TEST only: the
 * form asks for TEST values, never an identity document or national ID
 * number, and only the payout account's last 4 digits are kept. Business
 * review (KYB) is not built here, so a submission waits and LIVE stays
 * locked. The page stays locked until the email is verified.
 */
const BUSINESS_TYPES = [
  { value: "sole_trader", label: "Sole trader" }, { value: "company", label: "Limited company" },
  { value: "partnership", label: "Partnership" }, { value: "non_profit", label: "Non-profit" },
];
const INDUSTRIES = ["Software", "Retail", "Food and drink", "Professional services", "Education", "Health and fitness",
  "Travel and hospitality", "Non-profit", "Other"];
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,120}\.[a-z]{2,24}$/i;
const PHONE = /^\+?[0-9 ()-]{6,24}$/;

const SECTIONS: { title: string; lead: string; icon: ReactNode }[] = [
  { title: "Business details", lead: "Your business type, legal name, address and what you sell.", icon: <Building2 size={20} aria-hidden="true" /> },
  { title: "Representative", lead: "The person who manages the business account.", icon: <UserRound size={20} aria-hidden="true" /> },
  { title: "Public details", lead: "What customers see on bank statements and receipts.", icon: <Megaphone size={20} aria-hidden="true" /> },
  { title: "Payout account", lead: "Where payouts go once the business is live.", icon: <Landmark size={20} aria-hidden="true" /> },
  { title: "Review and submit", lead: "Check everything, confirm it is TEST data, and submit.", icon: <ClipboardCheck size={20} aria-hidden="true" /> },
];
const REVIEW = SECTIONS.length - 1;

type Form = {
  type: string; legalName: string; registrationNumber: string; industry: string; addressLine1: string; city: string; postcode: string;
  country: string; productDescription: string;
  firstName: string; lastName: string; email: string; phone: string; dateOfBirth: string; title: string; isOwner: boolean;
  statementDescriptor: string; supportEmail: string; supportPhone: string;
  accountHolderName: string; accountNumber: string; routingCode: string;
  confirmTestData: boolean; confirmAccurate: boolean;
};
const EMPTY: Form = {
  type: "", legalName: "", registrationNumber: "", industry: "", addressLine1: "", city: "", postcode: "", country: "", productDescription: "",
  firstName: "", lastName: "", email: "", phone: "", dateOfBirth: "", title: "", isOwner: false,
  statementDescriptor: "", supportEmail: "", supportPhone: "",
  accountHolderName: "", accountNumber: "", routingCode: "",
  confirmTestData: false, confirmAccurate: false,
};
type Key = Exclude<keyof Form, "confirmTestData" | "confirmAccurate">;

/** How each question looks and what it needs. */
type Spec = { label: string; required?: boolean; kind?: "text" | "email" | "tel" | "date" | "select" | "textarea" | "check";
  options?: { value: string; label: string }[]; maxLength?: number; autoComplete?: string; hint?: string; check?: (v: string) => string | undefined };
const SPEC: Record<Key, Spec> = {
  type: { label: "Business type", required: true, kind: "select", options: BUSINESS_TYPES },
  legalName: { label: "Legal business name", required: true, autoComplete: "organization" },
  registrationNumber: { label: "Registration number", required: true, maxLength: 40, hint: "Use a TEST value, for example TEST-12345678." },
  industry: { label: "Industry", required: true, kind: "select", options: INDUSTRIES.map((i) => ({ value: i, label: i })) },
  addressLine1: { label: "Address", required: true },
  city: { label: "Town or city", required: true, maxLength: 100 },
  postcode: { label: "Postcode", required: true, maxLength: 12 },
  country: { label: "Country", required: true, kind: "select", options: COUNTRIES.map((c) => ({ value: c.code, label: c.name })) },
  productDescription: { label: "What you sell", required: true, kind: "textarea", maxLength: 500,
    check: (v) => (v.trim().length < 10 ? "What you sell needs at least 10 characters." : undefined) },
  firstName: { label: "First name", required: true, maxLength: 100 },
  lastName: { label: "Last name", required: true, maxLength: 100 },
  email: { label: "Email", required: true, kind: "email", maxLength: 254, check: (v) => (EMAIL.test(v.trim()) ? undefined : "Enter a valid email address.") },
  phone: { label: "Phone", required: true, kind: "tel", maxLength: 24,
    check: (v) => (PHONE.test(v.trim()) ? undefined : "Enter a phone number, for example +44 20 7946 0000.") },
  dateOfBirth: { label: "Date of birth", required: true, kind: "date", hint: "Only used to check the representative is 18 or over; not kept." },
  title: { label: "Job title", required: true, maxLength: 80 },
  isOwner: { label: "This person owns 25% or more of the business, or controls it", kind: "check" },
  statementDescriptor: { label: "Statement descriptor", required: true, maxLength: 22, hint: "5 to 22 characters, for example DANAS BAKERY.",
    check: (v) => (/^(?=.*[A-Za-z])[A-Za-z0-9 .&'-]{5,22}$/.test(v.trim()) ? undefined : "The statement descriptor needs 5 to 22 letters, digits or spaces.") },
  supportEmail: { label: "Support email", required: true, kind: "email", maxLength: 254,
    check: (v) => (EMAIL.test(v.trim()) ? undefined : "Enter a valid support email address.") },
  supportPhone: { label: "Support phone (optional)", kind: "tel", maxLength: 24 },
  accountHolderName: { label: "Account holder name", required: true },
  accountNumber: { label: "Account number or IBAN", required: true, maxLength: 40,
    check: (v) => (/^[A-Za-z0-9 ]{6,40}$/.test(v.trim()) ? undefined : "Enter an account number or IBAN (6 to 34 letters and digits).") },
  routingCode: { label: "Sort code or routing number (optional)", maxLength: 11 },
};

/** Each card's questions, one or two per screen, with the grey text after the card's name. */
const SCREENS: { lead: string; fields: Key[]; note?: string }[][] = [
  [
    { lead: "What type of business is it, and what is its legal name?", fields: ["type", "legalName"] },
    { lead: "How is it registered, and what industry is it in?", fields: ["registrationNumber", "industry"] },
    { lead: "Where is the business based?", fields: ["addressLine1", "city"] },
    { lead: "Where is the business based?", fields: ["postcode", "country"] },
    { lead: "What does the business sell? A sentence or two is enough.", fields: ["productDescription"] },
  ],
  [
    { lead: "Who manages the business account?", fields: ["firstName", "lastName"] },
    { lead: "How can we reach them?", fields: ["email", "phone"] },
    { lead: "Their date of birth and job title.", fields: ["dateOfBirth", "title"] },
    { lead: "Do they own or control the business?", fields: ["isOwner"],
      note: "Identity documents are part of business review, which is not available yet; none are asked for here." },
  ],
  [
    { lead: "What customers see on their bank statements.", fields: ["statementDescriptor"] },
    { lead: "How customers can reach you.", fields: ["supportEmail", "supportPhone"] },
  ],
  [
    { lead: "Who holds the account that payouts go to?", fields: ["accountHolderName"] },
    { lead: "The account itself.", fields: ["accountNumber", "routingCode"], note: "Only the last 4 digits are kept." },
  ],
];

function problemsIn(fields: Key[], f: Form): string[] {
  const missing = fields.filter((k) => SPEC[k].required && !String(f[k]).trim()).map((k) => `${SPEC[k].label} is required.`);
  if (missing.length) return missing;
  return fields.map((k) => SPEC[k].check?.(String(f[k]))).filter((x): x is string => !!x);
}

function toBody(f: Form): VerificationBody {
  return {
    business: { type: f.type, legalName: f.legalName.trim(), registrationNumber: f.registrationNumber.trim(), industry: f.industry,
      addressLine1: f.addressLine1.trim(), city: f.city.trim(), postcode: f.postcode.trim(), country: f.country, productDescription: f.productDescription.trim() },
    representative: { firstName: f.firstName.trim(), lastName: f.lastName.trim(), email: f.email.trim(), phone: f.phone.trim(),
      dateOfBirth: f.dateOfBirth, title: f.title.trim(), isOwner: f.isOwner },
    publicDetails: { statementDescriptor: f.statementDescriptor.trim(), supportEmail: f.supportEmail.trim(), supportPhone: f.supportPhone.trim() },
    payout: { accountHolderName: f.accountHolderName.trim(), accountNumber: f.accountNumber.trim(), routingCode: f.routingCode.trim() },
    confirmTestData: f.confirmTestData, confirmAccurate: f.confirmAccurate,
  };
}

const last4 = (v: string) => v.replace(/ /g, "").slice(-4);

const TestNote = () => (
  <p className="zp-vb-test"><strong>TEST sandbox</strong> Enter TEST values only, never real personal or bank details.</p>
);

function Submitted({ v }: { v: VerificationSummary }) {
  return (
    <section className="zp-vb-screen card zp-verify-done" aria-labelledby="zp-vb-done">
      <BadgeCheck size={36} aria-hidden="true" />
      <h1 id="zp-vb-done">Business details submitted</h1>
      <p>{v.legalName} · payout account •••• {v.payoutAccountLast4} · {new Date(v.submittedAt).toLocaleDateString("en-GB")}</p>
      <p>Review is not available yet, so LIVE stays locked. Your sandbox keeps working in TEST.</p>
      <Link className="btn btn-primary" to="/">Back to the dashboard</Link>
    </section>
  );
}

function Locked({ email }: { email: string | null }) {
  return (
    <section className="zp-vb-screen card" aria-labelledby="zp-vb-title">
      <Lock size={32} aria-hidden="true" className="zp-vb-lock" />
      <h1 id="zp-vb-title">Verify your business</h1>
      <p>Verify your email first. We sent a link to <strong>{email ?? "your email address"}</strong>; select it, then come back here.</p>
      <form method="post" action="/auth/verify-email"><button type="submit" className="btn btn-primary">Verify your email</button></form>
      <Link className="btn" to="/">Back to the dashboard</Link>
    </section>
  );
}

export function VerifyBusinessPage() {
  const status = useApi((signal) => api.onboarding(signal), "onboarding-verify");
  /** null: the cards. Otherwise the open card and its screen. */
  const [at, setAt] = useState<{ card: number; screen: number } | null>(null);
  const [completed, setCompleted] = useState<boolean[]>([false, false, false, false]);
  const [f, setF] = useState<Form>(EMPTY);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<VerificationSummary>();
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((old) => ({ ...old, [k]: v }));
  const go = (next: { card: number; screen: number } | null) => {
    setProblems([]);
    setAt(next);
  };

  if (status.error) return <div className="zp-vb"><div className="card"><ErrorState error={status.error} onRetry={status.refetch} /></div></div>;
  if (!status.data) return <div className="zp-vb"><Skeleton height={240} /></div>;
  const already = done ?? status.data.verification;
  if (already) return <div className="zp-vb"><Submitted v={already} /></div>;
  if (!status.data.sandbox) {
    return (
      <div className="zp-vb">
        <section className="zp-vb-screen card" aria-labelledby="zp-vb-title">
          <h1 id="zp-vb-title">Verify your business</h1>
          <p>Business verification here is for a sandbox you created in this console.</p>
          <Link className="btn" to="/">Back to the dashboard</Link>
        </section>
      </div>
    );
  }
  if (!status.data.emailVerified) return <div className="zp-vb"><Locked email={status.data.email} /></div>;

  const count = completed.filter(Boolean).length;
  const open = (card: number) => go(card === REVIEW && count < 4 ? null : { card, screen: 0 });
  const cards = (
    <div className="zp-vb" aria-hidden={at ? true : undefined} inert={at !== null}>
      <header className="zp-vb-head">
        <h1>Verify your business</h1>
        <p>Tell us about your business so it can accept live payments. Complete each step, in any order.</p>
        <TestNote />
        <p className="subtle">{count} of 4 steps done</p>
      </header>
      <ul className="zp-vb-cards" aria-label="Verification steps">
        {SECTIONS.map((s, i) => {
          const isReview = i === REVIEW;
          const isDone = !isReview && completed[i] === true;
          const locked = isReview && count < 4;
          return (
            <li key={s.title} className="zp-vb-card" data-done={isDone} data-locked={locked}>
              <span className="zp-vb-icon">{s.icon}</span>
              <div className="zp-vb-card-text">
                <h2><button type="button" className="zp-vb-open" onClick={() => open(i)} disabled={locked}>{s.title}</button></h2>
                <p>{s.lead}</p>
              </div>
              <span className="zp-vb-status" data-done={isDone}>
                {isDone ? <CircleCheck size={15} aria-hidden="true" /> : locked ? <Lock size={14} aria-hidden="true" /> : <Circle size={15} aria-hidden="true" />}
                {isDone ? "Done" : locked ? "After the other steps" : "Not started"}
              </span>
              <ArrowRight size={16} aria-hidden="true" className="zp-vb-arrow" />
            </li>
          );
        })}
      </ul>
      <Link className="btn" to="/">Back to the dashboard</Link>
    </div>
  );
  if (!at) return cards;

  const s = SECTIONS[at.card] ?? { title: "Verify your business", lead: "", icon: null };
  if (at.card === REVIEW) {
    const submit = async () => {
      setBusy(true);
      setProblems([]);
      try {
        setDone((await api.submitVerification(toBody(f))).data.verification);
      } catch (err) {
        const e = err instanceof ApiError ? err : undefined;
        setProblems(e?.fields?.length ? e.fields.map((x) => `${x.path}: ${x.message}`) : [e?.detail ?? e?.title ?? "Your details could not be submitted. Try again."]);
      } finally {
        setBusy(false);
      }
    };
    return (
      <>
        {cards}
        <SetupPanel title={`${s.title}.`} lead="Check everything, confirm it is TEST data, and submit." progress={1} progressLabel={`${s.title} progress`}
          problems={problems} busy={busy} screenKey="review" onBack={() => go(null)}
          actions={(
            <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy || !f.confirmTestData || !f.confirmAccurate}>
              {busy ? "Submitting…" : "Submit for review"}
            </button>
          )}>
          <dl className="zp-verify-review">
            <dt>Business</dt><dd>{f.legalName} · {BUSINESS_TYPES.find((t) => t.value === f.type)?.label} · {f.industry}</dd>
            <dt>Address</dt><dd>{f.addressLine1}, {f.city}, {f.postcode}, {countryName(f.country)}</dd>
            <dt>Representative</dt><dd>{f.firstName} {f.lastName} · {f.title}{f.isOwner ? " · owner" : ""}</dd>
            <dt>Statement descriptor</dt><dd>{f.statementDescriptor.toUpperCase()}</dd>
            <dt>Payout account</dt><dd>{f.accountHolderName} · •••• {last4(f.accountNumber)}</dd>
          </dl>
          <label className="zp-verify-check">
            <input type="checkbox" checked={f.confirmTestData} onChange={(e) => set("confirmTestData", e.target.checked)} />
            <span>I confirm every value I entered is TEST data, not real personal or bank details</span>
          </label>
          <label className="zp-verify-check">
            <input type="checkbox" checked={f.confirmAccurate} onChange={(e) => set("confirmAccurate", e.target.checked)} />
            <span>I confirm these details are correct</span>
          </label>
        </SetupPanel>
      </>
    );
  }

  const screens = SCREENS[at.card] ?? [];
  const screen: (typeof SCREENS)[number][number] = screens[at.screen] ?? { lead: "", fields: [] };
  const lastScreen = at.screen >= screens.length - 1;
  const next = () => {
    const why = problemsIn(screen.fields, f);
    setProblems(why);
    if (why.length) return;
    if (!lastScreen) return go({ card: at.card, screen: at.screen + 1 });
    setCompleted((c) => c.map((d, i) => (i === at.card ? true : d)));
    go(null);
  };
  return (
    <>
      {cards}
      <SetupPanel title={`${s.title}.`} lead={screen.lead} progress={at.screen / screens.length} progressLabel={`${s.title} progress`}
        problems={problems} screenKey={`${at.card}-${at.screen}`}
        onBack={() => go(at.screen > 0 ? { card: at.card, screen: at.screen - 1 } : null)} onSkip={() => go(null)} onContinue={next}>
        {at.screen === 0 && <TestNote />}
        {screen.note && <p className="zp-verify-note">{screen.note}</p>}
        {screen.fields.map((k) => <Question key={k} k={k} f={f} set={set} />)}
      </SetupPanel>
    </>
  );
}

function Question({ k, f, set }: { k: Key; f: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void }) {
  const spec = SPEC[k];
  const id = `zp-v-${k}`;
  if (spec.kind === "check") {
    return (
      <label className="zp-verify-check">
        <input type="checkbox" checked={f[k] === true} onChange={(e) => set(k, e.target.checked as never)} />
        <span>{spec.label}</span>
      </label>
    );
  }
  const value = String(f[k]);
  const change = (v: string) => set(k, v as never);
  return (
    <div className="field">
      <label htmlFor={id}>{spec.label}</label>
      {spec.kind === "select" ? (
        <select id={id} className="input" value={value} onChange={(e) => change(e.target.value)}>
          <option value="">Choose…</option>
          {spec.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : spec.kind === "textarea" ? (
        <textarea id={id} className="input" rows={3} maxLength={spec.maxLength ?? 500} value={value} onChange={(e) => change(e.target.value)} />
      ) : (
        <input id={id} className="input" type={spec.kind ?? "text"} autoComplete={spec.autoComplete ?? "off"} maxLength={spec.maxLength ?? 200}
          value={value} onChange={(e) => change(e.target.value)} />
      )}
      {spec.hint && <small className="subtle">{spec.hint}</small>}
    </div>
  );
}
