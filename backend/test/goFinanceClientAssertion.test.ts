import { generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GoFinanceClient } from '../src/payments/financeClient.js';

// Found by the full-stack SANDBOX verification (2026-12-23): Go finance refused every console call (401) because the
// assertion used another issuer, subject and key id and lacked env, client_id and grant_version. The claim set must
// match internal/platform/serviceauth.Claims, like the execution and vault clients.
let server: http.Server;
let seen: { assertion?: string } = {};
beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen = { assertion: req.headers['x-zoiko-service-assertion'] as string };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"merchant_id":"mer_a","currency":"GBP","payable_available_minor":0}');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
});
afterAll(() => new Promise<void>(r => server.close(() => r())));

describe('GoFinanceClient service assertion', () => {
  it('uses the TEST workload identity and the full Go claim set', async () => {
    const { privateKey } = generateKeyPairSync('ed25519');
    const client = new GoFinanceClient({
      financeUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    });
    await client.request('GET', '/v1/ledger/balances?merchant_id=mer_a&currency=GBP', { tenantId: 'ten_a', merchantId: 'mer_a', principalId: 'usr_fin' });
    const [h, p] = seen.assertion!.split('.');
    const header = JSON.parse(Buffer.from(h!, 'base64url').toString('utf8')) as Record<string, unknown>;
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(header).toMatchObject({ alg: 'EdDSA', kid: 'd1-eddsa-1' });
    expect(claims).toMatchObject({
      iss: 'https://workload.zoikopay.test', sub: 'spiffe://zoikopay.test/workload/d1-gateway', aud: 'zoikopay-d3-finance',
      env: 'TEST', tenant_id: 'ten_a', merchant_id: 'mer_a', principal_id: 'usr_fin', client_id: 'zoiko-console-bff', grant_version: 'sbx_v1',
    });
    for (const k of ['cell_id', 'legal_entity_id', 'request_id', 'correlation_id', 'jti']) expect(typeof claims[k]).toBe('string');
    expect(Number(claims.exp) - Number(claims.iat)).toBeLessThanOrEqual(60);
  });
});
