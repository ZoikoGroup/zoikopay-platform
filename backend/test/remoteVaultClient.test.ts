import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RemoteGoVaultClient, fromGoSummary } from '../src/payments/vaultClient.js';

// A stand-in for cmd/vault that answers with the Go wire shapes (snake_case summaries) the D3 vault returns.
type Seen = { method?: string; url?: string; assertion?: string; body?: Record<string, unknown> };
const seen: Seen[] = [];
const goMethod = (expMonth: number, expYear: number) => ({
  id: 'pm_go_1', method_type: 'card', status: 'ACTIVE', consent_granted_at: '2026-12-01T00:00:00Z', consent_purpose: 'Save my card', expires_at: '2027-12-01T00:00:00Z',
  summary: { method_type: 'card', brand: 'mastercard', last4: '4444', exp_month: expMonth, exp_year: expYear, funding: 'credit' },
});
let server: http.Server;
let client: RemoteGoVaultClient;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> : undefined;
      seen.push({ method: req.method, url: req.url, assertion: req.headers['x-zoiko-service-assertion'] as string, body });
      const send = (status: number, payload: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(payload)); };
      if (req.url === '/v1/vault/payment_methods/pm_go_1/update_expiry') return send(200, goMethod(Number(body?.exp_month), Number(body?.exp_year)));
      if (req.url === '/v1/vault/payment_methods/pm_revoked/update_expiry') return send(409, { title: 'Conflict', detail: 'payment method is not active' });
      if (req.url === '/v1/vault/payment_methods/pm_other/update_expiry') return send(404, { title: 'Not found', detail: 'resource not found' });
      if (req.url?.startsWith('/v1/vault/payment_methods?')) return send(200, { data: [goMethod(12, 2031)] });
      if (req.url === '/v1/vault/tokens/verify') return send(200, { summary: goMethod(7, 2034).summary });
      return send(404, { title: 'Not found' });
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const { privateKey } = generateKeyPairSync('ed25519');
  client = new RemoteGoVaultClient({
    vaultInternalUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    vaultPublicIntakeUrl: 'http://127.0.0.1:1/v1/vault/tokens',
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  });
});
afterAll(() => new Promise<void>(r => server.close(() => r())));

describe('RemoteGoVaultClient (D3 vault bridge, TEST)', () => {
  it('updates a saved card expiry through update_expiry with metadata only and a scoped assertion', async () => {
    const out = await client.updateSavedCardExpiry('ten_a', 'mer_a', 'cust_1', 'pm_go_1', 7, 2034);
    expect(out).toMatchObject({ id: 'pm_go_1', status: 'ACTIVE', summary: { methodType: 'card', brand: 'mastercard', last4: '4444', expMonth: 7, expYear: 2034 } });
    const call = seen.at(-1)!;
    expect(call.method).toBe('POST');
    expect(call.body).toEqual({ customer_reference: 'cust_1', exp_month: 7, exp_year: 2034 });
    const claims = JSON.parse(Buffer.from(call.assertion!.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(claims).toMatchObject({ aud: 'zoikopay-d3-vault', env: 'TEST', tenant_id: 'ten_a', merchant_id: 'mer_a' });
    expect(JSON.stringify(out)).not.toMatch(/exp_month|number|pan|cvc/);
  });

  it('passes vault refusals through with their status (404 other customer, 409 revoked)', async () => {
    await expect(client.updateSavedCardExpiry('ten_a', 'mer_a', 'cust_1', 'pm_other', 7, 2034)).rejects.toMatchObject({ status: 404 });
    await expect(client.updateSavedCardExpiry('ten_a', 'mer_a', 'cust_1', 'pm_revoked', 7, 2034)).rejects.toMatchObject({ status: 409 });
  });

  it('maps Go snake_case summaries on list and verify, so the checkout shows the expiry', async () => {
    const [m] = await client.listSavedMethods('ten_a', 'mer_a', 'cust_1');
    expect(m!.summary).toEqual({ methodType: 'card', brand: 'mastercard', last4: '4444', expMonth: 12, expYear: 2031, funding: 'credit' });
    expect(await client.verifyOrConsume('ten_a', 'mer_a', 'pm_go_1')).toMatchObject({ expMonth: 7, expYear: 2034 });
  });

  it('drops anything that is not a masked summary field', () => {
    expect(fromGoSummary({ method_type: 'card', last4: '4242', number: '4242424242424242', cvc: '123', exp_month: '12' })).toEqual({ methodType: 'card', last4: '4242' });
  });
});
