/**
 * TEST only, Stripe-like webhook delivery: an event is POSTed as JSON to a
 * webhook endpoint the merchant added in the console, signed with that
 * endpoint's signing secret (whsec_…), and retried when the endpoint does not
 * answer 2xx. Never used in production (config.webhookDelivery).
 *
 * Signature header, same scheme as Stripe:
 *   ZoikoPay-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Logger } from "pino";

export const SIGNATURE_HEADER = "ZoikoPay-Signature";
/** Delay before each attempt: now, then 10 s, 1 min and 5 min later (TEST schedule, OPEN_QUESTIONS Q36). */
export const DEFAULT_RETRY_DELAYS_MS = [0, 10_000, 60_000, 300_000];
const TIMEOUT_MS = 10_000;

export interface WebhookJob {
  eventId: string;
  url: string;
  secret: string;
  /** The exact JSON text that is signed and sent. */
  body: string;
}

export interface AttemptResult {
  ok: boolean;
  /** What the endpoint answered, in words: "200 OK", "500 from endpoint", "Timed out after 10 s", … */
  outcome: string;
}

/** Called after every attempt; `final` when no further attempt will be made. */
export type AttemptReport = (attempt: number, result: AttemptResult, final: boolean) => void;
export type WebhookDispatch = (job: WebhookJob, report: AttemptReport) => void;

export function signatureHeader(secret: string, body: string, unixSeconds: number): string {
  const v1 = createHmac("sha256", secret).update(`${unixSeconds}.${body}`, "utf8").digest("hex");
  return `t=${unixSeconds},v1=${v1}`;
}

/** Checks a signature header as a merchant's server would (tolerance in seconds, default 5 minutes). */
export function verifySignature(header: string, body: string, secret: string, nowSeconds: number, toleranceSeconds = 300): boolean {
  const parts = new Map(header.split(",").map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const; }));
  const t = Number(parts.get("t"));
  const v1 = parts.get("v1") ?? "";
  if (!Number.isInteger(t) || Math.abs(nowSeconds - t) > toleranceSeconds || !/^[a-f0-9]{64}$/.test(v1)) return false;
  const want = signatureHeader(secret, body, t).split("v1=")[1] ?? "";
  return timingSafeEqual(Buffer.from(v1, "hex"), Buffer.from(want, "hex"));
}

/** Only these addresses are ever called: https anywhere, or plain http on this computer (like Stripe's test mode). */
export function deliverableUrl(raw: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
}

/** One POST. Redirects are not followed and the response body is never read. */
export async function postWebhook(job: WebhookJob, nowSeconds: number, fetchImpl: typeof fetch = fetch): Promise<AttemptResult> {
  if (!deliverableUrl(job.url)) return { ok: false, outcome: "Not sent: the endpoint must be https://, or http://localhost" };
  try {
    const res = await fetchImpl(job.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "Content-Type": "application/json", "User-Agent": "ZoikoPay-Webhooks/1.0 (TEST)", [SIGNATURE_HEADER]: signatureHeader(job.secret, job.body, nowSeconds) },
      body: job.body,
    });
    await res.body?.cancel().catch(() => undefined);
    const ok = res.status >= 200 && res.status < 300;
    return { ok, outcome: ok ? `${res.status} OK` : `${res.status} from endpoint` };
  } catch (e) {
    const name = (e as Error).name;
    return { ok: false, outcome: name === "TimeoutError" || name === "AbortError" ? `Timed out after ${TIMEOUT_MS / 1000} s` : "Could not connect to the endpoint" };
  }
}

/** Sends each job, retrying on the delay schedule until a 2xx answer or the last attempt. */
export class WebhookSender {
  private readonly delays: number[];
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly log?: Logger;

  constructor(opts: { delaysMs?: number[]; fetch?: typeof fetch; now?: () => number; log?: Logger } = {}) {
    this.delays = opts.delaysMs?.length ? opts.delaysMs : DEFAULT_RETRY_DELAYS_MS;
    this.fetchImpl = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.log = opts.log;
  }

  readonly dispatch: WebhookDispatch = (job, report) => {
    const attempt = (n: number) => {
      const timer = setTimeout(() => {
        void postWebhook(job, Math.floor(this.now() / 1000), this.fetchImpl).then((result) => {
          const final = result.ok || n + 1 >= this.delays.length;
          this.log?.info({ eventId: job.eventId, attempt: n + 1, outcome: result.outcome }, "TEST webhook attempt");
          report(n + 1, result, final);
          if (!final) attempt(n + 1);
        });
      }, this.delays[n]);
      timer.unref?.();
    };
    attempt(0);
  };
}
