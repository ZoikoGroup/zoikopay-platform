/**
 * Authenticated BFF routes for Phase 3 Financial Subledger, Settlements,
 * Verified-Beneficiary Maker-Checker Payouts, Disputes, and Reconciliation.
 */
import { randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { ConsoleDataSource } from '../database/dataSource.js';
import { AppError, errors } from '../types/errors.js';
import type { FinanceCurrency, FinanceLedgerService } from './financeClient.js';

const CURRENCIES = ['EUR', 'GBP', 'INR', 'USD'] as const;

export function financeDashboardRoutes(finance: FinanceLedgerService, data?: ConsoleDataSource): Router {
  const r = Router();

  r.use((req, _res, next) => {
    const p = req.principal;
    if (!p) return next(errors.unauthenticated());
    if (!p.permissions.has('area.finance')) {
      return next(errors.forbidden('Finance permission required.'));
    }
    next();
  });

  const scoped = (req: Request) => {
    const p = req.principal;
    if (!p) throw errors.unauthenticated();
    const tenantId = typeof req.query.tenant === 'string' && p.scope.tenantIds.includes(req.query.tenant)
      ? req.query.tenant
      : p.scope.tenantIds[0];
    const tenantMerchants = tenantId && data ? data.merchants('TEST').filter((m) => m.tenantId === tenantId) : [];
    const requestedMerchant = typeof req.query.merchant === 'string' ? req.query.merchant : undefined;
    const merchantAllowed = (mId: string) =>
      p.scope.kind === 'internal' || p.scope.merchantIds === '*' || p.scope.merchantIds.includes(mId);

    let merchantId: string | undefined;
    if (requestedMerchant && merchantAllowed(requestedMerchant)) {
      merchantId = requestedMerchant;
    } else if (Array.isArray(p.scope.merchantIds)) {
      merchantId = p.scope.merchantIds[0];
    } else if (p.scope.merchantIds === '*') {
      merchantId = tenantMerchants[0]?.id ?? (tenantId ? `mer_${tenantId.replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase()}` : undefined);
    }

    if (!tenantId || !merchantId || merchantId === '*') {
      throw new AppError(403, 'FORBIDDEN', 'Merchant and tenant scope required.');
    }
    return { tenantId, merchantId, principalId: p.sub };
  };

  r.get('/balances', async (req, res) => {
    const scope = scoped(req);
    const cur = String(req.query.currency ?? 'GBP').toUpperCase();
    if (!(CURRENCIES as readonly string[]).includes(cur)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Unsupported currency.');
    }
    const bal = await finance.getBalances(scope, cur as FinanceCurrency);
    res.json({ data: bal, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/journals', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({
      economicEffectId: z.uuid().optional(),
      sourceEventType: z.string().trim().min(2).max(128),
      roundingPolicyId: z.enum(['round_v1_half_even', 'exact_no_rounding']).optional(),
      lines: z.array(z.object({
        accountCode: z.string().trim().min(2).max(80),
        direction: z.enum(['debit', 'credit']),
        amountMinor: z.number().int().positive(),
        currency: z.enum(CURRENCIES),
        merchantId: z.string().trim().min(1).optional(),
      })).min(2),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid ledger journal request.');
    const j = await finance.postJournal(scope, {
      economicEffectId: parsed.data.economicEffectId ?? randomUUID(),
      sourceEventType: parsed.data.sourceEventType,
      roundingPolicyId: parsed.data.roundingPolicyId ?? 'round_v1_half_even',
      lines: parsed.data.lines.map((l) => ({
        accountCode: l.accountCode,
        direction: l.direction,
        amountMinor: l.amountMinor,
        currency: l.currency,
        merchantId: l.merchantId ?? scope.merchantId,
      })),
    });
    res.status(201).json({ data: j, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/beneficiaries', async (req, res) => {
    const scope = scoped(req);
    const items = await finance.listBeneficiaries(scope);
    res.json({ data: items, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/beneficiaries', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({
      rail: z.enum(['FPS', 'SEPA', 'ACH', 'IMPS', 'NEFT', 'SWIFT']),
      currency: z.enum(CURRENCIES),
      bankName: z.string().trim().min(2).max(120),
      accountHolder: z.string().trim().min(2).max(120),
      accountNumber: z.string().trim().min(4).max(40),
      routingCode: z.string().trim().min(3).max(32),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid beneficiary details.');
    const ben = await finance.createBeneficiary(scope, parsed.data);
    res.status(201).json({ data: ben, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/beneficiaries/:id/verify', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({ approve: z.boolean(), note: z.string().max(240).optional() }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid verification decision.');
    const ben = await finance.verifyBeneficiary(scope, String(req.params.id), parsed.data.approve, parsed.data.note);
    res.json({ data: ben, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/settlements', async (req, res) => {
    const scope = scoped(req);
    const cur = String((req.body as { currency?: unknown })?.currency ?? 'GBP').toUpperCase();
    if (!(CURRENCIES as readonly string[]).includes(cur)) throw new AppError(400, 'VALIDATION_FAILED', 'Unsupported currency.');
    const batch = await finance.calculateSettlement(scope, cur as FinanceCurrency);
    res.status(201).json({ data: batch, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/payouts', async (req, res) => {
    const scope = scoped(req);
    const items = await finance.listPayouts(scope);
    res.json({ data: items, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/payouts', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({
      beneficiaryId: z.string().trim().min(4),
      currency: z.enum(CURRENCIES),
      amountMinor: z.number().int().positive(),
      economicEffectId: z.uuid().optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid payout request.');
    const po = await finance.requestPayout(scope, {
      beneficiaryId: parsed.data.beneficiaryId,
      currency: parsed.data.currency,
      amountMinor: parsed.data.amountMinor,
      economicEffectId: parsed.data.economicEffectId ?? randomUUID(),
    });
    res.status(201).json({ data: po, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/payouts/:id/decide', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({ approve: z.boolean(), reason: z.string().max(240).optional() }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid payout decision.');
    const po = await finance.decidePayout(scope, String(req.params.id), parsed.data.approve, parsed.data.reason);
    res.json({ data: po, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/disputes', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({
      paymentIntentId: z.string().trim().min(4),
      currency: z.enum(CURRENCIES),
      amountMinor: z.number().int().positive(),
      feeMinor: z.number().int().nonnegative().default(0),
      reasonCode: z.string().trim().min(2).max(64),
      economicEffectId: z.uuid().optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid dispute open payload.');
    const dsp = await finance.openDispute(scope, {
      ...parsed.data,
      economicEffectId: parsed.data.economicEffectId ?? randomUUID(),
    });
    res.status(201).json({ data: dsp, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/disputes/:id/resolve', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({ outcome: z.enum(['WON', 'LOST']), evidenceSummary: z.string().trim().min(2).max(500) }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid dispute resolution payload.');
    const dsp = await finance.resolveDispute(scope, String(req.params.id), parsed.data.outcome, parsed.data.evidenceSummary);
    res.json({ data: dsp, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/recon/statements', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({
      sourceFormat: z.enum(['CSV', 'MT940', 'SIMULATED_ACQUIRER']),
      acquirerName: z.string().trim().min(2).max(100),
      statementRef: z.string().trim().min(2).max(128),
      currency: z.enum(CURRENCIES),
      rawContent: z.string().trim().min(5),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid statement payload.');
    const out = await finance.importStatement(scope, parsed.data);
    res.status(201).json({ data: out, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/recon/exceptions/:id/resolve', async (req, res) => {
    const scope = scoped(req);
    const schema = z.object({ postAdjustment: z.boolean(), note: z.string().trim().min(2).max(300) }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid exception resolution.');
    const exc = await finance.resolveException(scope, String(req.params.id), parsed.data.postAdjustment, parsed.data.note);
    res.json({ data: exc, meta: { mode: 'SANDBOX', livemode: false } });
  });

  return r;
}
