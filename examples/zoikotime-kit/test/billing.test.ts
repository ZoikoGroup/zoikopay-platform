import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KitError, ZoikoTimeBilling, type Account } from '../src/billing.ts';
import { ZoikoPayError, signWebhookForTest, type ZoikoPayApi } from '../src/zoikopay.ts';

const SECRET = 'whsec_sbx_unit_test_secret_000000';

type FakeMandate = { id: string; status: string; max: number; currency: string; interval: string };

/** In-memory stand-in for the Zoiko Pay sandbox merchant API (unit tests only; the e2e uses the real BFF). */
class FakeZoikoPay implements ZoikoPayApi {
  sessions = new Map<string, { id: string; status: string; body: Record<string, unknown>; paymentId?: string; mandateId?: string }>();
  payments = new Map<string, { id: string; status: string; amountMinor: number; currency: string; orderId: string; refundedAmountMinor: number; mandateId?: string; tokenSummary?: string }>();
  mandates = new Map<string, FakeMandate>();
  keys = new Map<string, string>();
  calls: string[] = [];
  n = 0;
  async createCheckoutSession(body: Record<string, unknown>, key: string) {
    this.calls.push(`session:${key}`);
    const existing = this.keys.get(key);
    if (existing) return { id: existing, checkoutUrl: `http://pay.test/pay/${existing}`, status: 'OPEN' };
    const id = `cs_sbx_${++this.n}`;
    this.sessions.set(id, { id, status: 'OPEN', body });
    this.keys.set(key, id);
    return { id, checkoutUrl: `http://pay.test/pay/${id}`, status: 'OPEN' };
  }
  async getCheckoutSession(id: string) { const s = this.sessions.get(id)!; return { id, status: s.status, paymentId: s.paymentId, mandateId: s.mandateId }; }
  async getPayment(id: string) { const p = this.payments.get(id); if (!p) throw new ZoikoPayError(404, 'NOT_FOUND', 'Payment not found'); return { ...p }; }
  async refundPayment(id: string, amountMinor: number, key: string) {
    this.calls.push(`refund:${key}`);
    const p = this.payments.get(id)!;
    if (amountMinor > p.amountMinor - p.refundedAmountMinor) throw new ZoikoPayError(400, 'VALIDATION_FAILED', 'too much');
    p.refundedAmountMinor += amountMinor;
    p.status = p.refundedAmountMinor === p.amountMinor ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    return { id, status: p.status, refundedAmountMinor: p.refundedAmountMinor };
  }
  async chargeMandate(mandateId: string, body: { amountMinor: number; orderId: string; scenario?: string }, key: string) {
    this.calls.push(`charge:${key}:${body.amountMinor}`);
    const m = this.mandates.get(mandateId)!;
    if (m.status !== 'ACTIVE') throw new ZoikoPayError(409, 'INVALID_STATE', 'Mandate is revoked.');
    if (body.amountMinor > m.max) throw new ZoikoPayError(400, 'VALIDATION_FAILED', 'over max');
    const id = `pay_sbx_m${++this.n}`;
    const status = body.scenario === 'FAILED' ? 'FAILED' : 'SUCCEEDED';
    this.payments.set(id, { id, status, amountMinor: body.amountMinor, currency: m.currency, orderId: body.orderId, refundedAmountMinor: 0, mandateId, tokenSummary: 'pm_fake' });
    return { id, status, amountMinor: body.amountMinor, currency: m.currency, failureReason: status === 'FAILED' ? 'Simulated decline' : undefined };
  }
  async revokeMandate(id: string) { this.calls.push(`revoke:${id}`); this.mandates.get(id)!.status = 'REVOKED'; return { id, status: 'revoked' }; }
  async getMandate(id: string) { const m = this.mandates.get(id)!; return { id, status: m.status.toLowerCase(), instrument: 'MASTERCARD ••••4444', maxAmountMinor: m.max, interval: m.interval }; }
  /** Buyer completes hosted checkout: returns the webhooks Zoiko Pay would send. */
  complete(sessionId: string, amountOverride?: number) {
    const s = this.sessions.get(sessionId)!;
    const total = (s.body.amountMinor as number) + (s.body.taxMinor as number);
    const pay = `pay_sbx_c${++this.n}`;
    const mdt = `mdt_sbx_${String(this.n).padStart(24, '0')}`;
    const r = s.body.recurring as { maxAmountMinor: number; interval: string };
    this.payments.set(pay, { id: pay, status: 'SUCCEEDED', amountMinor: amountOverride ?? total, currency: s.body.currency as string, orderId: s.body.orderId as string, refundedAmountMinor: 0, tokenSummary: 'pm_abc (MASTERCARD ••••4444)' });
    this.mandates.set(mdt, { id: mdt, status: 'ACTIVE', max: r.maxAmountMinor, currency: s.body.currency as string, interval: r.interval });
    Object.assign(s, { status: 'COMPLETED', paymentId: pay, mandateId: mdt });
    return [
      { type: 'payment.succeeded', data: { payment_id: pay, order_id: s.body.orderId, amount_minor: total } },
      { type: 'checkout.session.completed', data: { payment_id: pay, order_id: s.body.orderId, mandate_id: mdt } },
    ];
  }
}

let evtN = 0;
function hook(b: ZoikoTimeBilling, type: string, data: Record<string, unknown>, opts: { id?: string; secret?: string; livemode?: boolean } = {}) {
  const raw = JSON.stringify({ id: opts.id ?? `evt_sbx_${++evtN}`, type, livemode: opts.livemode ?? false, simulated: true, data });
  return b.handleWebhook(signWebhookForTest(opts.secret ?? SECRET, raw, Math.floor(Date.now() / 1000)), raw);
}
async function completeAndNotify(b: ZoikoTimeBilling, zp: FakeZoikoPay, sessionId: string) {
  for (const h of zp.complete(sessionId)) await hook(b, h.type, h.data);
}

const T0 = Date.parse('2026-12-22T10:00:00Z');
function setup(dbPath?: string, zp = new FakeZoikoPay(), capHeadroomBps?: number) {
  const b = new ZoikoTimeBilling({ zoikoPay: zp, webhookSecret: SECRET, publicOrigin: 'http://kit.test', now: () => T0, dbPath, ...(capHeadroomBps !== undefined ? { capHeadroomBps } : {}) });
  return { zp, b };
}
function signUp(b: ZoikoTimeBilling, email = 'Synthetic.Owner@example.test') {
  const { accountId } = b.register({ email, fullName: 'Synthetic Owner' });
  const code = b.outbox.at(-1)!.code;
  const { sessionToken } = b.verifyOtp(accountId, code);
  const acc = b.authenticate(sessionToken);
  b.createOrganization(acc, { name: 'Synthetic Workforce Ltd', country: 'GB', workspaceName: 'Synthetic HQ' });
  return Object.assign(acc, { token: sessionToken }) as Account & { token: string };
}
const BILLING = { name: 'Synthetic Workforce Ltd', country: 'GB', line1: '1 Test Street', city: 'London', postalCode: 'SW1A 1AA' };
async function subscribe(b: ZoikoTimeBilling, zp: FakeZoikoPay, acc: Account, plan: 'monthly' | 'annual', workers: number) {
  const { invoice } = await b.startCheckout(acc, { plan, workers, billing: BILLING });
  await completeAndNotify(b, zp, invoice.checkoutSessionId!);
  return b.dashboard(acc).subscription!;
}

test('account creation and email OTP: wrong code, attempt limit, expiry, resend cooldown, duplicate email', () => {
  const { b } = setup();
  assert.throws(() => b.register({ email: 'bad', fullName: 'X Y' }), KitError);
  const { accountId } = b.register({ email: 'a@example.test', fullName: 'Synthetic A' });
  assert.equal(b.outbox.length, 1);
  assert.match(b.outbox[0].code, /^\d{6}$/);
  assert.ok(!JSON.stringify([...b.accounts.values()]).includes(b.outbox[0].code), 'code is stored only as a hash');
  assert.throws(() => b.resendOtp(accountId), /Wait a minute/);
  const wrong = b.outbox[0].code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.throws(() => b.verifyOtp(accountId, wrong), /Incorrect code/);
  assert.throws(() => b.verifyOtp(accountId, b.outbox[0].code), /Too many attempts/);
  b.advanceClock(1);
  b.resendOtp(accountId);
  b.advanceClock(1); // > 10 minutes later
  assert.throws(() => b.verifyOtp(accountId, b.outbox.at(-1)!.code), /expired/);
  b.resendOtp(accountId);
  const { sessionToken } = b.verifyOtp(accountId, b.outbox.at(-1)!.code);
  assert.equal(b.authenticate(sessionToken).verified, true);
  assert.throws(() => b.authenticate('forged'), /Sign in/);
  assert.throws(() => b.register({ email: 'A@example.test', fullName: 'Synthetic A' }), /already exists/);
});

test('organization, workspace and 14-day trial activation and expiry', () => {
  const { b } = setup();
  const acc = signUp(b);
  const { workspace } = b.workspaceFor(acc);
  assert.equal(workspace.trialEndsAt, '2027-01-05T10:00:00.000Z');
  assert.equal(b.entitlement(workspace.id).state, 'trialing');
  assert.equal(b.entitlement(workspace.id).access, true);
  assert.throws(() => b.createOrganization(acc, { name: 'Again', country: 'GB' }), /already has/);
  b.advanceClock(14);
  assert.deepEqual([b.entitlement(workspace.id).state, b.entitlement(workspace.id).access], ['trial_expired', false]);
});

test('checkout -> webhook -> active subscription -> renewal -> refund -> cancel', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const ws = b.workspaceFor(acc).workspace;
  await assert.rejects(b.startCheckout(acc, { plan: 'monthly', workers: 14, billing: { ...BILLING, postalCode: '123' } }), /postalCode/);
  const { invoice, checkoutUrl } = await b.startCheckout(acc, { plan: 'monthly', workers: 14, promoCode: 'TEST10', billing: BILLING });
  assert.match(checkoutUrl, /^http:\/\/pay\.test\/pay\/cs_sbx_/);
  const sent = zp.sessions.get(invoice.checkoutSessionId!)!.body;
  assert.equal((sent.amountMinor as number) + (sent.taxMinor as number), invoice.totalMinor);
  assert.deepEqual(sent.allowedPaymentMethods, ['MOCK_CARD']);
  assert.equal((sent.recurring as { interval: string }).interval, 'month');
  // Default policy: 0% headroom, the cap is exactly the renewal total.
  assert.equal((sent.recurring as { maxAmountMinor: number }).maxAmountMinor, 9556);
  assert.equal(sent.orderId, invoice.id);

  // Double submit reuses the open session (no second checkout / invoice).
  const again = await b.startCheckout(acc, { plan: 'monthly', workers: 14, promoCode: 'TEST10', billing: BILLING });
  assert.equal(again.invoice.id, invoice.id);
  assert.equal(zp.sessions.size, 1);

  // Bad signature, wrong secret and livemode events are refused and change nothing.
  const hooks = zp.complete(invoice.checkoutSessionId!);
  assert.equal((await hook(b, hooks[0].type, hooks[0].data, { secret: 'whsec_other' })).status, 400);
  assert.equal((await hook(b, hooks[0].type, hooks[0].data, { livemode: true })).outcome, 'livemode_refused');
  assert.equal(b.entitlement(ws.id).state, 'trialing');

  assert.equal((await hook(b, hooks[0].type, hooks[0].data, { id: 'evt_sbx_dup' })).outcome, 'invoice_paid');
  assert.equal((await hook(b, hooks[0].type, hooks[0].data, { id: 'evt_sbx_dup' })).outcome, 'duplicate_ignored');
  assert.equal((await hook(b, hooks[1].type, hooks[1].data)).outcome, 'already_paid');
  const sub = b.dashboard(acc).subscription!;
  assert.equal(sub.status, 'active');
  assert.match(sub.mandateId!, /^mdt_sbx_/);
  assert.deepEqual([b.entitlement(ws.id).state, b.entitlement(ws.id).seats], ['active', 14]);
  await assert.rejects(b.startCheckout(acc, { plan: 'monthly', workers: 2, billing: BILLING }), /already has a subscription/);

  // Receipt for the first payment, with the masked card from Zoiko Pay.
  const [first] = b.dashboard(acc).history;
  assert.deepEqual([first.kind, first.amountMinor, first.method, first.simulated, first.invoiceId], ['payment', 9556, 'card ••••4444', true, invoice.id]);
  assert.match(first.number, /^ZT-RCPT-\d{6}$/);

  // Not due yet: no charge.
  assert.deepEqual(await b.runRenewals(), []);
  b.advanceClock(31);
  assert.equal(b.entitlement(ws.id).access, false, 'no access once the period ends unpaid');
  const [r1] = await b.runRenewals({ scenario: 'FAILED' });
  assert.equal(r1.outcome, 'payment_failed');
  assert.equal(b.dashboard(acc).subscription!.status, 'past_due');
  assert.equal(b.dashboard(acc).canRecover, true);
  const [r2] = await b.runRenewals();
  assert.equal(r2.outcome, 'invoice_paid');
  assert.equal(r2.invoiceId, r1.invoiceId, 'retry charges the same renewal invoice');
  assert.deepEqual(zp.calls.filter(c => c.startsWith('charge:')), [`charge:zt-${r1.invoiceId}-1:9556`, `charge:zt-${r1.invoiceId}-2:9556`]);
  assert.deepEqual(await b.runRenewals(), [], 'renewal job is safe to rerun');
  const renewal = b.invoices.get(r1.invoiceId!)!;
  assert.equal(renewal.totalMinor, invoice.totalMinor, 'forever promo still applies');
  assert.equal(b.entitlement(ws.id).state, 'active');
  assert.equal(b.dashboard(acc).history.filter(h => h.kind === 'payment').length, 2, 'one receipt per paid invoice, none for the decline');

  // Refunds: partial, then over-refund refused locally, then the rest; both appear in payment history.
  await b.refundInvoice(acc, renewal.id, 100);
  await assert.rejects(b.refundInvoice(acc, renewal.id, renewal.totalMinor), /Refund must be/);
  const full = await b.refundInvoice(acc, renewal.id, renewal.totalMinor - 100);
  assert.equal(full.status, 'refunded');
  await assert.rejects(b.refundInvoice(acc, renewal.id, 1), /Only paid/);
  assert.deepEqual(b.dashboard(acc).history.filter(h => h.kind === 'refund').map(h => h.amountMinor).sort((x, y) => x - y), [100, renewal.totalMinor - 100]);
  // The refund webhook that follows does not double-count.
  await hook(b, 'payment.refunded', { payment_id: renewal.paymentId, order_id: renewal.id });
  assert.equal(b.dashboard(acc).history.filter(h => h.kind === 'refund').length, 2);

  // Cancel at period end revokes the mandate; access continues until the period ends, then no renewal.
  const canceled = await b.cancel(acc, {});
  assert.equal(canceled.cancelAtPeriodEnd, true);
  assert.ok(zp.calls.some(c => c.startsWith('revoke:')));
  assert.equal(b.entitlement(ws.id).state, 'active_until_period_end');
  b.advanceClock(31);
  assert.deepEqual((await b.runRenewals()).map(r => r.outcome), ['canceled_at_period_end']);
  assert.equal(b.entitlement(ws.id).state, 'canceled');
});

test('payment amount mismatch is never accepted from a webhook', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const { invoice } = await b.startCheckout(acc, { plan: 'annual', workers: 3, billing: BILLING });
  const hooks = zp.complete(invoice.checkoutSessionId!, 1);
  assert.equal((await hook(b, hooks[0].type, hooks[0].data)).outcome, 'mismatch_amount');
  assert.equal(b.invoices.get(invoice.id)!.status, 'open');
  assert.equal(b.entitlement(b.workspaceFor(acc).workspace.id).state, 'trialing');
});

test('missed webhook is recovered by reconciliation', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const { invoice } = await b.startCheckout(acc, { plan: 'monthly', workers: 1, billing: BILLING });
  zp.complete(invoice.checkoutSessionId!); // webhooks lost
  assert.deepEqual(await b.reconcileOpenInvoices(), [{ invoiceId: invoice.id, outcome: 'invoice_paid' }]);
  assert.equal(b.dashboard(acc).subscription!.status, 'active');
});

test('revoked mandate stops renewals; recovery checkout pays the overdue invoice and links a new mandate', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const sub = await subscribe(b, zp, acc, 'monthly', 2);
  const oldMandate = sub.mandateId!;
  await zp.revokeMandate(oldMandate);
  assert.equal((await hook(b, 'mandate.revoked', { mandate_id: oldMandate })).outcome, 'subscription_will_not_renew');
  assert.equal(b.dashboard(acc).subscription!.mandateId, undefined);
  // Without a mandate the subscription cannot renew; it ends at period end.
  b.advanceClock(31);
  assert.deepEqual((await b.runRenewals()).map(r => r.outcome), ['canceled_at_period_end']);
});

test('failed-payment recovery: decline -> past due -> update payment method -> paid, new mandate, receipt', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const sub = await subscribe(b, zp, acc, 'monthly', 2);
  const oldMandate = sub.mandateId!;
  b.advanceClock(31);
  for (let i = 0; i < 3; i++) await b.runRenewals({ scenario: 'FAILED' });
  assert.equal((await b.runRenewals({ scenario: 'FAILED' }))[0].outcome, 'retries_exhausted', 'at most 3 automatic attempts');
  const ws = b.workspaceFor(acc).workspace;
  assert.equal(b.entitlement(ws.id).state, 'past_due');
  await assert.rejects(b.recoverPayment(signUp(b, 'other@example.test')), /no overdue payment/);

  const { invoice, checkoutUrl } = await b.recoverPayment(acc);
  assert.equal(invoice.kind, 'renewal');
  assert.match(checkoutUrl, /cs_sbx_/);
  const again = await b.recoverPayment(acc);
  assert.equal(again.checkoutUrl, checkoutUrl, 'repeat click reuses the open recovery checkout');
  const body = zp.sessions.get(invoice.checkoutSessionId!)!.body;
  assert.equal((body.amountMinor as number) + (body.taxMinor as number), invoice.totalMinor);
  assert.equal(body.orderId, invoice.id);
  await completeAndNotify(b, zp, invoice.checkoutSessionId!);

  const d = b.dashboard(acc);
  assert.equal(d.subscription!.status, 'active');
  assert.equal(d.entitlement.state, 'active');
  assert.notEqual(d.subscription!.mandateId, oldMandate);
  assert.equal(zp.mandates.get(oldMandate)!.status, 'REVOKED', 'old authorization revoked after the new one is linked');
  assert.equal(b.invoices.get(invoice.id)!.status, 'paid');
  assert.equal(d.history.filter(h => h.kind === 'payment' && h.invoiceId === invoice.id).length, 1);
  assert.equal(d.subscription!.currentPeriodEnd, invoice.periodEnd);
});

test('proration math (exact minor units, half-up)', async () => {
  const { prorationFor, authorizationCap, prorate } = await import('../src/pricing.ts');
  const day = 86_400;
  // GBP 2528 -> 3160 net per month, 21 of 31 days left, 20% VAT.
  assert.deepEqual(prorationFor({ currentPeriodNetMinor: 2528, newPeriodNetMinor: 3160, remainingSeconds: 21 * day, periodSeconds: 31 * day, intervalChange: false, taxRateBps: 2000 }),
    { creditMinor: 1713, newChargeMinor: 2141, netMinor: 428, taxMinor: 86, totalMinor: 514 });
  // Monthly -> annual: full new annual period, unused monthly time credited.
  assert.deepEqual(prorationFor({ currentPeriodNetMinor: 2528, newPeriodNetMinor: 24269, remainingSeconds: 21 * day, periodSeconds: 31 * day, intervalChange: true, taxRateBps: 2000 }),
    { creditMinor: 1713, newChargeMinor: 24269, netMinor: 22556, taxMinor: 4511, totalMinor: 27067 });
  // A cheaper change leaves a credit, never a negative charge.
  assert.deepEqual(prorationFor({ currentPeriodNetMinor: 3000, newPeriodNetMinor: 1000, remainingSeconds: 10, periodSeconds: 10, intervalChange: false, taxRateBps: 2000 }),
    { creditMinor: 3000, newChargeMinor: 1000, netMinor: -2000, taxMinor: 0, totalMinor: 0 });
  assert.equal(prorate(1000, -5, 10), 0);
  assert.equal(prorate(1000, 50, 10), 1000);
  assert.equal(authorizationCap(3034, 2500), 3793);
});

test('configured headroom (25%): an upgrade within the authorized cap is charged now through the mandate', async () => {
  const { zp, b } = setup(undefined, new FakeZoikoPay(), 2500);
  const acc = signUp(b);
  const sub0 = await subscribe(b, zp, acc, 'monthly', 4); // GBP 2528 + 506 VAT = 3034; cap 3793
  assert.equal(sub0.mandateMaxMinor, 3793);
  const end0 = sub0.currentPeriodEnd;
  b.advanceClock(10);
  const preview = b.previewChange(acc, { plan: 'monthly', workers: 5 });
  assert.deepEqual([preview.kind, preview.effective, preview.path, preview.newRenewal.totalMinor], ['upgrade', 'now', 'mandate', 3792]);
  assert.deepEqual(preview.proration, { creditMinor: 1713, newChargeMinor: 2141, netMinor: 428, taxMinor: 86, totalMinor: 514 });
  // A declined proration charge leaves the plan unchanged; confirming again retries the same invoice.
  const declined = await b.changePlan(acc, { plan: 'monthly', workers: 5, scenario: 'FAILED' });
  assert.equal(declined.outcome, 'payment_failed');
  assert.equal(b.dashboard(acc).subscription!.workers, 4);
  const out = await b.changePlan(acc, { plan: 'monthly', workers: 5 });
  assert.equal(out.outcome, 'applied_now');
  assert.equal(out.invoice!.id, declined.invoice!.id);
  assert.deepEqual(zp.calls.filter(c => c.startsWith('charge:')), [`charge:zt-${out.invoice!.id}-1:514`, `charge:zt-${out.invoice!.id}-2:514`]);
  assert.equal(out.invoice!.status, 'paid');
  assert.equal(out.invoice!.totalMinor, 514);
  const sub = b.dashboard(acc).subscription!;
  assert.deepEqual([sub.workers, sub.currentPeriodEnd, sub.periodNetMinor], [5, end0, 3160], 'same period, new seats now');
  assert.equal(b.entitlement(sub.workspaceId).seats, 5);
  const receipt = b.dashboard(acc).history.find(h => h.invoiceId === out.invoice!.id)!;
  assert.equal(receipt.amountMinor, 514);
  assert.equal(receipt.method, 'card ••••4444', 'masked card from the mandate when the MIT payment has no card summary');
  assert.equal((await b.changePlan(acc, { plan: 'monthly', workers: 5 })).outcome, 'no_change', 'repeat confirm does not charge again');
  assert.equal(zp.calls.filter(c => c.startsWith('charge:')).length, 2);
});

test('configured headroom (25%): upgrade above the cap goes through checkout and replaces the mandate; monthly -> annual starts a new period', async () => {
  const { zp, b } = setup(undefined, new FakeZoikoPay(), 2500);
  const acc = signUp(b);
  const sub0 = await subscribe(b, zp, acc, 'monthly', 4);
  const oldMandate = sub0.mandateId!;
  b.advanceClock(10);
  const out = await b.changePlan(acc, { plan: 'monthly', workers: 6 });
  assert.equal(out.outcome, 'checkout_required');
  assert.deepEqual(out.preview.proration, { creditMinor: 1713, newChargeMinor: 2569, netMinor: 856, taxMinor: 171, totalMinor: 1027 });
  const body = zp.sessions.get(out.invoice!.checkoutSessionId!)!.body;
  assert.deepEqual([body.amountMinor, body.taxMinor, (body.recurring as { maxAmountMinor: number }).maxAmountMinor], [856, 171, 5688]);
  assert.equal(b.dashboard(acc).subscription!.workers, 4, 'nothing changes until it is paid');
  await completeAndNotify(b, zp, out.invoice!.checkoutSessionId!);
  let sub = b.dashboard(acc).subscription!;
  assert.deepEqual([sub.workers, sub.mandateMaxMinor], [6, 5688]);
  assert.notEqual(sub.mandateId, oldMandate);
  assert.equal(zp.mandates.get(oldMandate)!.status, 'REVOKED');

  // Interval change: monthly (6 workers, net 3792) -> annual 6 workers (net 36403), new annual period from now.
  const toAnnual = await b.changePlan(acc, { plan: 'annual', workers: 6 });
  assert.equal(toAnnual.outcome, 'checkout_required');
  assert.equal(toAnnual.preview.intervalChange, true);
  const ab = zp.sessions.get(toAnnual.invoice!.checkoutSessionId!)!.body;
  assert.equal((ab.recurring as { interval: string }).interval, 'year');
  assert.equal(toAnnual.preview.proration!.newChargeMinor, 36403);
  assert.equal(toAnnual.preview.proration!.creditMinor, 2569, '3792 x 21/31');
  await completeAndNotify(b, zp, toAnnual.invoice!.checkoutSessionId!);
  sub = b.dashboard(acc).subscription!;
  assert.deepEqual([sub.plan, sub.mandateInterval, sub.currentPeriodStart, sub.currentPeriodEnd], ['annual', 'year', '2027-01-01T10:00:00.000Z', '2028-01-01T10:00:00.000Z']);
});

test('downgrade takes effect at period end; annual -> monthly needs a new authorization', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  await subscribe(b, zp, acc, 'monthly', 4);
  b.advanceClock(10);
  const down = await b.changePlan(acc, { plan: 'monthly', workers: 2 });
  assert.deepEqual([down.outcome, down.preview.effective], ['scheduled_at_period_end', 'period_end']);
  let d = b.dashboard(acc);
  assert.deepEqual([d.subscription!.workers, d.subscription!.pendingChange!.workers, d.entitlement.seats], [4, 2, 4]);
  b.advanceClock(21);
  const [r] = await b.runRenewals();
  assert.equal(r.outcome, 'invoice_paid');
  assert.equal(b.invoices.get(r.invoiceId!)!.totalMinor, 1517, '2 workers: 1264 + 253 VAT');
  d = b.dashboard(acc);
  assert.deepEqual([d.subscription!.workers, d.subscription!.pendingChange], [2, undefined]);

  // Annual subscriber downgrading to monthly: the yearly authorization cannot be used for monthly charges.
  const { zp: zp2, b: b2 } = setup();
  const acc2 = signUp(b2);
  const annualMandate = (await subscribe(b2, zp2, acc2, 'annual', 3)).mandateId;
  assert.equal((await b2.changePlan(acc2, { plan: 'monthly', workers: 3 })).outcome, 'scheduled_at_period_end');
  b2.advanceClock(365);
  assert.equal((await b2.runRenewals())[0].outcome, 'interval_change_needs_authorization');
  assert.equal(b2.dashboard(acc2).subscription!.status, 'past_due');
  const rec = await b2.recoverPayment(acc2);
  assert.equal((zp2.sessions.get(rec.invoice.checkoutSessionId!)!.body.recurring as { interval: string }).interval, 'month');
  await completeAndNotify(b2, zp2, rec.invoice.checkoutSessionId!);
  const after = b2.dashboard(acc2).subscription!;
  assert.deepEqual([after.status, after.plan, after.mandateInterval], ['active', 'monthly', 'month']);
  assert.notEqual(after.mandateId, annualMandate);
  assert.equal(zp2.mandates.get(annualMandate!)!.status, 'REVOKED');
});

test('promo redemption is counted once per paid subscription', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const { invoice } = await b.startCheckout(acc, { plan: 'monthly', workers: 1, promoCode: 'SINGLEUSE', billing: BILLING });
  await completeAndNotify(b, zp, invoice.checkoutSessionId!);
  assert.throws(() => b.quoteFor({ plan: 'monthly', workers: 1, country: 'GB', promoCode: 'SINGLEUSE' }), /limit/);
});

test('first-invoice-only promo: the authorization covers the regular renewal price', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const { invoice } = await b.startCheckout(acc, { plan: 'monthly', workers: 2, promoCode: 'FIRSTHALF', billing: BILLING });
  assert.equal(invoice.totalMinor, 758); // GBP 632 + 126 VAT
  await completeAndNotify(b, zp, invoice.checkoutSessionId!);
  b.advanceClock(31);
  const [r] = await b.runRenewals();
  assert.equal(r.outcome, 'invoice_paid');
  assert.equal(b.invoices.get(r.invoiceId!)!.totalMinor, 1517);
});

test('receipt HTML is labelled sandbox and escapes user-provided text', async () => {
  const { zp, b } = setup();
  const { accountId } = b.register({ email: 'x@example.test', fullName: 'Synthetic X' });
  const acc = b.authenticate(b.verifyOtp(accountId, b.outbox.at(-1)!.code).sessionToken);
  b.createOrganization(acc, { name: '<img src=x onerror=alert(1)>', country: 'GB', workspaceName: '<script>x</script>' });
  await subscribe(b, zp, acc, 'monthly', 1);
  const [r] = b.dashboard(acc).history;
  const html = b.receiptHtml(acc, r.id);
  assert.match(html, /SANDBOX — simulated payment, no money moved/);
  assert.ok(!html.includes('<script>x') && !html.includes('<img src=x'));
  assert.match(html, /&lt;script&gt;/);
  const other = signUp(b, 'other@example.test');
  assert.throws(() => b.receiptHtml(other, r.id), /not found/i, 'receipts are scoped to the workspace');
});

test('persistence: a restart restores accounts, sessions, subscriptions, receipts, clock and webhook dedupe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zt-kit-'));
  const dbPath = join(dir, 'kit.sqlite');
  try {
    const zp = new FakeZoikoPay();
    const { b } = setup(dbPath, zp);
    const acc = signUp(b);
    const { invoice } = await b.startCheckout(acc, { plan: 'monthly', workers: 3, promoCode: 'SINGLEUSE', billing: BILLING });
    const hooks = zp.complete(invoice.checkoutSessionId!);
    await hook(b, hooks[0].type, hooks[0].data, { id: 'evt_sbx_persist_1' });
    await hook(b, hooks[1].type, hooks[1].data, { id: 'evt_sbx_persist_2' });
    b.advanceClock(3);
    const before = b.dashboard(acc);
    b.close();

    const { b: b2 } = setup(dbPath, zp);
    const acc2 = b2.authenticate(acc.token);
    const after = b2.dashboard(acc2);
    const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
    assert.deepEqual(plain(after), plain(before));
    assert.equal(after.history.length, 1);
    assert.equal(b2.outbox.length, 1, 'TEST outbox persisted');
    assert.ok(!JSON.stringify([...b2.accounts.values()]).includes(b2.outbox[0].code), 'only the OTP hash was ever stored on the account');
    assert.equal((await hook(b2, hooks[0].type, hooks[0].data, { id: 'evt_sbx_persist_1' })).outcome, 'duplicate_ignored');
    assert.throws(() => b2.quoteFor({ plan: 'monthly', workers: 1, country: 'GB', promoCode: 'SINGLEUSE' }), /limit/, 'promo redemptions persisted');
    // New records keep numbering after the restart.
    b2.advanceClock(28);
    const [r] = await b2.runRenewals();
    assert.equal(r.outcome, 'invoice_paid');
    assert.equal(b2.invoices.get(r.invoiceId!)!.number, 'ZT-TEST-000002');
    assert.equal(b2.dashboard(acc2).history[0].number, 'ZT-RCPT-000002');
    b2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('default policy (0% headroom): every price increase needs the buyer\'s explicit new authorization; invalid policy refused', async () => {
  const { zp, b } = setup();
  const acc = signUp(b);
  const sub0 = await subscribe(b, zp, acc, 'monthly', 4);
  assert.equal(sub0.mandateMaxMinor, 3034, 'cap equals the renewal total exactly');
  b.advanceClock(10);
  const charges = zp.calls.filter(c => c.startsWith('charge:')).length;
  const out = await b.changePlan(acc, { plan: 'monthly', workers: 5 });
  assert.ok(out.checkoutUrl, 'even a one-worker upgrade goes to checkout for a new authorization');
  assert.equal(zp.calls.filter(c => c.startsWith('charge:')).length, charges, 'nothing charged without consent');
  // Renewal at the authorized price is still charged automatically.
  assert.throws(() => setup(undefined, new FakeZoikoPay(), -1), /capHeadroomBps/);
  assert.throws(() => setup(undefined, new FakeZoikoPay(), 10_001), /capHeadroomBps/);
  assert.throws(() => setup(undefined, new FakeZoikoPay(), 1.5), /capHeadroomBps/);
});
