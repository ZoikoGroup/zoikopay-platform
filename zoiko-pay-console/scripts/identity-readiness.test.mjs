import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyIdentityReady } from './identity-readiness.mjs';
const issuer = 'http://localhost:8180/realms/zoikopay';
test('available configured identity allows startup', async () => {
  await verifyIdentityReady(issuer, async () => ({ ok: true, json: async () => ({ issuer, token_endpoint: issuer + '/token' }) }));
});
test('outage has actionable Docker guidance without accepting sign-in', async () => {
  await assert.rejects(verifyIdentityReady(issuer, async () => { throw new Error('connection refused'); }), /Start Docker Desktop/);
});
test('wrong realm and malformed discovery do not pass readiness', async () => {
  await assert.rejects(verifyIdentityReady(issuer, async () => ({ ok: true, json: async () => ({ issuer: 'another-realm' }) })), /identity server is unavailable/);
});
