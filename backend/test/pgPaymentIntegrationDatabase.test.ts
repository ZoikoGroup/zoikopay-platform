/** Disposable PostgreSQL integration tests for migration 0004_merchant_payment_integration.sql. */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { PgPaymentStore } from '../src/payments/pgStore.js';
import { IsolatedLocalVaultStore } from '../src/payments/vaultClient.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { createDisposableRuntimeRole } from './pgRoleHelper.js';

const url = process.env.ONBOARDING_EVIDENCE_TEST_DATABASE_URL;

describe.skipIf(!url)('merchant payment integration on disposable PostgreSQL', () => {
  it('applies migration 0004, enforces tenant RLS, immutable payment audit logs, and persists payment integration state', async () => {
    const admin = new Pool({ connectionString: url });
    const runtimeName = 'pay_runtime_' + randomUUID().replaceAll('-', '');
    let pgStore: PgPaymentStore | undefined;

    try {
      for (const file of ['0001_onboarding_sandbox.sql', '0004_merchant_payment_integration.sql']) {
        const sql = (await readFile(new URL('../sql/sandbox/' + file, import.meta.url), 'utf8')).split('-- +goose Down')[0]!;
        // Only apply 0001 if onboarding schema does not already exist in shared disposable DB
        if (file === '0001_onboarding_sandbox.sql') {
          const exists = await admin.query("SELECT to_regnamespace('onboarding') AS n");
          if (exists.rows[0]?.n) continue;
        }
        await admin.query(sql);
      }

      const runtimeUrl = await createDisposableRuntimeRole(admin, runtimeName, url!);
      await admin.query(`GRANT USAGE ON SCHEMA onboarding TO ${runtimeName}`);
      await admin.query(
        `GRANT SELECT, INSERT, UPDATE ON onboarding.merchant_payment_profiles, onboarding.merchant_api_keys, onboarding.checkout_sessions, onboarding.payment_transactions, onboarding.merchant_webhook_endpoints, onboarding.merchant_webhook_deliveries TO ${runtimeName}`,
      );
      await admin.query(`GRANT SELECT, INSERT ON onboarding.payment_audit_logs TO ${runtimeName}`);
      await admin.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA onboarding TO ${runtimeName}`);

      const key = randomBytes(32);
      pgStore = new PgPaymentStore(runtimeUrl, key);
      const sharedVault = new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens');
      const service = new PaymentIntegrationService({
        publicOrigin: 'https://pay.sandbox.test',
        pgStore,
        vault: sharedVault,
      });

      const tenantA = 'ten_pg_pay_a';
      const tenantB = 'ten_pg_pay_b';
      const profile = await service.registerMerchant(tenantA, 'cell_uk_01', 'dev-pg', {
        merchantId: 'mer_pg_clumsy',
        displayName: 'PG Clumsy Store',
        kycStatus: 'APPROVED',
        allowedDomains: ['clumsy.example.test'],
        allowedReturnUrls: ['https://clumsy.example.test/return'],
      });
      const cred = await service.createCredential(tenantA, profile.merchantId, 'dev-pg', 'PG Key', 'SANDBOX');
      const auth = service.authenticateSecretKey(cred.secretOnce!);
      const { session } = await service.createCheckoutSession(auth, 'idem-pg-001', {
        orderId: 'PG-ORD-1',
        amountMinor: 1500,
        taxMinor: 300,
        currency: 'GBP',
        productDescription: 'PG Widget',
        customerReference: 'cust_pg',
        successUrl: 'https://clumsy.example.test/return',
        cancelUrl: 'https://clumsy.example.test/return',
      });
      const paidOut = await service.payHostedSession(session.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
      const firstPaymentId = 'payment' in paidOut && paidOut.payment ? paidOut.payment.id : '';
      await service.refundPayment(tenantA, profile.merchantId, firstPaymentId, 'dev-pg', { amountMinor: 500 }, 'pg-refund-key-1');
      // Sandbox manual capture: authorize, then partial capture; both states must survive a restart.
      const { session: manual } = await service.createCheckoutSession(auth, 'idem-pg-002', {
        orderId: 'PG-ORD-2', amountMinor: 1000, currency: 'GBP', productDescription: 'PG manual capture',
        customerReference: 'cust_pg', successUrl: 'https://clumsy.example.test/return', cancelUrl: 'https://clumsy.example.test/return',
        captureMethod: 'manual',
      });
      const authOut = await service.payHostedSession(manual.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
      const manualPaymentId = 'payment' in authOut && authOut.payment ? authOut.payment.id : '';
      await service.capturePayment(tenantA, profile.merchantId, manualPaymentId, 'dev-pg', { amountMinor: 600 });

      // Recurring: a mandate created at checkout must survive the restart and stay chargeable exactly once per key.
      const { session: rec } = await service.createCheckoutSession(auth, 'idem-pg-003', {
        orderId: 'PG-ORD-3', amountMinor: 1600, currency: 'GBP', productDescription: 'PG recurring plan',
        customerReference: 'cust_pg_rec', successUrl: 'https://clumsy.example.test/return', cancelUrl: 'https://clumsy.example.test/return',
        recurring: { description: 'PG plan (monthly)', interval: 'month', maxAmountMinor: 1600 },
      });
      const ts = await service.createHostedTokenSession(rec.id, 'https://clumsy.example.test');
      const tok = await service.tokenizeHostedInput({
        tokenSessionId: ts.tokenSessionId, csrfNonce: ts.csrfNonce, tenantId: tenantA, requestOrigin: 'https://clumsy.example.test', methodType: 'card',
        card: { number: '5555555555554444', exp_month: 12, exp_year: 2031, cvc: '123', cardholder_name: 'Synthetic Buyer' },
        save_for_future: true, consent_purpose: rec.mandateTerms?.consentText,
      });
      const recPaid = await service.payHostedSession(rec.id, { method: 'card', instrumentToken: tok.payment_method_id });
      const mandateId = String(recPaid.session.mandateId);
      expect(mandateId).toMatch(/^mdt_sbx_/);

      // Wait briefly for non-blocking audit write
      await new Promise(r => setTimeout(r, 50));

      expect((await pgStore.listSessions(tenantA)).map(s => s.id)).toContain(session.id);
      expect((await pgStore.listPayments(tenantA)).length).toBe(3);

      // Rehydration restores profiles, secret key verification, sessions, and payments after restart
      // The vault is a separate persistent service (cmd/vault); the same instance stands in for it across the restart.
      const rehydrated = new PaymentIntegrationService({
        publicOrigin: 'https://pay.sandbox.test',
        pgStore,
        vault: sharedVault,
      });
      await rehydrated.hydrateTenants([tenantA]);
      const reAuth = rehydrated.authenticateSecretKey(cred.secretOnce!);
      expect(reAuth.profile.merchantId).toBe(profile.merchantId);
      expect(rehydrated.getHostedSessionView(session.id).status).toBe('COMPLETE');
      expect(rehydrated.getMerchantPayment(tenantA, profile.merchantId, firstPaymentId)).toMatchObject({ status: 'PARTIALLY_REFUNDED', refundedAmountMinor: 500 });
      expect(rehydrated.getMerchantPayment(tenantA, profile.merchantId, manualPaymentId)).toMatchObject({ status: 'SUCCEEDED', amountMinor: 600, authorizedAmountMinor: 1000 });
      expect(rehydrated.sandboxBalance(tenantA, profile.merchantId).balances).toEqual([
        { currency: 'GBP', availableMinor: 1800 + 600 + 1600 - 500, pendingMinor: 0, capturedMinor: 4000, refundedMinor: 500 },
      ]);
      // Mandate after restart: listed, chargeable, replay-safe, cap enforced, revocable.
      const reAuthRec = rehydrated.authenticateSecretKey(cred.secretOnce!);
      expect(rehydrated.listMandates(tenantA, profile.merchantId, 'cust_pg_rec').map(m => m.id)).toEqual([mandateId]);
      const c1 = await rehydrated.chargeMandate(reAuthRec, mandateId, { amountMinor: 1600, orderId: 'PG-RENEW-1' }, 'pg-renew-key-0001');
      const c1b = await rehydrated.chargeMandate(reAuthRec, mandateId, { amountMinor: 1600, orderId: 'PG-RENEW-1' }, 'pg-renew-key-0001');
      expect(c1.payment.status).toBe('SUCCEEDED');
      expect(c1b.payment.id).toBe(c1.payment.id);
      await expect(rehydrated.chargeMandate(reAuthRec, mandateId, { amountMinor: 1601, orderId: 'PG-RENEW-2' }, 'pg-renew-key-0002')).rejects.toThrow();
      // An in-memory vault lost on restart fails closed: nothing charged, mandate left active (not silently revoked).
      const lostVault = new PaymentIntegrationService({ publicOrigin: 'https://pay.sandbox.test', pgStore,
        vault: new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens') });
      await lostVault.hydrateTenants([tenantA]);
      await expect(lostVault.chargeMandate(lostVault.authenticateSecretKey(cred.secretOnce!), mandateId,
        { amountMinor: 1600, orderId: 'PG-RENEW-LOST' }, 'pg-renew-key-lost')).rejects.toThrow();
      expect(lostVault.getMandate(tenantA, profile.merchantId, mandateId).status).toBe('active');
      expect((await pgStore.listPayments(tenantA)).length).toBe(4);
      await rehydrated.revokeMandate(tenantA, profile.merchantId, mandateId, 'dev-pg');
      await expect(rehydrated.chargeMandate(reAuthRec, mandateId, { amountMinor: 100, orderId: 'PG-RENEW-3' }, 'pg-renew-key-0003')).rejects.toThrow();
      // A second restart still sees the merchant-initiated payment and the revoked mandate.
      const third = new PaymentIntegrationService({ publicOrigin: 'https://pay.sandbox.test', pgStore, vault: sharedVault });
      await third.hydrateTenants([tenantA]);
      expect(third.getMerchantPayment(tenantA, profile.merchantId, c1.payment.id)).toMatchObject({ initiator: 'merchant', mandateId, status: 'SUCCEEDED' });
      expect(third.getMandate(tenantA, profile.merchantId, mandateId).status).toBe('revoked');

      // Refund replay after restart does not refund twice.
      await expect(rehydrated.refundPayment(tenantA, profile.merchantId, firstPaymentId, 'dev-pg', { amountMinor: 1300 }, 'pg-refund-key-2')).resolves.toMatchObject({ status: 'REFUNDED' });
      await expect(rehydrated.refundPayment(tenantA, profile.merchantId, firstPaymentId, 'dev-pg', { amountMinor: 1 }, 'pg-refund-key-3')).rejects.toThrow();

      // Tenant B RLS sees 0 rows of Tenant A
      expect(await pgStore.listSessions(tenantB)).toEqual([]);
      expect(await pgStore.listPayments(tenantB)).toEqual([]);

      // Payment audit log is append-only (UPDATE/DELETE forbidden even by runtime role / trigger)
      await expect(
        pgStore.withTenant(tenantA, c => c.query('UPDATE onboarding.payment_audit_logs SET action = $1', ['tamper'])),
      ).rejects.toThrow();
    } finally {
      await pgStore?.close().catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${runtimeName}`).catch(() => undefined);
      await admin.end();
    }
  });
});
