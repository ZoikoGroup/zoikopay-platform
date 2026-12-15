import { describe, it, expect } from 'vitest';
import { randomUUID, createHmac } from 'node:crypto';
import { VerificationRuntime } from '../src/onboarding/verificationRuntime.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Application } from '../src/onboarding/service.js';
import type { Repository } from '../src/onboarding/repository.js';
import type { HostedGateway } from '../src/onboarding/hostedProvider.js';
import { hostedConfiguration } from '../src/onboarding/hostedProvider.js';
/** Contract doubles only: these fixtures are not genuine external verification evidence. */
export function fixture() {
    let now = Date.now(); const id = randomUUID();
    let app: Application = { id, tenant: 'fictional', legalEntity: 'fictional', owner: 'owner', version: 1, state: 'VERIFICATION_PENDING', step: 'review', profile: profileSchema.parse({ country: 'IN', entity: 'COMPANY', legalName: 'Fictional Shoes', registration: 'FICTIONAL-REG', gstApplies: false, address: {}, operatingAddress: null, category: '', people: [], support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, extras: { fraud: 'BASELINE', tax: false, climate: false } }), documents: [], binding: 'bound', checks: [{ id: 'check', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' }, { id: 'pan', kind: 'PAN', slot: 'PAN:business', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' }], consent: { actor: 'owner', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: 'test', external: true }, decisions: [], updated: new Date(now).toISOString() };
    const events: string[] = [], cache = new Map<string, { digest: string; app: Application }>(); let queue = Promise.resolve();
    const repo: Repository = {
        get: async (t, a) => t === app.tenant && a === app.id ? structuredClone(app) : undefined,
        list: async () => [structuredClone(app)], history: async () => [],
        command: async (t, actor, key, digest, a, _request, change) => {
            let result: Application | undefined;
            const work = async () => { const cached = cache.get(t + actor + key); if (cached) { if (cached.digest !== digest) throw Error('idempotency conflict'); result = structuredClone(cached.app); return; }
                const changed = await change(await repo.get(t, a)); app = changed.app; events.push(changed.event.name); cache.set(t + actor + key, { digest, app: structuredClone(app) }); result = structuredClone(app); };
            const pending = queue.then(work, work); queue = pending.catch(() => {}); await pending; if (!result) throw Error('missing'); return result;
        },
    };
    let creates = 0;
    const gateway: HostedGateway = { config: hostedConfiguration.parse({ environment: 'sandbox', tokenFile: '/fictional/token', secretFile: '/fictional/secret', webhookSecretFile: '/fictional/webhook', tenants: ['fictional'], approvedFictionalApplications: [id], individualLevel: 'identity', businessLevel: 'business', coverage: { business: ['BUSINESS'] }, policyApprovalReference: 'FICTIONAL-POLICY-APPROVAL', hostedOrigins: ['https://in.sumsub.com'], biometricCapture: true }), webhookSecret: 'fictional-webhook-secret-only',
        create: async () => { creates++; return 'https://in.sumsub.com/websdk/p/fictional'; },
        refresh: async () => ({ applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', reviewId: 'fictional-review', attempt: 'fictional-attempt', state: 'COMPLETED', coverage: ['BUSINESS'], identity: { name: 'Fictional Shoes', registration: 'FICTIONAL-REG' } }),
    };
    const runtime = new VerificationRuntime(repo, undefined, gateway, () => now);
    const body = () => ({ version: app.version, subject: 'business', testDataOnly: true, hostedConsent: true, biometricConsent: true });
    const start = (key = randomUUID()) => runtime.start('fictional', id, 'owner', body(), key);
    const callback = (overrides: Record<string, unknown> = {}) => { const session = app.hostedSessions?.[0]; const raw = Buffer.from(JSON.stringify({ applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', externalUserId: session?.externalUserId, type: 'applicantReviewed', sandboxMode: true, reviewResult: { reviewAnswer: 'GREEN' }, createdAtMs: new Date(now).toISOString(), ...overrides })); return { raw, headers: { 'x-payload-digest-alg': 'HMAC_SHA256_HEX', 'x-payload-digest': createHmac('sha256', gateway.webhookSecret).update(raw).digest('hex') } }; };
    return { id, repo, gateway, runtime, get: () => app, events, start, body, callback, creates: () => creates, advance: () => { now += 120000; } };
}
describe('persisted hosted verification runtime (fictional contracts)', () => {
    it('fails closed without provider configuration', async () => { const s = fixture(); expect((await new VerificationRuntime(s.repo).availability()).configured).toBe(false); await expect(new VerificationRuntime(s.repo).start('fictional', s.id, 'owner', s.body(), randomUUID())).rejects.toThrow(); });
    it('persists session before provider request and returns hosted capture', async () => { const s = fixture(); const result = await s.start(); expect(result.state).toBe('CAPTURE_REQUIRED'); expect(s.events.slice(0, 2)).toEqual(['verification.hosted.requested', 'verification.hosted.dispatched']); expect(s.get().checks[0]?.state).toBe('UNAVAILABLE'); });
    it('requires separate biometric consent', async () => { const s = fixture(); await expect(s.runtime.start('fictional', s.id, 'owner', { ...s.body(), biometricConsent: false }, randomUUID())).rejects.toThrow('biometric'); expect(s.creates()).toBe(0); });
    it('rejects other merchant or unapproved fixture', async () => { const s = fixture(); await expect(s.runtime.start('fictional', s.id, 'other', s.body(), randomUUID())).rejects.toThrow(); s.gateway.config.approvedFictionalApplications = []; await expect(s.start()).rejects.toThrow(); });
    it('does not send duplicate POST on idempotent retry', async () => { const s = fixture(), key = randomUUID(), body = s.body(); await s.runtime.start('fictional', s.id, 'owner', body, key); await s.runtime.start('fictional', s.id, 'owner', body, key); expect(s.creates()).toBe(1); });
    it('persists and deduplicates callbacks without approving checks', async () => { const s = fixture(); await s.start(); const c = s.callback(); await s.runtime.callback(c.raw, c.headers); await s.runtime.callback(c.raw, c.headers); expect(s.events.filter(x => x === 'verification.callback.received')).toHaveLength(1); expect(s.get().checks[0]?.state).toBe('UNAVAILABLE'); });
    it('rejects tampered callback, production event and expired timestamp', async () => { const s = fixture(); await s.start(); const c = s.callback(); await expect(s.runtime.callback(Buffer.concat([c.raw, Buffer.from(' ')]), c.headers)).rejects.toThrow(); for (const body of [{ sandboxMode: false }, { createdAtMs: '2000-01-01T00:00:00Z' }]) { const bad = s.callback(body); await expect(s.runtime.callback(bad.raw, bad.headers)).rejects.toThrow(); } });
    it('refreshes covered matched checks only, retaining mandatory PAN blocker', async () => { const s = fixture(); const started = await s.start(); s.advance(); await s.runtime.refresh('fictional', s.id, started.sessionId); expect(s.get().checks[0]?.state).toBe('PASSED'); expect(s.get().checks[1]?.state).toBe('UNAVAILABLE'); expect(s.get().state).toBe('VERIFICATION_PENDING'); });
    it('cannot pass another business or a changed level coverage', async () => { const s = fixture(); s.gateway.refresh = async () => ({ applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', reviewId: 'fixture', state: 'COMPLETED', coverage: ['BUSINESS'], identity: { name: 'Other Fictional Business', registration: 'FICTIONAL-REG' } }); const started = await s.start(); s.advance(); await s.runtime.refresh('fictional', s.id, started.sessionId); expect(s.get().checks[0]?.state).toBe('PENDING'); });
    it('recovers uncertain creation by inquiry without repeating creation', async () => { const s = fixture(); s.gateway.create = async () => { throw Error('fictional timeout'); }; const result = await s.start(); expect(result.state).toBe('UNKNOWN'); s.advance(); await s.runtime.drain(); expect(s.get().hostedSessions?.[0]?.state).toBe('COMPLETED'); });
    it('preserves unknown on provider errors and never reports pass', async () => { const s = fixture(); const started = await s.start(); s.gateway.refresh = async () => { throw Error('fictional unavailable'); }; s.advance(); await s.runtime.refresh('fictional', s.id, started.sessionId); expect(s.get().hostedSessions?.[0]?.state).toBe('UNKNOWN'); expect(s.get().checks[0]?.state).toBe('UNAVAILABLE'); });
    it('records stale callback but cannot verify replaced evidence', async () => { const s = fixture(); await s.start(); s.get().binding = 'replaced'; const c = s.callback(); await s.runtime.callback(c.raw, c.headers); expect(s.events).toContain('verification.callback.stale'); s.advance(); await expect(s.runtime.refresh('fictional', s.id, s.get().hostedSessions?.[0]?.id ?? '')).rejects.toThrow(); });
});

import request from 'supertest';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { FakeIdp, FakeAccounts, testConfig, ORIGIN } from './helpers.js';
it('accepts authenticated raw provider callbacks without weakening browser CSRF', async () => {
    const s = fixture(); await s.start();
    const { app } = createApp({ config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(), accounts: new FakeAccounts(), verification: s.runtime });
    const callback = s.callback();
    const response = await request(app).post('/api/v1/onboarding/providers/sumsub/callback').set('Content-Type', 'application/json').set(callback.headers).send(callback.raw.toString());
    expect(response.status).toBe(202); expect(response.body).toEqual({ accepted: true });
    const bad = await request(app).post('/api/v1/onboarding/providers/sumsub/callback').set('Content-Type', 'application/json').send('{}'); expect(bad.status).toBe(401);
    expect((await request(app).post('/api/v1/onboarding/applications').set('Origin', ORIGIN).send({})).status).toBe(401);
});
