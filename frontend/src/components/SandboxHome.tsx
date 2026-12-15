import { ArrowRight } from "lucide-react";
import { useId, useMemo } from "react";
import { STEP_HINTS, useSetupGuide } from "../hooks/useSetupGuide";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";
import { formatMoney } from "../services/format";
import type { SandboxToday as SandboxTodayData } from "../types/api";
import { StepAction } from "./SetupGuidePanel";

/**
 * The middle of a TEST sandbox's dashboard (OPEN_QUESTIONS Q42): "Today" and
 * the "Next step" card. Zoiko Pay wording; TEST only; LIVE stays locked.
 */

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Today (decisions E and F): the balance, gross volume today and yesterday,
 * and an hourly chart. Every figure comes from the sandbox's own TEST records
 * (GET /api/v1/sandbox/today). 0.00 is shown only when that source says 0; if
 * it can't be loaded the figures show "—", never a made-up number.
 */
export function SandboxToday() {
  const timeZone = useMemo(() => browserTimeZone(), []);
  const today = useApi((signal) => api.sandboxToday(timeZone, signal), `sandbox-today-${timeZone}`, { refreshMs: 30_000 });
  const titleId = useId();
  // Anything that is not a complete answer is treated as not loaded: "—", never a guessed figure.
  const d = isToday(today.data) ? today.data : undefined;
  const money = (minor?: string) => (d && minor !== undefined ? formatMoney(minor, d.currency) : "—");
  const failed = !d && !today.loading;
  return (
    <section className="cc-today" aria-labelledby={titleId}>
      <h2 id={titleId}>Today <span className="cc-today-env">TEST</span></h2>
      {failed && <p className="cc-today-error" role="alert">Couldn't load today's figures. Try again shortly.</p>}
      <div className="cc-today-grid">
        <div className="cc-today-volume">
          <dl className="cc-today-figures">
            <div><dt>Gross volume</dt><dd>{money(d?.today.grossMinor)}</dd></div>
            <div><dt>Yesterday</dt><dd className="cc-today-muted">{money(d?.yesterday.grossMinor)}</dd></div>
          </dl>
          <HourBars hourly={d?.hourly} label={d ? `Gross volume per hour today: ${money(d.today.grossMinor)} from ${d.today.payments} TEST payment${d.today.payments === 1 ? "" : "s"}` : "Gross volume per hour today: not loaded"} />
          <p className="cc-today-note">Succeeded TEST payments, in your time zone ({d?.timeZone ?? timeZone}).</p>
        </div>
        <div className="cc-today-balance">
          <dl className="cc-today-figures">
            <div><dt>{d ? `${d.currency} balance` : "Balance"}</dt><dd>{money(d?.balance.availableMinor)}</dd></div>
          </dl>
          <p className="cc-today-note">{d?.balance.note ?? "TEST balance from this sandbox's records."}</p>
        </div>
      </div>
    </section>
  );
}

const minor = (v: unknown): v is string => typeof v === "string" && /^-?\d+$/.test(v);
function isToday(v: unknown): v is SandboxTodayData {
  if (!v || typeof v !== "object") return false;
  const d = v as Partial<SandboxTodayData>;
  return typeof d.currency === "string" && /^[A-Z]{3}$/.test(d.currency) && minor(d.today?.grossMinor) && minor(d.yesterday?.grossMinor)
    && minor(d.balance?.availableMinor) && Array.isArray(d.hourly) && d.hourly.every(minor);
}

function HourBars({ hourly, label }: { hourly?: string[]; label: string }) {
  const values = (hourly ?? new Array<string>(24).fill("0")).map((v) => Number(v));
  const max = Math.max(...values, 0);
  return (
    <div className="cc-today-chart" role="img" aria-label={label}>
      {values.map((v, i) => (
        <span key={i} className="cc-today-bar" style={{ height: max > 0 ? `${Math.max(4, (v / max) * 100)}%` : "2px" }} data-empty={v === 0 || undefined} />
      ))}
    </div>
  );
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * The "Next step" card: the first Setup guide step that can be started now,
 * with one button that does what the guide's own link does. The same hook as
 * the guide decides, so they always agree. Hidden when nothing is left to start.
 */
export function NextStepCard() {
  const guide = useSetupGuide();
  const titleId = useId();
  const step = guide.next;
  if (!step) return null;
  return (
    <section className="cc-next-step" aria-labelledby={titleId}>
      <p className="cc-next-kicker">Setup guide · {guide.done} of {guide.total} done</p>
      <h2 id={titleId}>Next, {lowerFirst(step.label)}</h2>
      {STEP_HINTS[step.key] && <p>{STEP_HINTS[step.key]}</p>}
      <div className="cc-next-actions">
        <StepAction step={step} primary />
        <ArrowRight size={16} aria-hidden="true" className="cc-next-arrow" />
      </div>
    </section>
  );
}
