import { generateKeyPairSync, verify } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { GoExecutionClient } from '../src/payments/goEngine.js';
import { PaymentIntegrationService } from '../src/payments/store.js';

describe('GoExecutionClient & Checkout Integration', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    await Promise.all(servers.map(s => new Promise<void>(resolve => s.close(() => resolve()))));
    servers.length = 0;
  });

  it('signs EdDSA service assertions and drives payment_intent -> confirm -> refund -> terminal config', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const calls: string[] = [];

    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', c => chunks.push(c as Buffer));
      req.on('end', () => {
        const assertion = req.headers['x-zoiko-service-assertion'];
        expect(typeof assertion).toBe('string');
        const parts = String(assertion).split('.');
        expect(parts).toHaveLength(3);
        const hdr = JSON.parse(Buffer.from(parts[0] ?? '', 'base64url').toString('utf8')) as { alg: string };
        const claims = JSON.parse(Buffer.from(parts[1] ?? '', 'base64url').toString('utf8')) as { env: string; aud: string; jti: string };
        expect(hdr.alg).toBe('EdDSA');
        expect(claims.env).toBe('TEST');
        expect(claims.aud).toBe('zoikopay-d2-execution');
        const sigOk = verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'), publicKey, Buffer.from(parts[2] ?? '', 'base64url'));
        expect(sigOk).toBe(true);

        const target = `${req.method} ${req.url}`;
        calls.push(target);

        res.setHeader('Content-Type', 'application/json');
        if (target === 'POST /v1/payment_intents') {
          res.statusCode = 201;
          res.end(JSON.stringify({ id: 'pi_0196f300000070008000000000000001', status: 'requires_confirmation' }));
          return;
        }
        if (target === 'POST /v1/payment_intents/pi_0196f300000070008000000000000001/confirm') {
          res.statusCode = 202;
          res.end(JSON.stringify({ id: 'op_0196f300000070008000000000000001', kind: 'confirm', resolution: 'pending' }));
          return;
        }
        if (target === 'GET /v1/payment_intents/pi_0196f300000070008000000000000001') {
          res.statusCode = 200;
          res.end(JSON.stringify({ id: 'pi_0196f300000070008000000000000001', status: 'succeeded', operation_resolution: 'certain_positive' }));
          return;
        }
        if (target === 'POST /v1/payment_intents/pi_0196f300000070008000000000000001/refunds') {
          res.statusCode = 202;
          res.end(JSON.stringify({ id: 're_0196f300000070008000000000000001', status: 'processing' }));
          return;
        }
        if (target === 'GET /v1/refunds/re_0196f300000070008000000000000001') {
          res.statusCode = 200;
          res.end(JSON.stringify({ id: 're_0196f300000070008000000000000001', status: 'succeeded' }));
          return;
        }
        if (target === 'GET /v1/connectors/health') {
          res.statusCode = 200;
          res.end(JSON.stringify({ connectors: [{ connector_id: 'direct-bank-sim', rail_type: 'direct_acquirer', state: 'closed', failures: 0 }] }));
          return;
        }
        if (target === 'GET /v1/terminals/current' || target === 'PUT /v1/terminals/current') {
          res.statusCode = 200;
          res.end(JSON.stringify({
            id: 'trm_0196f300000070008000000000000001',
            display_label: 'Sandbox Primary',
            statement_descriptor: 'ZOIKOPAY*SBX',
            mcc: '5999',
            allowed_currencies: ['GBP', 'INR'],
            allowed_methods: ['card', 'upi'],
            default_capture_method: 'AUTOMATIC',
            preferred_connector_id: 'direct-bank-sim',
            fallback_connector_ids: ['mockpsp-sandbox'],
            max_retry_attempts: 2,
            resolution_deadline_seconds: 300,
            live_enabled: false,
            payments_enabled: false,
            status: 'ACTIVE',
            policy_version: 'pol_trm_1',
          }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>(resolve => srv.listen(0, '127.0.0.1', resolve));
    servers.push(srv);
    const port = (srv.address() as AddressInfo).port;

    const goEngine = new GoExecutionClient({
      executionUrl: `http://127.0.0.1:${port}`,
      privateKeyPem: privPem,
    });
    const svc = new PaymentIntegrationService({
      publicOrigin: 'http://localhost:5173',
      goEngine,
      allowLoopback: true,
    });
    svc.ensureDefaultProfile({
      tenantId: 'ten_1',
      merchantId: 'mer_1',
      legalEntityId: 'le_uk',
      displayName: 'Independent Merchant',
      kycStatus: 'APPROVED',
    });
    const cred = await svc.createCredential('ten_1', 'mer_1', 'op_1', 'Test Key', 'SANDBOX');
    if (!cred.secretOnce) throw new Error('expected secretOnce');
    const auth = svc.authenticateSecretKey(cred.secretOnce);
    const { session } = await svc.createCheckoutSession(auth, 'idem_go_checkout_1', {
      orderId: 'ORD-GO-1',
      amountMinor: 2500,
      currency: 'INR',
      productDescription: 'Go Engine Order',
      customerReference: 'cust_1',
      successUrl: 'http://localhost/ok',
      cancelUrl: 'http://localhost/cancel',
    });

    const out = await svc.payHostedSession(session.id, { method: 'MOCK_UPI', scenario: 'SUCCEEDED' });
    if (!('payment' in out) || !out.payment) throw new Error('expected a payment');
    const paid = { payment: out.payment };
    expect(paid.payment.status).toBe('SUCCEEDED');
    expect(paid.payment.processorReference).toBe('pi_0196f300000070008000000000000001');
    expect(paid.payment.processorName).toBe('ZOIKO_GO_EXECUTION_ENGINE');

    const refunded = await svc.refundPayment('ten_1', 'mer_1', paid.payment.id, 'op_1', {
      amountMinor: 1000,
      reason: 'requested_by_customer',
    });
    expect(refunded.status).toBe('PARTIALLY_REFUNDED');
    expect(refunded.refunds[0]?.processorReference).toBe('re_0196f300000070008000000000000001');

    const term = await svc.updateTerminalConfig('ten_1', 'mer_1', 'op_1', {
      displayLabel: 'Sandbox Primary',
      statementDescriptor: 'ZOIKOPAY*SBX',
      mcc: '5999',
      allowedCurrencies: ['GBP', 'INR'],
      allowedMethods: ['card', 'upi'],
      defaultCaptureMethod: 'AUTOMATIC',
      preferredConnectorId: 'direct-bank-sim',
      fallbackConnectorIds: ['mockpsp-sandbox'],
      maxRetryAttempts: 2,
      liveEnabled: false,
      paymentsEnabled: false,
      status: 'ACTIVE',
    });
    expect(term.liveEnabled).toBe(false);
    expect(term.preferredConnectorId).toBe('direct-bank-sim');

    await expect(svc.updateTerminalConfig('ten_1', 'mer_1', 'op_1', {
      displayLabel: 'Bad',
      statementDescriptor: 'BAD',
      mcc: '5999',
      allowedCurrencies: ['GBP'],
      allowedMethods: ['card'],
      defaultCaptureMethod: 'AUTOMATIC',
      preferredConnectorId: 'mockpsp-sandbox',
      fallbackConnectorIds: [],
      maxRetryAttempts: 1,
      liveEnabled: true,
      paymentsEnabled: true,
      status: 'ACTIVE',
    })).rejects.toThrow(/Real-money acquiring remains locked/);

    expect(calls).toEqual([
      'GET /v1/terminals/current',
      'GET /v1/connectors/health',
      'POST /v1/payment_intents',
      'POST /v1/payment_intents/pi_0196f300000070008000000000000001/confirm',
      'GET /v1/payment_intents/pi_0196f300000070008000000000000001',
      'POST /v1/payment_intents/pi_0196f300000070008000000000000001/refunds',
      'GET /v1/refunds/re_0196f300000070008000000000000001',
      'PUT /v1/terminals/current',
    ]);
  });
});
