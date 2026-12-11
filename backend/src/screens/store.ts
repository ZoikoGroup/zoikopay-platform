import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { hasPermission, inScope } from "../authorization/policy.js";
import type { Principal } from "../authorization/principal.js";
import type { ConsoleDataSource } from "../database/dataSource.js";
import { allMerchants, onboardedMerchants, ONBOARDED_PREFIX, registerTestMerchant, type FixtureDataset } from "../database/fixtures.js";
import { auditActor, type CallContext, type Services } from "../services/context.js";
import type { Merchant, Payment } from "../types/domain.js";
import { AppError, errors } from "../types/errors.js";
import type { AttemptResult, WebhookDispatch } from "../services/webhooks.js";
import { country, money, toMinor } from "./fixtureKit.js";
import { SCREEN_DEFS } from "./registry.js";
import type { ActionRule, CreateRule, Money, ScreenDef, ScreenRecord, TestPaymentSpec } from "./types.js";
import { disputeRecord, TEST_CARDS, type TestCard } from "./testCards.js";

/** A fresh password re-entry is valid for this long. */
export const STEP_UP_WINDOW_SECONDS = 5 * 60;

export function stepUpFresh(p: Principal, nowMs: number): boolean {
  return p.stepUpAt !== undefined && Math.floor(nowMs / 1000) - p.stepUpAt <= STEP_UP_WINDOW_SECONDS;
}

export interface ActionView {
  name: string;
  label: string;
  reasonRequired: boolean;
  stepUp: boolean;
  source: string;
  /** Whether the server would accept this action from the caller right now (UI hint). */
  allowed: boolean;
  /** Why not, in plain words. */
  blockedReason?: string;
  /** Routine action: the UI does not show it as a "next step". */
  quiet?: boolean;
}

export interface RecordView {
  id: string;
  status: string;
  version: number;
  merchantId?: string;
  legalEntityId?: string;
  environment: string;
  requestedByName?: string;
  isOwnRequest: boolean;
  fields: ScreenRecord["fields"];
  updatedAt: string;
  actions: ActionView[];
  timeline?: ScreenRecord["timeline"];
  /** A one-time value (a new TEST secret key) in this response only; never stored. */
  revealOnce?: string;
}

/** Removes a one-time value from the record's fields so it is never stored, and returns it. */
function takeOnce(r: ScreenRecord): string | undefined {
  const value = r.fields.revealOnce;
  if (typeof value !== "string") return undefined;
  const { revealOnce: _drop, ...rest } = r.fields;
  r.fields = rest;
  return value;
}

/**
 * What survives a restart: TEST records made or changed in the console, the
 * merchants onboarded there and the payments it simulated. Fixture records
 * nobody touched are generated again at startup.
 */
export interface TestStateSnapshot {
  version: 1;
  savedAt: string;
  merchants: Merchant[];
  payments: Payment[];
  /** Per screen, newest first: records created or changed in the console. */
  records: Record<string, ScreenRecord[]>;
  created: Record<string, number>;
  /** API key record id → SHA-256 of its secret (ZP-STR-034). Never the secret itself. */
  apiKeyDigests?: Record<string, string>;
  /** Webhook endpoint record id → its signing secret (TEST only; needed to sign deliveries). */
  webhookSecrets?: Record<string, string>;
  /** Sandbox merchant id → its first TEST keys, so the dashboard card survives a restart (TEST only). */
  sandboxKeys?: Record<string, { publishable: string; secret: string }>;
  /** Sandboxes made at Register, their setup answers and business details (services/onboarding.ts). */
  onboarding?: unknown;
}

/** The TEST keys of a sandbox made at Register, for the dashboard's API keys card. */
export interface SandboxKeys {
  publishable: string;
  /** Shown masked; `secret` is the full value to copy, absent after the key was rolled (a rolled secret is shown once only). */
  secretMasked: string;
  secret?: string;
}

/** A TEST API key that matched a request's bearer secret: the key's record and its merchant. */
export interface ApiKeyMatch {
  keyId: string;
  name: string;
  merchant: Merchant;
  /** A restricted key (rk_test_…) and its one permission; secret keys have full access. */
  restricted?: { permission: string };
}

const API_KEYS = "ZP-STR-034";
const REQUEST_LOGS = "ZP-STR-033";
const EVENTS = "ZP-STR-032";
const WEBHOOKS = "ZP-BRW-013";
const WEBHOOK_SECRET = /^whsec_[A-Za-z0-9]{24,64}$/;
/** Request logs kept from the TEST API (newest first); older ones are dropped. */
const MAX_API_LOGS = 500;
const digestOf = (secret: string) => createHash("sha256").update(secret, "utf8").digest("hex");

/**
 * Holds the mock records of every console screen and applies each screen's
 * action rules. All checks run here, on the server.
 */
export class ScreenStore {
  private readonly records = new Map<string, ScreenRecord[]>();
  private readonly defs = new Map(SCREEN_DEFS.map((d) => [d.id, d]));
  /** Per-screen counter for ids of records created in this process. */
  private readonly created = new Map<string, number>();
  /** Records created or changed in the console ("screenId record id"), saved by snapshot(). */
  private readonly touched = new Set<string>();
  /** TEST payments simulated in the console, newest first. */
  private readonly testPayments: Payment[] = [];
  /**
   * API key record id → SHA-256 of the full secret, kept when a secret is shown
   * once (roll, create restricted key) so the TEST API can recognise it later.
   */
  private readonly keyDigests = new Map<string, string>();
  /** Sandbox merchant id → its first TEST keys in full (Stripe lets test keys be copied from the dashboard). Memory only. */
  private readonly sandboxKeySecrets = new Map<string, { publishable: string; secret: string }>();
  /** Webhook endpoint record id → signing secret, set when an endpoint is added or its secret rolled. */
  private readonly webhookSecrets = new Map<string, string>();
  /** Called after every change, e.g. to save the snapshot to disk. */
  onChange?: () => void;
  /** TEST only: sends events to webhook endpoints for real. Unset: events are only recorded. */
  webhooks?: { dispatch: WebhookDispatch; now: () => number };

  /**
   * @param soloLimitMinor TEST only, Stripe-like: a requester may finish their own
   * money request alone when its amount is at most this (minor units). 0: never.
   */
  constructor(private readonly base: FixtureDataset, now: number, private readonly soloLimitMinor = 0) {
    for (const d of SCREEN_DEFS) this.records.set(d.id, d.generate({ now, base }));
  }

  def(id: string): ScreenDef {
    const d = this.defs.get(id);
    if (!d) throw errors.notFound("Screen");
    return d;
  }

  allDefs(): ScreenDef[] {
    return SCREEN_DEFS;
  }

  /** Rows on a screen, for internal use (e.g. dashboard counts), without access checks. */
  rawRows(id: string): ScreenRecord[] {
    return this.records.get(id) ?? [];
  }

  /** Records on a screen that someone created or changed in the console (not untouched fixtures). */
  changedRows(id: string): ScreenRecord[] {
    return this.rawRows(id).filter((r) => this.touched.has(`${id} ${r.id}`));
  }

  /** Statuses of the TEST payments made in the console (checkout, Create Payment, invoices, …). */
  testPaymentStatuses(): string[] {
    return this.testPayments.map((p) => p.status);
  }

  canSeeScreen(p: Principal, d: ScreenDef): boolean {
    return hasPermission(p, d.area);
  }

  /** Scope check: merchant-owned records use full scope; platform records use legal entity and environment. */
  visible(p: Principal, d: ScreenDef, r: ScreenRecord): boolean {
    if (r.environment !== p.environment || !p.scope.environments.includes(r.environment)) return false;
    if (d.scoped) {
      return !!r.tenantId && !!r.merchantId && !!r.legalEntityId &&
        inScope(p, { tenantId: r.tenantId, merchantId: r.merchantId, legalEntityId: r.legalEntityId, environment: r.environment });
    }
    return !r.legalEntityId || p.scope.legalEntityIds.includes(r.legalEntityId);
  }

  /**
   * TEST only, Stripe-like: the caller requested this money record and its amount
   * is within the single-person limit, so they may finish it alone (approve,
   * reject, simulate the bank or card step). Records without an amount (KYB,
   * bank account checks, capabilities) never qualify: they keep two people.
   */
  private solo(p: Principal, r: ScreenRecord): boolean {
    if (this.soloLimitMinor <= 0 || r.environment !== "TEST" || !r.requestedBySub || r.requestedBySub !== p.sub) return false;
    const amount = r.fields.amount as Partial<Money> | undefined;
    if (!amount || typeof amount.minor !== "string" || !/^\d{1,18}$/.test(amount.minor)) return false;
    return BigInt(amount.minor) <= BigInt(this.soloLimitMinor);
  }

  /** Why the caller may not perform the action on this record, or null when allowed. */
  private check(p: Principal, rule: ActionRule, r: ScreenRecord): AppError | null {
    const solo = this.solo(p, r);
    if (!solo && !rule.deciders.some((x) => p.personas.includes(x))) return new AppError(403, "FORBIDDEN", "Not permitted", "Your role cannot perform this action.");
    if (!rule.from.includes(r.status)) return new AppError(409, "INVALID_STATE", "Action not available", `Not available while the record is ${r.status}.`);
    if (rule.separation && r.requestedBySub === p.sub && !solo) {
      return new AppError(403, "SELF_APPROVAL_PROHIBITED", "You raised this request", "An independent person must decide it (requester cannot final-approve).");
    }
    const g = rule.guard?.(r);
    return g ? new AppError(409, "INVALID_STATE", "Action not available", g) : null;
  }

  private view(s: Services, ctx: CallContext, d: ScreenDef, r: ScreenRecord, detail: boolean): RecordView {
    const p = ctx.principal;
    const actions = Object.entries(d.actions).map(([name, rule]) => {
      const why = this.check(p, rule, r);
      return { name, label: rule.label, reasonRequired: rule.reasonRequired, stepUp: rule.stepUp, source: rule.source, allowed: why === null, ...(rule.quiet ? { quiet: true } : {}),
        ...(why ? { blockedReason: why.detail ?? why.title } : {}) };
    });
    return {
      id: r.id, status: r.status, version: r.version, merchantId: r.merchantId, legalEntityId: r.legalEntityId, environment: r.environment,
      requestedByName: r.requestedByName, isOwnRequest: r.requestedBySub === p.sub, fields: r.fields, updatedAt: r.updatedAt, actions,
      ...(detail ? { timeline: r.timeline } : {}),
    };
  }

  private rows(s: Services, ctx: CallContext, d: ScreenDef): ScreenRecord[] {
    if (ctx.principal.environment !== "TEST") throw errors.liveUnavailable();
    return (this.records.get(d.id) ?? []).filter((r) => this.visible(ctx.principal, d, r));
  }

  list(s: Services, ctx: CallContext, id: string, q: { status?: string; q?: string }) {
    const d = this.def(id);
    if (!this.canSeeScreen(ctx.principal, d)) {
      s.audit.append({ ...auditActor(ctx), action: `screen.${id}.list`, outcome: "DENIED" });
      throw errors.forbidden();
    }
    const rows = this.rows(s, ctx, d);
    const needle = q.q?.toLowerCase();
    const filtered = rows.filter((r) => (!q.status || r.status === q.status) &&
      (!needle || r.id.toLowerCase().includes(needle) || JSON.stringify(r.fields).toLowerCase().includes(needle)));
    return {
      screen: { id: d.id, title: d.title },
      summary: d.summary(rows),
      statuses: [...new Set(rows.map((r) => r.status))].sort(),
      ...(d.create ? { create: this.createView(ctx.principal, d.create) } : {}),
      total: filtered.length,
      items: filtered.map((r) => this.view(s, ctx, d, r, false)),
    };
  }

  /** The create form and whether the caller may use it (UI hint; create() re-checks everything). */
  private createView(p: Principal, c: CreateRule) {
    const allowed = c.deciders.some((x) => p.personas.includes(x));
    return {
      label: c.label, source: c.source, allowed, ...(allowed ? {} : { blockedReason: "Your role cannot create these records." }),
      fields: c.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: !!f.required, ...(f.options ? { options: f.options } : {}), ...(f.hint ? { hint: f.hint } : {}) })),
    };
  }

  /** Creates one TEST record from a form. Every rule is checked here, on the server, and audited. */
  create(s: Services, ctx: CallContext, id: string, input: { merchantId: string; values: Record<string, string> }): RecordView {
    const d = this.def(id);
    const p = ctx.principal;
    const deny = (err: AppError): never => {
      s.audit.append({ ...auditActor(ctx), action: `screen.${id}.create`, outcome: "DENIED", resource: { type: id, id: "new" }, detail: { code: err.code, why: err.detail ?? err.title } });
      throw err;
    };
    const c = d.create;
    if (!c) return deny(errors.notFound("Create action"));
    if (!this.canSeeScreen(p, d)) return deny(errors.forbidden());
    if (p.environment !== "TEST") return deny(errors.liveUnavailable());
    if (!c.deciders.some((x) => p.personas.includes(x))) return deny(errors.forbidden("Your role cannot create these records."));
    const merchant = allMerchants().find((m) => m.id === input.merchantId);
    if (!merchant || !inScope(p, { tenantId: merchant.tenantId, merchantId: merchant.id, legalEntityId: merchant.legalEntityId, environment: "TEST" })) {
      return deny(new AppError(400, "VALIDATION_FAILED", "Choose a merchant", "Pick a merchant from your scope."));
    }

    const values: Record<string, string> = {};
    for (const f of c.fields) {
      const raw = (input.values[f.key] ?? "").trim();
      const bad = (why: string) => deny(new AppError(400, "VALIDATION_FAILED", `Check “${f.label}”`, why));
      if (!raw) { if (f.required) bad("This field is required."); continue; }
      if (raw.length > 200) bad("Use at most 200 characters.");
      if (f.type === "number" && !/^\d{1,9}$/.test(raw)) bad("Enter a whole number.");
      if (f.type === "email" && !/^[^\s@]{1,64}@[^\s@]{1,120}\.[a-z]{2,24}$/i.test(raw)) bad("Enter a valid email address.");
      if (f.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) bad("Use the format YYYY-MM-DD.");
      if (f.type === "select" && !(f.options ?? []).includes(raw)) bad("Choose one of the listed options.");
      if (f.type === "money") {
        const minor = toMinor(raw);
        if (!minor) bad("Enter a positive amount with at most two decimals, for example 12.50.");
        values[f.key] = minor ?? "";
        continue;
      }
      values[f.key] = raw;
    }

    // A screen whose records take payments (checkout, payment links, invoices) needs an active card capability.
    const blocked = Object.values(d.actions).some((a) => a.pays) ? this.cardBlocked(merchant.id) : null;
    if (blocked) return deny(new AppError(409, "INVALID_STATE", "Card payments are not enabled", blocked));
    const rowsOf = (screenId: string) => this.records.get(screenId) ?? [];
    const refusal = c.check?.({ values, merchant, base: this.base, rows: rowsOf(id), rowsOf });
    if (refusal) return deny(new AppError(409, "INVALID_STATE", "Request not possible", refusal));

    const now = s.now();
    const seq = (this.created.get(id) ?? 0) + 1;
    this.created.set(id, seq);
    const built = c.build({ values, merchant, now, seq, base: this.base, rowsOf });
    const at = new Date(now).toISOString();
    const r: ScreenRecord = {
      // Platform-level screens (for example tax rates) belong to the merchant's legal cell, not to the merchant.
      id: built.id, status: built.status, version: 1, ...(d.scoped ? { tenantId: merchant.tenantId, merchantId: merchant.id } : {}), legalEntityId: merchant.legalEntityId, environment: "TEST",
      ...(built.requested ? { requestedBySub: p.sub, requestedByName: p.displayName } : {}),
      fields: built.fields,
      timeline: [{ at, event: built.event, actor: p.displayName }],
      updatedAt: at,
    };
    const once = takeOnce(r);
    this.rememberKey(id, r, once);
    this.records.set(id, [r, ...(this.records.get(id) ?? [])]);
    this.touched.add(`${id} ${r.id}`);
    this.onChange?.();
    s.audit.append({ ...auditActor(ctx), action: `screen.${id}.create`, outcome: "SUCCEEDED", resource: { type: id, id: r.id }, detail: { status: r.status } });
    return { ...this.view(s, ctx, d, r, true), ...(once ? { revealOnce: once } : {}) };
  }

  get(s: Services, ctx: CallContext, id: string, recordId: string): RecordView {
    const d = this.def(id);
    const r = this.canSeeScreen(ctx.principal, d) ? this.rows(s, ctx, d).find((x) => x.id === recordId) : undefined;
    if (!r) {
      s.audit.append({ ...auditActor(ctx), action: `screen.${id}.read`, outcome: "DENIED", resource: { type: id, id: recordId } });
      throw errors.notFound("Record");
    }
    return this.view(s, ctx, d, r, true);
  }

  act(s: Services, ctx: CallContext, id: string, recordId: string, action: string, input: { version: number; reason?: string }): RecordView {
    const d = this.def(id);
    const audit = `screen.${id}.${action}`;
    const deny = (err: AppError): never => {
      s.audit.append({ ...auditActor(ctx), action: audit, outcome: "DENIED", resource: { type: id, id: recordId }, detail: { code: err.code, why: err.detail ?? err.title } });
      throw err;
    };
    const rule = d.actions[action];
    if (!rule) return deny(errors.notFound("Action"));
    const r = this.canSeeScreen(ctx.principal, d) ? this.rows(s, ctx, d).find((x) => x.id === recordId) : undefined;
    if (!r) return deny(errors.notFound("Record"));
    const why = this.check(ctx.principal, rule, r);
    if (why) deny(why);
    if (r.version !== input.version) deny(new AppError(409, "STALE_VERSION", "This record changed since you opened it", "Reload it and review again."));
    if (rule.reasonRequired && (input.reason?.trim().length ?? 0) < 10) deny(new AppError(400, "VALIDATION_FAILED", "A reason is required", "Write at least 10 characters."));
    if (rule.stepUp && !stepUpFresh(ctx.principal, s.now())) {
      deny(new AppError(401, "STEP_UP_REQUIRED", "Confirm your password", "This action needs your password again within the last 5 minutes."));
    }
    const blocked = rule.pays && r.merchantId ? this.cardBlocked(r.merchantId) : null;
    if (blocked) deny(new AppError(409, "INVALID_STATE", "Card payments are not enabled", blocked));

    const at = new Date(s.now()).toISOString();
    if (rule.to) r.status = rule.to;
    if (rule.effect) r.fields = rule.effect(r.fields);
    const once = takeOnce(r);
    this.rememberKey(id, r, once);
    if (action === "simulate") r.fields = { ...r.fields, simulation: `Deterministic: 1,000 sample intents → mockpsp 100%, 0 unroutable (run ${at})` };
    r.version += 1;
    r.updatedAt = at;
    const solo = this.solo(ctx.principal, r);
    const soloNote = solo && (rule.separation || !rule.deciders.some((x) => ctx.principal.personas.includes(x)))
      ? "Done by the requester alone: amount within the TEST single-person limit" : undefined;
    const note = [input.reason?.trim(), soloNote].filter(Boolean).join(" · ");
    r.timeline = [...r.timeline, { at, event: rule.label, actor: ctx.principal.displayName, ...(note ? { note } : {}) }];
    const spec = rule.pays?.(r);
    if (spec) {
      const paid = this.recordTestPayment(s, id, r, spec, at);
      r.fields = { ...r.fields, paymentId: paid.id };
      r.timeline = [...r.timeline, { at, event: spec.declined ? `TEST payment ${paid.id} declined (test card 4000 0000 0000 0002)` : `TEST payment ${paid.id} added to Transactions`, actor: "console simulation" }];
    }
    const paymentNote = rule.notesPayment?.(r);
    if (paymentNote) this.notePayment(s, paymentNote, at);
    const seq = (screenId: string) => { const n = (this.created.get(screenId) ?? 0) + 1; this.created.set(screenId, n); return n; };
    const emitted = rule.emits?.(r, { at, actor: ctx.principal.displayName, seq }) ?? [];
    for (const e of emitted) {
      this.records.set(e.screenId, [e.record, ...(this.records.get(e.screenId) ?? [])]);
      this.touched.add(`${e.screenId} ${e.record.id}`);
    }
    this.touched.add(`${id} ${r.id}`);
    const ev = rule.event?.(r);
    if (ev && r.merchantId) this.recordEvent(r.merchantId, ev.type, ev.resource, at);
    if (rule.webhook === "test" && r.merchantId) {
      this.recordEvent(r.merchantId, "payment_intent.succeeded", "pi_test_webhook", at, { endpointId: r.id, idPrefix: `evt_test_${r.id.slice(4)}_` });
    }
    if (rule.webhook === "resend") this.resend(r);
    this.onChange?.();
    s.audit.append({ ...auditActor(ctx), action: audit, outcome: "SUCCEEDED", resource: { type: id, id: recordId },
      detail: { to: r.status, version: input.version, stepUp: rule.stepUp, ...(soloNote ? { solo: true } : {}), ...(emitted.length ? { emitted: emitted.map((e) => `${e.screenId}:${e.record.id}`).join(",") } : {}) } });
    return { ...this.view(s, ctx, d, r, true), ...(once ? { revealOnce: once } : {}) };
  }

  /**
   * TEST only: adds a fictional SUCCEEDED payment for a simulated customer
   * payment, so Transactions (and Customers) reflect it. No provider is called
   * and no money moves; the record and the payment are in memory only.
   */
  private recordTestPayment(s: Services, screenId: string, r: ScreenRecord, spec: TestPaymentSpec, at: string): Payment {
    const merchant = allMerchants().find((m) => m.id === r.merchantId);
    if (!merchant || r.environment !== "TEST") throw errors.liveUnavailable();
    const label = spec.source.charAt(0).toUpperCase() + spec.source.slice(1);
    const card = spec.declined ? TEST_CARD_DECLINED : TEST_CARD_OK;
    return this.addTestPayment(s, merchant, { amount: spec.amount, card, source: spec.source, email: spec.email, customer: spec.customer,
      link: { label, screenId, recordId: r.id } }, at);
  }

  /**
   * TEST only: adds one fictional card payment to Transactions (and the screens'
   * copy of the fixtures), credits a named customer and raises the matching
   * event. Declined cards record a FAILED payment; manual capture records an
   * authorization (REQUIRES_CAPTURE). No provider is called and no money moves.
   */
  private addTestPayment(s: Services, merchant: Merchant, p: {
    amount: Money; card: TestCard; source: string; email?: string; customer?: string; capture?: "automatic" | "manual";
    link?: { label: string; screenId: string; recordId: string };
  }, at: string): Payment {
    const ms = Date.parse(at);
    const id = `pi_${ms.toString(16).padStart(12, "0")}7${randomBytes(10).toString("hex").slice(0, 19)}`;
    const note = `Simulated in the console from ${p.source}. TEST only: no provider call, no money moves.`;
    const declined = p.card.outcome === "declined";
    const authorized = !declined && p.capture === "manual";
    const cardText = `test card •••• ${p.card.last4}`;
    const payment: Payment = {
      id, tenantId: merchant.tenantId, merchantId: merchant.id, legalEntityId: merchant.legalEntityId, environment: "TEST",
      amountMinor: p.amount.minor, currency: p.amount.currency,
      status: declined ? "FAILED" : authorized ? "REQUIRES_CAPTURE" : "SUCCEEDED", attemptStatus: declined ? "DECLINED" : authorized ? "AUTHORIZED" : "SUCCEEDED",
      createdAt: at, updatedAt: at, method: { type: "card", brand: p.card.brand, last4: p.card.last4 },
      customerEmail: p.email && p.email.includes("@") ? p.email : "customer@example.test",
      risk: { score: 5, outcome: "pass" }, connector: "mockpsp",
      timeline: [
        { at, type: "intent.created", status: "REQUIRES_PAYMENT_METHOD", source: "console", provenance: "internal_record" },
        declined
          ? { at, type: "provider.declined", status: "FAILED", source: "mockpsp", provenance: "internal_record", note: `Card declined: ${p.card.declineCode ?? "card_declined"} (${cardText}). ${note}` }
          : authorized
            ? { at, type: "provider.authorized", status: "REQUIRES_CAPTURE", source: "mockpsp", provenance: "internal_record", note: `Authorized with ${cardText}; not captured yet. ${note}` }
            : { at, type: "provider.captured", status: "SUCCEEDED", source: "mockpsp", provenance: "internal_record", note: `Paid with ${cardText}. ${note}` },
      ],
      description: p.source.charAt(0).toUpperCase() + p.source.slice(1),
      ...(p.link ? { links: [p.link] } : {}),
    };
    const customerId = p.customer && !declined ? this.creditCustomer(merchant.id, p.customer, p.amount, at) : undefined;
    if (customerId) payment.links = [...(payment.links ?? []), { label: `Customer ${p.customer ?? ""}`.trim(), screenId: "ZP-COM-001", recordId: customerId }];
    s.data.recordTestPayment?.(payment);
    this.testPayments.unshift(payment);
    this.recordEvent(merchant.id, declined ? "payment_intent.payment_failed" : authorized ? "payment_intent.amount_capturable_updated" : "payment_intent.succeeded", id, at);
    // The screens read their own copy of the fixtures (e.g. refund checks): keep it in step.
    if (!this.base.payments.some((x) => x.id === id)) this.base.payments.unshift(payment);
    return payment;
  }

  /**
   * Create Payment → "Pay with test card": one TEST card payment for a payment
   * intent. The caller (SandboxService) has checked the intent and the card
   * number. Card 4000 0000 0000 0259 succeeds and then opens a dispute.
   */
  payWithTestCard(s: Services, ctx: CallContext, input: { merchantId: string; amount: Money; card: TestCard; intentId: string; orderRef: string; capture: "automatic" | "manual" }) {
    const merchant = allMerchants().find((m) => m.id === input.merchantId);
    if (!merchant || ctx.principal.environment !== "TEST") throw errors.liveUnavailable();
    const blocked = this.cardBlocked(merchant.id);
    if (blocked) throw new AppError(409, "INVALID_STATE", "Card payments are not enabled", blocked);
    const at = new Date(s.now()).toISOString();
    const payment = this.addTestPayment(s, merchant, { amount: input.amount, card: input.card, capture: input.capture,
      source: `payment intent ${input.intentId} (order ${input.orderRef || "—"})` }, at);
    let disputeId: string | undefined;
    if (input.card.outcome === "disputed" && payment.status === "SUCCEEDED") {
      const seq = (this.created.get("ZP-BRW-008") ?? 0) + 1;
      this.created.set("ZP-BRW-008", seq);
      disputeId = `dp_new_${seq}`;
      const d = disputeRecord({ id: disputeId, paymentId: payment.id, amount: input.amount, merchant: merchant.displayName, at,
        tenantId: merchant.tenantId, merchantId: merchant.id, legalEntityId: merchant.legalEntityId });
      this.records.set("ZP-BRW-008", [d, ...(this.records.get("ZP-BRW-008") ?? [])]);
      this.touched.add(`ZP-BRW-008 ${d.id}`);
      this.notePayment(s, { paymentId: payment.id, type: "dispute.opened", note: "The customer's bank opened a dispute: product not received (TEST card 0259)." }, at);
      this.recordEvent(merchant.id, "charge.dispute.created", disputeId, at);
    }
    this.onChange?.();
    s.audit.append({ ...auditActor(ctx), action: "sandbox.payment_intent.confirm", outcome: "SUCCEEDED", resource: { type: "payment", id: payment.id },
      detail: { status: payment.status, card: `${input.card.brand} ${input.card.last4}`, ...(disputeId ? { dispute: disputeId } : {}) } });
    return { payment, disputeId };
  }

  /**
   * TEST only: records a Stripe-style event in Developers → Events (ZP-STR-032)
   * and "delivers" it to the merchant's first webhook endpoint that listens for
   * it (Developer Hub, ZP-BRW-013). Nothing is sent over the internet: an ACTIVE
   * endpoint counts as 200 OK, a FAILING one as a failed delivery to resend.
   */
  /** TEST API: records an event (e.g. checkout.session.completed) for a merchant, as recordEvent does. */
  recordTestEvent(merchantId: string, type: string, resource: string, at: string): void {
    this.recordEvent(merchantId, type, resource, at);
    this.onChange?.();
  }

  /**
   * `endpointId`: send to that endpoint only (a test event), whatever it listens for.
   * An endpoint with a signing secret gets a real signed POST when delivery is on;
   * the attempts then update this Events entry (see onAttempt).
   */
  private recordEvent(merchantId: string, type: string, resource: string, at: string, opts: { endpointId?: string; idPrefix?: string } = {}): void {
    const m = allMerchants().find((x) => x.id === merchantId);
    if (!m) return;
    const endpoint = this.rawRows(WEBHOOKS).find((e) => e.merchantId === m.id && e.fields.kind === "Webhook endpoint"
      && (e.status === "ACTIVE" || e.status === "FAILING") && (opts.endpointId ? e.id === opts.endpointId : listensFor(e.fields.scopes, type)));
    const seq = (this.created.get(EVENTS) ?? 0) + 1;
    this.created.set(EVENTS, seq);
    const secret = endpoint ? this.webhookSecrets.get(endpoint.id) : undefined;
    const real = !!(endpoint && secret && this.webhooks);
    const status = !endpoint ? "NO_ENDPOINT" : real ? "SENDING" : endpoint.status === "FAILING" ? "FAILED" : "DELIVERED";
    const url = endpoint ? String(endpoint.fields.value) : "—";
    const r: ScreenRecord = {
      id: `${opts.idPrefix ?? "evt_new_"}${seq}`, status, version: 1, tenantId: m.tenantId, merchantId: m.id, legalEntityId: m.legalEntityId, environment: "TEST",
      fields: { merchant: m.displayName, type, resource,
        delivered: !endpoint ? "Not sent: no webhook endpoint listens for this event" : real ? "Sending…" : status === "FAILED" ? "500 from endpoint (TEST)"
          : secret ? "200 OK (TEST, not sent: delivery is off)" : "200 OK (TEST, not sent: sample endpoint without a signing secret)",
        endpoint: url, ...(real && endpoint ? { endpointId: endpoint.id, attempts: "0" } : {}) },
      timeline: [{ at, event: `${type} recorded${endpoint ? (real ? `; sending a signed POST to ${url}` : ` for ${url}; nothing sent over the internet`) : ""}`, actor: "event relay (TEST)" }],
      updatedAt: at,
    };
    this.records.set(EVENTS, [r, ...(this.records.get(EVENTS) ?? [])]);
    this.touched.add(`${EVENTS} ${r.id}`);
    if (real && endpoint && secret) this.send(r, url, secret);
  }

  private send(evt: ScreenRecord, url: string, secret: string): void {
    this.webhooks?.dispatch({ eventId: evt.id, url, secret, body: eventBody(evt) }, (attempt, result, final) => this.onAttempt(evt.id, attempt, result, final));
  }

  /** "Resend" on an Events entry whose endpoint has a signing secret: send it again for real (same event id, new signature). */
  private resend(evt: ScreenRecord): void {
    const endpointId = typeof evt.fields.endpointId === "string" ? evt.fields.endpointId : undefined;
    const endpoint = endpointId ? this.rawRows(WEBHOOKS).find((e) => e.id === endpointId) : undefined;
    const secret = endpointId ? this.webhookSecrets.get(endpointId) : undefined;
    if (!endpoint || !secret || !this.webhooks || !(endpoint.status === "ACTIVE" || endpoint.status === "FAILING")) return;
    evt.status = "SENDING";
    evt.fields = { ...evt.fields, delivered: "Sending again…", attempts: "0" };
    this.send(evt, String(endpoint.fields.value), secret);
  }

  /** One delivery attempt finished: update the Events entry, and the endpoint's health once it is known. */
  private onAttempt(eventId: string, attempt: number, result: AttemptResult, final: boolean): void {
    const evt = this.rawRows(EVENTS).find((e) => e.id === eventId);
    if (!evt) return;
    const at = new Date(this.webhooks?.now() ?? Date.now()).toISOString();
    evt.status = result.ok ? "DELIVERED" : final ? "FAILED" : "RETRYING";
    evt.fields = { ...evt.fields, delivered: result.outcome, attempts: String(attempt) };
    evt.timeline = [...evt.timeline, { at, event: `Attempt ${attempt}: ${result.outcome}${final || result.ok ? "" : "; will retry"}`, actor: "webhook sender (TEST)" }];
    evt.version += 1;
    evt.updatedAt = at;
    this.touched.add(`${EVENTS} ${evt.id}`);
    const endpoint = this.rawRows(WEBHOOKS).find((e) => e.id === evt.fields.endpointId);
    const health = result.ok ? "ACTIVE" : final ? "FAILING" : undefined;
    if (endpoint && health && endpoint.status !== health && (endpoint.status === "ACTIVE" || endpoint.status === "FAILING")) {
      endpoint.status = health;
      endpoint.version += 1;
      endpoint.updatedAt = at;
      endpoint.timeline = [...endpoint.timeline, { at, event: health === "ACTIVE" ? "Deliveries succeeding again" : `Delivery of ${evt.id} failed after ${attempt} attempts`, actor: "webhook sender (TEST)" }];
      this.touched.add(`${WEBHOOKS} ${endpoint.id}`);
    }
    this.onChange?.();
  }

  /**
   * Why a merchant may not take card payments now, or null. Applies to merchants
   * onboarded in the console (approved KYB applications): they need an ACTIVE
   * card capability on ZP-BRW-003. The original fixture merchants are unchanged.
   */
  cardBlocked(merchantId: string): string | null {
    if (!merchantId.startsWith(ONBOARDED_PREFIX)) return null;
    const active = this.rawRows("ZP-BRW-003").some((c) => c.merchantId === merchantId && c.fields.method === "card" && c.status === "ACTIVE");
    if (active) return null;
    const name = allMerchants().find((m) => m.id === merchantId)?.displayName ?? merchantId;
    return `Card payments are not enabled for ${name}. Activate its card capability in Merchants → Merchant Capabilities first.`;
  }

  /** Adds one payment to a named customer's count and total spent; creates the customer if new. Returns the customer id. */
  private creditCustomer(merchantId: string, name: string, amount: Money, at: string): string | undefined {
    const rows = this.records.get("ZP-COM-001") ?? [];
    const key = name.trim().toLowerCase();
    let c = rows.find((x) => x.merchantId === merchantId && String(x.fields.name).trim().toLowerCase() === key);
    const merchant = allMerchants().find((m) => m.id === merchantId);
    if (!merchant) return undefined;
    if (!c) {
      const seq = (this.created.get("ZP-COM-001") ?? 0) + 1;
      this.created.set("ZP-COM-001", seq);
      c = {
        id: `cus_${merchantId.slice(4)}_n${seq}`, status: "ACTIVE", version: 1, tenantId: merchant.tenantId, merchantId, legalEntityId: merchant.legalEntityId, environment: "TEST",
        fields: { name: name.trim(), email: "—", merchant: merchant.displayName, country: country(merchant.legalEntityId), currency: amount.currency,
          payments: 0, totalSpent: money(0, amount.currency), created: at.slice(0, 10), note: "—" },
        timeline: [{ at, event: "Customer created from a payment", actor: "console simulation" }], updatedAt: at,
      };
      this.records.set("ZP-COM-001", [c, ...rows]);
    }
    const total = c.fields.totalSpent as Money | undefined;
    // Totals are kept per currency: a payment in another currency counts but is not added to the total.
    const sameCurrency = !total || total.currency === amount.currency;
    c.fields = { ...c.fields, payments: Number(c.fields.payments ?? 0) + 1,
      ...(sameCurrency ? { totalSpent: money(BigInt(total?.minor ?? "0") + BigInt(amount.minor), amount.currency) } : {}) };
    c.version += 1;
    c.updatedAt = at;
    c.timeline = [...c.timeline, { at, event: `Payment of ${amount.minor} ${amount.currency} (minor units) recorded`, actor: "console simulation" }];
    this.touched.add(`ZP-COM-001 ${c.id}`);
    return c.id;
  }

  /** TEST only: adds an evidence entry to an existing payment's timeline (Transactions detail). */
  private notePayment(s: Services, n: { paymentId: string; type: string; note: string }, at: string): void {
    const p = s.data.payments("TEST").find((x) => x.id === n.paymentId);
    if (!p) return;
    p.timeline = [...p.timeline, { at, type: n.type, status: p.status, source: "console", provenance: "internal_record", note: n.note }];
    p.updatedAt = at;
  }

  /** A secret shown once on the API Keys screen: keep its digest (a roll replaces the old one, so the old secret stops working). */
  private rememberKey(screenId: string, r: ScreenRecord, once: string | undefined): void {
    if (screenId === API_KEYS && once && r.environment === "TEST") this.keyDigests.set(r.id, digestOf(once));
    // Unlike an API key, a signing secret is needed in full: deliveries are signed with it.
    if (screenId === WEBHOOKS && once && WEBHOOK_SECRET.test(once) && r.environment === "TEST") this.webhookSecrets.set(r.id, once);
  }

  /**
   * TEST only: the publishable and secret key of a sandbox made at Register,
   * created the first time they are asked for (after the email is verified).
   * They are ordinary API Keys records (ZP-STR-034), so the secret works with
   * the TEST API and can be rolled there like any other key.
   */
  sandboxKeys(merchant: Merchant, at: string): SandboxKeys {
    const tail = merchant.id.slice(4, 40).replace(/[^A-Za-z0-9]/g, "");
    const pkId = `pk_sbx_${tail}`;
    const skId = `sk_sbx_${tail}`;
    const rows = this.records.get(API_KEYS) ?? [];
    const sk = rows.find((r) => r.id === skId);
    const pk = rows.find((r) => r.id === pkId);
    const known = this.sandboxKeySecrets.get(merchant.id);
    if (sk && pk && known) {
      const current = this.keyDigests.get(skId) === digestOf(known.secret);
      return { publishable: known.publishable, secretMasked: String(sk.fields.token), ...(current ? { secret: known.secret } : {}) };
    }
    const fresh = (prefix: string) => prefix + randomBytes(18).toString("base64url").replace(/[-_]/g, "x").slice(0, 24);
    const publishable = fresh("pk_test_");
    const secret = fresh("sk_test_");
    const secretMasked = `sk_test_••••${secret.slice(-4)}`;
    const key = (id: string, name: string, token: string): ScreenRecord => ({
      id, status: "ACTIVE", version: 1, tenantId: merchant.tenantId, merchantId: merchant.id, legalEntityId: merchant.legalEntityId, environment: "TEST",
      fields: { merchant: merchant.displayName, name, token, lastUsed: "—" },
      timeline: [{ at, event: "Key created for the sandbox after the email was verified", actor: "Zoiko Pay (TEST)" }], updatedAt: at,
    });
    const made = [key(pkId, "Publishable key", publishable), key(skId, "Secret key", secretMasked)];
    this.records.set(API_KEYS, [...made, ...rows.filter((r) => r.id !== pkId && r.id !== skId)]);
    for (const r of made) this.touched.add(`${API_KEYS} ${r.id}`);
    this.keyDigests.set(skId, digestOf(secret));
    this.sandboxKeySecrets.set(merchant.id, { publishable, secret });
    this.onChange?.();
    return { publishable, secretMasked, secret };
  }

  /**
   * TEST API: the ACTIVE key whose secret is `secret`, or null. Publishable keys
   * never match (they are not secret). Updates the key's "last used" date.
   */
  apiKey(secret: string, now: number): ApiKeyMatch | null {
    if (!/^(sk|rk)_test_[A-Za-z0-9]{8,64}$/.test(secret)) return null;
    const want = Buffer.from(digestOf(secret), "hex");
    let keyId: string | undefined;
    for (const [id, d] of this.keyDigests) if (timingSafeEqual(Buffer.from(d, "hex"), want)) keyId = id;
    const r = keyId ? this.rawRows(API_KEYS).find((x) => x.id === keyId) : undefined;
    if (!r || r.status !== "ACTIVE" || r.environment !== "TEST" || !r.merchantId) return null;
    const merchant = allMerchants().find((m) => m.id === r.merchantId);
    if (!merchant) return null;
    const today = new Date(now).toISOString().slice(0, 10);
    if (r.fields.lastUsed !== today) {
      r.fields = { ...r.fields, lastUsed: today };
      this.touched.add(`${API_KEYS} ${r.id}`);
      this.onChange?.();
    }
    const restricted = secret.startsWith("rk_") ? { permission: String(r.fields.permissions ?? "") } : undefined;
    return { keyId: r.id, name: String(r.fields.name ?? r.id), merchant, ...(restricted ? { restricted } : {}) };
  }

  /**
   * TEST API: one line in Developers → Logs (ZP-STR-033) for a call made with a
   * merchant's key. Method, path, response code, key and error message only:
   * never the request body (it may hold a card number) or the key's secret.
   */
  recordApiRequest(e: { merchantId: string; keyId: string; keyName: string; method: string; path: string; code: number; error?: string; requestId: string; at: string }): void {
    const m = allMerchants().find((x) => x.id === e.merchantId);
    if (!m) return;
    const seq = (this.created.get(REQUEST_LOGS) ?? 0) + 1;
    this.created.set(REQUEST_LOGS, seq);
    const ok = e.code < 400;
    const r: ScreenRecord = {
      id: `req_new_${seq}`, status: ok ? "SUCCEEDED" : "FAILED", version: 1, tenantId: m.tenantId, merchantId: m.id, legalEntityId: m.legalEntityId, environment: "TEST",
      fields: { merchant: m.displayName, method: e.method, path: e.path.slice(0, 120), code: String(e.code), key: `${e.keyName} (${e.keyId})`,
        error: e.error ? e.error.slice(0, 200) : "—", requestId: e.requestId },
      timeline: [{ at: e.at, event: `${e.method} ${e.path.slice(0, 120)} → ${e.code}`, actor: `API key ${e.keyName} (TEST)`, ...(e.error ? { note: e.error.slice(0, 200) } : {}) }],
      updatedAt: e.at,
    };
    const rows = [r, ...(this.records.get(REQUEST_LOGS) ?? [])];
    const fromApi = rows.filter((x) => x.id.startsWith("req_new_"));
    const drop = new Set(fromApi.slice(MAX_API_LOGS).map((x) => x.id));
    for (const id of drop) this.touched.delete(`${REQUEST_LOGS} ${id}`);
    this.records.set(REQUEST_LOGS, drop.size ? rows.filter((x) => !drop.has(x.id)) : rows);
    this.touched.add(`${REQUEST_LOGS} ${r.id}`);
    this.onChange?.();
  }

  /** TEST state to save: see TestStateSnapshot. */
  snapshot(now: number): TestStateSnapshot {
    const records: Record<string, ScreenRecord[]> = {};
    for (const [screenId, rows] of this.records) {
      const kept = rows.filter((r) => this.touched.has(`${screenId} ${r.id}`));
      if (kept.length) records[screenId] = kept;
    }
    return { version: 1, savedAt: new Date(now).toISOString(), merchants: onboardedMerchants(),
      payments: this.testPayments, records, created: Object.fromEntries(this.created), apiKeyDigests: Object.fromEntries(this.keyDigests),
      webhookSecrets: Object.fromEntries(this.webhookSecrets), sandboxKeys: Object.fromEntries(this.sandboxKeySecrets) };
  }

  /**
   * Puts saved TEST state back after a restart: onboarded merchants first, then
   * simulated payments (in Transactions and in the screens' copy), then records.
   * A saved record replaces the generated one with the same id; others are added.
   */
  restore(snap: TestStateSnapshot, data: ConsoleDataSource): void {
    if (snap.version !== 1) return;
    for (const m of snap.merchants) registerTestMerchant(m);
    for (const p of [...snap.payments].reverse()) {
      if (p.environment !== "TEST") continue;
      data.recordTestPayment?.(p);
      if (!this.base.payments.some((x) => x.id === p.id)) this.base.payments.unshift(p);
      this.testPayments.unshift(p);
    }
    for (const [screenId, saved] of Object.entries(snap.records)) {
      if (!this.defs.has(screenId)) continue;
      const rows = this.records.get(screenId) ?? [];
      const byId = new Map(saved.map((r) => [r.id, r]));
      const replaced = rows.map((r) => byId.get(r.id) ?? r);
      const added = saved.filter((r) => !rows.some((x) => x.id === r.id));
      this.records.set(screenId, [...added, ...replaced]);
      for (const r of saved) this.touched.add(`${screenId} ${r.id}`);
    }
    for (const [screenId, n] of Object.entries(snap.created)) this.created.set(screenId, Math.max(this.created.get(screenId) ?? 0, n));
    for (const [keyId, d] of Object.entries(snap.apiKeyDigests ?? {})) if (/^[a-f0-9]{64}$/.test(d)) this.keyDigests.set(keyId, d);
    for (const [endpointId, secret] of Object.entries(snap.webhookSecrets ?? {})) if (WEBHOOK_SECRET.test(secret)) this.webhookSecrets.set(endpointId, secret);
    for (const [merchantId, k] of Object.entries(snap.sandboxKeys ?? {})) {
      if (/^pk_test_[A-Za-z0-9]{8,64}$/.test(k.publishable) && /^sk_test_[A-Za-z0-9]{8,64}$/.test(k.secret)) this.sandboxKeySecrets.set(merchantId, k);
    }
    // A delivery still in progress when the console stopped will not finish by itself.
    for (const evt of this.rawRows(EVENTS)) {
      if (evt.status !== "SENDING" && evt.status !== "RETRYING") continue;
      evt.status = "FAILED";
      evt.fields = { ...evt.fields, delivered: "Interrupted by a restart: use Resend" };
    }
  }

  /** Records the caller may act on now: the basis for notifications. */
  actionable(s: Services, ctx: CallContext) {
    if (ctx.principal.environment !== "TEST") return [];
    const out: { screenId: string; recordId: string; label: string; at: string }[] = [];
    for (const d of SCREEN_DEFS) {
      if (!this.canSeeScreen(ctx.principal, d)) continue;
      for (const r of this.rows(s, ctx, d)) {
        const act = Object.values(d.actions).find((rule) => !rule.quiet && rule.label !== "Run simulation" && this.check(ctx.principal, rule, r) === null);
        if (act) out.push({ screenId: d.id, recordId: r.id, label: `${d.title}: ${act.label.toLowerCase()} needed`, at: r.updatedAt });
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Text search over records the caller may see. */
  search(s: Services, ctx: CallContext, q: string) {
    if (ctx.principal.environment !== "TEST") return [];
    const needle = q.toLowerCase();
    const out: { screenId: string; recordId: string; label: string }[] = [];
    for (const d of SCREEN_DEFS) {
      if (!this.canSeeScreen(ctx.principal, d)) continue;
      for (const r of this.rows(s, ctx, d)) {
        if (r.id.toLowerCase().includes(needle) || JSON.stringify(r.fields).toLowerCase().includes(needle)) {
          out.push({ screenId: d.id, recordId: r.id, label: `${d.title} · ${r.status}` });
          if (out.length >= 12) return out;
        }
      }
    }
    return out;
  }
}

/** Endpoint subscriptions (Developer Hub "Events to send") → the Stripe event types they receive. */
const SUBSCRIPTION: Record<string, string> = {
  "payment_intent.succeeded": "payment.captured",
  "payment_intent.payment_failed": "payment.failed",
  "charge.refunded": "refund.succeeded",
};
function listensFor(scopes: unknown, type: string): boolean {
  const list = Array.isArray(scopes) ? scopes.map(String) : [];
  return list.includes("All payment events") || list.includes(SUBSCRIPTION[type] ?? type);
}

/** The JSON a webhook endpoint receives for an Events entry (Stripe's event shape; TEST, livemode false). */
function eventBody(evt: ScreenRecord): string {
  const type = String(evt.fields.type);
  const object = type.startsWith("charge.dispute.") ? "dispute" : type.split(".").slice(0, -1).join(".");
  const created = Math.floor(Date.parse(evt.timeline[0]?.at ?? evt.updatedAt) / 1000);
  return JSON.stringify({ id: evt.id, object: "event", api_version: "2026-11-01", created, livemode: false, type,
    data: { object: { id: String(evt.fields.resource), object } } });
}

const TEST_CARD_OK = TEST_CARDS["4242424242424242"] as TestCard;
const TEST_CARD_DECLINED = TEST_CARDS["4000000000000002"] as TestCard;
