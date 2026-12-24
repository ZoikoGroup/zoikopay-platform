import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import type { Persona } from "../authorization/permissions.js";
import { inScope } from "../authorization/policy.js";
import type { Principal, SessionUser } from "../authorization/principal.js";
import { ok } from "../controllers/respond.js";
import { requireAny } from "../middleware/auth.js";
import { stepUpFresh } from "../screens/store.js";
import type { Services } from "../services/context.js";
import { recheckEmail } from "../services/onboarding.js";
import { AppError, errors } from "../types/errors.js";
import { SUMMARY_WINDOWS, type Caller, type Operation, type SummaryWindow, type WebhookRequest, type WebhooksBackend } from "./backend.js";

/**
 * Merchant webhooks in the console (OPEN_QUESTIONS Q45, phase 3). The paths
 * mirror the `webhooks` operations of api/openapi/public.v1.yaml below
 * /api/v1, and the answers are the contract's bodies inside the console
 * envelope, labelled `source: "fixture"` in fixture mode.
 *
 * Deny by default, checked here before the backend is called:
 * - viewing needs the Developers area (MDEV, MOWN, MOPS, MFIN; 45.L9);
 * - the merchant must be in the caller's scope, else 404 (never "forbidden",
 *   so other merchants' IDs are not confirmed);
 * - managing needs MDEV or MOWN (02-02 WEBHOOK.CONFIG.UPDATE; MOWN is 45.L8);
 * - on the caller's own sandbox made at Register, managing also needs a
 *   verified email, as its API keys do (Q42). Business verification is not
 *   needed in TEST; LIVE stays refused;
 * - an emergency roll, deleting an endpoint and a bulk resend need a password
 *   re-entry within 5 minutes (step-up), as the other console screens.
 * The Developer Hub's old webhook records (ZP-BRW-013) and their TEST sender
 * stay in the backend until ADR 0009; the console no longer shows them.
 *
 * One read-only route is the console's own, not the contract's: an endpoint's
 * delivery summary for its charts (GET …/webhook_endpoints/:id/delivery_summary,
 * Q45 45.L13). It has the same checks as viewing; where the backend cannot give
 * it (the gateway, until the public API has it) it answers 404 "Not available yet".
 */
export const MANAGE_PERSONAS: readonly Persona[] = ["MDEV", "MOWN"];

const ID = {
  merchant_id: /^mer_[0-9a-f]{32}$/, endpoint_id: /^we_[0-9a-f]{32}$/, delivery_id: /^dlv_[0-9a-f]{32}$/,
  event_id: /^evt_[0-9a-f]{32}$/, signing_secret_id: /^kid_[0-9a-f]{32}$/,
} as const;
const IDEMPOTENCY_KEY = /^"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"$/;

const eventName = z.string().regex(/^[a-z][a-z_]{0,47}(\.[a-z][a-z_]{0,47}){1,3}$/);
const url = z.string().min(9).max(2048).regex(/^https?:\/\/\S+$/);
const events = z.array(eventName).max(50).refine((a) => new Set(a).size === a.length, "must not repeat");
const BODIES = {
  urlCheck: z.strictObject({ url }),
  create: z.strictObject({ url, description: z.string().max(200).optional(), enabled_events: events.optional() }),
  update: z.strictObject({ url: url.optional(), description: z.string().max(200).optional(), enabled_events: events.optional() }),
  roll: z.strictObject({ mode: z.enum(["planned", "emergency"]), reason: z.string().max(200).optional() }),
  bulk: z.strictObject({ endpoint_id: z.string().regex(ID.endpoint_id), from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }),
};

interface Route {
  op: Operation;
  method: WebhookRequest["method"];
  /** Express path below /api/v1, also the contract path. */
  path: string;
  manage?: boolean;
  /** Needs an Idempotency-Key (04-08). */
  key?: boolean;
  body?: keyof typeof BODIES;
  stepUp?: (body: unknown) => boolean;
  /** The record an audit entry names (an ID, never a URL or secret). */
  resource?: string;
}

const M = "/merchants/:merchant_id";
const E = `${M}/webhook_endpoints/:endpoint_id`;
const K = `${E}/signing_secrets/:signing_secret_id`;
const always = () => true;
export const ROUTES: readonly Route[] = [
  { op: "listWebhookEventTypes", method: "GET", path: "/event_types" },
  { op: "validateWebhookEndpointUrl", method: "POST", path: `${M}/webhook_endpoints/validate`, manage: true, key: true, body: "urlCheck" },
  { op: "createWebhookEndpoint", method: "POST", path: `${M}/webhook_endpoints`, manage: true, key: true, body: "create" },
  { op: "listWebhookEndpoints", method: "GET", path: `${M}/webhook_endpoints` },
  { op: "getWebhookEndpoint", method: "GET", path: E },
  { op: "updateWebhookEndpoint", method: "PATCH", path: E, manage: true, body: "update", resource: "endpoint_id" },
  { op: "deleteWebhookEndpoint", method: "DELETE", path: E, manage: true, stepUp: always, resource: "endpoint_id" },
  { op: "disableWebhookEndpoint", method: "POST", path: `${E}/disable`, manage: true, key: true, resource: "endpoint_id" },
  { op: "enableWebhookEndpoint", method: "POST", path: `${E}/enable`, manage: true, key: true, resource: "endpoint_id" },
  { op: "sendWebhookTestEvent", method: "POST", path: `${E}/test_events`, manage: true, key: true, resource: "endpoint_id" },
  { op: "listWebhookSigningSecrets", method: "GET", path: `${E}/signing_secrets` },
  { op: "rollWebhookSigningSecret", method: "POST", path: `${E}/signing_secrets`, manage: true, key: true, body: "roll",
    stepUp: (b) => (b as { mode?: string }).mode === "emergency", resource: "endpoint_id" },
  { op: "sendWebhookRollTestEvent", method: "POST", path: `${K}/test_events`, manage: true, key: true, resource: "signing_secret_id" },
  { op: "activateWebhookSigningSecret", method: "POST", path: `${K}/activate`, manage: true, key: true, resource: "signing_secret_id" },
  { op: "revokeWebhookSigningSecret", method: "POST", path: `${K}/revoke`, manage: true, key: true, resource: "signing_secret_id" },
  { op: "listWebhookDeliveries", method: "GET", path: `${E}/deliveries` },
  { op: "resendWebhookDeliveries", method: "POST", path: `${M}/webhook_deliveries/resend`, manage: true, key: true, body: "bulk", stepUp: always },
  { op: "getWebhookDelivery", method: "GET", path: `${M}/webhook_deliveries/:delivery_id` },
  { op: "resendWebhookDelivery", method: "POST", path: `${M}/webhook_deliveries/:delivery_id/resend`, manage: true, key: true, resource: "delivery_id" },
  { op: "listWebhookEvents", method: "GET", path: `${M}/events` },
  { op: "getWebhookEvent", method: "GET", path: `${M}/events/:event_id` },
];

/** The merchants whose webhooks the caller may see: fixture merchants in scope, and their own TEST sandbox (Q42). */
export function webhookMerchants(s: Services, p: Principal): { id: string; displayName: string }[] {
  const out: { id: string; displayName: string }[] = [];
  try {
    for (const m of s.data.merchants(p.environment)) {
      if (inScope(p, { ...m, merchantId: m.id })) out.push({ id: m.id, displayName: m.displayName });
    }
  } catch {
    // LIVE has no data source: no merchants.
  }
  const sandbox = s.onboarding.sandboxFor(p.sub);
  if (sandbox && p.environment === "TEST" && p.scope.environments.includes("TEST") && p.scope.tenantIds.includes(sandbox.tenantId)
    && (p.scope.merchantIds === "*" || p.scope.merchantIds.includes(sandbox.merchantId)) && !out.some((m) => m.id === sandbox.merchantId)) {
    out.push({ id: sandbox.merchantId, displayName: sandbox.businessName });
  }
  return out;
}

export const canManageWebhooks = (p: Principal) => p.personas.some((x) => MANAGE_PERSONAS.includes(x));

export function webhookRoutes(s: Services, backend: WebhooksBackend): Router {
  const r = Router();
  const view = requireAny(s, "area.developers");
  const source = backend.mode === "fixture" ? "fixture" : "live-service";

  // What the screens need first: which merchants, whether the caller may change anything, and the mode.
  r.get("/webhooks/context", view, async (req, res, next) => {
    try {
      const p = principalOf(req);
      const user = sessionUser(req);
      const own = s.onboarding.sandboxFor(p.sub)?.merchantId;
      if (own) await recheckEmail(s, user);
      ok(req, res, {
        mode: backend.mode, simulated: backend.mode === "fixture", environment: p.environment,
        can_manage: canManageWebhooks(p), step_up_fresh: stepUpFresh(p, s.now()), email_verified: user.emailVerified === true,
        merchants: webhookMerchants(s, p).map((m) => ({ id: m.id, display_name: m.displayName, ...(m.id === own ? { own_sandbox: true } : {}) })),
      }, source);
    } catch (err) {
      next(err);
    }
  });

  for (const route of ROUTES) {
    const handler = async (req: Request, res: Response, next: NextFunction) => {
      const p = principalOf(req);
      const params = req.params as Record<string, string>;
      const deny = (err: AppError, why: string) => {
        s.audit.append({ actorSub: p.sub, actorUsername: p.username, environment: p.environment, requestId: req.requestId,
          action: `webhooks.${route.op}`, outcome: "DENIED", detail: { reason: why } });
        return next(err);
      };
      for (const [name, value] of Object.entries(params)) {
        const pattern = ID[name as keyof typeof ID];
        if (!pattern?.test(value)) return next(notFound());
      }
      const merchantId = params.merchant_id;
      if (merchantId && !webhookMerchants(s, p).some((m) => m.id === merchantId)) return deny(notFound(), "merchant not in scope");
      if (route.manage && !canManageWebhooks(p)) return deny(errors.forbidden("Only a developer or the owner can change webhooks."), "role");
      if (route.manage && merchantId && s.onboarding.sandboxFor(p.sub)?.merchantId === merchantId) {
        const user = sessionUser(req);
        await recheckEmail(s, user);
        if (user.emailVerified !== true) {
          return deny(new AppError(403, "EMAIL_NOT_VERIFIED", "Verify your email first",
            "Select the link in the email we sent you, then add and change webhook endpoints."), "email_not_verified");
        }
      }

      let body: unknown;
      if (route.body) {
        const parsed = BODIES[route.body].safeParse(req.body);
        if (!parsed.success) {
          return next(new AppError(422, "VALIDATION_FAILED", "Check the request", "The request does not match the webhook API.",
            parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }))));
        }
        body = parsed.data;
      } else if (req.body && typeof req.body === "object" && Object.keys(req.body as object).length) {
        return next(new AppError(400, "VALIDATION_FAILED", "No body expected", "This operation takes no request body."));
      }
      if (route.stepUp?.(body) && !stepUpFresh(p, s.now())) {
        return deny(new AppError(401, "STEP_UP_REQUIRED", "Confirm your password", "This action needs your password again within the last 5 minutes."), "step-up");
      }
      const key = req.get("idempotency-key");
      if (route.key && (!key || !IDEMPOTENCY_KEY.test(key))) {
        return next(new AppError(400, "VALIDATION_FAILED", "Idempotency-Key required", "Send an Idempotency-Key header: a UUID in double quotes."));
      }
      const ifMatch = req.get("if-match");
      if (route.op === "updateWebhookEndpoint" && !ifMatch) {
        return next(new AppError(428, "STALE_VERSION", "Read the endpoint first", "Send If-Match with the endpoint's ETag."));
      }
      const query: WebhookRequest["query"] = {};
      if (route.op === "listWebhookDeliveries" || route.op === "listWebhookEvents") {
        const limit = req.query.limit;
        if (limit !== undefined) {
          if (typeof limit !== "string" || !/^[0-9]{1,3}$/.test(limit)) return next(invalidQuery("limit"));
          query.limit = Number(limit);
        }
        if (typeof req.query.starting_after === "string") query.starting_after = req.query.starting_after;
      }
      if (route.op === "deleteWebhookEndpoint") {
        const host = req.query.confirm_host;
        if (typeof host !== "string" || !host || host.length > 253) return next(invalidQuery("confirm_host"));
        query.confirm_host = host;
      }

      const caller: Caller = { principal: p, user: sessionUser(req), requestId: req.requestId };
      const path = route.path.replace(/:([a-z_]+)/g, (_m, name: string) => params[name] ?? "");
      const resourceId = route.resource ? params[route.resource] : undefined;
      try {
        const out = await backend.handle(caller, {
          op: route.op, method: route.method, path, ...(merchantId ? { merchantId } : {}), params, query,
          ...(body !== undefined ? { body } : {}), ...(key && route.key ? { idempotencyKey: key } : {}), ...(ifMatch ? { ifMatch } : {}),
        });
        if (route.manage) audit(s, req, p, route.op, "SUCCEEDED", merchantId, resourceId ?? createdId(out.body));
        if (out.etag) res.setHeader("ETag", out.etag);
        ok(req, res, out.body, source, undefined, out.status);
      } catch (err) {
        if (route.manage) audit(s, req, p, route.op, "FAILED", merchantId, resourceId);
        next(err);
      }
    };
    const method = route.method.toLowerCase() as "get" | "post" | "patch" | "delete";
    r[method](route.path, view, handler);
  }

  r.get(`${E}/delivery_summary`, view, async (req, res, next) => {
    try {
      const p = principalOf(req);
      const { merchant_id: merchantId = "", endpoint_id: endpointId = "" } = req.params as Record<string, string>;
      if (!ID.merchant_id.test(merchantId) || !ID.endpoint_id.test(endpointId)) return next(notFound());
      if (!webhookMerchants(s, p).some((m) => m.id === merchantId)) {
        s.audit.append({ actorSub: p.sub, actorUsername: p.username, environment: p.environment, requestId: req.requestId,
          action: "webhooks.getWebhookDeliverySummary", outcome: "DENIED", detail: { reason: "merchant not in scope" } });
        return next(notFound());
      }
      const window = req.query.window ?? "24h";
      if (typeof window !== "string" || !(SUMMARY_WINDOWS as readonly string[]).includes(window)) return next(invalidQuery("window"));
      if (!backend.summary) {
        return next(new AppError(404, "NOT_FOUND", "Not available yet",
          "Delivery charts need a delivery summary from Zoiko Pay's webhook API (OPEN_QUESTIONS Q45 45.L13)."));
      }
      const out = await backend.summary({ principal: p, user: sessionUser(req), requestId: req.requestId }, merchantId, endpointId, window as SummaryWindow);
      ok(req, res, out, source);
    } catch (err) {
      next(err);
    }
  });
  return r;
}

function principalOf(req: Request): Principal {
  if (!req.principal || !req.session.user) throw errors.unauthenticated();
  return req.principal;
}

function sessionUser(req: Request): SessionUser {
  if (!req.session.user) throw errors.unauthenticated();
  return req.session.user;
}

const notFound = () => new AppError(404, "NOT_FOUND", "Not found", "No such webhook record for this merchant.");
const invalidQuery = (name: string) => new AppError(422, "VALIDATION_FAILED", "Check the request", `${name} is not valid.`,
  [{ path: name, message: "not valid" }]);

/** The ID of what a create made (an endpoint), for the audit entry. Never a URL or a secret. */
function createdId(body: unknown): string | undefined {
  const id = (body as { endpoint?: { id?: unknown } } | undefined)?.endpoint?.id;
  return typeof id === "string" ? id : undefined;
}

function audit(s: Services, req: Request, p: Principal, op: Operation, outcome: "SUCCEEDED" | "FAILED", merchantId?: string, id?: string) {
  s.audit.append({
    actorSub: p.sub, actorUsername: p.username, environment: p.environment, requestId: req.requestId,
    action: `webhooks.${op}`, outcome, ...(id ? { resource: { type: id.split("_")[0] ?? "webhook", id } } : {}),
    ...(merchantId ? { detail: { merchant: merchantId } } : {}),
  });
}
