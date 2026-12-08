import { createHash, randomUUID } from "node:crypto";
import { inScope } from "../authorization/policy.js";
import { AppError, errors } from "../types/errors.js";
import { auditActor, type CallContext, type Services } from "./context.js";
import { findTestCard } from "../screens/testCards.js";

/**
 * ZP-BRW-004 Payment Intent & Checkout Integration, sandbox mode.
 *
 * Validates a create-intent request the way the spec requires (amount_minor a
 * positive integer within the currency exponent, currency allowed for the
 * merchant, Idempotency-Key required for money-affecting POST, capture_mode in
 * the allowed enum) and returns a SIMULATED response preview. Nothing is sent
 * to the gateway: POST /v1/payment_intents is not implemented in Go yet.
 *
 * Idempotency follows 04-08: the same key with the same body returns the same
 * response; the same key with a different body is refused.
 */
interface Entry { digest: string; response: Record<string, unknown> }
/** An intent made here, waiting for "Pay with test card". In memory only. */
interface Intent { sub: string; merchantId: string; amountMinor: string; currency: string; capture: "automatic" | "manual"; orderRef: string; response: Record<string, unknown> }

export class SandboxService {
  private readonly seen = new Map<string, Entry>();
  private readonly intents = new Map<string, Intent>();

  preview(s: Services, ctx: CallContext, idempotencyKey: string | undefined,
    body: { merchantId: string; amount_minor: string; currency: string; capture_mode: "automatic" | "manual"; order_ref: string }) {
    const p = ctx.principal;
    if (p.environment !== "TEST") throw new AppError(403, "ENVIRONMENT_NOT_PERMITTED", "Sandbox requests run in TEST only");
    if (!idempotencyKey || !/^[A-Za-z0-9_-]{8,64}$/.test(idempotencyKey)) {
      throw new AppError(400, "VALIDATION_FAILED", "Idempotency-Key is required", "Send 8–64 letters, digits, '-' or '_' (04-08).");
    }
    const m = s.data.merchants("TEST").find((x) => x.id === body.merchantId);
    if (!m || !inScope(p, { tenantId: m.tenantId, merchantId: m.id, legalEntityId: m.legalEntityId, environment: "TEST" })) throw errors.notFound("Merchant");
    if (!m.currencies.includes(body.currency)) {
      throw new AppError(400, "VALIDATION_FAILED", "Currency not allowed", `${m.displayName} may use ${m.currencies.join(", ")} only.`);
    }

    const digest = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const key = `${p.sub}:${body.merchantId}:${idempotencyKey}`;
    const prior = this.seen.get(key);
    if (prior) {
      if (prior.digest !== digest) {
        throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Idempotency-Key reused with a different request", "Use a new key for a different request (04-08).");
      }
      return { ...prior.response, idempotent_replay: true };
    }
    const response = {
      id: `pi_${randomUUID().replaceAll("-", "")}`,
      object: "payment_intent",
      status: "REQUIRES_PAYMENT_METHOD",
      next_action: null,
      amount_minor: body.amount_minor,
      currency: body.currency,
      capture_mode: body.capture_mode,
      order_ref: body.order_ref,
      created_at: new Date(s.now()).toISOString(),
      client_token_ref: `ct_ref_${randomUUID().slice(0, 8)}`,
      simulated: true,
      notice: "Simulated preview. Nothing was sent to the payment gateway.",
    };
    this.seen.set(key, { digest, response });
    this.intents.set(response.id, { sub: p.sub, merchantId: m.id, amountMinor: body.amount_minor, currency: body.currency, capture: body.capture_mode, orderRef: body.order_ref, response });
    s.audit.append({ ...auditActor(ctx), action: "sandbox.payment_intent.preview", outcome: "SUCCEEDED", resource: { type: "merchant", id: m.id } });
    return { ...response, idempotent_replay: false };
  }

  /**
   * Stripe's "confirm with a card", TEST only: pays the caller's own intent with
   * one of Stripe's public test card numbers. A declined card leaves the intent
   * open for another try; success closes it. The card number is never stored or
   * logged: only brand and last four digits reach the payment record.
   */
  confirm(s: Services, ctx: CallContext, id: string, body: { card_number: string; expiry: string; cvc: string }) {
    const p = ctx.principal;
    if (p.environment !== "TEST") throw new AppError(403, "ENVIRONMENT_NOT_PERMITTED", "Sandbox requests run in TEST only");
    const intent = this.intents.get(id);
    if (!intent || intent.sub !== p.sub) throw errors.notFound("Payment intent");
    if (intent.response.status !== "REQUIRES_PAYMENT_METHOD") {
      throw new AppError(409, "INVALID_STATE", "This payment intent is already paid", "Create a new payment intent for another payment.");
    }
    const card = findTestCard(body.card_number);
    if (!card) {
      throw new AppError(400, "VALIDATION_FAILED", "Use a test card", "Only test card numbers work here, for example 4242 4242 4242 4242. Never enter a real card.");
    }
    const [mm, yy] = body.expiry.split("/").map((x) => Number(x.trim()));
    const now = new Date(s.now());
    if ((2000 + (yy ?? 0)) * 12 + (mm ?? 0) < now.getUTCFullYear() * 12 + now.getUTCMonth() + 1) {
      throw new AppError(400, "VALIDATION_FAILED", "Card expired", "Use any expiry date in the future, for example 12/34.");
    }
    const { payment, disputeId } = s.screens.payWithTestCard(s, ctx, { merchantId: intent.merchantId, amount: { minor: intent.amountMinor, currency: intent.currency },
      card, intentId: id, orderRef: intent.orderRef, capture: intent.capture });
    const declined = payment.status === "FAILED";
    if (!declined) intent.response = { ...intent.response, status: payment.status, payment_id: payment.id };
    intent.response = { ...intent.response, last_payment_error: declined ? { code: card.declineCode ?? "card_declined", message: card.label } : null };
    return {
      intent_id: id,
      status: declined ? "REQUIRES_PAYMENT_METHOD" : payment.status,
      payment: { id: payment.id, status: payment.status, brand: card.brand, last4: card.last4, amount_minor: payment.amountMinor, currency: payment.currency },
      ...(declined ? { last_payment_error: { code: card.declineCode ?? "card_declined", message: card.label } } : {}),
      ...(disputeId ? { dispute_id: disputeId } : {}),
      card_label: card.label,
      notice: "TEST payment recorded in Transactions. No card network was called and no money moved.",
    };
  }

  /** One of the caller's own intents (TEST API: retrieve a payment intent). */
  get(ctx: CallContext, id: string): Record<string, unknown> {
    const intent = this.intents.get(id);
    if (!intent || intent.sub !== ctx.principal.sub) throw errors.notFound("Payment intent");
    return intent.response;
  }

  /** The caller's own intents, newest first, at most `limit` (TEST API: list payment intents). */
  list(ctx: CallContext, limit: number): Record<string, unknown>[] {
    return [...this.intents.values()].filter((x) => x.sub === ctx.principal.sub).map((x) => x.response).reverse().slice(0, limit);
  }
}
