import { balanceSummary } from "../screens/balance.js";
import { AppError, errors } from "../types/errors.js";
import type { CallContext, Services } from "./context.js";
import { registerSandboxMerchant } from "./onboarding.js";

/**
 * "Today" on the dashboard of a TEST sandbox made at Register (OPEN_QUESTIONS
 * Q42, decisions E and F). Every figure comes from the sandbox's own TEST
 * records; nothing is estimated or made up:
 *
 * - balance: the same calculation as Reports → Balance summary (payments minus
 *   fees, refunds, disputes and payouts). A TEST figure, not a ledger balance.
 * - gross volume today and yesterday: succeeded TEST payments in calendar days
 *   of the viewer's time zone, with one bar per hour for today.
 *
 * Only the owner of the sandbox sees it, and only for that sandbox's merchant.
 */
export interface SandboxToday {
  currency: string;
  timeZone: string;
  today: { grossMinor: string; payments: number };
  yesterday: { grossMinor: string; payments: number };
  /** Gross volume per hour of today, oldest first (minor units). 23 or 25 hours on clock-change days. */
  hourly: string[];
  balance: { availableMinor: string; note: string };
}

const HOUR = 3_600_000;
export const BALANCE_NOTE = "TEST balance worked out from this sandbox's records: payments minus fees, refunds, disputes and payouts. Not a ledger balance; no money moves.";

/** The time zone the browser sent, if the server knows it; otherwise UTC. */
export function safeTimeZone(tz: unknown): string {
  if (typeof tz !== "string" || tz.length > 64 || !/^[A-Za-z_+\-/0-9]+$/.test(tz)) return "UTC";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/** The calendar date (year, month 1–12, day) at `at` in `tz`. */
function dateIn(tz: string, at: number): [number, number, number] {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return [n("year"), n("month"), n("day")];
}

/** How far `tz` is ahead of UTC at `at`, in milliseconds. */
function offset(tz: string, at: number): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(at / 1000) * 1000;
}

/** The instant local midnight starts on the given calendar day in `tz`. */
export function midnight(tz: string, y: number, m: number, d: number): number {
  const wall = Date.UTC(y, m - 1, d);
  let t = wall - offset(tz, wall);
  t = wall - offset(tz, t); // once more, in case the offset changed in between (clock change)
  return t;
}

export function sandboxToday(s: Services, ctx: CallContext, tz: unknown): SandboxToday {
  if (ctx.principal.environment !== "TEST") throw errors.liveUnavailable();
  const sandbox = s.onboarding.sandboxFor(ctx.principal.sub);
  if (!sandbox) throw new AppError(404, "NOT_FOUND", "No sandbox for this account", "Today's figures are for a sandbox made at Register.");
  const merchant = registerSandboxMerchant(sandbox);
  const currency = merchant.currencies[0] ?? "GBP";
  const timeZone = safeTimeZone(tz);

  const now = s.now();
  const [y, m, d] = dateIn(timeZone, now);
  const todayStart = midnight(timeZone, y, m, d);
  const yesterdayStart = midnight(timeZone, ...dateIn(timeZone, todayStart - 12 * HOUR));
  const tomorrowStart = midnight(timeZone, ...dateIn(timeZone, todayStart + 36 * HOUR));

  const all = s.data.payments("TEST").filter((p) => p.merchantId === merchant.id);
  const paid = all.filter((p) => p.status === "SUCCEEDED" && p.currency === currency);
  const within = (from: number, to: number) => paid.filter((p) => {
    const t = Date.parse(p.createdAt);
    return t >= from && t < to;
  });
  const total = (rows: typeof paid) => rows.reduce((sum, p) => sum + BigInt(p.amountMinor), 0n).toString();

  const today = within(todayStart, tomorrowStart);
  const hourly = new Array<bigint>(Math.max(1, Math.round((tomorrowStart - todayStart) / HOUR))).fill(0n);
  for (const p of today) {
    const i = Math.min(hourly.length - 1, Math.floor((Date.parse(p.createdAt) - todayStart) / HOUR));
    hourly[i] = (hourly[i] ?? 0n) + BigInt(p.amountMinor);
  }
  const yesterday = within(yesterdayStart, todayStart);
  const balance = balanceSummary(merchant, all, s.screens.rawRows("ZP-BRW-010"), s.screens.rawRows("ZP-BRW-008"));

  return {
    currency, timeZone,
    today: { grossMinor: total(today), payments: today.length },
    yesterday: { grossMinor: total(yesterday), payments: yesterday.length },
    hourly: hourly.map(String),
    balance: { availableMinor: balance.availableMinor, note: BALANCE_NOTE },
  };
}
