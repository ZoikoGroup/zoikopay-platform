import { FlaskConical } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Card } from "../components/Card";
import { Segmented } from "../components/Segmented";
import { ErrorState, Skeleton } from "../components/States";
import { useApi } from "../hooks/useApi";
import { formatCount, formatTime } from "../services/format";
import { webhooks, type DeliverySummary, type Endpoint, type SummaryCounts, type SummaryWindow } from "./api";

/**
 * The endpoint page's charts (Q45 45.L13): its delivery attempts over the last
 * 24 hours or 7 days, and how fast its server answered. Built to the dataviz
 * rules: one stacked column per hour or day; the three results in a fixed
 * order and colour (validated for colour-blind readers: Delivered and Refused
 * never touch); a legend, a readout on hover or keyboard focus, and a table.
 * "Unknown is not failed": an attempt with no answer has its own series and is
 * never counted as refused or timed.
 */
export const SERIES = [
  { key: "delivered", label: "Delivered", color: "var(--brand)" },
  { key: "no_answer", label: "No answer yet", color: "var(--blue)" },
  { key: "refused", label: "Refused", color: "var(--red)" },
] as const satisfies readonly { key: keyof SummaryCounts; label: string; color: string }[];

const WINDOWS: { value: SummaryWindow; label: string }[] = [{ value: "24h", label: "Last 24 hours" }, { value: "7d", label: "Last 7 days" }];
const HOUR_MS = 3_600_000;
const utcDay = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

/** 240 ms, 1.2 s, 15 s. */
export function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  return `${s < 10 ? s.toFixed(1).replace(/\.0$/, "") : Math.round(s)} s`;
}

/** Whole-number axis ticks from 0 to at least `max`, at most five of them. */
export function ticksFor(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag);
  const out = [0];
  while ((out[out.length - 1] ?? 0) < max) out.push((out[out.length - 1] ?? 0) + step);
  return out;
}

const bucketName = (start: string, period: SummaryWindow) =>
  period === "24h" ? `${formatTime(start)}–${formatTime(new Date(Date.parse(start) + HOUR_MS).toISOString())}` : `${utcDay.format(new Date(start))} (UTC)`;
const axisName = (start: string, period: SummaryWindow) => (period === "24h" ? formatTime(start) : utcDay.format(new Date(start)));
const total = (c: SummaryCounts) => c.delivered + c.no_answer + c.refused;
const attempts = (n: number) => (n === 1 ? "1 attempt" : `${formatCount(n)} attempts`);

function Legend({ s }: { s: SummaryCounts }) {
  return (
    <ul className="wh-legend" aria-label="Legend">
      {SERIES.map((x) => (
        <li key={x.key}><span className="wh-swatch" style={{ background: x.color }} aria-hidden="true" /><span>{x.label}</span> <strong className="num">{formatCount(s[x.key])}</strong></li>
      ))}
    </ul>
  );
}

function Attempts({ s, period }: { s: DeliverySummary; period: SummaryWindow }) {
  const [active, setActive] = useState<number>();
  const max = Math.max(0, ...s.buckets.map(total));
  const ticks = ticksFor(max);
  const top = ticks[ticks.length - 1] ?? 1;
  const every = period === "24h" ? 6 : 1;
  const shown = active === undefined ? undefined : s.buckets[active];
  const move = (by: number) => setActive((i) => Math.min(s.buckets.length - 1, Math.max(0, (i ?? s.buckets.length) + by)));

  if (!total(s)) return <p className="muted wh-pad">No attempts {period === "24h" ? "in the last 24 hours" : "in the last 7 days"}. Send a test event to see one here.</p>;
  return (
    <div className="wh-chart-wrap">
      <Legend s={s} />
      <div className="wh-chart" role="group" tabIndex={0}
        aria-label={`Delivery attempts per ${period === "24h" ? "hour" : "day"}. Use the left and right arrow keys to read each ${period === "24h" ? "hour" : "day"}.`}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); move(1); }
          if (e.key === "ArrowLeft") { e.preventDefault(); move(-1); }
          if (e.key === "Escape") setActive(undefined);
        }}
        onBlur={() => setActive(undefined)} onPointerLeave={() => setActive(undefined)}>
        <div className="wh-yaxis" aria-hidden="true">
          {ticks.map((t) => <span key={t} style={{ bottom: `${(t / top) * 100}%` }}>{formatCount(t)}</span>)}
        </div>
        <div className="wh-plot">
          {ticks.map((t) => <div key={t} className="wh-grid" style={{ bottom: `${(t / top) * 100}%` }} aria-hidden="true" />)}
          <div className="wh-cols">
            {s.buckets.map((b, i) => (
              <div key={b.start} className="wh-slot" data-active={i === active} onPointerEnter={() => setActive(i)} aria-hidden="true">
                {total(b) > 0 && (
                  <div className="wh-col" style={{ height: `${(total(b) / top) * 100}%` }}>
                    {SERIES.map((x) => b[x.key] > 0 && <div key={x.key} className="wh-seg" style={{ flexGrow: b[x.key], background: x.color }} />)}
                  </div>
                )}
              </div>
            ))}
          </div>
          {shown && active !== undefined && (
            <div className="wh-readout" role="status" aria-live="polite"
              style={{ left: `${((active + 0.5) / s.buckets.length) * 100}%` }} data-edge={active >= s.buckets.length / 2 ? "end" : undefined}>
              <div className="wh-readout-title">{bucketName(shown.start, period)}</div>
              {SERIES.map((x) => (
                <div key={x.key} className="wh-readout-row"><strong className="num">{formatCount(shown[x.key])}</strong><span><span className="wh-linekey" style={{ background: x.color }} aria-hidden="true" />{x.label}</span></div>
              ))}
            </div>
          )}
        </div>
        <div className="wh-xaxis" aria-hidden="true">
          {s.buckets.map((b, i) => <span key={b.start}>{i % every === 0 ? axisName(b.start, period) : ""}</span>)}
        </div>
      </div>
      <details className="wh-details">
        <summary>Show as a table</summary>
        <div className="table-wrap">
          <table className="table">
            <caption className="sr-only">Delivery attempts per {period === "24h" ? "hour" : "day"}</caption>
            <thead><tr><th scope="col">{period === "24h" ? "Hour" : "Day"}</th>{SERIES.map((x) => <th key={x.key} scope="col" className="num">{x.label}</th>)}</tr></thead>
            <tbody>
              {s.buckets.filter((b) => total(b) > 0).map((b) => (
                <tr key={b.start}><td>{bucketName(b.start, period)}</td>{SERIES.map((x) => <td key={x.key} className="num">{formatCount(b[x.key])}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** Typical, 95% and slowest on one scale that ends at the timeout: how much room the server has left. */
function ResponseTime({ s }: { s: DeliverySummary }) {
  const rt = s.response_time_ms;
  const timeout = formatMs(s.timeout_ms);
  const noAnswer = s.no_answer > 0 && (
    <p className="subtle">{attempts(s.no_answer)} got no answer within {timeout}: counted above as “No answer yet”, not timed here.</p>
  );
  if (!rt.answered || rt.typical === undefined || rt.p95 === undefined || rt.slowest === undefined) {
    return <div className="wh-pad"><p className="muted">No answers to time yet.</p>{noAnswer}</div>;
  }
  const at = (ms: number) => `${Math.min(100, (ms / s.timeout_ms) * 100)}%`;
  const figures = [
    { label: "Typical", value: rt.typical, note: "Half of the answers came faster than this.", shade: "1" },
    { label: "95% faster than", value: rt.p95, note: "95 of every 100 answers came faster than this.", shade: "0.55" },
    { label: "Slowest", value: rt.slowest, note: "The longest any answer took.", shade: "0.25" },
  ];
  return (
    <div className="wh-rt">
      <dl className="wh-figures">
        {figures.map((f) => (
          <div key={f.label} className="wh-figure">
            <dt><span className="wh-swatch" style={{ background: "var(--brand)", opacity: f.shade }} aria-hidden="true" />{f.label}</dt>
            <dd><span className="wh-figure-value">{formatMs(f.value)}</span><span className="subtle">{f.note}</span></dd>
          </div>
        ))}
      </dl>
      <div className="wh-strip" role="img"
        aria-label={`Typical ${formatMs(rt.typical)}, 95% faster than ${formatMs(rt.p95)}, slowest ${formatMs(rt.slowest)}, out of a ${timeout} timeout.`}>
        <div className="wh-strip-track">
          <div className="wh-strip-fill" style={{ width: at(rt.slowest), opacity: 0.25 }} />
          <div className="wh-strip-fill" style={{ width: at(rt.p95), opacity: 0.55 }} />
          <div className="wh-strip-fill" style={{ width: at(rt.typical) }} />
        </div>
        <div className="wh-strip-ref"><span>Timeout · {timeout}</span></div>
        <div className="wh-strip-axis" aria-hidden="true"><span>0 s</span></div>
      </div>
      <p className="subtle">Of {attempts(rt.answered)} that got an answer. Zoiko Pay waits {timeout} for an answer; after that, it tries again later.</p>
      {noAnswer}
    </div>
  );
}

export function Performance({ merchant, endpoint }: { merchant: string; endpoint: Endpoint }) {
  const [period, setPeriod] = useState<SummaryWindow>("24h");
  const res = useApi((sig) => webhooks.summary(merchant, endpoint.id, period, sig), `wh-summary ${merchant} ${endpoint.id} ${period} ${endpoint.version}`);
  const s = res.data;
  const unavailable = res.error?.status === 404 && res.error.title === "Not available yet";
  const body = (render: (s: DeliverySummary) => ReactNode) => unavailable
    ? <p className="muted wh-pad">{res.error?.detail ?? "Not available yet."}</p>
    : res.error && !s ? <ErrorState error={res.error} onRetry={res.refetch} />
    : !s ? <div className="wh-pad"><Skeleton height={160} /></div>
    : <div className="wh-loading" data-loading={res.loading}>{render(s)}</div>;

  return (
    <section className="wh-performance" aria-label="Performance">
      <div className="row wh-perf-filters">
        <Segmented label="Period" value={period} options={WINDOWS} onChange={setPeriod} />
        {s?.simulated && <span className="subtle wh-simulated"><FlaskConical size={14} aria-hidden="true" /> Simulated in TEST: no real attempts, made-up response times.</span>}
      </div>
      <Card id="wh-attempts" title="Delivery attempts" eyebrow={s?.simulated ? "Simulated" : undefined} flush>
        {body((x) => <Attempts s={x} period={period} />)}
      </Card>
      <Card id="wh-response-time" title="Response time" eyebrow={s?.simulated ? "Simulated" : undefined} flush>
        {body((x) => <ResponseTime s={x} />)}
      </Card>
    </section>
  );
}
