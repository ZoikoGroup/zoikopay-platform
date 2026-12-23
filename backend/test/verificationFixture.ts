import { randomUUID, createHmac } from 'node:crypto';
import { VerificationRuntime } from '../src/onboarding/verificationRuntime.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { Application } from '../src/onboarding/service.js';
import type { Repository } from '../src/onboarding/repository.js';
import type { HostedGateway } from '../src/onboarding/hostedProvider.js';
import { hostedConfiguration } from '../src/onboarding/hostedProvider.js';
/** Contract doubles only: these fixtures are not genuine external verification evidence. */
export function fixture(country = 'GB') {
    let now = Date.now(); const id = randomUUID();
    let app: Application = { id, tenant: 'fictional', legalEntity: 'fictional', owner: 'owner', version: 1, state: 'VERIFICATION_PENDING', step: 'review', profile: profileSchema.parse({ country, entity: 'COMPANY', legalName: 'Fictional Shoes', registration: 'FICTIONAL-REG', gstApplies: false, address: {}, operatingAddress: null, category: '', people: [], support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, extras: { fraud: 'BASELINE', tax: false, climate: false } }), documents: [], binding: 'bound', checks: [{ id: 'check', kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' }, { id: 'pan', kind: 'PAN', slot: 'PAN:business', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' }], consent: { actor: 'owner', version: 1, at: new Date(now).toISOString(), expiresAt: new Date(now + 86400000).toISOString(), terms: 'test', external: true }, decisions: [], updated: new Date(now).toISOString() };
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
    let creates = 0, links = 0;
    const gateway: HostedGateway = { config: hostedConfiguration.parse({ environment: 'sandbox', tokenFile: '/fictional/token', secretFile: '/fictional/secret', webhookSecretFile: '/fictional/webhook', tenants: ['fictional'], approvedFictionalApplications: [id], individualLevel: 'identity', businessLevel: 'business', coverage: { business: ['BUSINESS'] }, policyApprovalReference: 'FICTIONAL-POLICY-APPROVAL', hostedOrigins: ['https://in.sumsub.com'], biometricCapture: true, countries: ['GB'], sandboxConfirmation: { method: 'DASHBOARD_SANDBOX_MODE', confirmedBy: 'fictional-operator', confirmedAt: '2026-12-15' } }), webhookSecret: 'fictional-webhook-secret-only',
        create: async () => { creates++; return 'https://in.sumsub.com/websdk/p/fictional'; },
        refresh: async () => ({ applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', reviewId: 'fictional-review', attempt: 'fictional-attempt', state: 'COMPLETED', coverage: ['BUSINESS'], identity: { name: 'Fictional Shoes', registration: 'FICTIONAL-REG' } }),
        linkBeneficiary: async () => { links++; },
    };
    const runtime = new VerificationRuntime(repo, undefined, gateway, () => now);
    const body = () => ({ version: app.version, subject: 'business', testDataOnly: true, hostedConsent: true, biometricConsent: true });
    const start = (key = randomUUID()) => runtime.start('fictional', id, 'owner', body(), key);
    const callback = (overrides: Record<string, unknown> = {}) => { const session = app.hostedSessions?.[0]; const raw = Buffer.from(JSON.stringify({ applicantId: 'aaaaaaaaaaaaaaaaaaaaaaaa', externalUserId: session?.externalUserId, type: 'applicantReviewed', sandboxMode: true, reviewResult: { reviewAnswer: 'GREEN' }, createdAtMs: new Date(now).toISOString(), ...overrides })); return { raw, headers: { 'x-payload-digest-alg': 'HMAC_SHA256_HEX', 'x-payload-digest': createHmac('sha256', gateway.webhookSecret).update(raw).digest('hex') } }; };
    return { id, repo, gateway, runtime, get: () => app, events, start, body, callback, creates: () => creates, links: () => links, set: (next: Application) => { app = next; }, advance: () => { now += 120000; } };
}
