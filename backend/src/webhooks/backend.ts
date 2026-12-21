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

/**
 * The console's view of merchant webhooks (Q45 phase 3). Two implementations:
 * TEST fixtures shaped exactly like the contract (the default until ADR 0009),
 * and the Go API through the gateway. Errors are AppErrors.
 */
export interface WebhooksBackend {
  readonly mode: "fixture" | "gateway";
  handle(caller: Caller, req: WebhookRequest): Promise<WebhookResult>;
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
