/**
 * ZoikoTime TEST pricing: plans, worker-based pricing, promotion codes, currency conversion and tax.
 *
 * All money is integer minor units (never floats). Every rounding step is half-up on a BigInt and happens once,
 * in the order documented in README.md ("Order totals"). Rates and tax tables here are TEST fixtures, not
 * market data or tax advice: a production deployment needs an FX rate source and a tax engine (external).
 */

export type PlanId = 'monthly' | 'annual';
export type Currency = 'USD' | 'GBP' | 'EUR' | 'INR';

export interface Plan {
  id: PlanId;
  name: string;
  interval: 'month' | 'year';
  /** Price per worker per interval, in USD cents (the price book currency). */
  unitAmountUsdMinor: number;
  /** Undiscounted equivalent (12 x monthly) used only to show the annual saving. */
  listUnitAmountUsdMinor: number;
}

export const PLANS: Record<PlanId, Plan> = {
  monthly: { id: 'monthly', name: 'ZoikoTime Monthly', interval: 'month', unitAmountUsdMinor: 800, listUnitAmountUsdMinor: 800 },
  // $8.00 x 12 = $96.00 per worker per year, less 20% = $76.80.
  annual: { id: 'annual', name: 'ZoikoTime Annual', interval: 'year', unitAmountUsdMinor: 7680, listUnitAmountUsdMinor: 9600 },
};

export const MIN_WORKERS = 1;
export const MAX_WORKERS = 1000;
export const TRIAL_DAYS = 14;

/** TEST FX fixture: units of the currency per 1 USD, scaled by 1,000,000. All four currencies have 2 decimals. */
export const TEST_FX_MICRO_PER_USD: Record<Currency, bigint> = {
  USD: 1_000_000n,
  GBP: 790_000n,
  EUR: 920_000n,
  INR: 83_250_000n,
};
export const TEST_FX_AS_OF = '2026-12-01';

export interface TaxRule { rateBps: number; label: string; determined: boolean }

/** TEST tax fixture (basis points). Countries not listed are reported as "not determined", never silently 0%. */
export const TEST_TAX_RULES: Record<string, TaxRule> = {
  GB: { rateBps: 2000, label: 'UK VAT 20%', determined: true },
  IE: { rateBps: 2300, label: 'IE VAT 23%', determined: true },
  DE: { rateBps: 1900, label: 'DE VAT 19%', determined: true },
  FR: { rateBps: 2000, label: 'FR VAT 20%', determined: true },
  IN: { rateBps: 1800, label: 'IN GST 18%', determined: true },
  AU: { rateBps: 1000, label: 'AU GST 10%', determined: true },
  // US sales tax depends on state/locality nexus: needs a tax engine. Charged at 0 and flagged.
  US: { rateBps: 0, label: 'US sales tax not calculated (tax engine required)', determined: false },
};

const EUROZONE = new Set(['DE', 'FR', 'IE', 'ES', 'IT', 'NL', 'BE', 'AT', 'PT', 'FI']);

export function defaultCurrencyFor(country: string): Currency {
  if (country === 'GB') return 'GBP';
  if (country === 'IN') return 'INR';
  if (EUROZONE.has(country)) return 'EUR';
  return 'USD';
}

export function taxRuleFor(country: string): TaxRule {
  return TEST_TAX_RULES[country] ?? { rateBps: 0, label: `Tax for ${country} not determined (tax engine required)`, determined: false };
}

export interface Promo {
  code: string;
  kind: 'percent' | 'fixed_usd';
  /** percent: basis points (1000 = 10%); fixed_usd: USD cents off each invoice it applies to. */
  value: number;
  plans: PlanId[];
  /** once: first invoice only; forever: every invoice of the subscription. */
  duration: 'once' | 'forever';
  expiresAt: string;
  maxRedemptions: number;
}

/** Synthetic TEST promotion codes. */
export const TEST_PROMOS: Promo[] = [
  { code: 'TEST10', kind: 'percent', value: 1000, plans: ['monthly', 'annual'], duration: 'forever', expiresAt: '2027-12-31T23:59:59Z', maxRedemptions: 1000 },
  { code: 'FIRSTHALF', kind: 'percent', value: 5000, plans: ['monthly'], duration: 'once', expiresAt: '2027-12-31T23:59:59Z', maxRedemptions: 1000 },
  { code: 'ANNUAL5', kind: 'fixed_usd', value: 500, plans: ['annual'], duration: 'once', expiresAt: '2027-12-31T23:59:59Z', maxRedemptions: 1000 },
  { code: 'EXPIRED20', kind: 'percent', value: 2000, plans: ['monthly', 'annual'], duration: 'forever', expiresAt: '2026-01-01T00:00:00Z', maxRedemptions: 1000 },
  { code: 'SINGLEUSE', kind: 'percent', value: 1500, plans: ['monthly', 'annual'], duration: 'forever', expiresAt: '2027-12-31T23:59:59Z', maxRedemptions: 1 },
];

export class PricingError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PromoCheck { promo: Promo; ok: true }

export function validatePromo(rawCode: string, plan: PlanId, nowMs: number, redemptions: (code: string) => number): Promo {
  const code = rawCode.trim().toUpperCase();
  if (!/^[A-Z0-9]{3,32}$/.test(code)) throw new PricingError('promo_invalid', 'This promotion code is not valid.');
  const promo = TEST_PROMOS.find(p => p.code === code);
  if (!promo) throw new PricingError('promo_invalid', 'This promotion code is not valid.');
  if (Date.parse(promo.expiresAt) <= nowMs) throw new PricingError('promo_expired', 'This promotion code has expired.');
  if (!promo.plans.includes(plan)) throw new PricingError('promo_plan', `This promotion code does not apply to the ${PLANS[plan].name} plan.`);
  if (redemptions(code) >= promo.maxRedemptions) throw new PricingError('promo_exhausted', 'This promotion code has reached its redemption limit.');
  return promo;
}

/** a * num / den, rounded half-up (all non-negative). */
export function mulDivHalfUp(a: bigint, num: bigint, den: bigint): bigint {
  return (a * num * 2n + den) / (den * 2n);
}

export function convertUsdMinor(usdMinor: number, currency: Currency): number {
  return Number(mulDivHalfUp(BigInt(usdMinor), TEST_FX_MICRO_PER_USD[currency], 1_000_000n));
}

export interface QuoteInput {
  plan: PlanId;
  workers: number;
  country: string;
  currency?: Currency;
  promo?: Promo;
  /** For renewals: a `once` promo is not applied again. */
  invoiceKind?: 'initial' | 'renewal';
}

export interface Quote {
  plan: PlanId;
  planName: string;
  interval: 'month' | 'year';
  workers: number;
  country: string;
  currency: Currency;
  unitAmountUsdMinor: number;
  /** Price book (USD) figures. */
  usd: { subtotalMinor: number; discountMinor: number; netMinor: number };
  fx: { rateMicroPerUsd: string; asOf: string; source: 'TEST_FIXTURE' };
  /** Presentment-currency figures; these are what the buyer pays. subtotal - discount = net; net + tax = total. */
  subtotalMinor: number;
  discountMinor: number;
  netMinor: number;
  tax: { rateBps: number; label: string; determined: boolean; amountMinor: number };
  totalMinor: number;
  annualSavingMinor: number;
  promo?: { code: string; kind: Promo['kind']; value: number; duration: Promo['duration'] };
}

const SUPPORTED: Currency[] = ['USD', 'GBP', 'EUR', 'INR'];

export function quote(input: QuoteInput): Quote {
  const plan = PLANS[input.plan];
  if (!plan) throw new PricingError('plan_invalid', 'Choose the monthly or annual plan.');
  if (!Number.isInteger(input.workers) || input.workers < MIN_WORKERS || input.workers > MAX_WORKERS) {
    throw new PricingError('workers_invalid', `Workers must be a whole number from ${MIN_WORKERS} to ${MAX_WORKERS}.`);
  }
  const country = input.country.toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw new PricingError('country_invalid', 'Choose a billing country.');
  const currency = input.currency ?? defaultCurrencyFor(country);
  if (!SUPPORTED.includes(currency)) throw new PricingError('currency_invalid', 'Currency is not supported.');

  // 1. USD price book subtotal.
  const subtotalUsd = plan.unitAmountUsdMinor * input.workers;
  // 2. Discount in USD (once-only promos are skipped on renewals).
  const promo = input.promo && !(input.promo.duration === 'once' && input.invoiceKind === 'renewal') ? input.promo : undefined;
  let discountUsd = 0;
  if (promo) {
    discountUsd = promo.kind === 'percent'
      ? Number(mulDivHalfUp(BigInt(subtotalUsd), BigInt(promo.value), 10_000n))
      : Math.min(promo.value, subtotalUsd);
  }
  const netUsd = subtotalUsd - discountUsd;
  if (netUsd < 1) throw new PricingError('promo_total', 'The discounted total must be greater than zero.');

  // 3. Convert once per figure; the discount is derived so the lines always add up exactly.
  const subtotalMinor = convertUsdMinor(subtotalUsd, currency);
  const netMinor = convertUsdMinor(netUsd, currency);
  const discountMinor = subtotalMinor - netMinor;
  // 4. Tax on the converted net, half-up.
  const rule = taxRuleFor(country);
  const taxMinor = Number(mulDivHalfUp(BigInt(netMinor), BigInt(rule.rateBps), 10_000n));
  const listUsd = plan.interval === 'year' ? PLANS.monthly.unitAmountUsdMinor * 12 * input.workers : subtotalUsd;

  return {
    plan: plan.id,
    planName: plan.name,
    interval: plan.interval,
    workers: input.workers,
    country,
    currency,
    unitAmountUsdMinor: plan.unitAmountUsdMinor,
    usd: { subtotalMinor: subtotalUsd, discountMinor: discountUsd, netMinor: netUsd },
    fx: { rateMicroPerUsd: TEST_FX_MICRO_PER_USD[currency].toString(), asOf: TEST_FX_AS_OF, source: 'TEST_FIXTURE' },
    subtotalMinor,
    discountMinor,
    netMinor,
    tax: { rateBps: rule.rateBps, label: rule.label, determined: rule.determined, amountMinor: taxMinor },
    totalMinor: netMinor + taxMinor,
    annualSavingMinor: convertUsdMinor(listUsd - subtotalUsd, currency),
    ...(promo ? { promo: { code: promo.code, kind: promo.kind, value: promo.value, duration: promo.duration } } : {}),
  };
}

export function formatMinor(minor: number, currency: Currency): string {
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-GB', { style: 'currency', currency }).format(minor / 100);
}

/** Share of a period price for the remaining seconds, half-up. */
export function prorate(periodNetMinor: number, remainingSeconds: number, periodSeconds: number): number {
  if (periodSeconds <= 0) throw new PricingError('period_invalid', 'Billing period has no length.');
  const rem = Math.min(Math.max(0, Math.floor(remainingSeconds)), periodSeconds);
  return Number(mulDivHalfUp(BigInt(periodNetMinor), BigInt(rem), BigInt(periodSeconds)));
}

export interface ProrationResult {
  /** Unused part of what the current period's price covers (always >= 0). */
  creditMinor: number;
  /** Price of the new plan for the time it will cover now (remaining period, or a full new period on interval change). */
  newChargeMinor: number;
  /** newCharge - credit; may be <= 0 (then it is a credit balance, no payment). */
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/**
 * Proration in presentment-currency minor units. Same interval: both sides are scaled by remaining/period seconds.
 * Interval change (monthly -> annual): a new full annual period starts now; the unused monthly time is credited.
 * Tax is charged on the positive net only, half-up, at the subscription's country rate.
 */
export function prorationFor(input: {
  currentPeriodNetMinor: number; newPeriodNetMinor: number; remainingSeconds: number; periodSeconds: number;
  intervalChange: boolean; taxRateBps: number;
}): ProrationResult {
  const creditMinor = prorate(input.currentPeriodNetMinor, input.remainingSeconds, input.periodSeconds);
  const newChargeMinor = input.intervalChange
    ? input.newPeriodNetMinor
    : prorate(input.newPeriodNetMinor, input.remainingSeconds, input.periodSeconds);
  const netMinor = newChargeMinor - creditMinor;
  const taxMinor = netMinor > 0 ? Number(mulDivHalfUp(BigInt(netMinor), BigInt(input.taxRateBps), 10_000n)) : 0;
  return { creditMinor, newChargeMinor, netMinor, taxMinor, totalMinor: netMinor > 0 ? netMinor + taxMinor : 0 };
}

/** Per-charge cap requested in the buyer's recurring authorization: the renewal total plus a disclosed headroom. */
export function authorizationCap(renewalTotalMinor: number, headroomBps: number): number {
  return Number(mulDivHalfUp(BigInt(renewalTotalMinor), BigInt(10_000 + headroomBps), 10_000n));
}
