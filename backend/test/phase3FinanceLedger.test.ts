import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { FinanceLedgerService } from '../src/payments/financeClient.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, ORIGIN, signIn, testConfig } from './helpers.js';
import { TestDirectory } from './memberships.js';

describe('Phase 3: Immutable Double-Entry Ledger, Verified-Beneficiary Payouts, Maker-Checker & Recon', () => {
  function setupApp() {
    const financeLedger = new FinanceLedgerService();
    const { app } = createApp({
      config: testConfig,
      log: pino({ level: 'silent' }),
      idp: new FakeIdp(() => Date.now()),
      accounts: new FakeAccounts(),
      directory: new TestDirectory(),
      health: new HealthMonitor([], testConfig.oidc.issuer, pino({ level: 'silent' })),
      financeLedger,
    });
    return { app, financeLedger };
  }

  it('enforces balanced journals, idempotency, maker-checker beneficiary & payout approvals, disputes, and recon', async () => {
    const { app } = setupApp();
    const maker = request.agent(app);
    const checker = request.agent(app);
    await signIn(maker, 'fin.controller.a');
    await signIn(checker, 'fin.controller.b');

    // 1. Unbalanced journal is rejected.
    const unbal = await maker
      .post('/api/v1/finance/journals')
      .set('Origin', ORIGIN)
      .send({
        sourceEventType: 'com.zoiko.pay.payment.capture.confirmed.v1',
        lines: [
          { accountCode: 'merchant_clearing.default', direction: 'debit', amountMinor: 10000, currency: 'GBP' },
          { accountCode: 'merchant_payable.available', direction: 'credit', amountMinor: 9999, currency: 'GBP' },
        ],
      });
    expect(unbal.status).toBe(422);

    // 2. Post balanced capture journal (10000 gross = 9600 payable + 300 fee + 100 reserve) idempotently.
    const effectId = randomUUID();
    const postPayload = {
      economicEffectId: effectId,
      sourceEventType: 'com.zoiko.pay.payment.capture.confirmed.v1',
      lines: [
        { accountCode: 'merchant_clearing.default', direction: 'debit', amountMinor: 10000, currency: 'GBP' },
        { accountCode: 'merchant_payable.available', direction: 'credit', amountMinor: 9600, currency: 'GBP' },
        { accountCode: 'fee_revenue.processing', direction: 'credit', amountMinor: 300, currency: 'GBP', merchantId: 'mer_platform' },
        { accountCode: 'reserve.rolling', direction: 'credit', amountMinor: 100, currency: 'GBP' },
      ],
    };
    const j1 = await maker.post('/api/v1/finance/journals').set('Origin', ORIGIN).send(postPayload);
    expect(j1.status).toBe(201);
    const j1Replay = await maker.post('/api/v1/finance/journals').set('Origin', ORIGIN).send(postPayload);
    expect(j1Replay.status).toBe(201);
    expect(j1Replay.body.data.journalId).toBe(j1.body.data.journalId);

    // 3. Create beneficiary (masked account), block self-verify, allow checker verify.
    const benRes = await maker
      .post('/api/v1/finance/beneficiaries')
      .set('Origin', ORIGIN)
      .send({
        rail: 'FPS',
        currency: 'GBP',
        bankName: 'Northwind Bank',
        accountHolder: 'Northwind Trading',
        accountNumber: '12345678',
        routingCode: '204567',
      });
    expect(benRes.status).toBe(201);
    const benId = benRes.body.data.publicId as string;
    expect(benRes.body.data.accountLast4).toBe('5678');
    expect(benRes.body.data.routingMask).toBe('20***67');

    const selfVerify = await maker.post(`/api/v1/finance/beneficiaries/${benId}/verify`).set('Origin', ORIGIN).send({ approve: true });
    expect(selfVerify.status).toBe(409);

    // Unverified beneficiary payout blocked.
    const unverifiedPayout = await maker
      .post('/api/v1/finance/payouts')
      .set('Origin', ORIGIN)
      .send({ beneficiaryId: benId, currency: 'GBP', amountMinor: 4000 });
    expect(unverifiedPayout.status).toBe(403);

    const verifiedRes = await checker.post(`/api/v1/finance/beneficiaries/${benId}/verify`).set('Origin', ORIGIN).send({ approve: true, note: 'micro-deposit matched' });
    expect(verifiedRes.status).toBe(200);
    expect(verifiedRes.body.data.verificationStatus).toBe('VERIFIED');

    // 4. Request payout -> block maker self-approve -> checker approves -> settled simulated (liveEnabled=false).
    const poRes = await maker
      .post('/api/v1/finance/payouts')
      .set('Origin', ORIGIN)
      .send({ beneficiaryId: benId, currency: 'GBP', amountMinor: 4000 });
    expect(poRes.status).toBe(201);
    expect(poRes.body.data.liveEnabled).toBe(false);
    expect(poRes.body.data.status).toBe('REQUIRES_APPROVAL');
    const poId = poRes.body.data.publicId as string;

    const selfApprove = await maker.post(`/api/v1/finance/payouts/${poId}/decide`).set('Origin', ORIGIN).send({ approve: true });
    expect(selfApprove.status).toBe(409);

    const approvedPo = await checker.post(`/api/v1/finance/payouts/${poId}/decide`).set('Origin', ORIGIN).send({ approve: true, reason: 'dual control ok' });
    expect(approvedPo.status).toBe(200);
    expect(approvedPo.body.data.status).toBe('SETTLED_SIMULATED');
    expect(approvedPo.body.data.liveEnabled).toBe(false);

    // 5. Open dispute -> WON reversal restores balance (9600 - 4000 - 1000 + 1000 = 5600).
    const dspRes = await checker
      .post('/api/v1/finance/disputes')
      .set('Origin', ORIGIN)
      .send({ paymentIntentId: 'pi_test_001', currency: 'GBP', amountMinor: 1000, feeMinor: 0, reasonCode: 'fraud' });
    expect(dspRes.status).toBe(201);
    const dspWon = await maker
      .post(`/api/v1/finance/disputes/${dspRes.body.data.publicId}/resolve`)
      .set('Origin', ORIGIN)
      .send({ outcome: 'WON', evidenceSummary: 'AVS+3DS matched' });
    expect(dspWon.status).toBe(200);

    const balRes = await maker.get('/api/v1/finance/balances?currency=GBP');
    expect(balRes.status).toBe(200);
    expect(balRes.body.data.payableAvailableMinor).toBe(5600);

    // 6. Reconciliation CSV with one matched line and one mismatch exception -> adjusted.
    const stmtRes = await maker
      .post('/api/v1/finance/recon/statements')
      .set('Origin', ORIGIN)
      .send({
        sourceFormat: 'CSV',
        acquirerName: 'Mock UK Acquirer',
        statementRef: 'stmt_uk_01',
        currency: 'GBP',
        rawContent: 'external_ref,entity_id,entry_type,amount_minor,currency\nr1,pi_1,CREDIT,10000,GBP\nr2,pi_2,CREDIT,99999,GBP',
      });
    expect(stmtRes.status).toBe(201);
    expect(stmtRes.body.data.matchedCount).toBe(1);
    expect(stmtRes.body.data.exceptionCount).toBe(1);
    const excId = stmtRes.body.data.exceptions[0].publicId as string;

    const resExc = await checker
      .post(`/api/v1/finance/recon/exceptions/${excId}/resolve`)
      .set('Origin', ORIGIN)
      .send({ postAdjustment: true, note: 'acquirer adjustment' });
    expect(resExc.status).toBe(200);
    expect(resExc.body.data.status).toBe('RESOLVED_ADJUSTED');
  });
});
