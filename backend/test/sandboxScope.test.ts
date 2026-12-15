import { describe, expect, it } from 'vitest';
import { OnboardingStore } from '../src/services/onboarding.js';
import { allMerchants } from '../src/database/fixtures.js';
import { GatewayDirectory } from '../src/integrations/directory.js';
import type { CreatedSandbox } from '../src/integrations/sandboxes.js';

describe('sandbox merchant catalogue scope', () => {
  it.each(['created', 'restored'] as const)('resolves only the gateway-authorized tenant after a sandbox is %s', async mode => {
    const suffix = mode === 'created' ? '1' : '2';
    const tenant = 'ten_019b991234567000800000000000000' + suffix;
    const sandbox: CreatedSandbox = { tenantId: tenant, merchantId: 'mer_019b991234567000800000000000000' + suffix,
      environment: 'TEST', businessName: 'Fictional scope test', products: [], createdAt: '2026-01-01T00:00:00Z', grantExpiresAt: '2027-01-01T00:00:00Z' };
    const store = new OnboardingStore();
    if (mode === 'created') store.rememberSandbox('fixture-sub', sandbox);
    else store.restore({ sandboxBySub: { 'fixture-sub': sandbox } });
    const now = Date.parse('2026-06-01T00:00:00Z');
    const directory = new GatewayDirectory({ baseUrl: 'http://gateway.test', issuer: 'http://issuer.test', now: () => now,
      idp: { refresh: async () => { throw Error('Unexpected refresh'); } }, data: { merchants: () => allMerchants() },
      fetch: async () => new Response(JSON.stringify({ object: 'principal', issuer: 'http://issuer.test', subject: 'fixture-sub', environment: 'test', grants: [{ tenant_id: tenant, persona: 'mown', effective_from: sandbox.createdAt, expires_at: sandbox.grantExpiresAt }] })) });
    const member = await directory.current({ sub: 'fixture-sub', username: 'fixture', displayName: 'Fixture', loginAt: now,
      authTime: now / 1000, environment: 'TEST', accessToken: 'fixture-only', accessTokenExpiresAt: now + 60000 });
    expect(member?.scope.tenantIds).toEqual([tenant]);
    expect(member?.scope.legalEntityIds).toEqual(['cell_uk_01']);
    expect(member?.personas).toEqual(['MOWN']);
    const ungranted = new GatewayDirectory({ baseUrl: 'http://gateway.test', issuer: 'http://issuer.test', now: () => now,
      idp: { refresh: async () => { throw Error('Unexpected refresh'); } }, data: { merchants: () => allMerchants() },
      fetch: async () => new Response(JSON.stringify({ object: 'principal', issuer: 'http://issuer.test', subject: 'fixture-sub', environment: 'test', grants: [] })) });
    expect(await ungranted.current({ sub: 'fixture-sub', username: 'fixture', displayName: 'Fixture', loginAt: now, authTime: now / 1000,
      environment: 'TEST', accessToken: 'fixture-only', accessTokenExpiresAt: now + 60000 })).toBeUndefined();
  });
});
