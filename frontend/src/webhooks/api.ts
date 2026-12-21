import { request } from "../services/http";
import type { Envelope } from "../types/api";

/**
 * Merchant webhooks (OPEN_QUESTIONS Q45 phase 3): the console backend's
 * /api/v1 webhook routes, which return the OpenAPI contract's bodies
 * (api/openapi/public.v1.yaml, `webhooks` tag) inside the usual envelope.
 * No response carries a full endpoint URL; a signing secret appears only in
 * the create and roll answers.
 */
export type EndpointStatus = "pending_verification" | "active" | "disabled" | "suspended" | "revoked";
export type SecretState = "next" | "active" | "retired" | "revoked";
export type DeliveryStatus = "queued" | "leased" | "acknowledged" | "retry_scheduled" | "quarantined" | "exhausted" | "held";
export type AttemptOutcome = "acknowledged" | "retryable" | "no_answer" | "redirect_refused" | "rejected" | "egress_blocked";

export interface WebhookContext {
  mode: "fixture" | "gateway"; simulated: boolean; environment: "TEST" | "LIVE"; can_manage: boolean; step_up_fresh: boolean;
  /** False until the person's email is verified; their own sandbox's webhooks can't be changed before that (as its API keys). */
  email_verified?: boolean;
  /** `own_sandbox`: the sandbox the person made at Register. */
  merchants: { id: string; display_name: string; own_sandbox?: boolean }[];
}
export interface EventType {
  name: string; group: string; object_type: string; meaning: string; not_meaning: string; available: boolean;
  unavailable_reason?: string; schema_version: string;
}
export interface UrlCheck { allowed: boolean; host?: string; reason?: string }
export interface Endpoint {
  id: string; merchant_id: string; environment: "test" | "live"; status: EndpointStatus; verified: boolean; url_host: string;
  local_test?: boolean; description?: string; enabled_events: string[]; api_version: string; version: number;
  created_at: string; updated_at: string; verified_at?: string; deleted_at?: string;
}
export interface SecretIssued { id: string; endpoint_id: string; state: "next" | "active"; secret?: string }
export interface EndpointCreated { endpoint: Endpoint; signing_secret?: SecretIssued }
export interface Secret { id: string; state: SecretState; created_at: string; activated_at?: string; retired_at?: string; revoked_at?: string; expires_at?: string }
export interface TestEvent { event_id: string; delivery_id: string }
export interface Attempt {
  id: string; attempt_number: number; signing_secret_id?: string; signed_at?: string; started_at: string; finished_at: string;
  outcome: AttemptOutcome; http_status?: number; transport_error?: "timeout" | "connect" | "tls" | "unsafe";
}
export interface Delivery {
  id: string; endpoint_id: string; event_id: string; event_type?: string; kind: "event" | "test" | "resend"; resend_of?: string;
  status: DeliveryStatus; attempt_count: number; last_outcome?: AttemptOutcome; next_attempt_at?: string; expires_at: string;
  created_at: string; completed_at?: string; attempts?: Attempt[];
}
export interface Resend { delivery_id: string; resend_of: string }
export interface BulkResend { queued: Resend[]; skipped: number }
export interface WebhookEvent {
  id: string; type: string; schema_version: string; api_version: string; environment: "test" | "live"; simulated: boolean;
  occurred_at: string; created_at: string; body: Record<string, unknown>; delivery_count: number;
}
export interface List<T> { data: T[]; has_more?: boolean }
export type SummaryWindow = "24h" | "7d";
export interface SummaryCounts { delivered: number; refused: number; no_answer: number }
/** The endpoint page's charts (console-only, Q45 45.L13): attempts per hour or day, and response times of answers only. */
export interface DeliverySummary extends SummaryCounts {
  endpoint_id: string; window: SummaryWindow; from: string; to: string; simulated: boolean;
  buckets: (SummaryCounts & { start: string })[];
  response_time_ms: { answered: number; typical?: number; p95?: number; slowest?: number };
  timeout_ms: number;
}

/** A new Idempotency-Key (04-08): a quoted UUID. Make one per user action and reuse it to retry that action. */
export const newKey = () => `"${crypto.randomUUID()}"`;

const enc = encodeURIComponent;
const m = (merchant: string) => `/api/v1/merchants/${enc(merchant)}`;
const post = <T>(path: string, key: string, body?: unknown) => request<T>("POST", path, body, undefined, { "Idempotency-Key": key });

export const webhooks = {
  context: (signal?: AbortSignal) => request<WebhookContext>("GET", "/api/v1/webhooks/context", undefined, signal),
  eventTypes: (signal?: AbortSignal) => request<List<EventType>>("GET", "/api/v1/event_types", undefined, signal),
  checkUrl: (merchant: string, url: string, key: string) => post<UrlCheck>(`${m(merchant)}/webhook_endpoints/validate`, key, { url }),
  create: (merchant: string, body: { url: string; description?: string; enabled_events: string[] }, key: string) =>
    post<EndpointCreated>(`${m(merchant)}/webhook_endpoints`, key, body),
  endpoints: (merchant: string, signal?: AbortSignal) => request<List<Endpoint>>("GET", `${m(merchant)}/webhook_endpoints`, undefined, signal),
  endpoint: (merchant: string, id: string, signal?: AbortSignal) => request<Endpoint>("GET", `${m(merchant)}/webhook_endpoints/${enc(id)}`, undefined, signal),
  update: (merchant: string, id: string, version: number, body: { url?: string; description?: string; enabled_events?: string[] }) =>
    request<Endpoint>("PATCH", `${m(merchant)}/webhook_endpoints/${enc(id)}`, body, undefined, { "If-Match": `"webhook-endpoint-v${version}"` }),
  remove: (merchant: string, id: string, confirmHost: string) =>
    request<Endpoint>("DELETE", `${m(merchant)}/webhook_endpoints/${enc(id)}?confirm_host=${enc(confirmHost)}`),
  disable: (merchant: string, id: string, key: string) => post<Endpoint>(`${m(merchant)}/webhook_endpoints/${enc(id)}/disable`, key),
  enable: (merchant: string, id: string, key: string) => post<Endpoint>(`${m(merchant)}/webhook_endpoints/${enc(id)}/enable`, key),
  sendTest: (merchant: string, id: string, key: string) => post<TestEvent>(`${m(merchant)}/webhook_endpoints/${enc(id)}/test_events`, key),
  secrets: (merchant: string, id: string, signal?: AbortSignal) =>
    request<List<Secret>>("GET", `${m(merchant)}/webhook_endpoints/${enc(id)}/signing_secrets`, undefined, signal),
  roll: (merchant: string, id: string, body: { mode: "planned" | "emergency"; reason?: string }, key: string) =>
    post<SecretIssued>(`${m(merchant)}/webhook_endpoints/${enc(id)}/signing_secrets`, key, body),
  sendRollTest: (merchant: string, id: string, secret: string, key: string) =>
    post<TestEvent>(`${m(merchant)}/webhook_endpoints/${enc(id)}/signing_secrets/${enc(secret)}/test_events`, key),
  activate: (merchant: string, id: string, secret: string, key: string) =>
    post<Secret>(`${m(merchant)}/webhook_endpoints/${enc(id)}/signing_secrets/${enc(secret)}/activate`, key),
  revoke: (merchant: string, id: string, secret: string, key: string) =>
    post<Secret>(`${m(merchant)}/webhook_endpoints/${enc(id)}/signing_secrets/${enc(secret)}/revoke`, key),
  deliveries: (merchant: string, id: string, q: { limit?: number; startingAfter?: string } = {}, signal?: AbortSignal) => {
    const p = new URLSearchParams();
    if (q.limit) p.set("limit", String(q.limit));
    if (q.startingAfter) p.set("starting_after", q.startingAfter);
    return request<List<Delivery>>("GET", `${m(merchant)}/webhook_endpoints/${enc(id)}/deliveries${p.size ? `?${p}` : ""}`, undefined, signal);
  },
  delivery: (merchant: string, id: string, signal?: AbortSignal) => request<Delivery>("GET", `${m(merchant)}/webhook_deliveries/${enc(id)}`, undefined, signal),
  resend: (merchant: string, id: string, key: string) => post<Resend>(`${m(merchant)}/webhook_deliveries/${enc(id)}/resend`, key),
  bulkResend: (merchant: string, body: { endpoint_id: string; from: string; to: string }, key: string) =>
    post<BulkResend>(`${m(merchant)}/webhook_deliveries/resend`, key, body),
  events: (merchant: string, q: { limit?: number; startingAfter?: string } = {}, signal?: AbortSignal) => {
    const p = new URLSearchParams();
    if (q.limit) p.set("limit", String(q.limit));
    if (q.startingAfter) p.set("starting_after", q.startingAfter);
    return request<List<WebhookEvent>>("GET", `${m(merchant)}/events${p.size ? `?${p}` : ""}`, undefined, signal);
  },
  event: (merchant: string, id: string, signal?: AbortSignal) => request<WebhookEvent>("GET", `${m(merchant)}/events/${enc(id)}`, undefined, signal),
  summary: (merchant: string, id: string, window: SummaryWindow, signal?: AbortSignal) =>
    request<DeliverySummary>("GET", `${m(merchant)}/webhook_endpoints/${enc(id)}/delivery_summary?window=${window}`, undefined, signal),
} satisfies Record<string, (...args: never[]) => Promise<Envelope<unknown>>>;
