import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { EngineNotReachedError, GoExecutionClient } from '../src/payments/goEngine.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { fromGoSummary, type VaultBridge } from '../src/payments/vaultClient.js';

// Fixes found by the full-stack SANDBOX verification (2026-12-22): decline scenarios and manual capture through the
// Go execution engine, and a safe retry when the engine was never reached. A stand-in engine speaks the BC-03 wire.
const PI = 'pi_0196f300000070008000000000000009';
type Call = { target: string; body?: Record<string, unknown>; idem?: string };

function fakeEngine(state: { intentStatus: string }) {
  const calls: Call[] = [];
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c as Buffer));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : undefined;
      const target = `${req.method} ${req.url}`;
      calls.push({ target, ...(body ? { body } : {}), ...(req.headers['idempotency-key'] ? { idem: String(req.headers['idempotency-key']) } : {}) });
      const send = (status: number, payload: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload)); };
      if (target === 'GET /v1/terminals/current') return send(404, {});
      if (target === 'GET /v1/connectors/health') return send(200, { connectors: [] });
      if (target === 'POST /v1/payment_intents') {
        const tok = String(body?.payment_method_token ?? '');
        state.intentStatus = tok.includes('declined_final') ? 'failed' : body?.capture_method === 'manual' ? 'requires_capture' : 'succeeded';
        return send(201, { id: PI, status: 'requires_confirmation' });
      }
      if (target === `POST /v1/payment_intents/${PI}/confirm`) return send(202, { id: 'op_1', kind: 'confirm' });
      if (target === `POST /v1/payment_intents/${PI}/capture`) {
        if (body?.amount_minor !== '2500') return send(422, { title: 'partial capture is disabled; capture the full amount' });
        state.intentStatus = 'succeeded';
        return send(202, { id: 'op_2' });
      }
      if (target === `POST /v1/payment_intents/${PI}/cancel`) { state.intentStatus = 'canceled'; return send(202, { id: 'op_3' }); }
      if (target === `GET /v1/payment_intents/${PI}`) return send(200, { id: PI, status: state.intentStatus, operation_resolution: 'certain_positive' });
      return send(404, {});
    });
  });
  return { srv, calls };
}

const keyPem = () => generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

async function setup(port: number) {
  const goEngine = new GoExecutionClient({ executionUrl: `http://127.0.0.1:${port}`, privateKeyPem: keyPem() });
  const svc = new PaymentIntegrationService({ publicOrigin: 'http://localhost:5173', goEngine, allowLoopback: true });
  svc.ensureDefaultProfile({ tenantId: 'ten_1', merchantId: 'mer_1', legalEntityId: 'le_uk', displayName: 'Synthetic Merchant', kycStatus: 'APPROVED' });
  const cred = await svc.createCredential('ten_1', 'mer_1', 'op_1', 'Test Key', 'SANDBOX');
  const auth = svc.authenticateSecretKey(cred.secretOnce!);
  const session = async (key: string, extra: Record<string, unknown> = {}) => (await svc.createCheckoutSession(auth, key, {
    orderId: `ORD-${key}`, amountMinor: 2500, currency: 'INR', productDescription: 'Synthetic order', customerReference: 'cust_1',
    successUrl: 'http://localhost/ok', cancelUrl: 'http://localhost/cancel', ...extra,
  })).session;
  return { svc, session };
}

describe('Go execution engine: fixes from the full-stack SANDBOX verification', () => {
  const servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map(s => new Promise<void>(r => s.close(() => r()))));
    servers.length = 0;
  });
  const listen = async (srv: http.Server) => {
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
    servers.push(srv);
    return (srv.address() as AddressInfo).port;
  };

  it('sends a decline scenario as the mock PSP decline token even when a vault token was entered', async () => {
    const { srv, calls } = fakeEngine({ intentStatus: '' });
    const engine = new GoExecutionClient({ executionUrl: `http://127.0.0.1:${await listen(srv)}`, privateKeyPem: keyPem() });
    const base = { paymentId: 'pay_sbx_000000000000000001', sessionId: 'cs_1', merchantId: 'mer_1', tenantId: 'ten_1', orderId: 'o', amountMinor: 2500,
      currency: 'INR' as const, method: 'MOCK_CARD' as const, tokenSummary: 'pmt_abc123', nowIso: new Date().toISOString() };
    const declined = await engine.authorizeAndCapture({ ...base, scenario: 'INSUFFICIENT_FUNDS' });
    expect(declined.status).toBe('FAILED');
    expect(calls.find(c => c.target === 'POST /v1/payment_intents')?.body?.payment_method_token).toMatch(/^tok_mock_card_declined_final_/);
    calls.length = 0;
    const ok = await engine.authorizeAndCapture({ ...base, scenario: 'SUCCEEDED' });
    expect(ok.status).toBe('SUCCEEDED');
    expect(calls.find(c => c.target === 'POST /v1/payment_intents')?.body).toMatchObject({ payment_method_token: 'pmt_abc123', capture_method: 'automatic' });
  });

  it('maps the vault sandbox_behavior for documented test cards only', () => {
    expect(fromGoSummary({ method_type: 'card', last4: '0002', sandbox_behavior: 'decline' })).toEqual({ methodType: 'card', last4: '0002', sandboxBehavior: 'decline' });
    expect(fromGoSummary({ method_type: 'card', last4: '4242', sandbox_behavior: 'always_succeed_and_pay_out' })).toEqual({ methodType: 'card', last4: '4242' });
  });

  it('holds a manual-capture card authorization in the engine, then captures the full amount there (partial refused)', async () => {
    const { srv, calls } = fakeEngine({ intentStatus: '' });
    const { svc, session } = await setup(await listen(srv));
    const s = await session('idem_manual_1', { captureMethod: 'manual' });
    const out = await svc.payHostedSession(s.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
    const p = (out as { payment: { id: string; status: string; captureMethod?: string; processorReference: string } }).payment;
    expect(p).toMatchObject({ status: 'AUTHORIZED', captureMethod: 'MANUAL', processorReference: PI });
    expect(calls.find(c => c.target === 'POST /v1/payment_intents')?.body?.capture_method).toBe('manual');

    await expect(svc.capturePayment('ten_1', 'mer_1', p.id, 'op_1', { amountMinor: 1000 })).rejects.toMatchObject({ status: 400 });
    expect(calls.some(c => c.target.endsWith('/capture'))).toBe(false);
    const captured = await svc.capturePayment('ten_1', 'mer_1', p.id, 'op_1', {});
    expect(captured).toMatchObject({ status: 'SUCCEEDED', capturedAmountMinor: 2500 });
    const cap = calls.filter(c => c.target === `POST /v1/payment_intents/${PI}/capture`);
    expect(cap).toHaveLength(1);
    expect(cap[0]!.body).toEqual({ amount_minor: '2500' });
    await expect(svc.capturePayment('ten_1', 'mer_1', p.id, 'op_1', {})).rejects.toMatchObject({ status: 409 });
  });

  it('voids a manual-capture authorization in the engine before recording it canceled', async () => {
    const { srv, calls } = fakeEngine({ intentStatus: '' });
    const { svc, session } = await setup(await listen(srv));
    const s = await session('idem_manual_2', { captureMethod: 'manual' });
    const out = await svc.payHostedSession(s.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
    const p = (out as { payment: { id: string } }).payment;
    const canceled = await svc.cancelPayment('ten_1', 'mer_1', p.id, 'op_1');
    expect(canceled.status).toBe('CANCELED');
    expect(calls.filter(c => c.target === `POST /v1/payment_intents/${PI}/cancel`)).toHaveLength(1);
  });

  it('records an unreachable engine as a declined attempt the buyer can retry (nothing charged)', async () => {
    // A port with nothing listening: the connection is refused, so the request never left the console backend.
    const probe = http.createServer();
    const deadPort = await listen(probe);
    await new Promise<void>(r => probe.close(() => r()));
    servers.length = 0;
    const engine = new GoExecutionClient({ executionUrl: `http://127.0.0.1:${deadPort}`, privateKeyPem: keyPem() });
    await expect(engine.request('GET', '/v1/payment_intents/pi_x', { tenantId: 'ten_1', merchantId: 'mer_1' })).rejects.toBeInstanceOf(EngineNotReachedError);

    const { svc, session } = await setup(deadPort);
    const s = await session('idem_down_1');
    const out = await svc.payHostedSession(s.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
    const p = (out as { payment: { status: string; failureCode?: string; outcomeUnknown?: boolean } }).payment;
    expect(p).toMatchObject({ status: 'FAILED', failureCode: 'processor_unavailable' });
    expect(p.outcomeUnknown).toBeUndefined();

    // The engine is back: the same checkout can be paid.
    const { srv } = fakeEngine({ intentStatus: '' });
    await new Promise<void>(r => srv.listen(deadPort, '127.0.0.1', r));
    servers.push(srv);
    const again = await svc.payHostedSession(s.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED' });
    expect((again as { payment: { status: string; retryCount: number } }).payment).toMatchObject({ status: 'SUCCEEDED', retryCount: 1 });
  });

  it('records the masked card for a Go vault token while the engine receives only the bare token (2026-12-23)', async () => {
    const { srv, calls } = fakeEngine({ intentStatus: '' });
    const port = await listen(srv);
    const goEngine = new GoExecutionClient({ executionUrl: `http://127.0.0.1:${port}`, privateKeyPem: keyPem() });
    const peeks: string[] = [];
    const vault = {
      kind: 'remote-go',
      peekSummary: async (_t: string, _m: string, ref: string) => { peeks.push(ref); return { methodType: 'card', brand: 'mastercard', last4: '4444' }; },
    } as unknown as VaultBridge;
    const svc = new PaymentIntegrationService({ publicOrigin: 'http://localhost:5173', goEngine, vault, allowLoopback: true });
    svc.ensureDefaultProfile({ tenantId: 'ten_1', merchantId: 'mer_1', legalEntityId: 'le_uk', displayName: 'Synthetic Merchant', kycStatus: 'APPROVED' });
    const cred = await svc.createCredential('ten_1', 'mer_1', 'op_1', 'Test Key', 'SANDBOX');
    const auth = svc.authenticateSecretKey(cred.secretOnce!);
    const { session } = await svc.createCheckoutSession(auth, 'idem_mask_1', {
      orderId: 'ORD-mask', amountMinor: 2500, currency: 'INR', productDescription: 'Synthetic order', customerReference: 'cust_1',
      successUrl: 'http://localhost/ok', cancelUrl: 'http://localhost/cancel',
    });
    const ref = 'pm_0196f3000000700080000000000000aa';
    const out = await svc.payHostedSession(session.id, { method: 'MOCK_CARD', scenario: 'SUCCEEDED', instrumentToken: ref });
    const p = (out as { payment: { status: string; tokenSummary: string } }).payment;
    expect(p.status).toBe('SUCCEEDED');
    expect(p.tokenSummary).toBe(`${ref} (mastercard ••••4444)`);
    expect(peeks.length).toBeGreaterThan(0);
    expect(peeks.every(r => r === ref)).toBe(true);
    expect(calls.find(c => c.target === 'POST /v1/payment_intents')?.body?.payment_method_token).toBe(ref);
  });
});
