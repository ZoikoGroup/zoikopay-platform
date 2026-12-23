import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PricingError, TEST_PROMOS, convertUsdMinor, mulDivHalfUp, quote, validatePromo } from '../src/pricing.ts';

const promo = (code: string) => TEST_PROMOS.find(p => p.code === code)!;

test('worker-based pricing: monthly $8/worker, annual $76.80/worker (20% off), current selection only', () => {
  // The reference screenshots showed the summary lagging one selection behind (Monthly showing $1,075.20).
  const m = quote({ plan: 'monthly', workers: 14, country: 'US' });
  assert.equal(m.subtotalMinor, 11200);
  assert.equal(m.totalMinor, 11200);
  assert.equal(m.annualSavingMinor, 0);
  const a = quote({ plan: 'annual', workers: 14, country: 'US' });
  assert.equal(a.subtotalMinor, 107520);
  assert.equal(a.annualSavingMinor, 26880); // 14 x 96.00 - 1075.20
  assert.equal(a.tax.determined, false, 'US sales tax is flagged as not calculated, never silently final');
});

test('worker bounds and plan validation', () => {
  for (const workers of [0, -1, 1.5, 1001, Number.NaN]) {
    assert.throws(() => quote({ plan: 'monthly', workers, country: 'GB' }), PricingError);
  }
  assert.throws(() => quote({ plan: 'weekly' as 'monthly', workers: 1, country: 'GB' }), PricingError);
  assert.throws(() => quote({ plan: 'monthly', workers: 1, country: 'G' }), PricingError);
});

test('half-up rounding helper', () => {
  assert.equal(mulDivHalfUp(5n, 1n, 2n), 3n); // 2.5 -> 3
  assert.equal(mulDivHalfUp(7n, 1n, 3n), 2n); // 2.33 -> 2
  assert.equal(mulDivHalfUp(8n, 1n, 3n), 3n); // 2.67 -> 3
});

test('currency conversion, tax and totals add up exactly', () => {
  const gb = quote({ plan: 'monthly', workers: 3, country: 'GB' });
  assert.equal(gb.currency, 'GBP');
  assert.equal(gb.subtotalMinor, 1896); // 2400 USD cents x 0.79
  assert.equal(gb.tax.amountMinor, 379); // 20% of 1896 = 379.2 -> 379
  assert.equal(gb.totalMinor, 2275);
  const ind = quote({ plan: 'annual', workers: 7, country: 'IN' });
  assert.equal(ind.subtotalMinor, convertUsdMinor(53760, 'INR'));
  assert.equal(ind.subtotalMinor, 4475520); // 537.60 x 83.25 = 44,755.20
  assert.equal(ind.tax.amountMinor, 805594); // 18% = 8,055.936 -> 8,055.94
  assert.equal(ind.totalMinor, ind.netMinor + ind.tax.amountMinor);
  const eurInUs = quote({ plan: 'monthly', workers: 1, country: 'US', currency: 'EUR' });
  assert.equal(eurInUs.subtotalMinor, 736);
  for (const q of [gb, ind, eurInUs]) {
    assert.equal(q.subtotalMinor - q.discountMinor, q.netMinor);
    assert.equal(q.netMinor + q.tax.amountMinor, q.totalMinor);
    assert.ok(Number.isInteger(q.totalMinor));
  }
  const unknown = quote({ plan: 'monthly', workers: 1, country: 'SG' });
  assert.equal(unknown.tax.determined, false);
});

test('promotion codes: percent, fixed, once vs forever, expiry, plan scope, redemption limit, normalization', () => {
  const now = Date.parse('2026-12-22T00:00:00Z');
  assert.equal(validatePromo(' test10 ', 'monthly', now, () => 0).code, 'TEST10');
  assert.throws(() => validatePromo('NOPE', 'monthly', now, () => 0), /not valid/);
  assert.throws(() => validatePromo('<script>', 'monthly', now, () => 0), /not valid/);
  assert.throws(() => validatePromo('EXPIRED20', 'monthly', now, () => 0), /expired/);
  assert.throws(() => validatePromo('ANNUAL5', 'monthly', now, () => 0), /does not apply/);
  assert.throws(() => validatePromo('SINGLEUSE', 'monthly', now, () => 1), /limit/);

  const pct = quote({ plan: 'monthly', workers: 14, country: 'GB', promo: promo('TEST10') });
  assert.equal(pct.usd.discountMinor, 1120);
  assert.equal(pct.discountMinor, pct.subtotalMinor - pct.netMinor);
  const fixed = quote({ plan: 'annual', workers: 1, country: 'US', promo: promo('ANNUAL5') });
  assert.equal(fixed.totalMinor, 7180);
  const once = quote({ plan: 'monthly', workers: 2, country: 'US', promo: promo('FIRSTHALF'), invoiceKind: 'renewal' });
  assert.equal(once.discountMinor, 0, 'once-only promo is not applied to renewals');
  assert.equal(once.promo, undefined);
  const forever = quote({ plan: 'monthly', workers: 2, country: 'US', promo: promo('TEST10'), invoiceKind: 'renewal' });
  assert.equal(forever.discountMinor, 160);
});
