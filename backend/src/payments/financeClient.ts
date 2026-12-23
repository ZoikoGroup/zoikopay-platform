/**
 * Go Finance Engine Bridge (D1 BFF -> D3 cmd/finance over mTLS 1.3 + Ed25519 workload assertion)
 * plus deterministic in-memory double-entry subledger / settlement / verified-beneficiary payout
 * / dispute / reconciliation fallback when Go D3 is not wired in isolated unit-test environments.
 *
 * Keeps liveEnabled=false across all payouts and settlements.
 */
import { createHash, createPrivateKey, randomUUID, sign, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { AppError } from '../types/errors.js';

export type FinanceCurrency = 'EUR' | 'GBP' | 'INR' | 'USD';

export interface FinanceLine {
  accountCode: string;
  direction: 'debit' | 'credit';
  amountMinor: number;
  currency: FinanceCurrency;
  merchantId: string;
}

export interface FinanceJournalView {
  journalId: string;
  economicEffectId: string;
  sourceEventType: string;
  roundingPolicyId: 'round_v1_half_even' | 'exact_no_rounding';
  lines: FinanceLine[];
  postedAt: string;
  reversesJournalId?: string;
}

export interface FinanceBalanceSummary {
  merchantId: string;
  currency: FinanceCurrency;
  payableAvailableMinor: number;
  clearingMinor: number;
  reserveHeldMinor: number;
  settlementClearingMinor: number;
  feeRevenueMinor: number;
  taxPayableMinor: number;
}

export interface BeneficiaryView {
  beneficiaryId: string;
  publicId: string;
  merchantId: string;
  rail: 'FPS' | 'SEPA' | 'ACH' | 'IMPS' | 'NEFT' | 'SWIFT';
  currency: FinanceCurrency;
  bankName: string;
  accountHolder: string;
  accountLast4: string;
  routingMask: string;
  verificationStatus: 'PENDING' | 'VERIFIED' | 'REJECTED' | 'SUSPENDED';
  createdBy: string;
  verifiedBy?: string;
  createdAt: string;
  verifiedAt?: string;
}

export interface PayoutView {
  payoutId: string;
  publicId: string;
  merchantId: string;
  beneficiaryId: string;
  currency: FinanceCurrency;
  amountMinor: number;
  status: 'REQUIRES_APPROVAL' | 'SETTLED_SIMULATED' | 'REJECTED';
  liveEnabled: false;
  economicEffectId: string;
  reserveJournalId: string;
  createdBy: string;
  approvedBy?: string;
  rejectedBy?: string;
  rejectionReason?: string;
  createdAt: string;
  executedAt?: string;
}

export interface SettlementBatchView {
  batchId: string;
  publicId: string;
  merchantId: string;
  currency: FinanceCurrency;
  grossMinor: number;
  feesMinor: number;
  taxMinor: number;
  reserveMinor: number;
  refundsMinor: number;
  netPayableMinor: number;
  status: 'CALCULATED' | 'SETTLED';
  createdAt: string;
}

export interface DisputeView {
  disputeId: string;
  publicId: string;
  merchantId: string;
  paymentIntentId: string;
  currency: FinanceCurrency;
  amountMinor: number;
  feeMinor: number;
  reasonCode: string;
  status: 'OPEN' | 'WON' | 'LOST';
  holdJournalId: string;
  resolutionJournalId?: string;
  openedBy: string;
  resolvedBy?: string;
  createdAt: string;
}

export interface ReconExceptionView {
  exceptionId: string;
  publicId: string;
  merchantId: string;
  exceptionKind: 'AMOUNT_MISMATCH' | 'CURRENCY_MISMATCH' | 'MISSING_IN_LEDGER' | 'DUPLICATE_STATEMENT_LINE';
  expectedMinor: number;
  actualMinor: number;
  currency: FinanceCurrency;
  status: 'OPEN' | 'RESOLVED_ADJUSTED' | 'RESOLVED_IGNORED';
  resolutionJournalId?: string;
  resolvedBy?: string;
}

export interface GoFinanceConfig {
  financeUrl: string;
  environment?: 'TEST' | 'LIVE';
  issuer?: string;
  subject?: string;
  keyId?: string;
  audience?: string;
  cellId?: string;
  legalEntityId?: string;
  privateKeyPem: string;
  tlsCaPem?: string;
  tlsClientCertPem?: string;
  tlsClientKeyPem?: string;
  timeoutMs?: number;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export class GoFinanceClient {
  private readonly cfg: GoFinanceConfig;
  private readonly privKey: KeyObject;
  private readonly agent?: https.Agent;

  constructor(cfg: GoFinanceConfig) {
    this.cfg = cfg;
    this.privKey = createPrivateKey(cfg.privateKeyPem);
    if (cfg.financeUrl.startsWith('https://')) {
      this.agent = new https.Agent({
        ca: cfg.tlsCaPem,
        cert: cfg.tlsClientCertPem,
        key: cfg.tlsClientKeyPem,
        rejectUnauthorized: Boolean(cfg.tlsCaPem),
        minVersion: 'TLSv1.3',
      });
    }
  }

  private signAssertion(method: string, pathAndQuery: string, bodyHash: string, tenantId: string, merchantId: string, principalId: string, reqId: string): string {
    const nowSec = Math.floor(Date.now() / 1000);
    // The same workload identity and claim set as the execution and vault clients (internal/platform/serviceauth):
    // issuer, subject (the mTLS SPIFFE SAN) and key id of the TEST workload PKI; env, client_id and grant_version
    // are required by the Go verifier. Method, path and body digest are extra bindings Go ignores.
    const header = { alg: 'EdDSA', typ: 'JWT', kid: this.cfg.keyId ?? 'd1-eddsa-1' };
    const claims = {
      iss: this.cfg.issuer ?? 'https://workload.zoikopay.test',
      sub: this.cfg.subject ?? 'spiffe://zoikopay.test/workload/d1-gateway',
      aud: this.cfg.audience ?? 'zoikopay-d3-finance',
      iat: nowSec,
      exp: nowSec + 30,
      jti: randomUUID(),
      env: this.cfg.environment ?? 'TEST',
      cell_id: this.cfg.cellId ?? 'cell_uk_01',
      legal_entity_id: this.cfg.legalEntityId ?? 'le_uk',
      tenant_id: tenantId,
      merchant_id: merchantId,
      principal_id: principalId,
      client_id: 'zoiko-console-bff',
      grant_version: 'sbx_v1',
      request_id: reqId,
      correlation_id: reqId,
      method: method.toUpperCase(),
      path: pathAndQuery.split('?')[0] ?? pathAndQuery,
      body_sha256: bodyHash,
    };
    const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
    const sig = sign(null, Buffer.from(signingInput, 'utf8'), this.privKey);
    return `${signingInput}.${base64url(sig)}`;
  }

  async request<T>(method: string, urlPath: string, opts: { tenantId: string; merchantId: string; principalId: string; requestId?: string; idempotencyKey?: string; body?: unknown }): Promise<{ status: number; data: T }> {
    const target = new URL(urlPath, this.cfg.financeUrl);
    const bodyText = opts.body !== undefined ? JSON.stringify(opts.body) : '';
    const bodyHash = createHash('sha256').update(bodyText, 'utf8').digest('hex');
    const reqId = opts.requestId ?? `req_${randomUUID()}`;
    const assertion = this.signAssertion(method, target.pathname, bodyHash, opts.tenantId, opts.merchantId, opts.principalId, reqId);
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'X-Zoiko-Service-Assertion': assertion,
      'X-Request-Id': reqId,
    };
    if (opts.idempotencyKey) headers['Idempotency-Key'] = `"${opts.idempotencyKey}"`;
    if (bodyText) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(bodyText, 'utf8'));
    }

    return await new Promise((resolve, reject) => {
      const transport = target.protocol === 'https:' ? https : http;
      const req = transport.request(target, {
        method,
        headers,
        agent: target.protocol === 'https:' ? this.agent : undefined,
        timeout: this.cfg.timeoutMs ?? 8000,
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          const status = res.statusCode ?? 500;
          let parsed: unknown;
          try { parsed = raw ? JSON.parse(raw) : {}; } catch { parsed = { raw }; }
          if (status >= 400) {
            const prob = parsed as { title?: string; detail?: string; code?: string };
            reject(new AppError(status, status === 403 ? 'FORBIDDEN' : status === 409 ? 'INVALID_STATE' : 'VALIDATION_FAILED', prob.title ?? 'Finance service rejected request', prob.detail ?? raw));
            return;
          }
          resolve({ status, data: parsed as T });
        });
      });
      req.on('timeout', () => { req.destroy(new AppError(504, 'INTERNAL', 'Finance engine timeout')); });
      req.on('error', (err) => reject(err));
      if (bodyText) req.write(bodyText);
      req.end();
    });
  }
}

export function createGoFinanceClientFromEnv(env: NodeJS.ProcessEnv = process.env): GoFinanceClient | undefined {
  const financeUrl = env.GO_FINANCE_URL || env.ZP_FINANCE_URL;
  if (!financeUrl) return undefined;

  let privFile = env.ZP_SERVICE_AUTH_PRIVATE_KEY_FILE;
  let caFile = env.ZP_SERVICE_TLS_CA_FILE;
  let certFile = env.ZP_SERVICE_TLS_CERT_FILE;
  let keyFile = env.ZP_SERVICE_TLS_KEY_FILE;
  if (!privFile && env.ZP_DEV_PKI_DIR) {
    privFile = path.join(env.ZP_DEV_PKI_DIR, 'assertion.key');
    caFile = path.join(env.ZP_DEV_PKI_DIR, 'ca.crt');
    certFile = path.join(env.ZP_DEV_PKI_DIR, 'client.crt');
    keyFile = path.join(env.ZP_DEV_PKI_DIR, 'client.key');
  }
  if (!privFile) return undefined;

  return new GoFinanceClient({
    financeUrl,
    environment: 'TEST',
    privateKeyPem: readFileSync(privFile, 'utf8'),
    ...(caFile ? { tlsCaPem: readFileSync(caFile, 'utf8') } : {}),
    ...(certFile ? { tlsClientCertPem: readFileSync(certFile, 'utf8') } : {}),
    ...(keyFile ? { tlsClientKeyPem: readFileSync(keyFile, 'utf8') } : {}),
  });
}

/**
 * Local sandbox/unit-test finance state store (mirrors BC-05 & BC-06 invariants:
 * immutable double-entry journals, zero-sum per currency, verified-beneficiary +
 * maker-checker payout authorization, dispute reserve holds, recon exceptions, liveEnabled=false).
 */
export class FinanceLedgerService {
  private readonly go?: GoFinanceClient;
  private readonly journals = new Map<string, FinanceJournalView>();
  private readonly journalsByEffect = new Map<string, FinanceJournalView>();
  private readonly beneficiaries = new Map<string, BeneficiaryView>();
  private readonly payouts = new Map<string, PayoutView>();
  private readonly settlements = new Map<string, SettlementBatchView>();
  private readonly disputes = new Map<string, DisputeView>();
  private readonly exceptions = new Map<string, ReconExceptionView>();

  constructor(go?: GoFinanceClient) {
    this.go = go;
  }

  hasGoBackend(): boolean {
    return Boolean(this.go);
  }

  private scopeFor(tenantId: string, merchantId: string, principalId: string) {
    return { tenantId, merchantId, principalId };
  }

  async postJournal(
    scope: { tenantId: string; merchantId: string; principalId: string },
    input: { economicEffectId: string; sourceEventType: string; roundingPolicyId?: 'round_v1_half_even' | 'exact_no_rounding'; lines: FinanceLine[]; reversesJournalId?: string },
  ): Promise<FinanceJournalView> {
    if (this.go) {
      const res = await this.go.request<{ journal_id: string; economic_effect_id: string; rounding_policy_id: 'round_v1_half_even' | 'exact_no_rounding'; lines: Array<{ account_code: string; direction: 'debit' | 'credit'; amount_minor: string; currency: FinanceCurrency; merchant_id?: string }>; posted_at: string }>('POST', '/v1/ledger_journals', {
        ...scope,
        idempotencyKey: input.economicEffectId,
        body: {
          economic_effect_id: input.economicEffectId,
          source_event_type: input.sourceEventType,
          rounding_policy_id: input.roundingPolicyId ?? 'round_v1_half_even',
          currency_spec_version: 'iso4217-2026-01',
          lines: input.lines.map((l) => ({
            account_code: l.accountCode,
            direction: l.direction,
            amount_minor: String(l.amountMinor),
            currency: l.currency,
            merchant_id: l.merchantId,
          })),
        },
      });
      return {
        journalId: res.data.journal_id,
        economicEffectId: res.data.economic_effect_id,
        sourceEventType: input.sourceEventType,
        roundingPolicyId: res.data.rounding_policy_id,
        lines: res.data.lines.map((l) => ({
          accountCode: l.account_code,
          direction: l.direction,
          amountMinor: Number(l.amount_minor),
          currency: l.currency,
          merchantId: l.merchant_id ?? scope.merchantId,
        })),
        postedAt: res.data.posted_at,
      };
    }

    if (input.lines.length < 2) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Journal must have at least 2 entries');
    }
    const totals = new Map<FinanceCurrency, { d: number; c: number }>();
    for (const l of input.lines) {
      if (!Number.isInteger(l.amountMinor) || l.amountMinor <= 0) {
        throw new AppError(422, 'VALIDATION_FAILED', 'Line amount_minor must be a positive integer');
      }
      const t = totals.get(l.currency) ?? { d: 0, c: 0 };
      if (l.direction === 'debit') t.d += l.amountMinor;
      else t.c += l.amountMinor;
      totals.set(l.currency, t);
    }
    for (const [cur, t] of totals.entries()) {
      if (t.d !== t.c) {
        throw new AppError(422, 'VALIDATION_FAILED', `Double-entry journal unbalanced for ${cur}: debit=${t.d} credit=${t.c}`);
      }
    }

    const effectKey = `${scope.tenantId}:${input.economicEffectId}`;
    const existing = this.journalsByEffect.get(effectKey);
    if (existing) {
      if (JSON.stringify(existing.lines) !== JSON.stringify(input.lines)) {
        throw new AppError(422, 'INVALID_STATE', 'Conflicting payload for existing economic_effect_id');
      }
      return existing;
    }
    const j: FinanceJournalView = {
      journalId: randomUUID(),
      economicEffectId: input.economicEffectId,
      sourceEventType: input.sourceEventType,
      roundingPolicyId: input.roundingPolicyId ?? 'round_v1_half_even',
      lines: input.lines.map((l) => ({ ...l })),
      postedAt: new Date().toISOString(),
      ...(input.reversesJournalId ? { reversesJournalId: input.reversesJournalId } : {}),
    };
    this.journals.set(j.journalId, j);
    this.journalsByEffect.set(effectKey, j);
    return j;
  }

  async postCapture(scope: { tenantId: string; merchantId: string; principalId: string }, input: { economicEffectId: string; grossMinor: number; feeMinor: number; taxMinor?: number; reserveMinor?: number; currency: FinanceCurrency }): Promise<FinanceJournalView> {
    const tax = input.taxMinor ?? 0;
    const reserve = input.reserveMinor ?? 0;
    const netPayable = input.grossMinor - input.feeMinor - tax - reserve;
    if (netPayable < 0) throw new AppError(422, 'VALIDATION_FAILED', 'Fee, tax, and reserve exceed gross amount');
    const lines: FinanceLine[] = [
      { accountCode: 'merchant_clearing.default', direction: 'debit', amountMinor: input.grossMinor, currency: input.currency, merchantId: scope.merchantId },
    ];
    if (netPayable > 0) lines.push({ accountCode: 'merchant_payable.available', direction: 'credit', amountMinor: netPayable, currency: input.currency, merchantId: scope.merchantId });
    if (input.feeMinor > 0) lines.push({ accountCode: 'fee_revenue.processing', direction: 'credit', amountMinor: input.feeMinor, currency: input.currency, merchantId: 'mer_platform' });
    if (tax > 0) lines.push({ accountCode: 'tax_payable.platform', direction: 'credit', amountMinor: tax, currency: input.currency, merchantId: 'mer_platform' });
    if (reserve > 0) lines.push({ accountCode: 'reserve.rolling', direction: 'credit', amountMinor: reserve, currency: input.currency, merchantId: scope.merchantId });
    return this.postJournal(scope, { economicEffectId: input.economicEffectId, sourceEventType: 'com.zoiko.pay.payment.capture.confirmed.v1', lines });
  }

  async getBalances(scope: { tenantId: string; merchantId: string; principalId: string }, currency: FinanceCurrency): Promise<FinanceBalanceSummary> {
    if (this.go) {
      const res = await this.go.request<{ merchant_id: string; currency: FinanceCurrency; payable_available_minor: number; clearing_minor: number; reserve_held_minor: number; settlement_clearing_minor: number; fee_revenue_minor: number; tax_payable_minor: number }>('GET', `/v1/ledger/balances?merchant_id=${encodeURIComponent(scope.merchantId)}&currency=${encodeURIComponent(currency)}`, scope);
      return {
        merchantId: res.data.merchant_id,
        currency: res.data.currency,
        payableAvailableMinor: res.data.payable_available_minor,
        clearingMinor: res.data.clearing_minor,
        reserveHeldMinor: res.data.reserve_held_minor,
        settlementClearingMinor: res.data.settlement_clearing_minor,
        feeRevenueMinor: res.data.fee_revenue_minor,
        taxPayableMinor: res.data.tax_payable_minor,
      };
    }

    let payable = 0;
    let clearing = 0;
    let reserve = 0;
    let settlementClearing = 0;
    let feeRevenue = 0;
    let taxPayable = 0;
    for (const j of this.journals.values()) {
      for (const l of j.lines) {
        if (l.currency !== currency) continue;
        if (l.accountCode.startsWith('fee_revenue')) {
          feeRevenue += l.direction === 'credit' ? l.amountMinor : -l.amountMinor;
          continue;
        }
        if (l.accountCode.startsWith('tax_payable')) {
          taxPayable += l.direction === 'credit' ? l.amountMinor : -l.amountMinor;
          continue;
        }
        if (l.merchantId !== scope.merchantId) continue;
        const deltaCreditNormal = l.direction === 'credit' ? l.amountMinor : -l.amountMinor;
        const deltaDebitNormal = -deltaCreditNormal;
        if (l.accountCode.startsWith('merchant_payable')) payable += deltaCreditNormal;
        else if (l.accountCode.startsWith('merchant_clearing')) clearing += deltaDebitNormal;
        else if (l.accountCode.startsWith('reserve')) reserve += deltaCreditNormal;
        else if (l.accountCode.startsWith('settlement_clearing')) settlementClearing += deltaDebitNormal;
      }
    }
    return { merchantId: scope.merchantId, currency, payableAvailableMinor: payable, clearingMinor: clearing, reserveHeldMinor: reserve, settlementClearingMinor: settlementClearing, feeRevenueMinor: feeRevenue, taxPayableMinor: taxPayable };
  }

  async createBeneficiary(scope: { tenantId: string; merchantId: string; principalId: string }, input: { rail: BeneficiaryView['rail']; currency: FinanceCurrency; bankName: string; accountHolder: string; accountNumber: string; routingCode: string }): Promise<BeneficiaryView> {
    if (this.go) {
      const res = await this.go.request<{ beneficiary_id: string; public_id: string; merchant_id: string; rail: BeneficiaryView['rail']; currency: FinanceCurrency; bank_name: string; account_holder: string; account_last4: string; routing_mask: string; verification_status: BeneficiaryView['verificationStatus']; created_by: string; created_at: string }>('POST', '/v1/ledger/beneficiaries', {
        ...scope,
        body: { merchant_id: scope.merchantId, rail: input.rail, currency: input.currency, bank_name: input.bankName, account_holder: input.accountHolder, account_number: input.accountNumber, routing_code: input.routingCode },
      });
      return {
        beneficiaryId: res.data.beneficiary_id,
        publicId: res.data.public_id,
        merchantId: res.data.merchant_id,
        rail: res.data.rail,
        currency: res.data.currency,
        bankName: res.data.bank_name,
        accountHolder: res.data.account_holder,
        accountLast4: res.data.account_last4,
        routingMask: res.data.routing_mask,
        verificationStatus: res.data.verification_status,
        createdBy: res.data.created_by,
        createdAt: res.data.created_at,
      };
    }

    const cleanAcct = input.accountNumber.replace(/\s+/g, '');
    const cleanRouting = input.routingCode.replace(/\s+/g, '');
    if (!/\d{4}$/.test(cleanAcct) || cleanRouting.length < 3) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Invalid bank account last4 or routing code');
    }
    const id = randomUUID();
    const pub = `ben_${id.replace(/-/g, '')}`;
    const b: BeneficiaryView = {
      beneficiaryId: id,
      publicId: pub,
      merchantId: scope.merchantId,
      rail: input.rail,
      currency: input.currency,
      bankName: input.bankName,
      accountHolder: input.accountHolder,
      accountLast4: cleanAcct.slice(-4),
      routingMask: cleanRouting.length >= 4 ? `${cleanRouting.slice(0, 2)}***${cleanRouting.slice(-2)}` : `${cleanRouting.slice(0, 2)}*`,
      verificationStatus: 'PENDING',
      createdBy: scope.principalId,
      createdAt: new Date().toISOString(),
    };
    this.beneficiaries.set(pub, b);
    return b;
  }

  async verifyBeneficiary(scope: { tenantId: string; merchantId: string; principalId: string }, beneficiaryId: string, approve: boolean, note?: string): Promise<BeneficiaryView> {
    if (this.go) {
      const res = await this.go.request<{ beneficiary_id: string; public_id: string; merchant_id: string; rail: BeneficiaryView['rail']; currency: FinanceCurrency; bank_name: string; account_holder: string; account_last4: string; routing_mask: string; verification_status: BeneficiaryView['verificationStatus']; created_by: string; verified_by?: string; created_at: string; verified_at?: string }>('POST', `/v1/ledger/beneficiaries/${encodeURIComponent(beneficiaryId)}/verify`, { ...scope, body: { approve, note: note ?? '' } });
      return {
        beneficiaryId: res.data.beneficiary_id,
        publicId: res.data.public_id,
        merchantId: res.data.merchant_id,
        rail: res.data.rail,
        currency: res.data.currency,
        bankName: res.data.bank_name,
        accountHolder: res.data.account_holder,
        accountLast4: res.data.account_last4,
        routingMask: res.data.routing_mask,
        verificationStatus: res.data.verification_status,
        createdBy: res.data.created_by,
        ...(res.data.verified_by ? { verifiedBy: res.data.verified_by } : {}),
        createdAt: res.data.created_at,
        ...(res.data.verified_at ? { verifiedAt: res.data.verified_at } : {}),
      };
    }

    const b = this.beneficiaries.get(beneficiaryId);
    if (!b || b.merchantId !== scope.merchantId) throw new AppError(404, 'NOT_FOUND', 'Beneficiary not found');
    if (b.createdBy === scope.principalId) throw new AppError(409, 'INVALID_STATE', 'Maker-checker violation: creator cannot verify beneficiary');
    if (b.verificationStatus !== 'PENDING') throw new AppError(409, 'INVALID_STATE', 'Beneficiary already decided');
    b.verificationStatus = approve ? 'VERIFIED' : 'REJECTED';
    b.verifiedBy = scope.principalId;
    b.verifiedAt = new Date().toISOString();
    return b;
  }

  async requestPayout(scope: { tenantId: string; merchantId: string; principalId: string }, input: { beneficiaryId: string; currency: FinanceCurrency; amountMinor: number; economicEffectId: string }): Promise<PayoutView> {
    if (this.go) {
      const res = await this.go.request<{ payout_id: string; public_id: string; merchant_id: string; beneficiary_id: string; currency: FinanceCurrency; amount_minor: number; status: PayoutView['status']; live_enabled: false; economic_effect_id: string; reserve_journal_id: string; created_by: string; created_at: string }>('POST', '/v1/ledger/payouts', {
        ...scope,
        body: { merchant_id: scope.merchantId, beneficiary_id: input.beneficiaryId, currency: input.currency, amount_minor: input.amountMinor, economic_effect_id: input.economicEffectId },
      });
      return {
        payoutId: res.data.payout_id,
        publicId: res.data.public_id,
        merchantId: res.data.merchant_id,
        beneficiaryId: res.data.beneficiary_id,
        currency: res.data.currency,
        amountMinor: res.data.amount_minor,
        status: res.data.status,
        liveEnabled: false,
        economicEffectId: res.data.economic_effect_id,
        reserveJournalId: res.data.reserve_journal_id,
        createdBy: res.data.created_by,
        createdAt: res.data.created_at,
      };
    }

    const ben = this.beneficiaries.get(input.beneficiaryId);
    if (!ben || ben.merchantId !== scope.merchantId || ben.currency !== input.currency) {
      throw new AppError(404, 'NOT_FOUND', 'Beneficiary not found for merchant and currency');
    }
    if (ben.verificationStatus !== 'VERIFIED') {
      throw new AppError(403, 'ENVIRONMENT_NOT_PERMITTED', 'Payout requires a VERIFIED beneficiary');
    }
    const bal = await this.getBalances(scope, input.currency);
    if (bal.payableAvailableMinor < input.amountMinor) {
      throw new AppError(422, 'VALIDATION_FAILED', `Insufficient payable balance: available=${bal.payableAvailableMinor}`);
    }
    const reserveJournal = await this.postJournal(scope, {
      economicEffectId: input.economicEffectId,
      sourceEventType: 'ledger.payout.requested',
      lines: [
        { accountCode: 'merchant_payable.available', direction: 'debit', amountMinor: input.amountMinor, currency: input.currency, merchantId: scope.merchantId },
        { accountCode: 'settlement_clearing.pending_payout', direction: 'credit', amountMinor: input.amountMinor, currency: input.currency, merchantId: scope.merchantId },
      ],
    });
    const id = randomUUID();
    const pub = `po_${id.replace(/-/g, '')}`;
    const po: PayoutView = {
      payoutId: id,
      publicId: pub,
      merchantId: scope.merchantId,
      beneficiaryId: ben.publicId,
      currency: input.currency,
      amountMinor: input.amountMinor,
      status: 'REQUIRES_APPROVAL',
      liveEnabled: false,
      economicEffectId: input.economicEffectId,
      reserveJournalId: reserveJournal.journalId,
      createdBy: scope.principalId,
      createdAt: new Date().toISOString(),
    };
    this.payouts.set(pub, po);
    return po;
  }

  async decidePayout(scope: { tenantId: string; merchantId: string; principalId: string }, payoutId: string, approve: boolean, reason?: string): Promise<PayoutView> {
    if (this.go) {
      const res = await this.go.request<{ payout_id: string; public_id: string; merchant_id: string; beneficiary_id: string; currency: FinanceCurrency; amount_minor: number; status: PayoutView['status']; live_enabled: false; economic_effect_id: string; reserve_journal_id: string; created_by: string; approved_by?: string; rejected_by?: string; rejection_reason?: string; created_at: string; executed_at?: string }>('POST', `/v1/ledger/payouts/${encodeURIComponent(payoutId)}/decide`, { ...scope, body: { approve, reason: reason ?? '' } });
      return {
        payoutId: res.data.payout_id,
        publicId: res.data.public_id,
        merchantId: res.data.merchant_id,
        beneficiaryId: res.data.beneficiary_id,
        currency: res.data.currency,
        amountMinor: res.data.amount_minor,
        status: res.data.status,
        liveEnabled: false,
        economicEffectId: res.data.economic_effect_id,
        reserveJournalId: res.data.reserve_journal_id,
        createdBy: res.data.created_by,
        ...(res.data.approved_by ? { approvedBy: res.data.approved_by } : {}),
        ...(res.data.rejected_by ? { rejectedBy: res.data.rejected_by } : {}),
        ...(res.data.rejection_reason ? { rejectionReason: res.data.rejection_reason } : {}),
        createdAt: res.data.created_at,
        ...(res.data.executed_at ? { executedAt: res.data.executed_at } : {}),
      };
    }

    const po = this.payouts.get(payoutId);
    if (!po || po.merchantId !== scope.merchantId) throw new AppError(404, 'NOT_FOUND', 'Payout not found');
    if (po.status !== 'REQUIRES_APPROVAL') throw new AppError(409, 'INVALID_STATE', 'Payout is not awaiting approval');
    if (po.createdBy === scope.principalId) throw new AppError(409, 'INVALID_STATE', 'Maker-checker violation: requester cannot approve or reject own payout');

    if (approve) {
      po.status = 'SETTLED_SIMULATED';
      po.approvedBy = scope.principalId;
      po.executedAt = new Date().toISOString();
      return po;
    }

    po.status = 'REJECTED';
    po.rejectedBy = scope.principalId;
    if (reason) po.rejectionReason = reason;
    const orig = this.journals.get(po.reserveJournalId);
    if (orig) {
      await this.postJournal(scope, {
        economicEffectId: randomUUID(),
        sourceEventType: 'ledger.payout.rejected',
        reversesJournalId: orig.journalId,
        lines: orig.lines.map((l) => ({ ...l, direction: l.direction === 'debit' ? 'credit' : 'debit' })),
      });
    }
    return po;
  }

  async listBeneficiaries(scope: { tenantId: string; merchantId: string; principalId: string }): Promise<BeneficiaryView[]> {
    if (this.go) {
      const res = await this.go.request<{ data: Array<{ beneficiary_id: string; public_id: string; merchant_id: string; rail: BeneficiaryView['rail']; currency: FinanceCurrency; bank_name: string; account_holder: string; account_last4: string; routing_mask: string; verification_status: BeneficiaryView['verificationStatus']; created_by: string; verified_by?: string; created_at: string }> }>('GET', `/v1/ledger/beneficiaries?merchant_id=${encodeURIComponent(scope.merchantId)}`, scope);
      return (res.data.data ?? []).map((b) => ({
        beneficiaryId: b.beneficiary_id, publicId: b.public_id, merchantId: b.merchant_id, rail: b.rail, currency: b.currency, bankName: b.bank_name, accountHolder: b.account_holder, accountLast4: b.account_last4, routingMask: b.routing_mask, verificationStatus: b.verification_status, createdBy: b.created_by, ...(b.verified_by ? { verifiedBy: b.verified_by } : {}), createdAt: b.created_at,
      }));
    }
    return [...this.beneficiaries.values()].filter((b) => b.merchantId === scope.merchantId);
  }

  async listPayouts(scope: { tenantId: string; merchantId: string; principalId: string }): Promise<PayoutView[]> {
    if (this.go) {
      const res = await this.go.request<{ data: Array<{ payout_id: string; public_id: string; merchant_id: string; beneficiary_id: string; currency: FinanceCurrency; amount_minor: number; status: PayoutView['status']; live_enabled: false; economic_effect_id: string; reserve_journal_id: string; created_by: string; approved_by?: string; created_at: string }> }>('GET', `/v1/ledger/payouts?merchant_id=${encodeURIComponent(scope.merchantId)}`, scope);
      return (res.data.data ?? []).map((p) => ({
        payoutId: p.payout_id, publicId: p.public_id, merchantId: p.merchant_id, beneficiaryId: p.beneficiary_id, currency: p.currency, amountMinor: p.amount_minor, status: p.status, liveEnabled: false, economicEffectId: p.economic_effect_id, reserveJournalId: p.reserve_journal_id, createdBy: p.created_by, ...(p.approved_by ? { approvedBy: p.approved_by } : {}), createdAt: p.created_at,
      }));
    }
    return [...this.payouts.values()].filter((p) => p.merchantId === scope.merchantId);
  }

  async calculateSettlement(scope: { tenantId: string; merchantId: string; principalId: string }, currency: FinanceCurrency): Promise<SettlementBatchView> {
    if (this.go) {
      const now = new Date();
      const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      const res = await this.go.request<{ batch_id: string; public_id: string; merchant_id: string; currency: FinanceCurrency; gross_minor: number; fees_minor: number; tax_minor: number; reserve_minor: number; refunds_minor: number; net_payable_minor: number; status: 'CALCULATED' | 'SETTLED'; created_at: string }>('POST', '/v1/ledger/settlement_batches', {
        ...scope,
        body: { merchant_id: scope.merchantId, currency, period_start: start.toISOString(), period_end: now.toISOString() },
      });
      return {
        batchId: res.data.batch_id, publicId: res.data.public_id, merchantId: res.data.merchant_id, currency: res.data.currency, grossMinor: res.data.gross_minor, feesMinor: res.data.fees_minor, taxMinor: res.data.tax_minor, reserveMinor: res.data.reserve_minor, refundsMinor: res.data.refunds_minor, netPayableMinor: res.data.net_payable_minor, status: res.data.status, createdAt: res.data.created_at,
      };
    }
    const bal = await this.getBalances(scope, currency);
    const id = randomUUID();
    const batch: SettlementBatchView = {
      batchId: id,
      publicId: `stl_${id.replace(/-/g, '')}`,
      merchantId: scope.merchantId,
      currency,
      grossMinor: bal.clearingMinor,
      feesMinor: bal.feeRevenueMinor,
      taxMinor: bal.taxPayableMinor,
      reserveMinor: bal.reserveHeldMinor,
      refundsMinor: 0,
      netPayableMinor: bal.payableAvailableMinor,
      status: 'CALCULATED',
      createdAt: new Date().toISOString(),
    };
    this.settlements.set(batch.publicId, batch);
    return batch;
  }

  async openDispute(scope: { tenantId: string; merchantId: string; principalId: string }, input: { paymentIntentId: string; currency: FinanceCurrency; amountMinor: number; feeMinor: number; reasonCode: string; economicEffectId: string }): Promise<DisputeView> {
    if (this.go) {
      const res = await this.go.request<{ dispute_id: string; public_id: string; merchant_id: string; payment_intent_id: string; currency: FinanceCurrency; amount_minor: number; fee_minor: number; reason_code: string; status: DisputeView['status']; hold_journal_id: string; opened_by: string; created_at: string }>('POST', '/v1/ledger/disputes', {
        ...scope,
        body: { merchant_id: scope.merchantId, payment_intent_id: input.paymentIntentId, currency: input.currency, amount_minor: input.amountMinor, fee_minor: input.feeMinor, reason_code: input.reasonCode, economic_effect_id: input.economicEffectId },
      });
      return {
        disputeId: res.data.dispute_id, publicId: res.data.public_id, merchantId: res.data.merchant_id, paymentIntentId: res.data.payment_intent_id, currency: res.data.currency, amountMinor: res.data.amount_minor, feeMinor: res.data.fee_minor, reasonCode: res.data.reason_code, status: res.data.status, holdJournalId: res.data.hold_journal_id, openedBy: res.data.opened_by, createdAt: res.data.created_at,
      };
    }

    const hold = await this.postJournal(scope, {
      economicEffectId: input.economicEffectId,
      sourceEventType: 'ledger.dispute.opened',
      lines: [
        { accountCode: 'merchant_payable.available', direction: 'debit', amountMinor: input.amountMinor + input.feeMinor, currency: input.currency, merchantId: scope.merchantId },
        { accountCode: 'reserve.dispute_hold', direction: 'credit', amountMinor: input.amountMinor, currency: input.currency, merchantId: scope.merchantId },
        ...(input.feeMinor > 0 ? [{ accountCode: 'fee_revenue.dispute', direction: 'credit' as const, amountMinor: input.feeMinor, currency: input.currency, merchantId: 'mer_platform' }] : []),
      ],
    });
    const id = randomUUID();
    const dsp: DisputeView = {
      disputeId: id, publicId: `dsp_${id.replace(/-/g, '')}`, merchantId: scope.merchantId, paymentIntentId: input.paymentIntentId, currency: input.currency, amountMinor: input.amountMinor, feeMinor: input.feeMinor, reasonCode: input.reasonCode, status: 'OPEN', holdJournalId: hold.journalId, openedBy: scope.principalId, createdAt: new Date().toISOString(),
    };
    this.disputes.set(dsp.publicId, dsp);
    return dsp;
  }

  async resolveDispute(scope: { tenantId: string; merchantId: string; principalId: string }, disputeId: string, outcome: 'WON' | 'LOST', evidenceSummary: string): Promise<DisputeView> {
    if (this.go) {
      const res = await this.go.request<{ dispute_id: string; public_id: string; merchant_id: string; payment_intent_id: string; currency: FinanceCurrency; amount_minor: number; fee_minor: number; reason_code: string; status: DisputeView['status']; hold_journal_id: string; resolution_journal_id?: string; opened_by: string; resolved_by?: string; created_at: string }>('POST', `/v1/ledger/disputes/${encodeURIComponent(disputeId)}/resolve`, { ...scope, body: { outcome, evidence_summary: evidenceSummary } });
      return {
        disputeId: res.data.dispute_id, publicId: res.data.public_id, merchantId: res.data.merchant_id, paymentIntentId: res.data.payment_intent_id, currency: res.data.currency, amountMinor: res.data.amount_minor, feeMinor: res.data.fee_minor, reasonCode: res.data.reason_code, status: res.data.status, holdJournalId: res.data.hold_journal_id, ...(res.data.resolution_journal_id ? { resolutionJournalId: res.data.resolution_journal_id } : {}), openedBy: res.data.opened_by, ...(res.data.resolved_by ? { resolvedBy: res.data.resolved_by } : {}), createdAt: res.data.created_at,
      };
    }

    const dsp = this.disputes.get(disputeId);
    if (!dsp || dsp.merchantId !== scope.merchantId) throw new AppError(404, 'NOT_FOUND', 'Dispute not found');
    if (dsp.status !== 'OPEN') throw new AppError(409, 'INVALID_STATE', 'Dispute already resolved');
    const hold = this.journals.get(dsp.holdJournalId);
    let resJournalId: string;
    if (outcome === 'WON' && hold) {
      const rev = await this.postJournal(scope, {
        economicEffectId: randomUUID(),
        sourceEventType: 'ledger.dispute.won_reversal',
        reversesJournalId: hold.journalId,
        lines: hold.lines.map((l) => ({ ...l, direction: l.direction === 'debit' ? 'credit' : 'debit' })),
      });
      resJournalId = rev.journalId;
    } else {
      const lost = await this.postJournal(scope, {
        economicEffectId: randomUUID(),
        sourceEventType: 'ledger.dispute.lost_writeoff',
        lines: [
          { accountCode: 'reserve.dispute_hold', direction: 'debit', amountMinor: dsp.amountMinor, currency: dsp.currency, merchantId: scope.merchantId },
          { accountCode: 'settlement_clearing.chargeback', direction: 'credit', amountMinor: dsp.amountMinor, currency: dsp.currency, merchantId: scope.merchantId },
        ],
      });
      resJournalId = lost.journalId;
    }
    dsp.status = outcome;
    dsp.resolutionJournalId = resJournalId;
    dsp.resolvedBy = scope.principalId;
    return dsp;
  }

  async importStatement(scope: { tenantId: string; merchantId: string; principalId: string }, input: { sourceFormat: 'CSV' | 'MT940' | 'SIMULATED_ACQUIRER'; acquirerName: string; statementRef: string; currency: FinanceCurrency; rawContent: string }): Promise<{ matchedCount: number; exceptionCount: number; exceptions: ReconExceptionView[] }> {
    if (this.go) {
      const res = await this.go.request<{ statement: { matched_count: number; exception_count: number }; exceptions: Array<{ exception_id: string; public_id: string; merchant_id: string; exception_kind: ReconExceptionView['exceptionKind']; expected_minor: number; actual_minor: number; currency: FinanceCurrency; status: ReconExceptionView['status'] }> }>('POST', '/v1/recon/statements', {
        ...scope,
        body: { merchant_id: scope.merchantId, source_format: input.sourceFormat, acquirer_name: input.acquirerName, statement_ref: input.statementRef, currency: input.currency, raw_content: input.rawContent },
      });
      return {
        matchedCount: res.data.statement.matched_count,
        exceptionCount: res.data.statement.exception_count,
        exceptions: (res.data.exceptions ?? []).map((e) => ({
          exceptionId: e.exception_id, publicId: e.public_id, merchantId: e.merchant_id, exceptionKind: e.exception_kind, expectedMinor: e.expected_minor, actualMinor: e.actual_minor, currency: e.currency, status: e.status,
        })),
      };
    }

    const lines = input.rawContent.trim().split('\n').map((l) => l.trim()).filter((l) => l && !l.toLowerCase().startsWith('external_ref,'));
    const bal = await this.getBalances(scope, input.currency);
    let matchedCount = 0;
    const exceptions: ReconExceptionView[] = [];
    for (const line of lines) {
      const parts = line.split(',');
      const amt = Number(parts[3] ?? '0');
      const cur = (parts[4] ?? input.currency).trim() as FinanceCurrency;
      if (amt > 0 && cur === input.currency && bal.clearingMinor >= amt) {
        matchedCount++;
      } else {
        const id = randomUUID();
        const exc: ReconExceptionView = {
          exceptionId: id,
          publicId: `rex_${id.replace(/-/g, '')}`,
          merchantId: scope.merchantId,
          exceptionKind: cur !== input.currency ? 'CURRENCY_MISMATCH' : 'AMOUNT_MISMATCH',
          expectedMinor: bal.clearingMinor,
          actualMinor: amt,
          currency: cur,
          status: 'OPEN',
        };
        this.exceptions.set(exc.publicId, exc);
        exceptions.push(exc);
      }
    }
    return { matchedCount, exceptionCount: exceptions.length, exceptions };
  }

  async resolveException(scope: { tenantId: string; merchantId: string; principalId: string }, exceptionId: string, postAdjustment: boolean, note: string): Promise<ReconExceptionView> {
    if (this.go) {
      const res = await this.go.request<{ exception_id: string; public_id: string; merchant_id: string; exception_kind: ReconExceptionView['exceptionKind']; expected_minor: number; actual_minor: number; currency: FinanceCurrency; status: ReconExceptionView['status']; resolution_journal_id?: string; resolved_by?: string }>('POST', `/v1/recon/exceptions/${encodeURIComponent(exceptionId)}/resolve`, { ...scope, body: { post_adjustment: postAdjustment, note } });
      return {
        exceptionId: res.data.exception_id, publicId: res.data.public_id, merchantId: res.data.merchant_id, exceptionKind: res.data.exception_kind, expectedMinor: res.data.expected_minor, actualMinor: res.data.actual_minor, currency: res.data.currency, status: res.data.status, ...(res.data.resolution_journal_id ? { resolutionJournalId: res.data.resolution_journal_id } : {}), ...(res.data.resolved_by ? { resolvedBy: res.data.resolved_by } : {}),
      };
    }
    const exc = this.exceptions.get(exceptionId);
    if (!exc || exc.merchantId !== scope.merchantId) throw new AppError(404, 'NOT_FOUND', 'Recon exception not found');
    if (exc.status !== 'OPEN') throw new AppError(409, 'INVALID_STATE', 'Exception already resolved');
    if (postAdjustment && exc.actualMinor !== exc.expectedMinor) {
      const delta = Math.abs(exc.actualMinor - exc.expectedMinor);
      const j = await this.postJournal(scope, {
        economicEffectId: randomUUID(),
        sourceEventType: `recon.adjustment:${note}`,
        lines: exc.actualMinor > exc.expectedMinor
          ? [
              { accountCode: 'merchant_clearing.recon_adjustment', direction: 'debit', amountMinor: delta, currency: exc.currency, merchantId: scope.merchantId },
              { accountCode: 'merchant_payable.available', direction: 'credit', amountMinor: delta, currency: exc.currency, merchantId: scope.merchantId },
            ]
          : [
              { accountCode: 'merchant_payable.available', direction: 'debit', amountMinor: delta, currency: exc.currency, merchantId: scope.merchantId },
              { accountCode: 'merchant_clearing.recon_adjustment', direction: 'credit', amountMinor: delta, currency: exc.currency, merchantId: scope.merchantId },
            ],
      });
      exc.resolutionJournalId = j.journalId;
      exc.status = 'RESOLVED_ADJUSTED';
    } else {
      exc.status = 'RESOLVED_IGNORED';
    }
    exc.resolvedBy = scope.principalId;
    return exc;
  }

  public scopeHelper = this.scopeFor;
}
