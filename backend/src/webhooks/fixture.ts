/**
 * TEST fixtures for merchant webhooks (OPEN_QUESTIONS Q45 phase 3), shaped
 * exactly like the `webhooks` operations of api/openapi/public.v1.yaml and
 * following the rules of the Go use cases (internal/notify), until the console
 * reaches the Go API (ADR 0009).
 *
 * DEVELOPMENT FIXTURES ONLY (ADR 0003):
 * - Nothing is ever sent. Test events, roll tests and resends are simulated:
 *   no HTTP call, no DNS lookup. The simulated answer depends on the host's
 *   first label: `reject…` answers 400, `busy…` 503, `slow…` never answers;
 *   any other host acknowledges with 200.
 * - Signing secrets are generated, returned once in the create or roll answer
 *   and never kept. Full URLs are never kept either: only the host and a
 *   SHA-256 of the URL (to refuse a duplicate). State lives in memory only.
 */
import { createHash, randomBytes } from "node:crypto";
import { FIXTURE_IDS } from "../database/fixtures.js";
import { AppError, errors } from "../types/errors.js";
import type { Caller, DeliverySummary, SummaryCounts, SummaryWindow, WebhookRequest, WebhookResult, WebhooksBackend } from "./backend.js";
import {
  API_VERSION, AVAILABLE_EVENTS, CATALOG, checkUrl, eventTypeList, SCHEMA_VERSION, TEST_EVENT_TYPE, urlRefusal,
  type AttemptOutcome, type DeliveryStatus, type EndpointStatus, type SecretState, type WireAttempt, type WireBulkResend,
  type WireDelivery, type WireEndpoint, type WireEndpointCreated, type WireEvent, type WireResend, type WireSecret,
  type WireSecretIssued, type WireTestEvent,
} from "./contract.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 04-07 §9: a delivery is given up 24 hours after it was created. */
const DELIVERY_TTL = DAY;
/** How long a NEXT secret waits for confirmation (04-07 DEC-06; configuration in Go). */
const ROLL_OVERLAP = DAY;
/** internal/notify/app/resend.go */
const MAX_RESENDS_PER_EVENT = 5;
const MAX_BULK_RESEND = 100;
const MAX_BULK_RANGE = 7 * DAY;
const DEFAULT_PAGE = 20;
const MAX_PAGE = 100;

interface Key { id: string; state: SecretState; createdAt: number; activatedAt?: number; retiredAt?: number; revokedAt?: number; expiresAt?: number; confirmed: boolean }
interface Endpoint {
  id: string; merchantId: string; status: EndpointStatus; verified: boolean; host: string; urlHash: string; description?: string;
  events: string[]; version: number; createdAt: number; updatedAt: number; verifiedAt?: number; deletedAt?: number; keys: Key[];
}
interface Event { id: string; merchantId: string; type: string; simulated: boolean; occurredAt: number; createdAt: number; data: { object: string; id: string } }
interface Attempt { id: string; n: number; keyId?: string; at: number; outcome: AttemptOutcome; httpStatus?: number; transportError?: "timeout" }
interface Delivery {
  id: string; endpointId: string; eventId: string; eventType: string; kind: "event" | "test" | "resend"; resendOf?: string;
  status: DeliveryStatus; nextAttemptAt?: number; expiresAt: number; createdAt: number; completedAt?: number; attempts: Attempt[];
  /** A roll test: acknowledging it confirms this NEXT secret. */
  confirms?: string;
}
interface Merchant { endpoints: Endpoint[]; events: Event[]; deliveries: Delivery[] }
interface Recorded { fingerprint: string; status: number; body: unknown; etag?: string }

const iso = (ms: number) => new Date(ms).toISOString();
const hex = () => randomBytes(16).toString("hex");
const DEMO_MERCHANTS: ReadonlySet<string> = new Set(Object.values(FIXTURE_IDS.merchants));

/** Stable IDs for the seeded records, so links survive a restart. */
const seeded = (seed: string) => createHash("sha256").update(seed).digest("hex").slice(0, 32);
const urlHash = (url: string) => createHash("sha256").update(url).digest("hex");
const FINAL: DeliveryStatus[] = ["acknowledged", "quarantined", "exhausted"];

const notFound = () => new AppError(404, "NOT_FOUND", "Not found", "No such webhook record for this merchant.");
const conflict = (detail: string) => new AppError(409, "INVALID_STATE", "Not possible right now", detail);
const invalid = (detail: string, path?: string) =>
  new AppError(422, "VALIDATION_FAILED", "Check the request", detail, path ? [{ path, message: detail }] : undefined);

/** The Go sender's whole-attempt timeout (internal/notify/app/sender.go DefaultTotalTimeout): no answer within it is "no answer". */
const TIMEOUT_MS = 15_000;

/**
 * How long a simulated attempt took, in ms: repeatable from its ID, so a page
 * shows the same times after a reload. Acknowledged answers mostly take a few
 * hundred ms with a slow tail (up to about 1.5 s); refusals are quick; no answer
 * takes the full timeout. Simulated, and labelled so on the screens.
 */
export function simulatedMs(a: Pick<Attempt, "id" | "outcome">): number {
  const u = parseInt(createHash("sha256").update(a.id).digest("hex").slice(0, 8), 16) / 0x1_0000_0000;
  switch (a.outcome) {
    case "acknowledged": return 80 + Math.round(1400 * u ** 3);
    case "retryable": return 30 + Math.round(150 * u);
    case "no_answer": return TIMEOUT_MS;
    case "egress_blocked": return 0;
    default: return 40 + Math.round(200 * u);
  }
}

/** The chart's three groups. A timeout is "no answer yet", never "refused" ("unknown is not failed"). */
const groupOf = (outcome: AttemptOutcome): keyof SummaryCounts =>
  outcome === "acknowledged" ? "delivered" : outcome === "no_answer" ? "no_answer" : "refused";
/** Only an answer has a response time: no answer and a blocked address are counted, not timed. */
const answered = (outcome: AttemptOutcome) => outcome !== "no_answer" && outcome !== "egress_blocked";
/** Nearest-rank percentile of sorted values. */
const percentile = (sorted: number[], p: number) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];

/** An endpoint's attempts over 24 hourly or 7 daily UTC buckets, ending with the current one. */
export function summarize(deliveries: Delivery[], endpointId: string, window: SummaryWindow, now: number): DeliverySummary {
  const step = window === "24h" ? HOUR : DAY;
  const count = window === "24h" ? 24 : 7;
  const end = Math.floor(now / step) * step + step;
  const from = end - count * step;
  const buckets = Array.from({ length: count }, (_, i) => ({ start: iso(from + i * step), delivered: 0, refused: 0, no_answer: 0 }));
  const totals: SummaryCounts = { delivered: 0, refused: 0, no_answer: 0 };
  const times: number[] = [];
  for (const d of deliveries) {
    if (d.endpointId !== endpointId) continue;
    for (const a of d.attempts) {
      if (a.at < from || a.at >= end) continue;
      const group = groupOf(a.outcome);
      const bucket = buckets[Math.floor((a.at - from) / step)];
      if (bucket) bucket[group] += 1;
      totals[group] += 1;
      if (answered(a.outcome)) times.push(simulatedMs(a));
    }
  }
  times.sort((x, y) => x - y);
  return {
    object: "webhook_delivery_summary", endpoint_id: endpointId, window, from: iso(from), to: iso(end), simulated: true, ...totals, buckets,
    response_time_ms: { answered: times.length, ...(times.length ? { typical: percentile(times, 0.5), p95: percentile(times, 0.95), slowest: times[times.length - 1] } : {}) },
    timeout_ms: TIMEOUT_MS,
  };
}

/** What the simulated endpoint answers, from the host's first label. Never a network call. */
function simulatedAnswer(host: string): Pick<Attempt, "outcome" | "httpStatus" | "transportError"> {
  const first = host.split(".")[0] ?? "";
  if (first.startsWith("reject")) return { outcome: "rejected", httpStatus: 400 };
  if (first.startsWith("busy")) return { outcome: "retryable", httpStatus: 503 };
  if (first.startsWith("slow")) return { outcome: "no_answer", transportError: "timeout" };
  return { outcome: "acknowledged", httpStatus: 200 };
}

export class FixtureWebhooks implements WebhooksBackend {
  readonly mode = "fixture" as const;
  private readonly now: () => number;
  private readonly merchants = new Map<string, Merchant>();
  /** Idempotency records (04-08): the answer without any secret, so a replay never shows one again. */
  private readonly recorded = new Map<string, Recorded>();

  constructor(o: { now?: () => number } = {}) {
    this.now = o.now ?? Date.now;
  }

  async handle(caller: Caller, req: WebhookRequest): Promise<WebhookResult> {
    if (caller.principal.environment !== "TEST") throw errors.liveUnavailable();
    if (req.op === "listWebhookEventTypes") return { status: 200, body: eventTypeList() };
    const merchantId = req.merchantId ?? "";
    const m = this.merchant(merchantId);
    const recordKey = req.idempotencyKey && req.op !== "validateWebhookEndpointUrl"
      ? `${merchantId} ${caller.principal.sub} ${req.idempotencyKey}` : undefined;
    if (recordKey) {
      const fingerprint = createHash("sha256").update(`${req.op} ${req.path} ${JSON.stringify(req.body ?? null)}`).digest("hex");
      const seen = this.recorded.get(recordKey);
      if (seen) {
        if (seen.fingerprint !== fingerprint) {
          throw new AppError(422, "IDEMPOTENCY_CONFLICT", "Key already used", "This Idempotency-Key was used with a different request.");
        }
        return { status: seen.status, body: seen.body, ...(seen.etag ? { etag: seen.etag } : {}) };
      }
      const out = this.run(m, merchantId, req);
      this.recorded.set(recordKey, { fingerprint, status: out.status, body: withoutSecret(out.body), ...(out.etag ? { etag: out.etag } : {}) });
      return out;
    }
    return this.run(m, merchantId, req);
  }

  /** The endpoint page's delivery summary (console-only, Q45 45.L13), over the simulated attempts. */
  async summary(caller: Caller, merchantId: string, endpointId: string, window: SummaryWindow): Promise<DeliverySummary> {
    if (caller.principal.environment !== "TEST") throw errors.liveUnavailable();
    const m = this.merchant(merchantId);
    const e = this.endpoint(m, endpointId);
    return summarize(m.deliveries, e.id, window, this.now());
  }

  private run(m: Merchant, merchantId: string, req: WebhookRequest): WebhookResult {
    const p = req.params;
    switch (req.op) {
      case "validateWebhookEndpointUrl": {
        const url = urlOf(req.body);
        const host = checkUrl(url);
        return { status: 200, body: host ? { object: "webhook_url_check", allowed: true, host } : { object: "webhook_url_check", allowed: false, reason: urlRefusal(url) } };
      }
      case "createWebhookEndpoint": return this.create(m, merchantId, req.body);
      case "listWebhookEndpoints":
        return { status: 200, body: { object: "list", data: [...m.endpoints].sort(newest).map((e) => this.wire(e)) } };
      case "getWebhookEndpoint": return this.withTag(this.endpoint(m, p.endpoint_id));
      case "updateWebhookEndpoint": return this.update(m, p.endpoint_id ?? "", req.ifMatch, req.body);
      case "deleteWebhookEndpoint": return this.remove(m, p.endpoint_id ?? "", req.query.confirm_host);
      case "disableWebhookEndpoint": return this.withTag(this.transition(m, p.endpoint_id ?? "", "disable"));
      case "enableWebhookEndpoint": return this.withTag(this.transition(m, p.endpoint_id ?? "", "enable"));
      case "sendWebhookTestEvent": return this.sendTest(m, merchantId, this.endpoint(m, p.endpoint_id));
      case "listWebhookSigningSecrets": {
        const e = this.endpoint(m, p.endpoint_id);
        return { status: 200, body: { object: "list", data: [...e.keys].sort((a, b) => b.createdAt - a.createdAt).map(wireKey) } };
      }
      case "rollWebhookSigningSecret": return this.roll(this.endpoint(m, p.endpoint_id), req.body);
      case "sendWebhookRollTestEvent": return this.sendRollTest(m, merchantId, this.endpoint(m, p.endpoint_id), p.signing_secret_id ?? "");
      case "activateWebhookSigningSecret": return this.activate(this.endpoint(m, p.endpoint_id), p.signing_secret_id ?? "");
      case "revokeWebhookSigningSecret": return this.revokeKey(this.endpoint(m, p.endpoint_id), p.signing_secret_id ?? "");
      case "listWebhookDeliveries": {
        const e = this.endpoint(m, p.endpoint_id);
        const rows = m.deliveries.filter((d) => d.endpointId === e.id).sort(newest);
        const { data, has_more } = page(rows, req.query, "dlv_");
        return { status: 200, body: { object: "list", data: data.map((d) => wireDelivery(d, false)), has_more } };
      }
      case "getWebhookDelivery": return { status: 200, body: wireDelivery(this.delivery(m, p.delivery_id), true) };
      case "resendWebhookDelivery": {
        const d = this.delivery(m, p.delivery_id);
        return { status: 202, body: this.resend(m, this.endpoint(m, d.endpointId), d) };
      }
      case "resendWebhookDeliveries": return this.bulkResend(m, req.body);
      case "listWebhookEvents": {
        const { data, has_more } = page([...m.events].sort(newest), req.query, "evt_");
        return { status: 200, body: { object: "list", data: data.map((e) => this.wireEvent(m, e)), has_more } };
      }
      case "getWebhookEvent": {
        const e = m.events.find((x) => x.id === p.event_id);
        if (!e) throw notFound();
        return { status: 200, body: this.wireEvent(m, e) };
      }
      default:
        throw notFound();
    }
  }

  // ---------------------------------------------------------------- endpoints

  private create(m: Merchant, merchantId: string, body: unknown): WebhookResult {
    const b = body as { url: string; description?: string; enabled_events?: string[] };
    const host = checkUrl(b.url);
    if (!host) throw invalid(urlRefusal(b.url), "url");
    const hash = urlHash(b.url);
    if (m.endpoints.some((e) => e.status !== "revoked" && e.urlHash === hash)) {
      throw conflict("An endpoint with this URL already exists for this merchant.");
    }
    const events = checkEvents(b.enabled_events ?? []);
    const now = this.now();
    const secret = newSecret();
    const key: Key = { id: `kid_${hex()}`, state: "active", createdAt: now, activatedAt: now, confirmed: true };
    const e: Endpoint = {
      id: `we_${hex()}`, merchantId, status: "pending_verification", verified: false, host, urlHash: hash,
      ...(b.description ? { description: b.description } : {}), events, version: 1, createdAt: now, updatedAt: now, keys: [key],
    };
    m.endpoints.push(e);
    const out: WireEndpointCreated = {
      object: "webhook_endpoint_created", endpoint: this.wire(e),
      signing_secret: { id: key.id, object: "webhook_signing_secret", endpoint_id: e.id, state: "active", secret },
    };
    return { status: 201, body: out, etag: etag(e) };
  }

  private update(m: Merchant, id: string, ifMatch: string | undefined, body: unknown): WebhookResult {
    const e = this.endpoint(m, id);
    if (e.status === "revoked") throw conflict("Not allowed while the endpoint is in its current status.");
    if (ifMatch !== etag(e)) throw new AppError(409, "STALE_VERSION", "The endpoint has changed", "The endpoint has changed. Read it again and retry.");
    const b = body as { url?: string; description?: string; enabled_events?: string[] };
    if (b.url === undefined && b.description === undefined && b.enabled_events === undefined) throw invalid("Change at least one field.");
    if (b.enabled_events !== undefined) e.events = checkEvents(b.enabled_events);
    if (b.description !== undefined) {
      if (b.description) e.description = b.description;
      else delete e.description;
    }
    if (b.url !== undefined) {
      const host = checkUrl(b.url);
      if (!host) throw invalid(urlRefusal(b.url), "url");
      const hash = urlHash(b.url);
      if (hash !== e.urlHash) {
        if (m.endpoints.some((x) => x !== e && x.status !== "revoked" && x.urlHash === hash)) {
          throw conflict("An endpoint with this URL already exists for this merchant.");
        }
        // A new URL must be verified again (Q45 45.5); a paused endpoint stays paused.
        e.host = host; e.urlHash = hash; e.verified = false; delete e.verifiedAt;
        if (e.status !== "disabled") e.status = "pending_verification";
      }
    }
    this.touch(e);
    return this.withTag(e);
  }

  private remove(m: Merchant, id: string, confirmHost: string | undefined): WebhookResult {
    const e = this.endpoint(m, id);
    if (e.status === "revoked") throw conflict("Not allowed while the endpoint is in its current status.");
    if (confirmHost !== e.host) throw invalid("confirm_host must be the endpoint's host.", "confirm_host");
    const now = this.now();
    e.status = "revoked"; e.deletedAt = now;
    for (const k of e.keys) if (k.state !== "revoked") { k.state = "revoked"; k.revokedAt = now; }
    // History stays readable (45.L5 pending); what is still on its way is given up.
    for (const d of m.deliveries) if (d.endpointId === e.id && !FINAL.includes(d.status)) this.giveUp(d, now);
    this.touch(e);
    return this.withTag(e);
  }

  /** internal/notify/domain/endpoint.go Apply, for Disable and Enable. */
  private transition(m: Merchant, id: string, ev: "disable" | "enable"): Endpoint {
    const e = this.endpoint(m, id);
    const stateConflict = () => conflict("Not allowed while the endpoint is in its current status.");
    if (ev === "disable") {
      if (!["pending_verification", "active", "suspended"].includes(e.status)) throw stateConflict();
      e.status = "disabled";
    } else {
      if (e.status !== "disabled") throw stateConflict();
      e.status = e.verified ? "active" : "pending_verification";
      if (e.status === "active") this.requeueHeld(m, e);
    }
    this.touch(e);
    return e;
  }

  /** Q45 45.16: held deliveries inside their 24-hour limit are sent again; older ones are given up. */
  private requeueHeld(m: Merchant, e: Endpoint): void {
    const now = this.now();
    for (const d of m.deliveries) {
      if (d.endpointId !== e.id || d.status !== "held") continue;
      if (d.expiresAt <= now) this.giveUp(d, now);
      else this.attempt(e, d, activeKey(e)?.id);
    }
  }

  // ------------------------------------------------------------- test events

  private sendTest(m: Merchant, merchantId: string, e: Endpoint): WebhookResult {
    if (!["pending_verification", "active", "suspended"].includes(e.status)) {
      throw conflict("Not allowed while the endpoint is in its current status.");
    }
    const d = this.testDelivery(m, merchantId, e, activeKey(e)?.id);
    return { status: 202, body: { object: "webhook_test_event", event_id: d.eventId, delivery_id: d.id } satisfies WireTestEvent };
  }

  private sendRollTest(m: Merchant, merchantId: string, e: Endpoint, keyId: string): WebhookResult {
    const k = e.keys.find((x) => x.id === keyId);
    if (!k) throw notFound();
    if (k.state !== "next") throw conflict("There is no next signing secret.");
    if (!["pending_verification", "active", "suspended"].includes(e.status)) {
      throw conflict("Not allowed while the endpoint is in its current status.");
    }
    const d = this.testDelivery(m, merchantId, e, k.id, k.id);
    return { status: 202, body: { object: "webhook_test_event", event_id: d.eventId, delivery_id: d.id } satisfies WireTestEvent };
  }

  private testDelivery(m: Merchant, merchantId: string, e: Endpoint, keyId: string | undefined, confirms?: string): Delivery {
    const now = this.now();
    const ev: Event = { id: `evt_${hex()}`, merchantId, type: TEST_EVENT_TYPE, simulated: true, occurredAt: now, createdAt: now,
      data: { object: "webhook_endpoint", id: e.id } };
    m.events.push(ev);
    const d: Delivery = { id: `dlv_${hex()}`, endpointId: e.id, eventId: ev.id, eventType: ev.type, kind: "test", status: "queued",
      expiresAt: now + DELIVERY_TTL, createdAt: now, attempts: [], ...(confirms ? { confirms } : {}) };
    m.deliveries.push(d);
    this.attempt(e, d, keyId);
    return d;
  }

  /** One simulated attempt and what follows it (internal/notify/domain/retry.go After). */
  private attempt(e: Endpoint, d: Delivery, keyId: string | undefined): void {
    const now = this.now();
    const answer = simulatedAnswer(e.host);
    d.attempts.push({ id: `dlat_${hex()}`, n: d.attempts.length + 1, ...(keyId ? { keyId } : {}), at: now, ...answer });
    delete d.nextAttemptAt;
    switch (answer.outcome) {
      case "acknowledged":
        d.status = "acknowledged"; d.completedAt = now;
        if (d.kind === "test") this.acknowledged(e, d, now);
        break;
      case "retryable": case "no_answer":
        d.status = "retry_scheduled"; d.nextAttemptAt = Math.min(now + MINUTE, d.expiresAt);
        break;
      default:
        d.status = "quarantined"; d.completedAt = now;
    }
  }

  private acknowledged(e: Endpoint, d: Delivery, now: number): void {
    if (d.confirms) {
      const k = e.keys.find((x) => x.id === d.confirms && x.state === "next");
      if (k) k.confirmed = true;
      return;
    }
    // Verified (Q45 45.5): a pending or suspended endpoint becomes active.
    if (["pending_verification", "suspended", "active"].includes(e.status) && (e.status !== "active" || !e.verified)) {
      e.status = "active"; e.verified = true; e.verifiedAt = now;
      this.touch(e);
    }
  }

  private giveUp(d: Delivery, now: number): void {
    d.status = "exhausted"; d.completedAt = now; delete d.nextAttemptAt;
  }

  // ---------------------------------------------------------- signing secrets

  private roll(e: Endpoint, body: unknown): WebhookResult {
    const b = body as { mode: "planned" | "emergency"; reason?: string };
    if (b.mode === "planned" && b.reason !== undefined) throw invalid("A reason is for an emergency roll only.", "reason");
    if (b.mode === "emergency" && !b.reason?.trim()) throw invalid("An emergency roll needs a reason.", "reason");
    if (e.status === "revoked") throw conflict("Not allowed while the endpoint is in its current status.");
    const now = this.now();
    const secret = newSecret();
    const id = `kid_${hex()}`;
    if (b.mode === "planned") {
      if (e.keys.some((k) => k.state === "next")) throw conflict("A roll is already waiting for confirmation.");
      e.keys.push({ id, state: "next", createdAt: now, expiresAt: now + ROLL_OVERLAP, confirmed: false });
    } else {
      // The reason is checked, not stored: audit entries hold no free text (Q45 45.L10).
      for (const k of e.keys) if (k.state === "active" || k.state === "next") { k.state = "revoked"; k.revokedAt = now; }
      e.keys.push({ id, state: "active", createdAt: now, activatedAt: now, confirmed: true });
    }
    const out: WireSecretIssued = { id, object: "webhook_signing_secret", endpoint_id: e.id, state: b.mode === "planned" ? "next" : "active", secret };
    return { status: 201, body: out };
  }

  private activate(e: Endpoint, keyId: string): WebhookResult {
    const k = e.keys.find((x) => x.id === keyId);
    if (!k) throw notFound();
    if (k.state !== "next") throw conflict("There is no next signing secret.");
    if (!k.confirmed) throw conflict("Send a test event signed with the next secret, and have it acknowledged, first.");
    const now = this.now();
    for (const x of e.keys) if (x.state === "active") { x.state = "retired"; x.retiredAt = now; }
    k.state = "active"; k.activatedAt = now; delete k.expiresAt;
    return { status: 200, body: wireKey(k) };
  }

  private revokeKey(e: Endpoint, keyId: string): WebhookResult {
    const k = e.keys.find((x) => x.id === keyId);
    if (!k) throw notFound();
    if (k.state !== "next" && k.state !== "retired") throw conflict("Not allowed for a signing secret in its current state.");
    k.state = "revoked"; k.revokedAt = this.now();
    return { status: 200, body: wireKey(k) };
  }

  // ------------------------------------------------------------------ resends

  /** internal/notify/app/resend.go resend. */
  private resend(m: Merchant, e: Endpoint, d: Delivery): WireResend {
    if (d.kind === "test" || !FINAL.includes(d.status)) {
      throw conflict("Only a finished event delivery with nothing else on its way can be resent.");
    }
    if (e.status !== "active") throw conflict("Not allowed while the endpoint is in its current status.");
    const same = m.deliveries.filter((x) => x.endpointId === e.id && x.eventId === d.eventId);
    if (same.some((x) => !FINAL.includes(x.status))) {
      throw conflict("Only a finished event delivery with nothing else on its way can be resent.");
    }
    if (same.filter((x) => x.kind === "resend").length >= MAX_RESENDS_PER_EVENT) throw conflict("The resend limit is reached.");
    const now = this.now();
    const r: Delivery = { id: `dlv_${hex()}`, endpointId: e.id, eventId: d.eventId, eventType: d.eventType, kind: "resend",
      resendOf: d.resendOf ?? d.id, status: "queued", expiresAt: now + DELIVERY_TTL, createdAt: now, attempts: [] };
    m.deliveries.push(r);
    this.attempt(e, r, activeKey(e)?.id);
    return { object: "webhook_resend", delivery_id: r.id, resend_of: d.id };
  }

  private bulkResend(m: Merchant, body: unknown): WebhookResult {
    const b = body as { endpoint_id: string; from: string; to: string };
    const from = Date.parse(b.from);
    const to = Date.parse(b.to);
    if (!(from < to) || to - from > MAX_BULK_RANGE) throw invalid("The range must be non-empty and at most 7 days.");
    const e = this.endpoint(m, b.endpoint_id);
    if (e.status !== "active") throw conflict("Not allowed while the endpoint is in its current status.");
    const candidates = m.deliveries.filter((d) => d.endpointId === e.id && d.kind === "event" && FINAL.includes(d.status)
      && d.createdAt >= from && d.createdAt < to
      && !m.deliveries.some((x) => x.endpointId === e.id && x.eventId === d.eventId && !FINAL.includes(x.status)));
    if (candidates.length > MAX_BULK_RESEND) throw conflict("The resend limit is reached.");
    const out: WireBulkResend = { object: "webhook_bulk_resend", queued: [], skipped: 0 };
    for (const d of candidates) {
      const resends = m.deliveries.filter((x) => x.endpointId === e.id && x.eventId === d.eventId && x.kind === "resend").length;
      if (resends >= MAX_RESENDS_PER_EVENT) out.skipped++;
      else out.queued.push(this.resend(m, e, d));
    }
    return { status: 202, body: out };
  }

  // ------------------------------------------------------------------ lookups

  private endpoint(m: Merchant, id: string | undefined): Endpoint {
    const e = m.endpoints.find((x) => x.id === id);
    if (!e) throw notFound();
    return e;
  }

  private delivery(m: Merchant, id: string | undefined): Delivery {
    const d = m.deliveries.find((x) => x.id === id);
    if (!d) throw notFound();
    return d;
  }

  private touch(e: Endpoint): void {
    e.version++;
    e.updatedAt = this.now();
  }

  private withTag(e: Endpoint): WebhookResult {
    return { status: 200, body: this.wire(e), etag: etag(e) };
  }

  private wire(e: Endpoint): WireEndpoint {
    return {
      id: e.id, object: "webhook_endpoint", merchant_id: e.merchantId, environment: "test", status: e.status, verified: e.verified,
      url_host: e.host, ...(e.description ? { description: e.description } : {}), enabled_events: [...e.events], api_version: API_VERSION,
      version: e.version, created_at: iso(e.createdAt), updated_at: iso(e.updatedAt),
      ...(e.verifiedAt ? { verified_at: iso(e.verifiedAt) } : {}), ...(e.deletedAt ? { deleted_at: iso(e.deletedAt) } : {}),
    };
  }

  private wireEvent(m: Merchant, e: Event): WireEvent {
    const body: Record<string, unknown> = {
      id: e.id, type: e.type, schema_version: SCHEMA_VERSION, api_version: API_VERSION, occurred_at: iso(e.occurredAt), environment: "test",
      ...(e.simulated ? { simulated: true } : {}), data: { ...e.data },
    };
    return {
      id: e.id, object: "event", type: e.type, schema_version: SCHEMA_VERSION, api_version: API_VERSION, environment: "test",
      simulated: e.simulated, occurred_at: iso(e.occurredAt), created_at: iso(e.createdAt), body,
      delivery_count: m.deliveries.filter((d) => d.eventId === e.id).length,
    };
  }

  // ------------------------------------------------------------------ seeding

  /**
   * A demo merchant (FIXTURE_IDS) starts with the same small, labelled TEST
   * history, made once in memory. Any other merchant, such as a sandbox made at
   * Register, starts empty: its endpoints and events are the person's own.
   */
  private merchant(id: string): Merchant {
    let m = this.merchants.get(id);
    if (!m) {
      m = DEMO_MERCHANTS.has(id) ? this.seed(id) : { endpoints: [], events: [], deliveries: [] };
      this.merchants.set(id, m);
    }
    return m;
  }

  private seed(merchantId: string): Merchant {
    const now = this.now();
    const s = (label: string) => seeded(`${merchantId}/${label}`);
    const slug = merchantId.slice(-6);
    const key = (label: string, at: number): Key => ({ id: `kid_${s(label)}`, state: "active", createdAt: at, activatedAt: at, confirmed: true });
    const orders: Endpoint = {
      id: `we_${s("orders")}`, merchantId, status: "active", verified: true, host: `orders-${slug}.example.com`, urlHash: s("orders-url"),
      description: "Order service", events: ["payment_intent.created", "payment_intent.authorization_confirmed", "payment_intent.outcome_unknown"],
      version: 3, createdAt: now - 20 * DAY, updatedAt: now - 19 * DAY, verifiedAt: now - 19 * DAY, keys: [key("orders-key", now - 20 * DAY)],
    };
    const ledger: Endpoint = {
      id: `we_${s("ledger")}`, merchantId, status: "disabled", verified: true, host: `ledger-sync-${slug}.example.com`, urlHash: s("ledger-url"),
      description: "Ledger sync (paused)", events: ["payment_intent.created", "payment_intent.outcome_unknown"],
      version: 4, createdAt: now - 12 * DAY, updatedAt: now - 8 * HOUR, verifiedAt: now - 11 * DAY, keys: [key("ledger-key", now - 12 * DAY)],
    };
    // No endpoint listens for capture_confirmed, so the events log shows "no endpoint listens".
    const m: Merchant = { endpoints: [orders, ledger], events: [], deliveries: [] };
    const types = AVAILABLE_EVENTS;
    for (let i = 0; i < 14; i++) {
      const at = now - (i * 5 + 1) * HOUR;
      const type = types[i % types.length] ?? "payment_intent.created";
      const ev: Event = { id: `evt_${s(`event-${i}`)}`, merchantId, type, simulated: false, occurredAt: at - 2_000, createdAt: at,
        data: { object: "payment_intent", id: `pi_${s(`pi-${Math.floor(i / 2)}`)}` } };
      m.events.push(ev);
      for (const e of [orders, ledger]) {
        if (!e.events.includes(type)) continue;
        const d: Delivery = { id: `dlv_${s(`delivery-${i}-${e.id}`)}`, endpointId: e.id, eventId: ev.id, eventType: type, kind: "event",
          status: "acknowledged", expiresAt: at + DELIVERY_TTL, createdAt: at, attempts: [] };
        const k = e.keys[0]?.id;
        const ok = (n: number, t: number): Attempt => ({ id: `dlat_${s(`a-${d.id}-${n}`)}`, n, ...(k ? { keyId: k } : {}), at: t, outcome: "acknowledged", httpStatus: 200 });
        const late = (n: number, t: number): Attempt => ({ id: `dlat_${s(`a-${d.id}-${n}`)}`, n, ...(k ? { keyId: k } : {}), at: t, outcome: "no_answer", transportError: "timeout" });
        if (e === ledger && at > now - 8 * HOUR) {
          d.status = "held"; // the endpoint was paused when the event came
        } else if (e === ledger) {
          d.attempts = [ok(1, at + 300)]; d.completedAt = at + 300;
        } else if (i === 0) {
          d.attempts = [late(1, at + 300), late(2, at + MINUTE + 300)];
          d.status = "retry_scheduled"; d.nextAttemptAt = at + 6 * MINUTE;
        } else if (i === 4) {
          d.attempts = [{ id: `dlat_${s(`a-${d.id}-1`)}`, n: 1, ...(k ? { keyId: k } : {}), at: at + 300, outcome: "rejected", httpStatus: 410 }];
          d.status = "quarantined"; d.completedAt = at + 300;
        } else if (i === 9) {
          d.attempts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => late(n, at + n * HOUR));
          d.status = "exhausted"; d.completedAt = at + DELIVERY_TTL;
        } else {
          d.attempts = [ok(1, at + 300)]; d.completedAt = at + 300;
        }
        m.deliveries.push(d);
      }
    }
    return m;
  }
}

function urlOf(body: unknown): string {
  return typeof (body as { url?: unknown } | undefined)?.url === "string" ? (body as { url: string }).url : "";
}

/** Only available catalog entries may be subscribed to; unavailable ones are refused, not stored. */
function checkEvents(names: string[]): string[] {
  for (const n of names) {
    const entry = CATALOG.find((e) => e.name === n);
    if (!entry) throw invalid(`${n} is not a known event type.`, "enabled_events");
    if (entry.reason) throw invalid(`${n} is not available yet: ${entry.reason}`, "enabled_events");
  }
  return [...new Set(names)];
}

/** A whsec_ secret of 256 random bits (Q45 45.12), base64url without padding: 43 characters. */
function newSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

function activeKey(e: Endpoint): Key | undefined {
  return e.keys.find((k) => k.state === "active");
}

function etag(e: Endpoint): string {
  return `"webhook-endpoint-v${e.version}"`;
}

function newest<T extends { createdAt: number; id: string }>(a: T, b: T): number {
  return b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1);
}

/** Keyset paging as internal/notify/app/reads.go: limit 1 to 100 (0 means the default, 45.L12), newest first. */
function page<T extends { id: string }>(rows: T[], q: WebhookRequest["query"], prefix: string): { data: T[]; has_more: boolean } {
  const limit = q.limit === undefined || q.limit === 0 ? DEFAULT_PAGE : q.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw invalid(`limit must be 1 to ${MAX_PAGE}.`, "limit");
  let from = 0;
  if (q.starting_after !== undefined) {
    if (!q.starting_after.startsWith(prefix)) throw invalid(`starting_after must be a ${prefix} ID.`, "starting_after");
    const at = rows.findIndex((r) => r.id === q.starting_after);
    from = at < 0 ? rows.length : at + 1;
  }
  const data = rows.slice(from, from + limit);
  return { data, has_more: from + limit < rows.length };
}

function wireKey(k: Key): WireSecret {
  return {
    id: k.id, object: "webhook_signing_secret", state: k.state, created_at: iso(k.createdAt),
    ...(k.activatedAt ? { activated_at: iso(k.activatedAt) } : {}), ...(k.retiredAt ? { retired_at: iso(k.retiredAt) } : {}),
    ...(k.revokedAt ? { revoked_at: iso(k.revokedAt) } : {}), ...(k.expiresAt ? { expires_at: iso(k.expiresAt) } : {}),
  };
}

function wireDelivery(d: Delivery, withAttempts: boolean): WireDelivery {
  const last = d.attempts[d.attempts.length - 1];
  return {
    id: d.id, object: "webhook_delivery", endpoint_id: d.endpointId, event_id: d.eventId, event_type: d.eventType, kind: d.kind,
    ...(d.resendOf ? { resend_of: d.resendOf } : {}), status: d.status, attempt_count: d.attempts.length,
    ...(last ? { last_outcome: last.outcome } : {}), ...(d.nextAttemptAt ? { next_attempt_at: iso(d.nextAttemptAt) } : {}),
    expires_at: iso(d.expiresAt), created_at: iso(d.createdAt), ...(d.completedAt ? { completed_at: iso(d.completedAt) } : {}),
    ...(withAttempts ? { attempts: d.attempts.map(wireAttempt) } : {}),
  };
}

function wireAttempt(a: Attempt): WireAttempt {
  return {
    id: a.id, object: "webhook_attempt", attempt_number: a.n, ...(a.keyId ? { signing_secret_id: a.keyId, signed_at: iso(a.at) } : {}),
    started_at: iso(a.at), finished_at: iso(a.at + simulatedMs(a)), outcome: a.outcome,
    ...(a.httpStatus ? { http_status: a.httpStatus } : {}), ...(a.transportError ? { transport_error: a.transportError } : {}),
  };
}

/** An answer as recorded for a replay: a signing secret is shown once, never again (Q45 45.12). */
function withoutSecret(body: unknown): unknown {
  if (!body || typeof body !== "object") return body;
  const b = body as Record<string, unknown>;
  if (b.object === "webhook_signing_secret" && "secret" in b) {
    const { secret: _drop, ...rest } = b;
    return rest;
  }
  if (b.object === "webhook_endpoint_created" && b.signing_secret) {
    return { ...b, signing_secret: withoutSecret(b.signing_secret) };
  }
  return body;
}
