import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { authenticateSumsubCallback, sumsubHeaders, sumsubSandboxRequest } from '../src/onboarding/providerSecurity.js';
const secret = 'fictional-sandbox-secret-only';
const raw = Buffer.from(JSON.stringify({ applicantId: 'fictional', externalUserId: 'job-1', type: 'applicantReviewed', sandboxMode: true, reviewResult: { reviewAnswer: 'GREEN' } }));
const headers = (body = raw) => ({ 'x-payload-digest-alg': 'HMAC_SHA256_HEX', 'x-payload-digest': createHmac('sha256', secret).update(body).digest('hex') });
describe('provider trust boundary', () => {
    it('signs exact request bytes', () => {
        const result = sumsubHeaders('sbx:fictional', secret, 'post', '/resources/applicants', '{}', 100000);
        expect(result['X-App-Access-Sig']).toBe(createHmac('sha256', secret).update('100POST/resources/applicants{}').digest('hex'));
    });
    it('refuses production tokens', () => expect(() => sumsubHeaders('production', secret, 'GET', '/resources/applicants')).toThrow());
    it('authenticates without manufacturing passed checks', () => {
        const result = authenticateSumsubCallback(raw, headers(), secret);
        expect(result.outcome).toBe('PENDING'); expect(result.requiresAuthoritativeRefresh).toBe(true);
    });
    it('rejects modified bytes', () => expect(() => authenticateSumsubCallback(Buffer.concat([raw, Buffer.from(' ')]), headers(), secret)).toThrow());
    it('rejects malformed signatures', () => expect(() => authenticateSumsubCallback(raw, { ...headers(), 'x-payload-digest': 'xx' }, secret)).toThrow());
    it('rejects legacy SHA1', () => expect(() => authenticateSumsubCallback(raw, { ...headers(), 'x-payload-digest-alg': 'HMAC_SHA1_HEX' }, secret)).toThrow());
    it('rejects signed production callbacks', () => {
        const body = Buffer.from(raw.toString().replace('"sandboxMode":true', '"sandboxMode":false'));
        expect(() => authenticateSumsubCallback(body, headers(body), secret)).toThrow();
    });
    it('produces stable deduplication identity', () => expect(authenticateSumsubCallback(raw, headers(), secret).eventDigest).toBe(authenticateSumsubCallback(raw, headers(), secret).eventDigest));
    it('does not blindly retry refused requests', async () => {
        let calls = 0;
        const transport = (async () => { calls++; return new Response('{}', { status: 503 }); }) as typeof fetch;
        await expect(sumsubSandboxRequest('sbx:fictional', secret, 'POST', '/resources/applicants', '{}', transport)).rejects.toThrow('reconcile');
        expect(calls).toBe(1);
    });
    it('bounds response and keeps credentials on fixed origin', async () => {
        const transport = (async (url, options) => { expect(url).toBe('https://api.sumsub.com/resources/applicants'); expect(options?.redirect).toBe('error'); return new Response('{"id":"fictional"}'); }) as typeof fetch;
        await expect(sumsubSandboxRequest('sbx:fictional', secret, 'GET', '/resources/applicants', '', transport)).resolves.toEqual({ id: 'fictional' });
    });
});

import { privateCredential } from '../src/onboarding/providerSecurity.js';
import { mkdtemp, writeFile, symlink, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('reads private credentials and rejects symlinks and permissive files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kyc-provider-credential-'));
    try {
        const file = join(dir, 'secret'); await writeFile(file, secret, { mode: 0o600 });
        await expect(privateCredential(file)).resolves.toBe(secret);
        await symlink(file, join(dir, 'link')); await expect(privateCredential(join(dir, 'link'))).rejects.toThrow();
        await chmod(file, 0o644); await expect(privateCredential(file)).rejects.toThrow('private');
    } finally { await rm(dir, { recursive: true }); }
});
