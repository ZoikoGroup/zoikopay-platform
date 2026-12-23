/**
 * Merchant webhooks (OPEN_QUESTIONS Q45, phase 3): the wire shapes of the
 * `webhooks` operations in api/openapi/public.v1.yaml, snake_case as on the
 * wire. The console passes them through unchanged, so switching from TEST
 * fixtures to the Go API (ADR 0009, commit 17) is configuration, not a rewrite.
 * test/webhooksContract.test.ts checks every fixture answer against the schemas.
 *
 * No response carries a full endpoint URL (only `url_host`), and a signing
 * secret appears only in the create and roll answers, once.
 */

export type EndpointStatus = "pending_verification" | "active" | "disabled" | "suspended" | "revoked";
export type SecretState = "next" | "active" | "retired" | "revoked";
export type DeliveryStatus = "queued" | "leased" | "acknowledged" | "retry_scheduled" | "quarantined" | "exhausted" | "held";
export type AttemptOutcome = "acknowledged" | "retryable" | "no_answer" | "redirect_refused" | "rejected" | "egress_blocked";

export interface WireEventType {
  object: "webhook_event_type"; name: string; group: string; object_type: string; meaning: string; not_meaning: string;
  available: boolean; unavailable_reason?: string; schema_version: string;
}
export interface WireUrlCheck { object: "webhook_url_check"; allowed: boolean; host?: string; reason?: string }
export interface WireEndpoint {
  id: string; object: "webhook_endpoint"; merchant_id: string; environment: "test" | "live"; status: EndpointStatus;
  verified: boolean; url_host: string; local_test?: boolean; description?: string; enabled_events: string[];
  api_version: string; version: number; created_at: string; updated_at: string; verified_at?: string; deleted_at?: string;
}
export interface WireSecretIssued { id: string; object: "webhook_signing_secret"; endpoint_id: string; state: "next" | "active"; secret?: string }
export interface WireEndpointCreated { object: "webhook_endpoint_created"; endpoint: WireEndpoint; signing_secret?: WireSecretIssued }
export interface WireSecret {
  id: string; object: "webhook_signing_secret"; state: SecretState; created_at: string;
  activated_at?: string; retired_at?: string; revoked_at?: string; expires_at?: string;
}
export interface WireTestEvent { object: "webhook_test_event"; event_id: string; delivery_id: string }
export interface WireAttempt {
  id: string; object: "webhook_attempt"; attempt_number: number; signing_secret_id?: string; signed_at?: string;
  started_at: string; finished_at: string; outcome: AttemptOutcome; http_status?: number;
  transport_error?: "timeout" | "connect" | "tls" | "unsafe"; connected_ip?: string;
}
export interface WireDelivery {
  id: string; object: "webhook_delivery"; endpoint_id: string; event_id: string; event_type?: string;
  kind: "event" | "test" | "resend"; resend_of?: string; status: DeliveryStatus; attempt_count: number;
  last_outcome?: AttemptOutcome; next_attempt_at?: string; expires_at: string; created_at: string; completed_at?: string;
  attempts?: WireAttempt[];
}
export interface WireResend { object: "webhook_resend"; delivery_id: string; resend_of: string }
export interface WireBulkResend { object: "webhook_bulk_resend"; queued: WireResend[]; skipped: number }
export interface WireEvent {
  id: string; object: "event"; type: string; schema_version: string; api_version: string; environment: "test" | "live";
  simulated: boolean; occurred_at: string; created_at: string; body: Record<string, unknown>; delivery_count: number;
}
export interface WireList<T> { object: "list"; data: T[]; has_more?: boolean }

/** The provisional test event type (Q45 45.9), as internal/notify/domain/event.go. */
export const TEST_EVENT_TYPE = "webhook_endpoint.test";
export const SCHEMA_VERSION = "1.0";
/** The placeholder API version stamped on endpoints and events (Q45 45.L7). */
export const API_VERSION = "2026-12-19";

interface CatalogEntry { name: string; group: string; object: string; meaning: string; notMeaning: string; reason?: string }
const pi = (name: string, group: string, meaning: string, notMeaning: string): CatalogEntry =>
  ({ name, group, object: "payment_intent", meaning, notMeaning });
const later = (name: string, group: string, reason: string): CatalogEntry => ({ name, group, object: "", meaning: "", notMeaning: "", reason });

/**
 * The event catalogue proposal (Q45 45.L1), in the order and wording of
 * internal/notify/domain/catalog.go. webhooksContract.test.ts keeps the two equal.
 */
export const CATALOG: readonly CatalogEntry[] = [
  pi("payment_intent.created", "Intent", "The payment request was accepted.", "Nothing has reached a provider yet."),
  pi("payment_intent.authorization_confirmed", "Provider result", "The provider confirmed the authorization.", "The money is not captured yet."),
  pi("payment_intent.capture_confirmed", "Provider result", "The provider confirmed the capture.", "The money is not settled yet."),
  pi("payment_intent.outcome_unknown", "Provider result", "The provider's answer is not known yet.",
    "Not a failure: do not retry or cancel; wait for the next event or check the API."),
  later("payment_intent.failed", "Provider result", "No internal event yet (OPEN_QUESTIONS Q30)."),
  later("payment_intent.canceled", "Provider result", "No internal event yet (OPEN_QUESTIONS Q30)."),
  later("payment_intent.expired", "Provider result", "No internal event yet (OPEN_QUESTIONS Q30)."),
  later("refund.requested", "Refunds", "Refunds are not built yet."),
  later("refund.confirmed", "Refunds", "Refunds are not built yet."),
  later("dispute.opened", "Disputes", "Disputes are not built yet."),
  later("dispute.closed", "Disputes", "Disputes are not built yet."),
  later("payout.requested", "Payouts", "Payouts come later."),
  later("payout.sent", "Payouts", "Payouts come later."),
  later("payout.failed", "Payouts", "Payouts come later."),
  later("payout.outcome_unknown", "Payouts", "Payouts come later."),
  later("account_application.submitted", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
  later("account_application.information_required", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
  later("account_application.approved", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
  later("account_application.rejected", "Onboarding", "Wording pending Compliance (OPEN_QUESTIONS Q45 45.L4)."),
];

export const AVAILABLE_EVENTS = CATALOG.filter((e) => !e.reason).map((e) => e.name);

export function eventTypeList(): WireList<WireEventType> {
  return {
    object: "list",
    data: CATALOG.map((e) => ({
      object: "webhook_event_type", name: e.name, group: e.group, object_type: e.object, meaning: e.meaning,
      not_meaning: e.notMeaning, available: !e.reason, ...(e.reason ? { unavailable_reason: e.reason } : {}), schema_version: SCHEMA_VERSION,
    })),
  };
}

/** The one public reason for a refused URL (internal/notify/http/handler.go): it never says what a host resolved to. */
export const URL_REFUSED = "The URL is not allowed: use https on an allowed port, with no credentials or fragment, " +
  "on a host whose every address is public.";

/** Special-use and internal names (internal/notify/domain/egress.go). */
const BLOCKED_SUFFIXES = ["localhost", "local", "localdomain", "internal", "intranet", "lan", "home.arpa", "arpa",
  "onion", "test", "invalid", "example"];

/**
 * The URL rules that need no network, as internal/notify/domain/egress.go:
 * https on port 443, no user information or fragment, a lower-case LDH host
 * name with at least two labels, not numeric, not an IP literal, not a
 * special-use name. Returns the host, or undefined when refused. The DNS and
 * address checks run in Go only; TEST fixtures never resolve or call a host.
 */
export function checkUrl(raw: string): string | undefined {
  const r = urlRules(raw);
  return r && "host" in r ? r.host : undefined;
}

/**
 * Why a URL is refused, as internal/notify/http/handler.go says it. A reserved
 * name (.test, .example, .local, .internal and the like) is decided from the
 * URL alone, before any lookup, so it is named; every other refusal keeps
 * URL_REFUSED.
 */
export function urlRefusal(raw: string): string {
  const r = urlRules(raw);
  if (!r || !("reserved" in r)) return URL_REFUSED;
  const what = r.exact ? `${r.reserved} is a reserved name and never reaches` : `names ending in .${r.reserved} are reserved and never reach`;
  return `The URL is not allowed: ${what} the public internet. Use your server's public host name.`;
}

function urlRules(raw: string): { host: string } | { reserved: string; exact: boolean } | undefined {
  if (raw.length < 9 || raw.length > 2048 || /\s/.test(raw)) return undefined;
  let u: URL;
  try { u = new URL(raw); } catch { return undefined; }
  if (u.protocol !== "https:" || u.username || u.password || raw.includes("#")) return undefined;
  if (u.port && u.port !== "443") return undefined;
  const host = u.hostname;
  if (!host || host.length > 253 || /[:[\]%]/.test(host)) return undefined;
  const labels = host.split(".");
  if (labels.length < 2) return undefined;
  if (labels.some((l) => !l || l.length > 63 || l.startsWith("-") || l.endsWith("-") || !/^[a-z0-9-]+$/.test(l))) return undefined;
  const last = labels[labels.length - 1] ?? "";
  if (last.startsWith("0x") || /^[0-9]+$/.test(last)) return undefined;
  const reserved = BLOCKED_SUFFIXES.find((s) => host === s || host.endsWith(`.${s}`));
  if (reserved) return { reserved, exact: host === reserved };
  return { host };
}
