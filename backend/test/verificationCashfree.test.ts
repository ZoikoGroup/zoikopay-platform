import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHmac } from 'node:crypto';
import { fixture } from './verificationFixture.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Application } from '../src/onboarding/service.js';
import { CashfreeRuntime, CashfreeError, cashfreeConfiguration, cashfreeInputs, cashfreeSandboxRequest, loadCashfreeGateway, mapBank, mapCin, mapGst, mapPan, authenticateCashfreeCallback, type CashfreeGateway } from '../src/onboarding/cashfree.js';

/** Contract doubles only. These responses are not genuine verification evidence and never run in the application. */
const SECRET = 'fictional-cashfree-secret-only';
const personId = randomUUID();
const baseConfig = { environment: 'sandbox', clientIdFile: '/fictional/id', clientSecretFile: '/fictional/secret', tenants: ['fictional'], policyApprovalReference: 'FICTIONAL-POLICY-APPROVAL', checks: ['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY'], apiVersion: '2024-12-01', ipAllowlistConfirmed: { confirmedBy: 'fictional-operator', confirmedAt: '2026-12-15' }, digilocker: { redirectUrl: 'https://localhost.example.test/return', hostedOrigins: ['https://verification.example.test'], purpose: 'KYC Verification', userFlow: 'signup' } };

function india(country = 'IN') {
    const s = fixture(country);
    const app = structuredClone(s.get());
    app.profile = profileSchema.parse({ ...app.profile, country, entity: 'COMPANY', legalName: 'Fictional Shoes Private Limited', registration: 'U12345MH2020PTC123456', pan: 'AAACF1234A', gstApplies: true, gstin: '27AAACF1234A1Z5', bank: { ...app.profile.bank, account: '000111222333', ifsc: 'FICT0000001', holder: 'Fictional Shoes Private Limited' }, people: [{ id: personId, name: 'Fictional Person', dob: '1990-05-01', identityType: 'AADHAAR', identityReference: '2346', pan: 'ABCPF1234K', roles: ['REPRESENTATIVE'], address: {} }] });
    const check = (kind: string, slot: string): Application['checks'][number] => ({ id: randomUUID(), kind, slot, state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' });
    app.checks = [check('PAN', 'PAN:business'), check('GST', 'GST:business'), check('BUSINESS', 'BUSINESS:business'), check('BANK', 'BANK:business'), check('IDENTITY', 'IDENTITY:' + personId), check('BUSINESS', 'CONSTITUTION:business')];
    s.set(app);
    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    const responses: Record<string, unknown> = {
        '/pan': { reference_id: 101, pan: 'AAACF1234A', valid: true, pan_status: 'VALID', registered_name: 'FICTIONAL SHOES PRIVATE LIMITED' },
        '/gstin': { reference_id: 102, GSTIN: '27AAACF1234A1Z5', valid: true, gst_in_status: 'Active', legal_name_of_business: 'Fictional Shoes Private Limited' },
        '/cin': { reference_id: 103, cin: 'U12345MH2020PTC123456', cin_status: 'ACTIVE', company_name: 'Fictional Shoes Private Limited', director_details: [{ name: 'not stored' }] },
        '/bank-account/sync': { reference_id: 104, account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', name_at_bank: 'Fictional Shoes Private Limited' },
        '/digilocker': { url: 'https://verification.example.test/consent/fictional', status: 'PENDING', reference_id: 105 },
    };
    let status: unknown = { status: 'AUTHENTICATED', reference_id: 105 };
    let aadhaar: unknown = { status: 'SUCCESS', uid: 'xxxxxxxx2346', name: 'Fictional Person', dob: '01-05-1990', gender: 'M', photo_link: 'data:image/jpeg;base64,FICTIONAL', xml_file: 'https://example.test/x.xml', split_address: { dist: 'Fictional' } };
    let fail: Error | undefined;
    const gateway: CashfreeGateway = { config: cashfreeConfiguration.parse({ ...baseConfig, approvedFictionalApplications: [s.id] }), webhookSecret: SECRET,
        request: async (method, path, body) => { calls.push({ method, path, body }); if (fail) throw fail;
            if (path.startsWith('/digilocker/document/AADHAAR')) return aadhaar;
            if (path.startsWith('/digilocker?')) return status;
            return responses[path]; } };
    const runtime = new CashfreeRuntime(s.repo, undefined, gateway, () => Date.now());
    return { s, gateway, runtime, calls, responses, setStatus: (v: unknown) => { status = v; }, setAadhaar: (v: unknown) => { aadhaar = v; }, setFail: (e?: Error) => { fail = e; }, check: (slot: string) => s.get().checks.find(c => c.slot === slot)! };
}
const body = (t: ReturnType<typeof india>) => ({ version: t.s.get().version, subject: personId, testDataOnly: true, hostedConsent: true });

describe('Cashfree configuration and transport', () => {
    it('requires IP allowlist confirmation, DigiLocker settings for IDENTITY and sandbox only', () => {
        const ok = { ...baseConfig, approvedFictionalApplications: [randomUUID()] };
        expect(cashfreeConfiguration.safeParse(ok).success).toBe(true);
        expect(cashfreeConfiguration.safeParse({ ...ok, ipAllowlistConfirmed: undefined }).success).toBe(false);
        expect(cashfreeConfiguration.safeParse({ ...ok, digilocker: undefined }).success).toBe(false);
        expect(cashfreeConfiguration.safeParse({ ...ok, environment: 'production' }).success).toBe(false);
        expect(cashfreeConfiguration.safeParse({ ...ok, clientSecret: 'inline' }).success).toBe(false);
    });
    it('loads private files and calls only the sandbox host with documented headers', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'zoiko-cashfree-'));
        try {
            await writeFile(join(dir, 'id'), 'fictional-client-id', { mode: 0o600 }); await writeFile(join(dir, 'secret'), SECRET, { mode: 0o600 });
            await writeFile(join(dir, 'config'), JSON.stringify({ ...baseConfig, clientIdFile: join(dir, 'id'), clientSecretFile: join(dir, 'secret'), approvedFictionalApplications: [randomUUID()] }), { mode: 0o600 });
            const seen: [string, RequestInit | undefined][] = [];
            const g = await loadCashfreeGateway(join(dir, 'config'), (async (url, init) => { seen.push([String(url), init]); return new Response('{"ok":true}'); }) as typeof fetch);
            await g.request('POST', '/pan', { pan: 'AAACF1234A' });
            expect(seen[0]?.[0]).toBe('https://sandbox.cashfree.com/verification/pan');
            expect(seen[0]?.[1]).toMatchObject({ method: 'POST', redirect: 'error', headers: { 'x-client-id': 'fictional-client-id', 'x-client-secret': SECRET, 'x-api-version': '2024-12-01' } });
            await writeFile(join(dir, 'loose'), '{}', { mode: 0o644 });
            await expect(loadCashfreeGateway(join(dir, 'loose'))).rejects.toThrow();
        } finally { await rm(dir, { recursive: true }); }
    });
    it('classifies authentication, refusal, rate limit, timeout and oversized responses', async () => {
        const call = (r: Response | Error) => cashfreeSandboxRequest('id', SECRET, '2024-12-01', 'POST', '/pan', {}, (async () => { if (r instanceof Error) throw r; return r; }) as typeof fetch);
        const kind = async (r: Response | Error) => { try { await call(r); return 'none'; } catch (e) { return (e as CashfreeError).kind; } };
        expect(await kind(new Response('{}', { status: 401 }))).toBe('AUTH');
        expect(await kind(new Response('{}', { status: 403 }))).toBe('AUTH');
        expect(await kind(new Response('{}', { status: 422 }))).toBe('REFUSED');
        expect(await kind(new Response('{}', { status: 429 }))).toBe('TRANSIENT');
        expect(await kind(new Response('{}', { status: 502 }))).toBe('TRANSIENT');
        expect(await kind(new Error('timeout'))).toBe('TRANSIENT');
        expect(await kind(new Response('x'.repeat(300000)))).toBe('MALFORMED');
        expect(await kind(new Response('not json'))).toBe('MALFORMED');
        await expect(cashfreeSandboxRequest('id', SECRET, '2024-12-01', 'GET', '/../admin', undefined, fetch)).rejects.toThrow();
    });
});

describe('Cashfree result mapping', () => {
    const pan = { pan: 'AAACF1234A', name: 'Fictional Shoes' };
    it('PAN passes only when valid, VALID, same number and matching name', () => {
        expect(mapPan({ reference_id: 1, pan: 'AAACF1234A', valid: true, pan_status: 'VALID', registered_name: 'FICTIONAL SHOES' }, pan).outcome).toBe('PASSED');
        expect(mapPan({ reference_id: 1, pan: 'AAACF1234A', valid: false }, pan)).toMatchObject({ outcome: 'FAILED', reason: 'pan_not_valid' });
        expect(mapPan({ reference_id: 1, pan: 'AAACF1234A', valid: true, pan_status: 'VALID', registered_name: 'Other' }, pan).reason).toBe('pan_name_mismatch');
        expect(mapPan({ reference_id: 1, pan: 'AAACX9999A', valid: true, pan_status: 'VALID', registered_name: 'FICTIONAL SHOES' }, pan).reason).toBe('pan_number_mismatch');
        expect(mapPan({ reference_id: 1, pan: 'AAACF1234A', valid: true, registered_name: 'FICTIONAL SHOES' }, pan).outcome).toBe('PENDING');
        expect(mapPan({ valid: true }, pan).outcome).toBe('UNKNOWN');
    });
    it('GSTIN, CIN and bank follow documented status values', () => {
        expect(mapGst({ reference_id: 1, GSTIN: 'G', valid: true, gst_in_status: 'Cancelled', legal_name_of_business: 'X' }, { gstin: 'G', name: 'X' }).reason).toBe('gstin_not_active');
        expect(mapCin({ reference_id: 1, cin: 'C', cin_status: 'STRIKE OFF', company_name: 'X' }, { cin: 'C', name: 'X' }).reason).toBe('cin_not_active');
        const bank = (account_status: string, account_status_code?: string) => mapBank({ reference_id: 1, account_status, account_status_code, name_at_bank: 'X' }, { account: '1', ifsc: 'I', name: 'X' });
        expect(bank('VALID', 'ACCOUNT_IS_VALID').outcome).toBe('PASSED');
        expect(bank('RECEIVED').outcome).toBe('PENDING');
        expect(bank('UNABLE_TO_VALIDATE').outcome).toBe('UNKNOWN');
        expect(bank('INVALID', 'INVALID_IFSC_FAIL').outcome).toBe('FAILED');
        expect(bank('INVALID', 'FRAUD_ACCOUNT').reason).toBe('bank_account_flagged');
        expect(bank('REJECTED').outcome).toBe('FAILED');
    });
    it('builds inputs only for India and only for a company CIN', () => {
        const t = india(), app = t.s.get();
        expect(cashfreeInputs(app, app.checks[0]!)).toEqual({ pan: 'AAACF1234A', name: 'Fictional Shoes Private Limited' });
        expect(cashfreeInputs(app, app.checks[5]!)).toBeUndefined();
        expect(cashfreeInputs({ ...app, profile: { ...app.profile, entity: 'LLP', registration: 'AAA-1234' } }, app.checks[2]!)).toBeUndefined();
        expect(cashfreeInputs({ ...app, profile: { ...app.profile, country: 'GB' } }, app.checks[0]!)).toBeUndefined();
    });
});

describe('Cashfree through the verification worker', () => {
    it('verifies PAN, GSTIN, CIN and bank in sandbox with matched names; constitution stays reviewer work', async () => {
        const t = india(); await t.runtime.verifyChecks('fictional', t.s.id);
        for (const slot of ['PAN:business', 'GST:business', 'BUSINESS:business', 'BANK:business']) expect(t.check(slot)).toMatchObject({ state: 'PASSED', source: 'PROVIDER_SANDBOX' });
        expect(t.check('PAN:business').reason).toBe('pan_valid_name_matched');
        expect(t.check('CONSTITUTION:business').state).toBe('UNAVAILABLE');
        expect(t.calls.find(c => c.path === '/cin')?.body).toEqual({ verification_id: t.check('BUSINESS:business').id, cin: 'U12345MH2020PTC123456' });
        expect(JSON.stringify(t.s.get())).not.toContain('not stored');
        expect(t.s.get().state).toBe('VERIFICATION_PENDING');
    });
    it('records failures, keeps unknown on timeouts and repeats the read-only lookup', async () => {
        const t = india(); t.responses['/pan'] = { reference_id: 1, pan: 'AAACF1234A', valid: false };
        t.setFail(new CashfreeError('TRANSIENT')); await t.runtime.verifyChecks('fictional', t.s.id);
        expect(t.check('PAN:business').state).toBe('UNKNOWN');
        t.setFail(); const c = t.check('PAN:business'); c.recovery!.nextAttemptAt = undefined; const app = t.s.get(); app.checks = app.checks.map(x => x.id === c.id ? c : x); t.s.set(app);
        await t.runtime.verifyChecks('fictional', t.s.id);
        expect(t.check('PAN:business')).toMatchObject({ state: 'FAILED', reason: 'pan_not_valid' });
    });
    it('keeps authentication failures and unconfigured services unavailable', async () => {
        const t = india(); t.setFail(new CashfreeError('AUTH')); t.gateway.config.checks = ['PAN'];
        await t.runtime.verifyChecks('fictional', t.s.id);
        expect(t.check('PAN:business')).toMatchObject({ state: 'UNAVAILABLE', reason: 'provider_authentication_failed' });
        expect(t.check('GST:business').state).toBe('UNAVAILABLE'); expect(t.calls.some(c => c.path === '/gstin')).toBe(false);
    });
    it('never sends data for non-Indian or blocked merchants', async () => {
        for (const country of ['GB', 'KP']) { const t = india(country); t.gateway.config.approvedFictionalApplications = [t.s.id]; await t.runtime.verifyChecks('fictional', t.s.id); expect(t.calls).toHaveLength(0); }
    });
    it('is unavailable and inert without configuration', async () => {
        const t = india(), r = new CashfreeRuntime(t.s.repo);
        expect((await r.availability()).configured).toBe(false); await r.drain(); expect(t.s.get().checks.every(c => c.state === 'UNAVAILABLE')).toBe(true);
    });
});

describe('Cashfree DigiLocker identity (masked Aadhaar)', () => {
    it('creates a consent session and passes identity on masked last-four, name and DOB match', async () => {
        const t = india(); const started = await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID());
        expect(started).toMatchObject({ state: 'CAPTURE_REQUIRED', url: 'https://verification.example.test/consent/fictional' });
        expect(t.calls[0]?.body).toEqual({ verification_id: started.sessionId, document_requested: ['AADHAAR'], redirect_url: 'https://localhost.example.test/return', user_flow: 'signup', purpose: 'KYC Verification' });
        await t.runtime.refreshDigiLocker('fictional', t.s.id, started.sessionId);
        expect(t.check('IDENTITY:' + personId)).toMatchObject({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reason: 'digilocker_aadhaar_masked_match' });
        const stored = JSON.stringify(t.s.get());
        for (const secret of ['FICTIONAL', 'x.xml', 'split_address', 'xxxxxxxx2346', '01-05-1990']) expect(stored).not.toContain(secret);
    });
    it('refuses an unmasked Aadhaar number and mismatched people', async () => {
        for (const [doc, reason] of [[{ status: 'SUCCESS', uid: '234123412346', name: 'Fictional Person', dob: '01-05-1990' }, 'provider_returned_unmasked_aadhaar_refused'], [{ status: 'SUCCESS', uid: 'xxxxxxxx9999', name: 'Fictional Person', dob: '01-05-1990' }, 'digilocker_identity_mismatch'], [{ status: 'SUCCESS', uid: 'xxxxxxxx2346', name: 'Someone Else', dob: '01-05-1990' }, 'digilocker_identity_mismatch']] as const) {
            const t = india(); t.setAadhaar(doc); const started = await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID());
            await t.runtime.refreshDigiLocker('fictional', t.s.id, started.sessionId);
            expect(t.check('IDENTITY:' + personId)).toMatchObject({ state: 'FAILED', reason });
            expect(JSON.stringify(t.s.get())).not.toContain('234123412346');
        }
    });
    it('maps pending, expired and consent-denied statuses without passing', async () => {
        for (const [status, state] of [['PENDING', 'PENDING'], ['EXPIRED', 'FAILED'], ['CONSENT_DENIED', 'FAILED'], ['FAILURE', 'FAILED']] as const) {
            const t = india(); t.setStatus({ status }); const started = await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID());
            await t.runtime.refreshDigiLocker('fictional', t.s.id, started.sessionId);
            expect(t.s.get().hostedSessions?.[0]).toMatchObject({ state, reason: 'digilocker_' + status.toLowerCase() });
            expect(t.check('IDENTITY:' + personId).state).toBe('UNAVAILABLE');
        }
    });
    it('refuses untrusted consent URLs, non-Aadhaar people and missing consent', async () => {
        const t = india(); t.responses['/digilocker'] = { url: 'https://attacker.example.test/steal' };
        expect((await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID())).state).toBe('UNKNOWN');
        const u = india(); await expect(u.runtime.startDigiLocker('fictional', u.s.id, 'owner', { ...body(u), hostedConsent: false }, randomUUID())).rejects.toThrow('consent');
        const app = u.s.get(); app.profile.people[0]!.identityType = 'PASSPORT'; u.s.set(app);
        await expect(u.runtime.startDigiLocker('fictional', u.s.id, 'owner', body(u), randomUUID())).rejects.toThrow('Aadhaar only');
        await expect(u.runtime.startDigiLocker('fictional', u.s.id, 'intruder', body(u), randomUUID())).rejects.toThrow();
    });
    it('recovers an uncertain creation by status inquiry, not a second request', async () => {
        const t = india(); t.setFail(new CashfreeError('TRANSIENT'));
        const started = await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID()); expect(started.state).toBe('UNKNOWN');
        t.setFail(); await t.runtime.refreshDigiLocker('fictional', t.s.id, started.sessionId);
        expect(t.calls.filter(c => c.method === 'POST' && c.path === '/digilocker')).toHaveLength(1);
        expect(t.check('IDENTITY:' + personId).state).toBe('PASSED');
    });
});

describe('Cashfree callbacks', () => {
    const sign = (raw: Buffer, ts: string, secret = SECRET) => createHmac('sha256', secret).update(ts + raw.toString()).digest('base64');
    it('accepts a signed callback once, schedules a status read and records no outcome', async () => {
        const t = india(); const started = await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID());
        const raw = Buffer.from(JSON.stringify({ event_type: 'DIGILOCKER_VERIFICATION_SUCCESS', data: { verification_id: started.sessionId, status: 'AUTHENTICATED' } })), ts = String(Math.floor(Date.now() / 1000));
        const headers = { 'x-webhook-signature': sign(raw, ts), 'x-webhook-timestamp': ts };
        expect(await t.runtime.callback(raw, headers)).toEqual({ accepted: true, bound: true });
        await t.runtime.callback(raw, headers);
        expect(t.s.events.filter(e => e === 'verification.callback.received')).toHaveLength(1);
        expect(t.check('IDENTITY:' + personId).state).toBe('UNAVAILABLE');
    });
    it('rejects bad signatures, other secrets, stale or malformed timestamps', () => {
        const raw = Buffer.from('{"data":{"verification_id":"x"}}'), now = Date.now(), ts = String(Math.floor(now / 1000));
        expect(authenticateCashfreeCallback(raw, { 'x-webhook-signature': sign(raw, ts), 'x-webhook-timestamp': ts }, SECRET, now).verificationId).toBe('x');
        expect(() => authenticateCashfreeCallback(raw, { 'x-webhook-signature': sign(raw, ts, 'another-fictional-secret'), 'x-webhook-timestamp': ts }, SECRET, now)).toThrow();
        expect(() => authenticateCashfreeCallback(Buffer.concat([raw, Buffer.from(' ')]), { 'x-webhook-signature': sign(raw, ts), 'x-webhook-timestamp': ts }, SECRET, now)).toThrow();
        const old = String(Math.floor(now / 1000) - 3600);
        expect(() => authenticateCashfreeCallback(raw, { 'x-webhook-signature': sign(raw, old), 'x-webhook-timestamp': old }, SECRET, now)).toThrow();
        expect(() => authenticateCashfreeCallback(raw, { 'x-webhook-signature': sign(raw, 'abc'), 'x-webhook-timestamp': 'abc' }, SECRET, now)).toThrow();
        expect(() => authenticateCashfreeCallback(raw, { 'x-webhook-timestamp': ts }, SECRET, now)).toThrow();
    });
});

import request from 'supertest';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { FakeIdp, FakeAccounts, testConfig, ORIGIN } from './helpers.js';
it('mounts the Cashfree callback with raw-body signature checks and no browser session', async () => {
    const t = india(); const started = await t.runtime.startDigiLocker('fictional', t.s.id, 'owner', body(t), randomUUID());
    const { app } = createApp({ config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(), accounts: new FakeAccounts(), cashfree: t.runtime });
    const raw = JSON.stringify({ data: { verification_id: started.sessionId } }), ts = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', SECRET).update(ts + raw).digest('base64');
    const ok = await request(app).post('/api/v1/onboarding/providers/cashfree/callback').set('Content-Type', 'application/json').set({ 'x-webhook-signature': signature, 'x-webhook-timestamp': ts }).send(raw);
    expect(ok.status).toBe(202);
    const bad = await request(app).post('/api/v1/onboarding/providers/cashfree/callback').set('Content-Type', 'application/json').set({ 'x-webhook-signature': signature, 'x-webhook-timestamp': ts }).send(raw + ' ');
    expect(bad.status).toBe(401);
    expect((await request(app).post('/api/v1/onboarding/applications').set('Origin', ORIGIN).send({})).status).toBe(401);
});
