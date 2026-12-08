import { randomUUID } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { permissionsFor } from "../authorization/permissions.js";
import type { Principal } from "../authorization/principal.js";
import { parse } from "../middleware/http.js";
import type { ApiKeyMatch } from "../screens/store.js";
import type { CallContext, Services } from "../services/context.js";
import { SandboxService } from "../services/sandbox.js";
import { AppError, errors } from "../types/errors.js";

/**
 * TEST API, Stripe-like: a merchant's server calls it with a secret key from
 * Developers → API keys (`Authorization: Bearer sk_test_…`, or curl `-u sk_test_…:`).
 *
 * TEST only, never mounted in production. Payments use Stripe's public test
 * cards; nothing reaches a card network or bank and no money moves. Every call
 * acts as the key's merchant only, and is audited as that key.
 *
 *   POST /v1/payment_intents            amount_minor, currency?, capture_mode?, order_ref?
 *   GET  /v1/payment_intents            ?limit=
 *   GET  /v1/payment_intents/:id
 *   POST /v1/payment_intents/:id/confirm payment_method (pm_card_visa …) or card_number
 *   POST /v1/refunds                    payment_intent or payment, amount_minor?, reason?
 *   GET  /v1/refunds/:id
 */

/** Stripe's test payment methods, mapped to their public test card numbers. */
const TEST_PAYMENT_METHODS: Record<string, string> = {
  pm_card_visa: "4242424242424242",
  pm_card_mastercard: "5555555555554444",
  pm_card_chargeDeclined: "4000000000000002",
  pm_card_chargeDeclinedInsufficientFunds: "4000000000009995",
  pm_card_chargeDeclinedExpiredCard: "4000000000000069",
  pm_card_createDispute: "4000000000000259",
};

const minor = z.union([z.string(), z.number().int()]).transform(String)
  .pipe(z.string().regex(/^[1-9]\d{0,14}$/, "amount_minor must be a positive whole number of minor units, e.g. 5000 for 50.00"));
const createIntent = z.object({
  amount_minor: minor,
  currency: z.string().regex(/^[A-Za-z]{3}$/).transform((c) => c.toUpperCase()).optional(),
  capture_mode: z.enum(["automatic", "manual"]).default("automatic"),
  order_ref: z.string().trim().min(1).max(64).optional(),
}).strict();
const confirmIntent = z.object({
  payment_method: z.string().optional(),
  card_number: z.string().trim().regex(/^[\d\s-]{12,23}$/).optional(),
  expiry: z.string().trim().regex(/^(0[1-9]|1[0-2])\s*\/\s*\d{2}$/).default("12/34"),
  cvc: z.string().trim().regex(/^\d{3,4}$/).default("123"),
}).strict();
const createRefund = z.object({
  payment_intent: z.string().regex(/^pi_[a-f0-9]{32}$/).optional(),
  payment: z.string().regex(/^pi_[A-Za-z0-9]{8,64}$/).optional(),
  amount_minor: minor.optional(),
  reason: z.enum(["requested_by_customer", "duplicate", "fraudulent", "product_unavailable"]).default("requested_by_customer"),
}).strict();
const intentId = z.string().regex(/^pi_[a-f0-9]{32}$/);
const refundId = z.string().regex(/^re_[A-Za-z0-9_]{1,80}$/);
const listQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(10) });

type KeyedRequest = Request & { apiKey?: ApiKeyMatch; apiCtx?: CallContext };

const keyError = (detail: string) => new AppError(401, "API_KEY_INVALID", "Invalid API key", detail);

/** The secret from `Authorization: Bearer <key>` or Basic `<key>:` (curl -u). */
function bearerSecret(req: Request): string | undefined {
  const h = req.get("authorization") ?? "";
  const bearer = /^Bearer\s+(\S+)$/i.exec(h);
  if (bearer) return bearer[1];
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h);
  if (basic) return Buffer.from(basic[1] ?? "", "base64").toString("utf8").split(":")[0];
  return undefined;
}

/** Acts as the key's merchant only (merchant operations rights, TEST, that one merchant). */
function principalFor(k: ApiKeyMatch): Principal {
  const m = k.merchant;
  return {
    sub: `api:${m.id}`, username: `api_key:${k.keyId}`, displayName: `API key “${k.name}”`,
    personas: ["MOPS"], permissions: permissionsFor(["MOPS"]),
    scope: { kind: "merchant", legalEntityIds: [m.legalEntityId], tenantIds: [m.tenantId], merchantIds: [m.id], environments: ["TEST"] },
    environment: "TEST",
  };
}

const toMajor = (v: string) => { const n = BigInt(v); return `${n / 100n}.${String(n % 100n).padStart(2, "0")}`; };

export function publicApiRoutes(s: Services): Router {
  const r = Router();
  const sandbox = new SandboxService();

  r.use(rateLimit({ windowMs: 60_000, limit: 100, standardHeaders: "draft-8", legacyHeaders: false,
    handler: (_req, res) => { res.status(429).type("application/problem+json").json({ title: "Too many requests", status: 429, code: "RATE_LIMITED", detail: "At most 100 TEST API calls a minute." }); } }));
  r.use(express.urlencoded({ extended: false, limit: "32kb" }));

  r.get("/", (_req, res) => {
    res.json({ object: "api", mode: "test", notice: "ZoikoPay TEST API. Send a secret key from Developers → API keys as `Authorization: Bearer sk_test_…`. No money moves.",
      endpoints: ["POST /v1/payment_intents", "GET /v1/payment_intents", "GET /v1/payment_intents/:id", "POST /v1/payment_intents/:id/confirm", "POST /v1/refunds", "GET /v1/refunds/:id"] });
  });

  // Every route below needs a valid TEST secret or restricted key.
  r.use((req: KeyedRequest, res: Response, next: NextFunction) => {
    const secret = bearerSecret(req);
    if (!secret) return next(keyError("Send your secret key as `Authorization: Bearer sk_test_…`."));
    if (secret.startsWith("pk_")) return next(keyError("Publishable keys cannot call this API. Use your secret key (sk_test_…)."));
    if (/^(sk|rk)_live_/.test(secret)) return next(keyError("Live keys are not accepted. This is the TEST API."));
    const k = s.screens.apiKey(secret, s.now());
    if (!k) return next(keyError("Unknown, rolled or revoked key. In Developers → API keys, click “Roll key” to get a secret you can use, and copy it when it is shown."));
    logRequest(s, req, res, k);
    if (k.restricted && req.method !== "GET") return next(new AppError(403, "API_KEY_PERMISSION", "This restricted key cannot make changes", `It has “${k.restricted.permission}”. Use a secret key for POST requests.`));
    if (k.restricted && !/read/i.test(k.restricted.permission)) return next(new AppError(403, "API_KEY_PERMISSION", "This restricted key cannot read payments", `It has “${k.restricted.permission}”.`));
    req.apiKey = k;
    req.apiCtx = { principal: principalFor(k), requestId: req.requestId };
    next();
  });
  const keyed = (req: Request) => {
    const k = req as KeyedRequest;
    if (!k.apiKey || !k.apiCtx) throw keyError("Send your secret key as `Authorization: Bearer sk_test_…`.");
    return { key: k.apiKey, ctx: k.apiCtx };
  };
  const ctx = (req: Request) => keyed(req).ctx;
  const merchant = (req: Request) => keyed(req).key.merchant;

  r.post("/payment_intents", (req, res) => {
    const b = parse(createIntent, req.body);
    const m = merchant(req);
    const idem = req.get("idempotency-key") ?? `auto_${randomUUID().replaceAll("-", "")}`;
    const out = sandbox.preview(s, ctx(req), idem, { merchantId: m.id, amount_minor: b.amount_minor, currency: b.currency ?? m.currencies[0] ?? "GBP",
      capture_mode: b.capture_mode, order_ref: b.order_ref ?? `api_${Date.now().toString(36)}` });
    const { simulated: _s, notice: _n, ...intent } = out as Record<string, unknown>;
    res.status(201).json({ ...intent, merchant: m.id, livemode: false });
  });

  r.get("/payment_intents", (req, res) => {
    const { limit } = parse(listQuery, req.query);
    res.json({ object: "list", data: sandbox.list(ctx(req), limit).map((x) => ({ ...x, livemode: false })) });
  });

  r.get("/payment_intents/:id", (req, res) => {
    res.json({ ...sandbox.get(ctx(req), parse(intentId, req.params.id)), livemode: false });
  });

  r.post("/payment_intents/:id/confirm", (req, res) => {
    const id = parse(intentId, req.params.id);
    const b = parse(confirmIntent, req.body);
    const number = b.card_number ?? (b.payment_method ? TEST_PAYMENT_METHODS[b.payment_method] : undefined);
    if (!number) {
      throw new AppError(400, "VALIDATION_FAILED", "Choose a test payment method",
        `Send payment_method as one of ${Object.keys(TEST_PAYMENT_METHODS).join(", ")}, or a test card_number such as 4242424242424242.`);
    }
    const out = sandbox.confirm(s, ctx(req), id, { card_number: number, expiry: b.expiry, cvc: b.cvc });
    res.json({ ...sandbox.get(ctx(req), id), payment: out.payment, ...(out.dispute_id ? { dispute: out.dispute_id } : {}), livemode: false });
  });

  r.post("/refunds", (req, res) => {
    const b = parse(createRefund, req.body);
    const m = merchant(req);
    const paymentId = b.payment ?? (b.payment_intent ? String(sandbox.get(ctx(req), b.payment_intent).payment_id ?? "") : "");
    if (!paymentId) throw new AppError(400, "VALIDATION_FAILED", "Say what to refund", "Send payment_intent (a paid intent from this API) or payment (a payment id from Transactions).");
    const payment = s.data.payments("TEST").find((p) => p.id === paymentId && p.merchantId === m.id);
    if (!payment) throw errors.notFound("Payment");
    const view = s.screens.create(s, ctx(req), "ZP-BRW-008", { merchantId: m.id,
      values: { paymentId, amount: toMajor(b.amount_minor ?? payment.amountMinor), reason: b.reason } });
    res.status(201).json(refundObject(view.id, view.status, view.fields));
  });

  r.get("/refunds/:id", (req, res) => {
    const id = parse(refundId, req.params.id);
    const m = merchant(req);
    const row = s.screens.rawRows("ZP-BRW-008").find((x) => x.id === id && x.merchantId === m.id && x.environment === "TEST" && x.fields.caseType === "REFUND");
    if (!row) throw errors.notFound("Refund");
    res.json(refundObject(row.id, row.status, row.fields));
  });

  return r;
}

/**
 * Adds one line to Developers → Logs when the response is sent: method, path,
 * status and, for errors, the problem's detail. Never the body or the secret.
 */
function logRequest(s: Services, req: Request, res: Response, k: ApiKeyMatch): void {
  let error: string | undefined;
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode >= 400 && body && typeof body === "object") {
      const b = body as { title?: unknown; detail?: unknown };
      error = [b.title, b.detail].filter((x): x is string => typeof x === "string").join(": ") || undefined;
    }
    return json(body);
  };
  res.on("finish", () => {
    s.screens.recordApiRequest({ merchantId: k.merchant.id, keyId: k.keyId, keyName: k.name, method: req.method, path: `${req.baseUrl}${req.path}`,
      code: res.statusCode, ...(error ? { error } : {}), requestId: req.requestId, at: new Date(s.now()).toISOString() });
  });
}

function refundObject(id: string, status: string, f: Record<string, unknown>) {
  const amount = f.amount as { minor?: string; currency?: string } | undefined;
  return {
    id, object: "refund", status, amount_minor: amount?.minor, currency: amount?.currency, payment: f.paymentId, reason: f.reason ?? f.reasonCode, livemode: false,
    ...(status === "REQUESTED" ? { next_step: "Waits for approval in the console (Refunds & Adjustments). TEST only: no money moves." } : {}),
  };
}
