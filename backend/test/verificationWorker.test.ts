import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { VerificationWorker } from '../src/onboarding/verificationWorker.js';
import type { Repository } from '../src/onboarding/repository.js';
import type { Application } from '../src/onboarding/service.js';
import { profileSchema } from '../src/onboarding/policy.js';
import type { VerificationAdapter, ProviderResult } from '../src/onboarding/providers.js';
/** Contract adapter 'TEST_CONTRACT' is not a registry provider; these lease/retry tests opt out of the registry gate explicitly. */
const testGate = { gate: () => ({ allowed: true as const }) };
function setup() {
    let clock = Date.now();
    let app: Application = { id: randomUUID(), tenant: 'fictional', legalEntity: 'fictional', owner: 'fictional', version: 1, state: 'VERIFICATION_PENDING', profile: profileSchema.parse({ country: 'IN', entity: 'INDIVIDUAL', gstApplies: false, address: {}, operatingAddress: null, category: '', people: [], support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, extras: { fraud: 'BASELINE', tax: false, climate: false } }), step: 'review', documents: [], checks: [{ id: 'check', slot: 'business', kind: 'PAN', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', reason: 'missing', binding: 'bound', attempts: 0 }], binding: 'bound', consent: { actor: 'fictional', version: 1, terms: 'test', at: new Date(clock).toISOString(), external: true, expiresAt: new Date(clock + 86400000).toISOString() }, decisions: [], updated: new Date(clock).toISOString() };
    const events: string[] = [];
    let queue = Promise.resolve();
    const repo: Repository = {
        get: async t => t === app.tenant ? structuredClone(app) : undefined,
        list: async () => [structuredClone(app)], history: async () => [],
        command: async (t, _actor, _key, _digest, _id, _request, change) => {
            let result: Application | undefined;
            const run = async () => { const changed = await change(t === app.tenant ? structuredClone(app) : undefined); app = changed.app; events.push(changed.event.name); result = structuredClone(app); };
            const work = queue.then(run, run); queue = work.catch(() => {}); await work;
            if (!result) throw Error('missing'); return result;
        },
    };
    const result = (): ProviderResult => ({ outcome: 'PASSED', provider: 'TEST_CONTRACT', reference: 'fictional-reference', reason: 'fixture only', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(clock).toISOString() });
    const adapter: VerificationAdapter = { id: 'TEST_CONTRACT', environment: 'sandbox', checks: ['PAN'], verify: async () => result(), inquire: async () => result(), verifyCallback: () => result() };
    return { repo, adapter, events, get: () => app, advance: () => { clock += 120000; }, now: () => clock };
}
it('persists start and completion without approving merchant', async () => {
    const s = setup(), w = new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), s.now, testGate);
    const a = await w.run('fictional', s.get().id, 'check', s.adapter.id);
    expect('state' in a && a.state).toBe('VERIFICATION_PENDING'); expect(s.events).toEqual(['verification.attempt.started', 'verification.attempt.completed']); expect(s.get().checks[0]?.recovery?.attempts).toHaveLength(1);
});
it('leaves unavailable adapters untouched', async () => { const s = setup(); expect(await new VerificationWorker(s.repo, new Map()).run('fictional', s.get().id, 'check', 'missing')).toEqual({ outcome: 'UNAVAILABLE' }); expect(s.events).toHaveLength(0); });
it('rejects wrong tenant before provider call', async () => { const s = setup(); await expect(new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), undefined, testGate).run('other', s.get().id, 'check', s.adapter.id)).rejects.toThrow(); });
it('recovers unknown outcomes by inquiry rather than duplicate creation', async () => {
    const s = setup(); let creates = 0, inquiries = 0;
    s.adapter.verify = async () => { creates++; throw Error('fictional lost response'); };
    s.adapter.inquire = async () => { inquiries++; return { outcome: 'PENDING', provider: s.adapter.id, reference: 'fictional', reason: 'fixture', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(s.now()).toISOString() }; };
    const w = new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), s.now, testGate);
    await w.run('fictional', s.get().id, 'check', s.adapter.id); expect(s.get().checks[0]?.state).toBe('UNKNOWN');
    s.advance(); await w.run('fictional', s.get().id, 'check', s.adapter.id); expect(creates).toBe(1); expect(inquiries).toBe(1);
});
it('rejects stale result after evidence binding changes', async () => {
    const s = setup(); s.adapter.verify = async () => { s.get().binding = 'replaced'; return { outcome: 'PASSED', provider: s.adapter.id, reference: 'fictional', reason: 'fixture', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(s.now()).toISOString() }; };
    await expect(new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), s.now, testGate).run('fictional', s.get().id, 'check', s.adapter.id)).rejects.toThrow('Stale');
});
it('does not accept an unreferenced successful result', async () => {
    const s = setup(); s.adapter.verify = async () => ({ outcome: 'PASSED', provider: s.adapter.id, reason: 'fixture', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(s.now()).toISOString() });
    await new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), s.now, testGate).run('fictional', s.get().id, 'check', s.adapter.id); expect(s.get().checks[0]?.state).toBe('UNKNOWN');
});
it('prevents concurrent provider creation while a lease is active', async () => {
    const s = setup(); let release: (() => void) | undefined, entered: (() => void) | undefined;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    s.adapter.verify = async () => { entered?.(); await wait; return { outcome: 'PENDING', provider: s.adapter.id, reference: 'fictional', reason: 'fixture', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(s.now()).toISOString() }; };
    const w = new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), s.now, testGate);
    const first = w.run('fictional', s.get().id, 'check', s.adapter.id); await started;
    await expect(w.run('fictional', s.get().id, 'check', s.adapter.id)).rejects.toThrow('not eligible'); release?.(); await first;
    expect(s.get().checks[0]?.attempts).toBe(1);
});
it('rejects expired worker completion and recovers with inquiry', async () => {
    const s = setup(); let inquiries = 0;
    s.adapter.verify = async () => { s.advance(); return { outcome: 'PASSED', provider: s.adapter.id, reference: 'fictional', reason: 'fixture', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(s.now()).toISOString() }; };
    s.adapter.inquire = async () => { inquiries++; return { outcome: 'PENDING', provider: s.adapter.id, reference: 'fictional', reason: 'fixture', source: 'PROVIDER_SANDBOX', binding: 'bound', checkedAt: new Date(s.now()).toISOString() }; };
    const w = new VerificationWorker(s.repo, new Map([[s.adapter.id, s.adapter]]), s.now, testGate);
    await expect(w.run('fictional', s.get().id, 'check', s.adapter.id)).rejects.toThrow('Stale');
    await w.run('fictional', s.get().id, 'check', s.adapter.id); expect(inquiries).toBe(1);
    expect(s.get().checks[0]?.recovery?.attempts).toHaveLength(2);
});
