import type { Principal, SessionUser } from "../authorization/principal.js";
import type { Config } from "../config.js";
import type { IdentityProvider } from "../integrations/oidc.js";
import { FixtureWebhooks } from "./fixture.js";
import { GatewayWebhooks } from "./gateway.js";

/** The `webhooks` operations of api/openapi/public.v1.yaml, by operationId. */
export const OPERATIONS = [
  "listWebhookEventTypes", "validateWebhookEndpointUrl", "createWebhookEndpoint", "listWebhookEndpoints", "getWebhookEndpoint",
  "updateWebhookEndpoint", "deleteWebhookEndpoint", "disableWebhookEndpoint", "enableWebhookEndpoint", "sendWebhookTestEvent",
  "listWebhookSigningSecrets", "rollWebhookSigningSecret", "sendWebhookRollTestEvent", "activateWebhookSigningSecret",
  "revokeWebhookSigningSecret", "listWebhookDeliveries", "resendWebhookDeliveries", "getWebhookDelivery", "resendWebhookDelivery",
  "listWebhookEvents", "getWebhookEvent",
] as const;
export type Operation = (typeof OPERATIONS)[number];

/** Who is asking. The routes have already checked the merchant, the permission and step-up. */
export interface Caller {
  principal: Principal;
  /** For the gateway client only: the user's own access token is read from it, never logged. */
  user: SessionUser;
  requestId: string;
}

/** One checked request, in the contract's terms. */
export interface WebhookRequest {
  op: Operation;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** The contract path below /v1, e.g. /merchants/mer_…/webhook_endpoints. */
  path: string;
  merchantId?: string;
  params: Record<string, string>;
  query: { limit?: number; starting_after?: string; confirm_host?: string };
  body?: unknown;
  /** The caller's Idempotency-Key, a quoted UUID (04-08). */
  idempotencyKey?: string;
  ifMatch?: string;
}

/** The contract answer: status and JSON body, plus the endpoint's ETag where the contract sends one. */
export interface WebhookResult {
  status: number;
  body: unknown;
  etag?: string;
}

/** The windows the delivery summary covers: 24 hourly buckets, or 7 daily ones (UTC). */
export const SUMMARY_WINDOWS = ["24h", "7d"] as const;
export type SummaryWindow = (typeof SUMMARY_WINDOWS)[number];

/** An attempt's result, in the three groups the console charts. "No answer yet" is never counted as refused. */
export interface SummaryCounts { delivered: number; refused: number; no_answer: number }

/**
 * An endpoint's delivery attempts over a window, for the endpoint page's
 * charts. Console-only: the public API has no such operation yet (OPEN_QUESTIONS
 * Q45 45.L13), so the gateway backend does not offer it. Response times are of
 * attempts that got an answer; an attempt with no answer is counted, not timed.
 */
export interface DeliverySummary extends SummaryCounts {
  object: "webhook_delivery_summary";
  endpoint_id: string;
  window: SummaryWindow;
  from: string;
  to: string;
  /** True in TEST fixtures: the attempts and their times are simulated. */
  simulated: boolean;
  buckets: (SummaryCounts & { start: string })[];
  response_time_ms: { answered: number; typical?: number; p95?: number; slowest?: number };
  /** How long Zoiko Pay waits for an answer before it counts as none. */
  timeout_ms: number;
}

/**
 * The console's view of merchant webhooks (Q45 phase 3). Two implementations:
 * TEST fixtures shaped exactly like the contract (the default until ADR 0009),
 * and the Go API through the gateway. Errors are AppErrors.
 */
export interface WebhooksBackend {
  readonly mode: "fixture" | "gateway";
  handle(caller: Caller, req: WebhookRequest): Promise<WebhookResult>;
  /** The delivery summary (console-only; see DeliverySummary). Absent where the backend cannot give it. */
  summary?(caller: Caller, merchantId: string, endpointId: string, window: SummaryWindow): Promise<DeliverySummary>;
}

export function webhooksBackendFor(config: Config, idp: Pick<IdentityProvider, "refresh">, now: () => number): WebhooksBackend | undefined {
  switch (config.webhooksBackend) {
    case "fixture":
      // loadConfig refuses fixtures in production; fail closed here too: no routes at all.
      return config.production ? undefined : new FixtureWebhooks({ now });
    case "gateway":
      return new GatewayWebhooks({ baseUrl: config.gatewayUrl, idp, now });
    default:
      return undefined;
  }
}
