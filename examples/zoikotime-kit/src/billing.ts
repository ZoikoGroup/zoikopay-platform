/**
 * ZoikoTime TEST billing reference service.
 *
 * Owns what spec 02-08 leaves with the selling platform: accounts, workspaces, trials, plans, promotion codes,
 * tax/FX, invoices, receipts, renewals, plan changes with proration, and entitlement. Zoiko Pay only moves the
 * money: hosted checkout (with the buyer's recurring authorization), merchant-initiated mandate charges, refunds
 * and signed webhooks. TEST only: no real email is sent (OTP codes go to a TEST outbox) and payment outcomes come
 * from the Zoiko Pay sandbox, which labels them simulated. State is persisted write-through in SQLite.
 */
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  PLANS, PricingError, TEST_PROMOS, TRIAL_DAYS, authorizationCap, mulDivHalfUp, prorationFor, quote, taxRuleFor, validatePromo,
  type Currency, type PlanId, type Promo, type ProrationResult, type Quote,
} from './pricing.ts';
import { KitStore, type Collection } from './store.ts';
import { ZoikoPayError, verifyWebhookSignature, type ZoikoPayApi } from './zoikopay.ts';

export class KitError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const DAY = 86_400_000;
const OTP_TTL_MS = 10 * 60_000;
const OTP_RESEND_MS = 60_000;
const OTP_MAX_ATTEMPTS = 5;
const MAX_RENEWAL_ATTEMPTS = 3;
/** TEST assumption: the trial covers up to 5 workers (the real ZoikoTime trial terms are not in this repository). */
const TRIAL_SEATS = 5;
/**
 * Default headroom in the recurring authorization: 0, so the buyer authorizes exactly the renewal price and any
 * higher charge (an upgrade, more workers) needs their explicit new authorization at checkout. Configurable
 * (KIT_CAP_HEADROOM_BPS, 0-10000 basis points); any headroom is disclosed in the consent text's cap.
 */
export const DEFAULT_CAP_HEADROOM_BPS = 0;
export const MAX_CAP_HEADROOM_BPS = 10_000;
const SCENARIOS = ['SUCCEEDED', 'FAILED', 'PENDING', 'CANCELED', 'TIMED_OUT'];

export interface Account {
  id: string; email: string; fullName: string; verified: boolean; createdAt: string;
  otpHash?: string; otpExpiresAt?: number; otpAttempts: number; otpSentAt?: number;
}
export interface Organization { id: string; accountId: string; name: string; country: string; createdAt: string }
export interface Workspace { id: string; orgId: string; name: string; createdAt: string; trialEndsAt: string }

export interface BillingDetails { name: string; email: string; country: string; line1: string; city: string; postalCode: string; state?: string; taxId?: string }

export type SubscriptionStatus = 'incomplete' | 'active' | 'past_due' | 'canceled';
export interface PendingChange { plan: PlanId; workers: number; effectiveAt: string; requestedAt: string }
export interface Subscription {
  id: string; workspaceId: string; status: SubscriptionStatus; plan: PlanId; workers: number; currency: Currency; country: string;
  promoCode?: string; billing: BillingDetails; customerReference: string;
  mandateId?: string; mandateMaxMinor?: number; mandateInterval?: 'month' | 'year';
  currentPeriodStart?: string; currentPeriodEnd?: string;
  /** Net price (before tax) the current period's plan costs for a full period; the base for proration credit. */
  periodNetMinor?: number;
  /** Credit balance from a change that cost less than the unused time (applied to the next renewal, before tax). */
  creditMinor: number;
  pendingChange?: PendingChange;
  cancelAtPeriodEnd: boolean; canceledAt?: string; createdAt: string; updatedAt: string;
}

export type InvoiceKind = 'initial' | 'renewal' | 'proration';
export type InvoiceStatus = 'open' | 'paid' | 'payment_failed' | 'void' | 'refunded' | 'partially_refunded' | 'requires_action';
export interface InvoiceAttempt { at: string; kind: 'checkout' | 'mandate_charge' | 'refund'; paymentId?: string; sessionId?: string; status: string; reason?: string; amountMinor?: number }
export interface Invoice {
  id: string; number: string; workspaceId: string; subscriptionId: string; kind: InvoiceKind; status: InvoiceStatus;
  /** Full-period quote of the plan the invoice is for (for proration invoices: the new plan). */
  quote: Quote; currency: Currency;
  /** What is actually charged: net + tax after proration or credit. */
  netMinor: number; taxMinor: number; totalMinor: number; creditAppliedMinor: number;
  proration?: ProrationResult & { fromPlan: PlanId; fromWorkers: number; toPlan: PlanId; toWorkers: number; intervalChange: boolean };
  periodStart: string; periodEnd: string;
  /** Set when paying this invoice through a new hosted checkout replaces the subscription's mandate. */
  mandateSwap?: { maxMinor: number; interval: 'month' | 'year'; previousMandateId?: string; done?: boolean };
  checkoutSessionId?: string; checkoutUrl?: string; paymentId?: string; paidAt?: string; refundedMinor: number;
  attempts: InvoiceAttempt[]; createdAt: string; updatedAt: string; simulated: boolean;
}

export interface Receipt {
  id: string; number: string; kind: 'payment' | 'refund'; workspaceId: string; invoiceId: string; invoiceNumber: string;
  description: string; amountMinor: number; currency: Currency; paymentId: string; method: string; at: string;
  simulated: true; livemode: false;
}

export interface KitOptions {
  zoikoPay: ZoikoPayApi;
  webhookSecret: string;
  /** Where Zoiko Pay sends the buyer back to: `${publicOrigin}/billing/return` and `/billing/cancel`. */
  publicOrigin: string;
  now?: () => number;
  /** SQLite file for persistence; ':memory:' (default) keeps nothing. */
  dbPath?: string;
  capHeadroomBps?: number;
}

export interface ChangePreview {
  kind: 'upgrade' | 'downgrade' | 'none';
  effective: 'now' | 'period_end';
  from: { plan: PlanId; workers: number };
  to: { plan: PlanId; workers: number };
  currency: Currency;
  newRenewal: Quote;
  proration?: ProrationResult;
  intervalChange: boolean;
  path: 'mandate' | 'checkout' | 'credit' | 'scheduled' | 'none';
  periodEnd?: string;
  reason: string;
}

function sha256(s: string): string { return createHash('sha256').update(s, 'utf8').digest('hex'); }
function id(prefix: string): string { return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 20)}`; }
function addInterval(fromMs: number, interval: 'month' | 'year'): number {
  const d = new Date(fromMs);
  if (interval === 'year') d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
}
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}
function formatMinor(minor: number, currency: Currency): string {
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-GB', { style: 'currency', currency }).format(minor / 100);
}

export class ZoikoTimeBilling {
  private readonly zp: ZoikoPayApi;
  private readonly webhookSecret: string;
  private readonly origin: string;
  private readonly baseNow: () => number;
  private readonly headroomBps: number;
  private readonly store: KitStore;
  /** TEST clock offset so trial expiry and renewals can be exercised without waiting. */
  private clockOffsetMs = 0;

  readonly accounts = new Map<string, Account>();
  private readonly accountsByEmail = new Map<string, string>();
  private readonly sessions = new Map<string, string>();
  readonly orgs = new Map<string, Organization>();
  readonly workspaces = new Map<string, Workspace>();
  readonly subscriptions = new Map<string, Subscription>();
  readonly invoices = new Map<string, Invoice>();
  readonly receipts = new Map<string, Receipt>();
  private readonly processedEvents = new Set<string>();
  private readonly promoRedemptions = new Map<string, Set<string>>();
  private readonly locks = new Set<string>();
  private seq = { invoice: 0, receipt: 0, refund: 0 };
  /** TEST outbox: OTP emails that a real deployment would send through an email provider. */
  readonly outbox: Array<{ to: string; subject: string; code: string; at: string }> = [];
  readonly events: Array<{ id: string; type: string; outcome: string; at: string }> = [];

  constructor(opts: KitOptions) {
    this.zp = opts.zoikoPay;
    this.webhookSecret = opts.webhookSecret;
    this.origin = opts.publicOrigin.replace(/\/$/, '');
    this.baseNow = opts.now ?? Date.now;
    const headroom = opts.capHeadroomBps ?? DEFAULT_CAP_HEADROOM_BPS;
    if (!Number.isInteger(headroom) || headroom < 0 || headroom > MAX_CAP_HEADROOM_BPS) {
      throw new Error(`capHeadroomBps must be an integer from 0 to ${MAX_CAP_HEADROOM_BPS}.`);
    }
    this.headroomBps = headroom;
    this.store = new KitStore(opts.dbPath ?? ':memory:');
    this.load();
  }

  // ---------------------------------------------------------------- Persistence

  private load(): void {
    for (const [k, v] of this.store.load<Account>('accounts')) { this.accounts.set(k, v); this.accountsByEmail.set(v.email, k); }
    for (const [k, v] of this.store.load<string>('sessions')) this.sessions.set(k, v);
    for (const [k, v] of this.store.load<Organization>('orgs')) this.orgs.set(k, v);
    for (const [k, v] of this.store.load<Workspace>('workspaces')) this.workspaces.set(k, v);
    for (const [k, v] of this.store.load<Subscription>('subscriptions')) this.subscriptions.set(k, v);
    for (const [k, v] of this.store.load<Invoice>('invoices')) this.invoices.set(k, v);
    for (const [k, v] of this.store.load<Receipt>('receipts')) this.receipts.set(k, v);
    for (const [k] of this.store.load<true>('processed_events')) this.processedEvents.add(k);
    for (const [, v] of this.store.load<{ code: string; subscriptionId: string }>('promo_redemptions')) {
      const set = this.promoRedemptions.get(v.code) ?? new Set<string>();
      set.add(v.subscriptionId);
      this.promoRedemptions.set(v.code, set);
    }
    for (const [, v] of this.store.load<ZoikoTimeBilling['outbox'][number]>('outbox')) this.outbox.push(v);
    for (const [, v] of this.store.load<ZoikoTimeBilling['events'][number]>('events')) this.events.push(v);
    const meta = new Map(this.store.load<unknown>('meta'));
    if (typeof meta.get('clockOffsetMs') === 'number') this.clockOffsetMs = meta.get('clockOffsetMs') as number;
    if (meta.get('seq')) this.seq = meta.get('seq') as ZoikoTimeBilling['seq'];
  }

  /** Writes every changed record (one SQLite transaction). Called after each state-changing operation. */
  persist(): void {
    const promo: Array<[string, unknown]> = [];
    for (const [code, subs] of this.promoRedemptions) for (const s of subs) promo.push([`${code}|${s}`, { code, subscriptionId: s }]);
    const snapshot: Array<[Collection, Iterable<[string, unknown]>]> = [
      ['accounts', this.accounts], ['sessions', this.sessions], ['orgs', this.orgs], ['workspaces', this.workspaces],
      ['subscriptions', this.subscriptions], ['invoices', this.invoices], ['receipts', this.receipts],
      ['processed_events', [...this.processedEvents].map(e => [e, true] as [string, unknown])],
      ['promo_redemptions', promo],
      ['outbox', this.outbox.map((m, i) => [String(i).padStart(8, '0'), m] as [string, unknown])],
      ['events', this.events.map(e => [e.id, e] as [string, unknown])],
      ['meta', [['clockOffsetMs', this.clockOffsetMs], ['seq', this.seq]]],
    ];
    this.store.sync(snapshot);
  }

  close(): void { this.store.close(); }

  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } finally { this.persist(); }
  }
  private txSync<T>(fn: () => T): T {
    try { return fn(); } finally { this.persist(); }
  }

  now(): number { return this.baseNow() + this.clockOffsetMs; }
  advanceClock(days: number): string {
    if (!Number.isInteger(days) || days < 0 || days > 800) throw new KitError(400, 'invalid', 'days must be 0..800');
    return this.txSync(() => {
      this.clockOffsetMs += days * DAY;
      return new Date(this.now()).toISOString();
    });
  }
  private iso(ms = this.now()): string { return new Date(ms).toISOString(); }

  private async locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    if (this.locks.has(key)) throw new KitError(409, 'in_progress', 'Another request for this item is in progress. Try again.');
    this.locks.add(key);
    try { return await fn(); } finally { this.locks.delete(key); }
  }

  // ---------------------------------------------------------------- 1. Accounts and email OTP

  register(input: { email?: unknown; fullName?: unknown }): { accountId: string; otpSent: boolean } {
    return this.txSync(() => {
      const email = String(input.email ?? '').trim().toLowerCase();
      const fullName = String(input.fullName ?? '').trim();
      if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/.test(email)) throw new KitError(400, 'email_invalid', 'Enter a valid email address.');
      if (fullName.length < 2 || fullName.length > 120) throw new KitError(400, 'name_invalid', 'Enter your full name.');
      const existing = this.accountsByEmail.get(email);
      if (existing) {
        const acc = this.accounts.get(existing) as Account;
        if (acc.verified) throw new KitError(409, 'email_taken', 'An account already exists for this email. Sign in instead.');
        this.sendOtp(acc);
        return { accountId: acc.id, otpSent: true };
      }
      const acc: Account = { id: id('acct'), email, fullName, verified: false, createdAt: this.iso(), otpAttempts: 0 };
      this.accounts.set(acc.id, acc);
      this.accountsByEmail.set(email, acc.id);
      this.sendOtp(acc, true);
      return { accountId: acc.id, otpSent: true };
    });
  }

  resendOtp(accountId: string): void {
    this.txSync(() => {
      const acc = this.accounts.get(accountId);
      if (!acc || acc.verified) throw new KitError(404, 'not_found', 'No pending verification.');
      this.sendOtp(acc);
    });
  }

  private sendOtp(acc: Account, first = false): void {
    if (!first && acc.otpSentAt && this.now() - acc.otpSentAt < OTP_RESEND_MS) {
      throw new KitError(429, 'otp_cooldown', 'Wait a minute before requesting another code.');
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    acc.otpHash = sha256(`${acc.id}:${code}`);
    acc.otpExpiresAt = this.now() + OTP_TTL_MS;
    acc.otpAttempts = 0;
    acc.otpSentAt = this.now();
    this.outbox.push({ to: acc.email, subject: 'Your ZoikoTime verification code', code, at: this.iso() });
  }

  verifyOtp(accountId: string, code: unknown): { sessionToken: string } {
    return this.txSync(() => {
      const acc = this.accounts.get(accountId);
      if (!acc || acc.verified || !acc.otpHash || !acc.otpExpiresAt) throw new KitError(404, 'not_found', 'No pending verification.');
      if (acc.otpAttempts >= OTP_MAX_ATTEMPTS) throw new KitError(429, 'otp_locked', 'Too many attempts. Request a new code.');
      if (this.now() > acc.otpExpiresAt) throw new KitError(400, 'otp_expired', 'This code has expired. Request a new code.');
      acc.otpAttempts += 1;
      const given = /^\d{6}$/.test(String(code ?? '')) ? sha256(`${acc.id}:${String(code)}`) : '';
      const ok = given.length === acc.otpHash.length && timingSafeEqual(Buffer.from(given), Buffer.from(acc.otpHash));
      if (!ok) throw new KitError(400, 'otp_invalid', `Incorrect code. ${OTP_MAX_ATTEMPTS - acc.otpAttempts} attempts left.`);
      acc.verified = true;
      delete acc.otpHash;
      delete acc.otpExpiresAt;
      const token = randomBytes(24).toString('base64url');
      this.sessions.set(sha256(token), acc.id);
      return { sessionToken: token };
    });
  }

  authenticate(token: string | undefined): Account {
    const accId = token ? this.sessions.get(sha256(token)) : undefined;
    const acc = accId ? this.accounts.get(accId) : undefined;
    if (!acc || !acc.verified) throw new KitError(401, 'unauthenticated', 'Sign in to continue.');
    return acc;
  }

  // ---------------------------------------------------------------- 2/3. Organization, workspace, trial

  createOrganization(acc: Account, input: { name?: unknown; country?: unknown; workspaceName?: unknown }): { org: Organization; workspace: Workspace } {
    return this.txSync(() => {
      if ([...this.orgs.values()].some(o => o.accountId === acc.id)) throw new KitError(409, 'org_exists', 'This account already has an organization.');
      const name = String(input.name ?? '').trim();
      const country = String(input.country ?? '').trim().toUpperCase();
      const workspaceName = String(input.workspaceName ?? '').trim() || name;
      if (name.length < 2 || name.length > 120) throw new KitError(400, 'org_invalid', 'Enter an organization name.');
      if (!/^[A-Z]{2}$/.test(country)) throw new KitError(400, 'country_invalid', 'Choose a country.');
      const org: Organization = { id: id('org'), accountId: acc.id, name, country, createdAt: this.iso() };
      this.orgs.set(org.id, org);
      const ws: Workspace = { id: id('ws'), orgId: org.id, name: workspaceName.slice(0, 120), createdAt: this.iso(), trialEndsAt: this.iso(this.now() + TRIAL_DAYS * DAY) };
      this.workspaces.set(ws.id, ws);
      return { org, workspace: ws };
    });
  }

  workspaceFor(acc: Account): { org: Organization; workspace: Workspace } {
    const org = [...this.orgs.values()].find(o => o.accountId === acc.id);
    const workspace = org ? [...this.workspaces.values()].find(w => w.orgId === org.id) : undefined;
    if (!org || !workspace) throw new KitError(404, 'no_workspace', 'Create your organization first.');
    return { org, workspace };
  }

  private subscriptionFor(workspaceId: string): Subscription | undefined {
    return [...this.subscriptions.values()].filter(s => s.workspaceId === workspaceId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }

  // ---------------------------------------------------------------- 4-7. Quotes and promotion codes

  private promoUses(code: string): number { return this.promoRedemptions.get(code)?.size ?? 0; }

  quoteFor(input: { plan?: unknown; workers?: unknown; country?: unknown; currency?: unknown; promoCode?: unknown }): Quote {
    const plan = String(input.plan ?? '') as PlanId;
    if (!PLANS[plan]) throw new KitError(400, 'plan_invalid', 'Choose the monthly or annual plan.');
    let promo: Promo | undefined;
    try {
      const code = String(input.promoCode ?? '').trim();
      if (code) promo = validatePromo(code, plan, this.now(), c => this.promoUses(c));
      return quote({
        plan,
        workers: Number(input.workers),
        country: String(input.country ?? ''),
        currency: input.currency ? String(input.currency) as Currency : undefined,
        promo,
      });
    } catch (e) {
      if (e instanceof PricingError) throw new KitError(400, e.code, e.message);
      throw e;
    }
  }

  /** Full-period renewal quote for a plan on this subscription (forever promos only, and only if valid for the plan). */
  private renewalQuote(sub: Subscription, plan: PlanId, workers: number): Quote {
    const promo = sub.promoCode ? TEST_PROMOS.find(p => p.code === sub.promoCode && p.plans.includes(plan)) : undefined;
    try {
      return quote({ plan, workers, country: sub.country, currency: sub.currency, promo, invoiceKind: 'renewal' });
    } catch (e) {
      if (e instanceof PricingError) throw new KitError(400, e.code, e.message);
      throw e;
    }
  }

  private capFor(renewalTotalMinor: number): number { return authorizationCap(renewalTotalMinor, this.headroomBps); }

  // ---------------------------------------------------------------- 8/10/11. Subscribe through hosted checkout

  async startCheckout(acc: Account, input: Record<string, unknown>): Promise<{ invoice: Invoice; checkoutUrl: string }> {
    const { workspace } = this.workspaceFor(acc);
    return this.tx(() => this.locked(`checkout:${workspace.id}`, async () => {
      const current = this.subscriptionFor(workspace.id);
      if (current && (current.status === 'active' || current.status === 'past_due') && !current.cancelAtPeriodEnd) {
        throw new KitError(409, 'already_subscribed', 'This workspace already has a subscription.');
      }
      const billing = this.billingDetails(input.billing, acc);
      const q = this.quoteFor({ ...input, country: billing.country });
      const plan = PLANS[q.plan];

      // Reuse an open initial invoice for the same quote (double-click / reload safe); otherwise start fresh.
      const digest = sha256(JSON.stringify([q, billing]));
      let sub = current && current.status === 'incomplete' ? current : undefined;
      let invoice = sub ? [...this.invoices.values()].find(i => i.subscriptionId === sub?.id && i.kind === 'initial' && i.status === 'open') : undefined;
      if (invoice && sub && sha256(JSON.stringify([invoice.quote, sub.billing])) !== digest) {
        invoice.status = 'void';
        invoice.updatedAt = this.iso();
        invoice = undefined;
      }
      if (!sub) {
        sub = {
          id: id('sub'), workspaceId: workspace.id, status: 'incomplete', plan: q.plan, workers: q.workers, currency: q.currency, country: q.country,
          promoCode: q.promo?.code, billing, customerReference: `zt_${workspace.id}`, creditMinor: 0, cancelAtPeriodEnd: false,
          createdAt: this.iso(), updatedAt: this.iso(),
        };
        this.subscriptions.set(sub.id, sub);
      } else {
        Object.assign(sub, { plan: q.plan, workers: q.workers, currency: q.currency, country: q.country, promoCode: q.promo?.code, billing, updatedAt: this.iso() });
      }
      if (!invoice) {
        const start = this.now();
        invoice = this.newInvoice(sub, 'initial', q, start, addInterval(start, plan.interval));
      }
      // The authorization covers renewals at the regular price (a first-invoice-only promo is not renewed) plus headroom.
      const cap = this.capFor(Math.max(q.totalMinor, this.renewalQuote(sub, q.plan, q.workers).totalMinor));
      invoice.mandateSwap = { maxMinor: cap, interval: plan.interval };
      const url = await this.hostedCheckout(sub, invoice, workspace, `${q.planName} subscription for ${workspace.name}`, cap, plan.interval, 'checkout');
      return { invoice, checkoutUrl: url };
    }));
  }

  /** Opens (or reuses) a Zoiko Pay hosted checkout with a recurring authorization for an invoice. */
  private async hostedCheckout(sub: Subscription, invoice: Invoice, workspace: Workspace, recurringDescription: string, cap: number,
    interval: 'month' | 'year', purpose: string): Promise<string> {
    const reusable = invoice.checkoutSessionId && invoice.checkoutUrl
      ? await this.zp.getCheckoutSession(invoice.checkoutSessionId).catch(() => undefined) : undefined;
    if (reusable && String(reusable.status).toUpperCase() === 'OPEN' && invoice.checkoutUrl) return invoice.checkoutUrl;
    const attemptNo = invoice.attempts.filter(a => a.kind === 'checkout' && a.sessionId).length + 1;
    const q = invoice.quote;
    const session = await this.zp.createCheckoutSession({
      orderId: invoice.id,
      amountMinor: invoice.netMinor,
      taxMinor: invoice.taxMinor,
      currency: invoice.currency,
      productDescription: invoice.kind === 'proration'
        ? `Plan change to ${q.planName}, ${q.workers} worker${q.workers === 1 ? '' : 's'} (prorated)`
        : `${q.planName}: ${q.workers} worker${q.workers === 1 ? '' : 's'}${invoice.kind === 'renewal' ? ' (renewal)' : ''}`,
      customerReference: sub.customerReference,
      customerEmail: sub.billing.email,
      allowedPaymentMethods: ['MOCK_CARD'],
      successUrl: `${this.origin}/billing/return?invoice=${invoice.id}`,
      cancelUrl: `${this.origin}/billing/cancel?invoice=${invoice.id}`,
      expiresInSeconds: 1800,
      metadata: { workspace_id: workspace.id, invoice_id: invoice.id, purpose, plan: q.plan, workers: String(q.workers), billing_country: sub.billing.country },
      recurring: { description: recurringDescription.slice(0, 200), interval, maxAmountMinor: cap },
    }, `zt-${invoice.id}-${attemptNo}`);
    invoice.checkoutSessionId = session.id;
    invoice.checkoutUrl = session.checkoutUrl;
    invoice.attempts.push({ at: this.iso(), kind: 'checkout', sessionId: session.id, status: 'open' });
    invoice.updatedAt = this.iso();
    return session.checkoutUrl;
  }

  private billingDetails(raw: unknown, acc: Account): BillingDetails {
    const b = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const s = (k: string, max = 120) => String(b[k] ?? '').trim().slice(0, max);
    const d: BillingDetails = { name: s('name'), email: s('email') || acc.email, country: s('country').toUpperCase(), line1: s('line1', 200), city: s('city'), postalCode: s('postalCode', 16), state: s('state') || undefined, taxId: s('taxId', 40) || undefined };
    const missing: string[] = [];
    if (d.name.length < 2) missing.push('name');
    if (!/^[A-Z]{2}$/.test(d.country)) missing.push('country');
    if (d.line1.length < 3) missing.push('address');
    if (d.city.length < 2) missing.push('city');
    // Country-specific checks (TEST rules; a production address service would replace these).
    const postal: Record<string, RegExp> = { GB: /^[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/i, US: /^\d{5}(-\d{4})?$/, IN: /^\d{6}$/, DE: /^\d{5}$/, FR: /^\d{5}$/, AU: /^\d{4}$/ };
    if (postal[d.country] ? !postal[d.country].test(d.postalCode) : d.postalCode.length > 0 && d.postalCode.length < 3) missing.push('postalCode');
    if ((d.country === 'US' || d.country === 'IN' || d.country === 'AU') && !d.state) missing.push('state');
    if (d.country === 'IN' && d.taxId && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(d.taxId)) missing.push('taxId (GSTIN)');
    if (d.country === 'GB' && d.taxId && !/^GB\d{9}(\d{3})?$/.test(d.taxId)) missing.push('taxId (VAT number)');
    if (missing.length) throw new KitError(400, 'billing_invalid', `Check these billing fields: ${missing.join(', ')}.`);
    return d;
  }

  private newInvoice(sub: Subscription, kind: InvoiceKind, q: Quote, startMs: number, endMs: number,
    opts: { fixedId?: string; netMinor?: number; taxMinor?: number; creditAppliedMinor?: number } = {}): Invoice {
    this.seq.invoice += 1;
    const netMinor = opts.netMinor ?? q.netMinor;
    const taxMinor = opts.taxMinor ?? q.tax.amountMinor;
    const inv: Invoice = {
      id: opts.fixedId ?? id('inv'), number: `ZT-TEST-${String(this.seq.invoice).padStart(6, '0')}`, workspaceId: sub.workspaceId, subscriptionId: sub.id,
      kind, status: 'open', quote: q, currency: q.currency, netMinor, taxMinor, totalMinor: netMinor + taxMinor, creditAppliedMinor: opts.creditAppliedMinor ?? 0,
      periodStart: this.iso(startMs), periodEnd: this.iso(endMs), refundedMinor: 0, attempts: [], createdAt: this.iso(), updatedAt: this.iso(), simulated: true,
    };
    this.invoices.set(inv.id, inv);
    return inv;
  }

  // ---------------------------------------------------------------- 15. Webhooks and reconciliation

  async handleWebhook(signatureHeader: string, rawBody: string): Promise<{ status: number; outcome: string }> {
    if (!verifyWebhookSignature(signatureHeader, rawBody, this.webhookSecret, Math.floor(Date.now() / 1000))) {
      return { status: 400, outcome: 'invalid_signature' };
    }
    let evt: { id?: string; type?: string; livemode?: boolean; data?: Record<string, unknown> };
    try { evt = JSON.parse(rawBody); } catch { return { status: 400, outcome: 'invalid_json' }; }
    if (!evt.id || !evt.type || !evt.data) return { status: 400, outcome: 'invalid_event' };
    if (evt.livemode !== false) return { status: 400, outcome: 'livemode_refused' };
    const eventId = evt.id;
    if (this.processedEvents.has(eventId)) return { status: 200, outcome: 'duplicate_ignored' };
    return this.tx(async () => {
      const outcome = await this.applyEvent(evt.type as string, evt.data as Record<string, unknown>);
      this.processedEvents.add(eventId);
      this.events.push({ id: eventId, type: evt.type as string, outcome, at: this.iso() });
      return { status: 200, outcome };
    });
  }

  private async applyEvent(type: string, data: Record<string, unknown>): Promise<string> {
    const orderId = typeof data.order_id === 'string' ? data.order_id : undefined;
    const invoice = orderId ? this.invoices.get(orderId) : undefined;
    switch (type) {
      case 'checkout.session.completed':
      case 'payment.succeeded':
        if (!invoice || typeof data.payment_id !== 'string') return 'ignored_unknown_order';
        return this.reconcilePayment(invoice, data.payment_id, typeof data.mandate_id === 'string' ? data.mandate_id : undefined);
      case 'payment.failed':
        if (!invoice) return 'ignored_unknown_order';
        this.recordFailure(invoice, typeof data.payment_id === 'string' ? data.payment_id : undefined, String(data.failure_reason ?? 'declined'));
        return 'invoice_payment_failed';
      case 'payment.pending':
        return invoice ? 'invoice_pending' : 'ignored_unknown_order';
      case 'payment.refunded':
        if (!invoice || typeof data.payment_id !== 'string') return 'ignored_unknown_order';
        return this.reconcileRefund(invoice, data.payment_id);
      case 'mandate.created': {
        const sub = [...this.subscriptions.values()].find(s => s.customerReference === data.customer_reference && !s.mandateId);
        if (sub && typeof data.mandate_id === 'string') {
          sub.mandateId = data.mandate_id;
          sub.mandateMaxMinor = Number(data.max_amount_minor);
          if (data.interval === 'month' || data.interval === 'year') sub.mandateInterval = data.interval;
        }
        return sub ? 'mandate_linked' : 'ignored';
      }
      case 'mandate.revoked': {
        const sub = [...this.subscriptions.values()].find(s => s.mandateId === data.mandate_id);
        if (!sub) return 'ignored';
        sub.mandateId = undefined;
        if (sub.status === 'active' || sub.status === 'past_due') sub.cancelAtPeriodEnd = true;
        sub.updatedAt = this.iso();
        return 'subscription_will_not_renew';
      }
      case 'checkout.session.expired':
        if (invoice && (invoice.status === 'open' || invoice.status === 'requires_action' || invoice.status === 'payment_failed')) {
          invoice.attempts.push({ at: this.iso(), kind: 'checkout', sessionId: String(data.session_id ?? ''), status: 'expired' });
        }
        return 'checkout_expired';
      default:
        return 'ignored';
    }
  }

  /** Never trusts a webhook amount: reads the payment back from Zoiko Pay and checks order, amount and currency. */
  async reconcilePayment(invoice: Invoice, paymentId: string, mandateId?: string): Promise<string> {
    const p = await this.zp.getPayment(paymentId);
    if (p.orderId !== invoice.id) return 'mismatch_order';
    if (p.currency !== invoice.currency || p.amountMinor !== invoice.totalMinor) {
      invoice.attempts.push({ at: this.iso(), kind: 'checkout', paymentId, status: 'amount_mismatch', reason: `${p.amountMinor} ${p.currency}` });
      return 'mismatch_amount';
    }
    if (p.status !== 'SUCCEEDED') return `payment_${p.status.toLowerCase()}`;
    const sub = this.subscriptions.get(invoice.subscriptionId) as Subscription;
    if (mandateId) await this.linkMandate(sub, invoice, mandateId);
    if (invoice.status === 'paid' || invoice.status === 'refunded' || invoice.status === 'partially_refunded') {
      if (invoice.paymentId && invoice.paymentId !== paymentId) return 'duplicate_payment_for_invoice';
      return 'already_paid';
    }
    invoice.status = 'paid';
    invoice.paymentId = paymentId;
    invoice.paidAt = this.iso();
    invoice.updatedAt = this.iso();
    invoice.attempts.push({ at: this.iso(), kind: invoice.attempts.some(a => a.paymentId === paymentId && a.kind === 'mandate_charge') ? 'mandate_charge' : 'checkout', paymentId, status: 'succeeded' });
    this.applyPaidInvoice(sub, invoice);
    if (invoice.quote.promo && invoice.kind === 'initial') {
      const set = this.promoRedemptions.get(invoice.quote.promo.code) ?? new Set<string>();
      set.add(sub.id);
      this.promoRedemptions.set(invoice.quote.promo.code, set);
    }
    await this.issueReceipt(invoice, p.tokenSummary, sub.mandateId);
    return 'invoice_paid';
  }

  /** Links the mandate created by a hosted checkout; replaces (and revokes) the previous one when the checkout asked to. */
  private async linkMandate(sub: Subscription, invoice: Invoice, mandateId: string): Promise<void> {
    const swap = invoice.mandateSwap;
    if (sub.mandateId === mandateId) {
      if (swap) { sub.mandateMaxMinor = swap.maxMinor; sub.mandateInterval = swap.interval; swap.done = true; }
      return;
    }
    if (!sub.mandateId) {
      sub.mandateId = mandateId;
      if (swap) { sub.mandateMaxMinor = swap.maxMinor; sub.mandateInterval = swap.interval; swap.done = true; }
      return;
    }
    if (swap && !swap.done) {
      const previous = sub.mandateId;
      sub.mandateId = mandateId;
      sub.mandateMaxMinor = swap.maxMinor;
      sub.mandateInterval = swap.interval;
      swap.previousMandateId = previous;
      swap.done = true;
      // The old authorization is no longer needed: revoke it so it can never be charged again.
      await this.zp.revokeMandate(previous).catch(() => undefined);
    }
  }

  private applyPaidInvoice(sub: Subscription, inv: Invoice): void {
    sub.status = 'active';
    sub.updatedAt = this.iso();
    if (inv.kind === 'proration' && inv.proration) {
      const pr = inv.proration;
      sub.plan = pr.toPlan;
      sub.workers = pr.toWorkers;
      sub.periodNetMinor = inv.quote.netMinor;
      sub.pendingChange = undefined;
      if (pr.intervalChange) { sub.currentPeriodStart = inv.periodStart; sub.currentPeriodEnd = inv.periodEnd; }
      return;
    }
    sub.currentPeriodStart = inv.periodStart;
    sub.currentPeriodEnd = inv.periodEnd;
    sub.plan = inv.quote.plan;
    sub.workers = inv.quote.workers;
    sub.periodNetMinor = inv.quote.netMinor;
    sub.creditMinor = Math.max(0, sub.creditMinor - inv.creditAppliedMinor);
  }

  private async methodSummary(tokenSummary: string | undefined, mandateId: string | undefined): Promise<string> {
    const fromToken = tokenSummary ? /••••\s?(\d{4})/.exec(tokenSummary) : null;
    if (fromToken) return `card ••••${fromToken[1]}`;
    if (mandateId) {
      const m = await this.zp.getMandate(mandateId).catch(() => undefined);
      const last4 = m?.instrument ? /••••\s?(\d{4})/.exec(m.instrument) : null;
      if (last4) return `card ••••${last4[1]}`;
    }
    return 'card';
  }

  private async issueReceipt(inv: Invoice, tokenSummary: string | undefined, mandateId: string | undefined): Promise<Receipt> {
    const existing = [...this.receipts.values()].find(r => r.kind === 'payment' && r.invoiceId === inv.id);
    if (existing) return existing;
    this.seq.receipt += 1;
    const r: Receipt = {
      id: id('rcpt'), number: `ZT-RCPT-${String(this.seq.receipt).padStart(6, '0')}`, kind: 'payment', workspaceId: inv.workspaceId,
      invoiceId: inv.id, invoiceNumber: inv.number, description: this.invoiceDescription(inv), amountMinor: inv.totalMinor, currency: inv.currency,
      paymentId: inv.paymentId as string, method: await this.methodSummary(tokenSummary, mandateId), at: this.iso(), simulated: true, livemode: false,
    };
    this.receipts.set(r.id, r);
    return r;
  }

  private issueRefundRecord(inv: Invoice, amountMinor: number): void {
    this.seq.refund += 1;
    const r: Receipt = {
      id: id('rfnd'), number: `ZT-RFND-${String(this.seq.refund).padStart(6, '0')}`, kind: 'refund', workspaceId: inv.workspaceId,
      invoiceId: inv.id, invoiceNumber: inv.number, description: `Refund for ${inv.number}`, amountMinor, currency: inv.currency,
      paymentId: inv.paymentId as string, method: [...this.receipts.values()].find(x => x.invoiceId === inv.id && x.kind === 'payment')?.method ?? 'card',
      at: this.iso(), simulated: true, livemode: false,
    };
    this.receipts.set(r.id, r);
  }

  private invoiceDescription(inv: Invoice): string {
    const q = inv.quote;
    const seats = `${q.workers} worker${q.workers === 1 ? '' : 's'}`;
    if (inv.kind === 'proration') return `Plan change to ${q.planName}, ${seats} (prorated)`;
    return `${q.planName}, ${seats}, ${inv.periodStart.slice(0, 10)} to ${inv.periodEnd.slice(0, 10)}${inv.kind === 'renewal' ? ' (renewal)' : ''}`;
  }

  private recordFailure(invoice: Invoice, paymentId: string | undefined, reason: string): void {
    if (invoice.status === 'paid') return;
    if (!invoice.attempts.some(a => a.paymentId === paymentId && a.status === 'failed')) {
      const kind = invoice.attempts.some(a => a.paymentId === paymentId && a.kind === 'mandate_charge') ? 'mandate_charge' : 'checkout';
      invoice.attempts.push({ at: this.iso(), kind, paymentId, status: 'failed', reason });
    }
    if (invoice.kind === 'renewal') {
      invoice.status = 'payment_failed';
      const sub = this.subscriptions.get(invoice.subscriptionId) as Subscription;
      if (sub.status === 'active') sub.status = 'past_due';
      sub.updatedAt = this.iso();
    } else if (invoice.kind === 'proration') {
      invoice.status = 'payment_failed';
    }
    invoice.updatedAt = this.iso();
  }

  private async reconcileRefund(invoice: Invoice, paymentId: string): Promise<string> {
    if (invoice.paymentId !== paymentId) return 'ignored_other_payment';
    const p = await this.zp.getPayment(paymentId);
    if (p.refundedAmountMinor > invoice.refundedMinor) {
      // A refund made outside the kit (e.g. in the Zoiko Pay console) still shows in payment history.
      this.issueRefundRecord(invoice, p.refundedAmountMinor - invoice.refundedMinor);
    }
    invoice.refundedMinor = p.refundedAmountMinor;
    invoice.status = p.refundedAmountMinor >= invoice.totalMinor ? 'refunded' : p.refundedAmountMinor > 0 ? 'partially_refunded' : invoice.status;
    invoice.updatedAt = this.iso();
    return `invoice_${invoice.status}`;
  }

  /** Reconciles unpaid invoices with a checkout whose webhook may have been missed, by reading the session back. */
  async reconcileOpenInvoices(): Promise<Array<{ invoiceId: string; outcome: string }>> {
    return this.tx(async () => {
      const out: Array<{ invoiceId: string; outcome: string }> = [];
      for (const inv of this.invoices.values()) {
        if (!['open', 'requires_action', 'payment_failed'].includes(inv.status) || !inv.checkoutSessionId) continue;
        const s = await this.zp.getCheckoutSession(inv.checkoutSessionId);
        const paymentId = typeof s.paymentId === 'string' ? s.paymentId : undefined;
        const mandateId = typeof s.mandateId === 'string' ? s.mandateId : undefined;
        out.push({ invoiceId: inv.id, outcome: paymentId ? await this.reconcilePayment(inv, paymentId, mandateId) : `session_${String(s.status).toLowerCase()}` });
      }
      return out;
    });
  }

  // ---------------------------------------------------------------- 13. Renewals, plan changes, recovery, cancellation

  private assertScenario(scenario: string | undefined): void {
    if (scenario !== undefined && !SCENARIOS.includes(scenario)) throw new KitError(400, 'scenario_invalid', 'Unknown sandbox scenario.');
  }

  /** Charges every subscription whose period has ended, through its Zoiko Pay mandate. Safe to run repeatedly. */
  async runRenewals(opts: { scenario?: string } = {}): Promise<Array<{ subscriptionId: string; invoiceId?: string; outcome: string }>> {
    this.assertScenario(opts.scenario);
    return this.tx(async () => {
      const results: Array<{ subscriptionId: string; invoiceId?: string; outcome: string }> = [];
      for (const sub of this.subscriptions.values()) {
        if ((sub.status !== 'active' && sub.status !== 'past_due') || !sub.currentPeriodEnd) continue;
        const endMs = Date.parse(sub.currentPeriodEnd);
        if (this.now() < endMs) continue;
        if (sub.cancelAtPeriodEnd) {
          sub.status = 'canceled';
          sub.canceledAt = sub.currentPeriodEnd;
          sub.updatedAt = this.iso();
          results.push({ subscriptionId: sub.id, outcome: 'canceled_at_period_end' });
          continue;
        }
        results.push(await this.locked(`renew:${sub.id}`, () => this.renewOne(sub, endMs, opts.scenario)));
      }
      return results;
    });
  }

  private renewalInvoiceId(sub: Subscription): string { return `inv_r${sha256(`${sub.id}|${sub.currentPeriodEnd}`).slice(0, 19)}`; }

  private async renewOne(sub: Subscription, periodStartMs: number, scenario?: string): Promise<{ subscriptionId: string; invoiceId?: string; outcome: string }> {
    // One renewal invoice per subscription period: deterministic id, so reruns never bill twice.
    const invoiceId = this.renewalInvoiceId(sub);
    let inv = this.invoices.get(invoiceId);
    if (inv?.status === 'paid') return { subscriptionId: sub.id, invoiceId, outcome: 'already_paid' };
    if (!inv) {
      // A scheduled downgrade takes effect at the period end.
      const plan = sub.pendingChange?.plan ?? sub.plan;
      const workers = sub.pendingChange?.workers ?? sub.workers;
      const q = this.renewalQuote(sub, plan, workers);
      const credit = Math.min(sub.creditMinor, q.netMinor - 1);
      const net = q.netMinor - Math.max(0, credit);
      const tax = Number(mulDivHalfUp(BigInt(net), BigInt(q.tax.rateBps), 10_000n));
      inv = this.newInvoice(sub, 'renewal', q, periodStartMs, addInterval(periodStartMs, PLANS[plan].interval),
        { fixedId: invoiceId, netMinor: net, taxMinor: tax, creditAppliedMinor: Math.max(0, credit) });
      sub.pendingChange = undefined;
    }
    const interval = PLANS[inv.quote.plan].interval;
    const needsAction = (outcome: string) => {
      const i = inv as Invoice;
      i.status = 'requires_action';
      i.updatedAt = this.iso();
      sub.status = 'past_due';
      sub.updatedAt = this.iso();
      return { subscriptionId: sub.id, invoiceId, outcome };
    };
    if (!sub.mandateId) return needsAction('no_mandate');
    if (sub.mandateInterval && sub.mandateInterval !== interval) return needsAction('interval_change_needs_authorization');
    if (sub.mandateMaxMinor !== undefined && inv.totalMinor > sub.mandateMaxMinor) return needsAction('exceeds_authorized_amount');
    const charges = inv.attempts.filter(a => a.kind === 'mandate_charge' && a.status !== 'succeeded').length;
    if (charges >= MAX_RENEWAL_ATTEMPTS) return needsAction('retries_exhausted');
    const out = await this.chargeThroughMandate(sub, inv, `${inv.quote.planName} renewal ${inv.periodStart.slice(0, 10)}`, charges + 1, scenario);
    return { subscriptionId: sub.id, invoiceId, outcome: out === 'mandate_inactive' ? needsAction('mandate_inactive').outcome : out };
  }

  private async chargeThroughMandate(sub: Subscription, inv: Invoice, description: string, attemptNo: number, scenario?: string): Promise<string> {
    try {
      const p = await this.zp.chargeMandate(sub.mandateId as string, {
        amountMinor: inv.totalMinor, orderId: inv.id, description, ...(scenario ? { scenario } : {}),
      }, `zt-${inv.id}-${attemptNo}`);
      if (p.status === 'SUCCEEDED') {
        inv.attempts.push({ at: this.iso(), kind: 'mandate_charge', paymentId: p.id, status: 'charged' });
        return this.reconcilePayment(inv, p.id);
      }
      if (p.status === 'FAILED' || p.status === 'TIMED_OUT' || p.status === 'CANCELED') {
        inv.attempts.push({ at: this.iso(), kind: 'mandate_charge', paymentId: p.id, status: 'failed', reason: p.failureReason ?? 'declined' });
        this.recordFailure(inv, p.id, p.failureReason ?? 'declined');
        return 'payment_failed';
      }
      inv.attempts.push({ at: this.iso(), kind: 'mandate_charge', paymentId: p.id, status: p.status.toLowerCase() });
      return `payment_${p.status.toLowerCase()}`;
    } catch (e) {
      if (e instanceof ZoikoPayError && e.status === 409 && /revoked|not active/i.test(e.message)) {
        sub.mandateId = undefined;
        return 'mandate_inactive';
      }
      throw e;
    }
  }

  private activeSubscription(acc: Account): { sub: Subscription; workspace: Workspace } {
    const { workspace } = this.workspaceFor(acc);
    const sub = this.subscriptionFor(workspace.id);
    if (!sub || sub.status !== 'active' || !sub.currentPeriodStart || !sub.currentPeriodEnd) {
      throw new KitError(409, 'no_subscription', 'There is no active subscription.');
    }
    if (sub.cancelAtPeriodEnd) throw new KitError(409, 'canceling', 'This subscription is set to cancel. Start a new subscription after it ends.');
    return { sub, workspace };
  }

  /** Prices a plan or worker change without changing anything. */
  previewChange(acc: Account, input: { plan?: unknown; workers?: unknown }): ChangePreview {
    const { sub } = this.activeSubscription(acc);
    return this.buildPreview(sub, input);
  }

  private buildPreview(sub: Subscription, input: { plan?: unknown; workers?: unknown }): ChangePreview {
    const plan = String(input.plan ?? sub.plan) as PlanId;
    if (!PLANS[plan]) throw new KitError(400, 'plan_invalid', 'Choose the monthly or annual plan.');
    const workers = Number(input.workers ?? sub.workers);
    if (!Number.isInteger(workers) || workers < 1 || workers > 1000) throw new KitError(400, 'workers_invalid', 'Workers must be 1 to 1000.');
    const from = { plan: sub.plan, workers: sub.workers };
    const to = { plan, workers };
    const newRenewal = this.renewalQuote(sub, plan, workers);
    const fromInterval = PLANS[sub.plan].interval;
    const toInterval = PLANS[plan].interval;
    const base = { from, to, currency: sub.currency, newRenewal, periodEnd: sub.currentPeriodEnd };
    if (plan === sub.plan && workers === sub.workers) {
      return { ...base, kind: 'none', effective: 'now', intervalChange: false, path: 'none', reason: 'This is your current plan.' };
    }
    const intervalChange = fromInterval !== toInterval;
    // Downgrades (annual -> monthly, or fewer workers on the same plan) apply at the period end, without a refund.
    if ((fromInterval === 'year' && toInterval === 'month') || (!intervalChange && workers < sub.workers)) {
      return { ...base, kind: 'downgrade', effective: 'period_end', intervalChange, path: 'scheduled', reason: `Applies at the end of the current period (${(sub.currentPeriodEnd as string).slice(0, 10)}); no refund for the current period.` };
    }
    const startMs = Date.parse(sub.currentPeriodStart as string);
    const endMs = Date.parse(sub.currentPeriodEnd as string);
    const proration = prorationFor({
      currentPeriodNetMinor: sub.periodNetMinor ?? this.renewalQuote(sub, sub.plan, sub.workers).netMinor,
      newPeriodNetMinor: newRenewal.netMinor,
      remainingSeconds: (endMs - this.now()) / 1000,
      periodSeconds: (endMs - startMs) / 1000,
      intervalChange,
      taxRateBps: taxRuleFor(sub.country).rateBps,
    });
    if (proration.netMinor <= 0) {
      return { ...base, kind: 'upgrade', effective: 'now', intervalChange, proration, path: 'credit', reason: 'The unused time covers the change; the difference is kept as a credit for your next renewal.' };
    }
    const withinCap = !intervalChange && !!sub.mandateId && sub.mandateMaxMinor !== undefined
      && newRenewal.totalMinor <= sub.mandateMaxMinor && proration.totalMinor <= sub.mandateMaxMinor;
    return {
      ...base, kind: 'upgrade', effective: 'now', intervalChange, proration, path: withinCap ? 'mandate' : 'checkout',
      ...(intervalChange ? { periodEnd: this.iso(addInterval(this.now(), toInterval)) } : {}),
      reason: withinCap
        ? 'Charged now to your saved card under your existing recurring authorization.'
        : 'The new price is above your current recurring authorization: confirm it in secure checkout.',
    };
  }

  /** Applies a plan or worker change: upgrades now (prorated), downgrades at the period end. */
  async changePlan(acc: Account, input: { plan?: unknown; workers?: unknown; scenario?: string }): Promise<{ preview: ChangePreview; invoice?: Invoice; checkoutUrl?: string; outcome: string; subscription: Subscription }> {
    this.assertScenario(input.scenario);
    const { sub, workspace } = this.activeSubscription(acc);
    return this.tx(() => this.locked(`change:${sub.id}`, async () => {
      const preview = this.buildPreview(sub, input);
      const done = (outcome: string, extra: { invoice?: Invoice; checkoutUrl?: string } = {}) => ({ preview, outcome, subscription: sub, ...extra });
      if (preview.kind === 'none') {
        // Choosing the current plan cancels a scheduled downgrade.
        const had = !!sub.pendingChange;
        sub.pendingChange = undefined;
        sub.updatedAt = this.iso();
        return done(had ? 'scheduled_change_removed' : 'no_change');
      }
      if (preview.path === 'scheduled') {
        sub.pendingChange = { plan: preview.to.plan, workers: preview.to.workers, effectiveAt: sub.currentPeriodEnd as string, requestedAt: this.iso() };
        sub.updatedAt = this.iso();
        return done('scheduled_at_period_end');
      }
      const pr = preview.proration as ProrationResult;
      if (preview.path === 'credit') {
        sub.creditMinor += -pr.netMinor;
        sub.plan = preview.to.plan;
        sub.workers = preview.to.workers;
        sub.periodNetMinor = preview.newRenewal.netMinor;
        sub.pendingChange = undefined;
        sub.updatedAt = this.iso();
        return done('applied_with_credit');
      }
      // Reuse an unpaid proration invoice for exactly this change (double submit), otherwise void stale ones.
      let inv = [...this.invoices.values()].find(i => i.subscriptionId === sub.id && i.kind === 'proration' && ['open', 'payment_failed'].includes(i.status)
        && i.proration?.toPlan === preview.to.plan && i.proration.toWorkers === preview.to.workers && i.totalMinor === pr.totalMinor);
      for (const stale of this.invoices.values()) {
        if (stale !== inv && stale.subscriptionId === sub.id && stale.kind === 'proration' && ['open', 'payment_failed'].includes(stale.status)) {
          stale.status = 'void';
          stale.updatedAt = this.iso();
        }
      }
      if (!inv) {
        const startMs = this.now();
        const endMs = preview.intervalChange ? addInterval(startMs, PLANS[preview.to.plan].interval) : Date.parse(sub.currentPeriodEnd as string);
        inv = this.newInvoice(sub, 'proration', preview.newRenewal, startMs, endMs, { netMinor: pr.netMinor, taxMinor: pr.taxMinor });
        inv.proration = { ...pr, fromPlan: sub.plan, fromWorkers: sub.workers, toPlan: preview.to.plan, toWorkers: preview.to.workers, intervalChange: preview.intervalChange };
      }
      if (preview.path === 'mandate') {
        const attemptNo = inv.attempts.filter(a => a.kind === 'mandate_charge' && a.status !== 'succeeded').length + 1;
        const outcome = await this.chargeThroughMandate(sub, inv, `Plan change to ${preview.newRenewal.planName}, ${preview.to.workers} workers (prorated)`, attemptNo, input.scenario);
        return done(outcome === 'invoice_paid' ? 'applied_now' : outcome, { invoice: inv });
      }
      const cap = this.capFor(preview.newRenewal.totalMinor);
      const toInterval = PLANS[preview.to.plan].interval;
      inv.mandateSwap = { maxMinor: cap, interval: toInterval };
      const url = await this.hostedCheckout(sub, inv, workspace, `${preview.newRenewal.planName} subscription for ${workspace.name}`, cap, toInterval, 'plan_change');
      return done('checkout_required', { invoice: inv, checkoutUrl: url });
    }));
  }

  /** Failed-payment recovery: pay the outstanding renewal in hosted checkout with a new card and authorization. */
  async recoverPayment(acc: Account): Promise<{ invoice: Invoice; checkoutUrl: string }> {
    const { workspace } = this.workspaceFor(acc);
    const sub = this.subscriptionFor(workspace.id);
    if (!sub || sub.status !== 'past_due') throw new KitError(409, 'not_past_due', 'There is no overdue payment to recover.');
    return this.tx(() => this.locked(`recover:${sub.id}`, async () => {
      const inv = [...this.invoices.values()].filter(i => i.subscriptionId === sub.id && i.kind === 'renewal' && ['payment_failed', 'requires_action', 'open'].includes(i.status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (!inv) throw new KitError(409, 'nothing_due', 'There is no unpaid renewal invoice.');
      const interval = PLANS[inv.quote.plan].interval;
      const cap = this.capFor(this.renewalQuote(sub, inv.quote.plan, inv.quote.workers).totalMinor);
      inv.mandateSwap = { maxMinor: Math.max(cap, inv.totalMinor), interval };
      const url = await this.hostedCheckout(sub, inv, workspace, `${inv.quote.planName} subscription for ${workspace.name}`, Math.max(cap, inv.totalMinor), interval, 'recovery');
      return { invoice: inv, checkoutUrl: url };
    }));
  }

  async cancel(acc: Account, input: { immediately?: unknown }): Promise<Subscription> {
    const { workspace } = this.workspaceFor(acc);
    const sub = this.subscriptionFor(workspace.id);
    if (!sub || sub.status === 'canceled' || sub.status === 'incomplete') throw new KitError(409, 'no_subscription', 'There is no active subscription to cancel.');
    return this.tx(async () => {
      if (sub.mandateId) {
        await this.zp.revokeMandate(sub.mandateId);
        sub.mandateId = undefined;
      }
      sub.cancelAtPeriodEnd = true;
      sub.pendingChange = undefined;
      if (input.immediately === true) {
        sub.status = 'canceled';
        sub.canceledAt = this.iso();
      }
      sub.updatedAt = this.iso();
      return sub;
    });
  }

  // ---------------------------------------------------------------- 14. Refunds, receipts, history

  async refundInvoice(acc: Account, invoiceId: string, amountMinor: unknown): Promise<Invoice> {
    const { workspace } = this.workspaceFor(acc);
    const inv = this.invoices.get(invoiceId);
    if (!inv || inv.workspaceId !== workspace.id) throw new KitError(404, 'not_found', 'Invoice not found.');
    if (!inv.paymentId || (inv.status !== 'paid' && inv.status !== 'partially_refunded')) throw new KitError(409, 'not_refundable', 'Only paid invoices can be refunded.');
    const amount = Number(amountMinor);
    if (!Number.isInteger(amount) || amount < 1 || amount > inv.totalMinor - inv.refundedMinor) {
      throw new KitError(400, 'amount_invalid', `Refund must be 1 to ${inv.totalMinor - inv.refundedMinor} minor units.`);
    }
    return this.tx(() => this.locked(`refund:${inv.id}`, async () => {
      const seq = inv.attempts.filter(a => a.kind === 'refund').length + 1;
      const p = await this.zp.refundPayment(inv.paymentId as string, amount, `zt-refund-${inv.id}-${seq}`);
      inv.attempts.push({ at: this.iso(), kind: 'refund', paymentId: inv.paymentId, status: 'refunded', amountMinor: amount });
      if (p.refundedAmountMinor > inv.refundedMinor) this.issueRefundRecord(inv, p.refundedAmountMinor - inv.refundedMinor);
      inv.refundedMinor = p.refundedAmountMinor;
      inv.status = p.refundedAmountMinor >= inv.totalMinor ? 'refunded' : 'partially_refunded';
      inv.updatedAt = this.iso();
      return inv;
    }));
  }

  receiptFor(acc: Account, receiptId: string): { receipt: Receipt; invoice: Invoice; workspace: Workspace; org: Organization } {
    const { workspace, org } = this.workspaceFor(acc);
    const receipt = this.receipts.get(receiptId);
    if (!receipt || receipt.workspaceId !== workspace.id) throw new KitError(404, 'not_found', 'Receipt not found.');
    return { receipt, invoice: this.invoices.get(receipt.invoiceId) as Invoice, workspace, org };
  }

  receiptHtml(acc: Account, receiptId: string): string {
    const { receipt: r, invoice: inv, workspace, org } = this.receiptFor(acc, receiptId);
    const sub = this.subscriptions.get(inv.subscriptionId) as Subscription;
    const e = escapeHtml;
    const money = (m: number) => e(formatMinor(m, r.currency));
    const rows = r.kind === 'payment'
      ? [
          ...(inv.proration ? [['Unused time credit', `-${money(inv.proration.creditMinor)}`], ['New plan for the remaining time', money(inv.proration.newChargeMinor)]] : []),
          ...(inv.creditAppliedMinor ? [['Credit applied', `-${money(inv.creditAppliedMinor)}`]] : []),
          ['Net', money(inv.netMinor)], [e(inv.quote.tax.label), money(inv.taxMinor)], ['Total paid', money(r.amountMinor)],
        ]
      : [['Refunded', money(r.amountMinor)]];
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(r.number)}</title><style>body{font:15px/1.5 system-ui,sans-serif;color:#10233f;max-width:640px;margin:24px auto;padding:0 16px}
.banner{background:#f5b301;color:#1b1b1b;font-weight:700;padding:8px 12px;border-radius:6px}table{width:100%;border-collapse:collapse;margin-top:12px}
td{padding:6px 0;border-bottom:1px solid #eef1f6}td:last-child{text-align:right}.muted{color:#5b6b82;font-size:13px}@media print{.banner{border:2px solid #000}}</style></head><body>
<p class="banner" data-testid="receipt-sandbox-banner">SANDBOX — simulated payment, no money moved</p>
<h1>${r.kind === 'payment' ? 'Receipt' : 'Refund receipt'} ${e(r.number)}</h1>
<p>${e(org.name)} · ${e(workspace.name)}<br>${e(sub.billing.name)}, ${e(sub.billing.line1)}, ${e(sub.billing.city)} ${e(sub.billing.postalCode)}, ${e(sub.billing.country)}${sub.billing.taxId ? `<br>Tax ID ${e(sub.billing.taxId)}` : ''}</p>
<p>Invoice ${e(r.invoiceNumber)} · ${e(r.description)}<br>Date ${e(r.at.slice(0, 10))} · Payment method ${e(r.method)} · Payment ${e(r.paymentId)}</p>
<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>
<p class="muted">TEST mode (livemode: false). Processed by the Zoiko Pay sandbox; the outcome was simulated. Tax and FX use TEST fixtures (rate as of ${e(inv.quote.fx.asOf)}).</p>
</body></html>`;
  }

  // ---------------------------------------------------------------- 17. Entitlement and dashboard

  entitlement(workspaceId: string): { access: boolean; state: string; reason: string; seats: number; until?: string } {
    const ws = this.workspaces.get(workspaceId);
    if (!ws) return { access: false, state: 'none', reason: 'Unknown workspace.', seats: 0 };
    const now = this.now();
    const sub = this.subscriptionFor(workspaceId);
    if (sub && sub.status === 'active' && sub.currentPeriodEnd && now < Date.parse(sub.currentPeriodEnd)) {
      return { access: true, state: sub.cancelAtPeriodEnd ? 'active_until_period_end' : 'active', reason: `${PLANS[sub.plan].name}`, seats: sub.workers, until: sub.currentPeriodEnd };
    }
    if (sub && sub.status === 'active') return { access: false, state: 'renewal_due', reason: 'Renewal payment has not completed.', seats: 0 };
    if (sub && sub.status === 'past_due') return { access: false, state: 'past_due', reason: 'Renewal payment failed. Update your payment method.', seats: 0 };
    if (sub && sub.status === 'canceled') return { access: false, state: 'canceled', reason: 'Subscription canceled.', seats: 0 };
    if (now < Date.parse(ws.trialEndsAt)) return { access: true, state: 'trialing', reason: `Free trial (${TRIAL_DAYS} days)`, seats: TRIAL_SEATS, until: ws.trialEndsAt };
    return { access: false, state: 'trial_expired', reason: 'Your free trial has ended. Choose a plan to continue.', seats: 0 };
  }

  dashboard(acc: Account) {
    const { org, workspace } = this.workspaceFor(acc);
    const sub = this.subscriptionFor(workspace.id);
    return {
      account: { email: acc.email, fullName: acc.fullName },
      organization: org,
      workspace,
      entitlement: this.entitlement(workspace.id),
      subscription: sub ?? null,
      invoices: [...this.invoices.values()].filter(i => i.workspaceId === workspace.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.number.localeCompare(a.number)),
      history: [...this.receipts.values()].filter(r => r.workspaceId === workspace.id).sort((a, b) => b.at.localeCompare(a.at) || b.number.localeCompare(a.number)),
      canRecover: sub?.status === 'past_due',
      now: this.iso(),
      mode: 'TEST',
    };
  }
}
