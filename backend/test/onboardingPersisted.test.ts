import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { profileSchema, issues, requirements, reusable, entityTypes, TERMS, type Profile } from '../src/onboarding/policy.js';
import { OnboardingService, approvalIssues, type Application } from '../src/onboarding/service.js';
import { cipher, hash, type Repository, type Event } from '../src/onboarding/repository.js';
import { decode } from '../src/onboarding/documents.js';
import { buildPrincipal, type Principal } from '../src/authorization/principal.js';
import { TEST_MEMBERSHIPS as DEV_MEMBERSHIPS, TestDirectory } from './memberships.js';
function actor(username = 'merchant.owner') { const m = DEV_MEMBERSHIPS.find(x => x.username === username)!; return buildPrincipal({ sub: m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m); }
function profile(entity: Profile['entity'] = 'SOLE_PROPRIETOR'): Profile { return profileSchema.parse({ country: 'IN', entity, legalName: 'Fictional Shoes', pan: 'ABCPV1234D', gstApplies: false, gstin: '', registration: ['INDIVIDUAL', 'SOLE_PROPRIETOR'].includes(entity) ? '' : entity === 'COMPANY' ? 'U12345MH2020PTC123456' : entity === 'LLP' ? 'AAA-1234' : 'FICTIONAL-REG', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, operatingAddress: null, phone: '+919000000000', category: 'RETAIL', description: 'Fictional shoes', people: [{ id: randomUUID(), name: 'Fictional Person', email: 'person@example.test', phone: '+919000000000', dob: '1990-01-01', pan: 'ABCPV1234D', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, identityType: 'PASSPORT', identityReference: 'FICTIONAL-PASSPORT', ownership: entity === 'TRUST' ? 0 : 100, roles: entity === 'TRUST' ? ['REPRESENTATIVE', 'TRUSTEE', 'SETTLOR'] : ['REPRESENTATIVE', 'OWNER', ...(entity === 'COMPANY' ? ['DIRECTOR'] : ['PARTNERSHIP', 'LLP'].includes(entity) ? ['PARTNER'] : [])] }], support: { email: 'support@example.test', showPhone: false, address: null }, bank: { holder: 'Fictional Person', account: '0000000000', ifsc: 'ABCD0123456' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, beneficiaryClass: entity === 'TRUST' ? 'Fictional beneficiary class' : '', extras: { fraud: 'BASELINE', tax: false, climate: false }, descriptor: 'FICTIONAL SHOES' }); }
/** Test double only. No production fallback uses this repository. */
class MemoryRepository implements Repository {
    records = new Map<string, Application>();
    commands = new Map<string, {
        digest: string;
        app: Application;
    }>();
    events: Event[] = [];
    private queue = Promise.resolve();
    async list(t: string) { return [...this.records.values()].filter(a => a.tenant === t).map(a => structuredClone(a)); }
    async get(t: string, id: string) { return structuredClone(this.records.get(t + id)); }
    async command(t: string, actor: string, key: string, digest: string, id: string, _request: string, change: (a: Application | undefined) => Promise<{
        app: Application;
        event: Event;
    }>) { let output!: Application; const work = async () => { const old = this.commands.get(t + actor + key); if (old) {
        if (old.digest !== digest)
            throw Error('Idempotency conflict');
        output = structuredClone(old.app);
        return;
    } const changed = await change(await this.get(t, id)); this.records.set(t + changed.app.id, structuredClone(changed.app)); this.events.push(changed.event); this.commands.set(t + actor + key, { digest, app: structuredClone(changed.app) }); output = changed.app; }; const job = this.queue.then(work, work); this.queue = job.catch(() => { }); await job; return output; }
    async history() { return this.events.map(e => ({ event: e.name, detail: e.detail })); }
}
const tenant = 'ten_019a0000000170008000000000000001';
function setup() { const repo = new MemoryRepository(); const service = new OnboardingService(repo, async () => ({ methods: ['otp'], confirmed: true, accountUrl: 'https://idp.example.test/account' }), async () => 'CLEAN'); return { repo, service }; }
async function create(s: OnboardingService, p = actor(), value = profile()) { return s.command(p, tenant, undefined, 'create', { profile: value }, randomUUID(), 'test-correlation'); }
describe('persisted onboarding policy and integrity (test repository; no external verification)', () => {
    it.each(entityTypes)('%s retains its specific mandatory evidence and conditional GST', entity => { const p = profile(entity); expect(issues(p, true)).toEqual([]); const r = requirements(p); expect(r.some(x => x.key === 'BUSINESS:business')).toBe(entity !== 'INDIVIDUAL'); expect(r.some(x => x.key === 'BUSINESS_SECOND:business')).toBe(entity === 'SOLE_PROPRIETOR'); expect(r.some(x => x.key === 'CONSTITUTION:business')).toBe(['PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'].includes(entity)); expect(r.some(x => x.key === 'GST:business')).toBe(false); expect(requirements({ ...p, gstApplies: true }).some(x => x.key === 'GST:business')).toBe(true); });
    it('accepts incomplete drafts but not incomplete submissions, including US ones', () => { const p = profile(); p.legalName = ''; p.pan = ''; p.people = []; expect(issues(p)).toEqual([]); expect(issues(p, true).length).toBeGreaterThan(0); const us = profileSchema.parse({ ...p, country: 'US' }); expect(issues(us)).toEqual([]); expect(issues(us,true).some(i=>i.path==='country')).toBe(false); expect(issues(us,true).length).toBeGreaterThan(0); });
    it.each([['phone', '123'], ['pan', 'invalid'], ['website', 'http://insecure.test'], ['descriptor', '!!'], ['shortDescriptor', 'TOO-LONG-DESCRIPTOR']])('rejects invalid %s', (field, value) => { const p = { ...profile(), [field]: value }; expect(issues(p).some(x => x.path === field)).toBe(true); });
    it('rejects inconsistent ownership and missing structure-specific people', () => { const p = profile('COMPANY'); p.people.push({ ...p.people[0]!, id: randomUUID(), ownership: 1 }); expect(issues(p, true).some(x => x.path === 'people')).toBe(true); p.people = [{ ...p.people[0]!, roles: ['REPRESENTATIVE'], ownership: 0 }]; expect(issues(p, true).some(x => x.message.includes('directors'))).toBe(true); });
    it('never silently activates unsupported paid features', () => { expect(profileSchema.safeParse({ ...profile(), extras: { fraud: 'PRO', tax: true, climate: true } }).success).toBe(false); });
    it('encrypts with random IVs, authenticates tenant context and rejects known-zero keys', () => { const c = cipher('1'.repeat(64)), value = { fictional: true }; const a = c.seal(value, 'tenantA'); expect(c.seal(value, 'tenantA')).not.toBe(a); expect(c.open(a, 'tenantA')).toEqual(value); expect(() => c.open(a, 'tenantB')).toThrow(); expect(() => cipher('0'.repeat(64))).toThrow(); });
    it('rejects wrong MIME, oversize, corrupt base64 and active PDFs', () => { for (const [mime, b] of [['application/pdf', 'not a PDF'], ['text/plain', 'text'], ['application/pdf', '%PDF-/JavaScript']])
        expect(() => decode(mime!, Buffer.from(b!).toString('base64'))).toThrow(); expect(() => decode('image/png', '!')).toThrow(); expect(() => decode('image/png', Buffer.alloc(2097153).toString('base64'))).toThrow(); });
    it('saves and resumes from a new service instance using the same persisted repository', async () => { const { repo, service } = setup(), a = await create(service); const p = profile(); p.publicName = 'Fictional retained name'; await service.command(actor(), tenant, a.id, 'save', { version: a.version, profile: p, step: 'owners' }, randomUUID(), 'test'); const reloaded = await new OnboardingService(repo, async () => ({ methods: [], confirmed: false, accountUrl: '' })).get(actor(), tenant, a.id); expect(reloaded.profile.publicName).toBe(p.publicName); expect(reloaded.step).toBe('owners'); expect(repo.events.map(e => e.name)).toEqual(['application.created', 'application.save']); });
    it('deduplicates create and rejects stale concurrent edits without overwriting newer data', async () => { const { service, repo } = setup(), key = randomUUID(), p = profile(); const a = await service.command(actor(), tenant, undefined, 'create', { profile: p }, key, 'one'); const retry = await service.command(actor(), tenant, undefined, 'create', { profile: p }, key, 'two'); expect(retry.id).toBe(a.id); expect(repo.records.size).toBe(1); const body = { version: a.version, profile: p, step: 'tax' }; const results = await Promise.allSettled([service.command(actor(), tenant, a.id, 'save', body, randomUUID(), 'one'), service.command(actor(), tenant, a.id, 'save', body, randomUUID(), 'two')]); expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1); });
    it('denies cross-tenant and other-merchant reads and mutation, and LIVE use', async () => { const { service } = setup(), a = await create(service); await expect(service.get(actor(), 'ten_019a0000000270008000000000000002', a.id)).rejects.toThrow(); const other: Principal = { ...actor(), sub: randomUUID() }; await expect(service.get(other, tenant, a.id)).rejects.toThrow(); await expect(service.get({ ...actor(), environment: 'LIVE' }, tenant, a.id)).rejects.toThrow(); await expect(create(service, actor('ops.agent'))).rejects.toThrow(); });
    it('retains replaced and unrelated evidence; invalidates linked reuse and blocks approval', async () => { const { service, repo } = setup(); const a = await create(service); const raw = '%PDF-1.4\nfictional PAN'; let response = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'PAN:business', type: 'PAN_CARD', filename: 'pan.pdf', mime: 'application/pdf', content: Buffer.from(raw).toString('base64'), testDataOnly: true }, randomUUID(), 'upload'); const original = response.documents[0]!;
        response = await service.command(actor(), tenant, a.id, 'upload', { version: response.version, slot: 'BANK:business', type: 'CANCELLED_CHEQUE', filename: 'fictional-bank.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-fictional separate bank evidence').toString('base64'), testDataOnly: true }, randomUUID(), 'bank');
        const bankId = response.documents.find(d => d.slot === 'BANK:business')!.id; response = await service.command(actor(), tenant, a.id, 'reuse', { version: response.version, slot: 'PAN:' + a.profile.people[0]!.id, source: original.id }, randomUUID(), 'reuse'); expect(response.documents.filter(d => d.active)).toHaveLength(3); response = await service.command(actor(), tenant, a.id, 'upload', { version: response.version, slot: 'PAN:business', type: 'PAN_CARD', filename: 'corrected.pdf', mime: 'application/pdf', content: Buffer.from(raw + ' corrected').toString('base64'), testDataOnly: true }, randomUUID(), 'replace'); expect(response.documents.filter(d => d.active)).toHaveLength(2);expect(response.documents.find(d=>d.id===bankId)?.active).toBe(true); expect(response.documents).toHaveLength(4); expect(approvalIssues((await repo.get(tenant, a.id))!)).toBe(true); expect(JSON.stringify(response)).not.toContain('JVBER'); });
    it('blocks infected or scanner-unavailable evidence and wrong document categories', async () => { const repo = new MemoryRepository(), service = new OnboardingService(repo, async () => ({ methods: [], confirmed: false, accountUrl: '' }), async () => 'UNAVAILABLE'), a = await create(service); await expect(service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'PAN:business', type: 'PASSPORT', filename: 'x.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-test').toString('base64'), testDataOnly: true }, randomUUID(), 'test')).rejects.toThrow(); const updated = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'PAN:business', type: 'PAN_CARD', filename: 'x.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-test').toString('base64'), testDataOnly: true }, randomUUID(), 'test'); expect(updated.documents[0]?.scan).toBe('UNAVAILABLE'); await expect(service.command(actor(), tenant, a.id, 'submit', { version: updated.version, terms: TERMS, authority: true, accuracy: true, testDataOnly: true }, randomUUID(), 'test')).rejects.toThrow(); });
    it('prevents self-review and refuses approval without authoritative checks', async () => { const { service, repo } = setup(), a = await create(service); const stored = (await repo.get(tenant, a.id))!; stored.state = 'VERIFICATION_PENDING'; repo.records.set(tenant + a.id, stored); await expect(service.command(actor(), tenant, a.id, 'review', { version: a.version, decision: 'approve', reason: 'Fictional test decision' }, randomUUID(), 'test')).rejects.toThrow(); await expect(service.command(actor('compliance.officer'), tenant, a.id, 'review', { version: a.version, decision: 'approve', reason: 'Fictional test decision' }, randomUUID(), 'test')).rejects.toThrow(); });
    it('requires matching PAN and forbids treating a second distinct proof as reuse', () => { const p = profile(), r = requirements(p); const from = r.find(x => x.key === 'PAN:business')!, to = r.find(x => x.key === 'PAN:' + p.people[0]!.id)!; expect(reusable(p, from, to)).toBe(true); p.people[0]!.pan = 'ABCDE1234F'; expect(reusable(p, from, to)).toBe(false); expect(reusable(p, r.find(x => x.key === 'BUSINESS:business')!, r.find(x => x.key === 'BUSINESS_SECOND:business')!)).toBe(false); });
    it('binds approval to exact evidence, consent and authoritative results; never trusts an APPROVED label', () => { const p = profile(); const a: Application = { id: randomUUID(), tenant, owner: 'owner', legalEntity: 'cell', version: 1, state: 'APPROVED', profile: p, step: 'review', documents: [], checks: [], decisions: [], updated: new Date().toISOString() }; expect(approvalIssues(a)).toBe(true); a.binding = hash([p, [], {}]); expect(approvalIssues(a)).toBe(true); });
});
import request from 'supertest';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { FakeIdp, FakeAccounts, testConfig, ORIGIN, signIn } from './helpers.js';
describe('persisted onboarding HTTP authorization', () => {
    it('retires fixture KYB mutations in the actual application, while keeping the read-only historical screen', async () => {
        const { app } = createApp({ config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(), directory: new TestDirectory(), accounts: new FakeAccounts() });
        const agent = request.agent(app);
        await signIn(agent, 'merchant.owner');
        expect((await agent.post('/api/v1/screens/ZP-BRW-002/records').set('Origin', ORIGIN).send({ values: { businessName: 'Fake approval' } })).status).toBe(409);
        expect((await agent.get('/api/v1/onboarding/options')).status).toBe(200);
        expect((await agent.get('/api/v1/onboarding/applications?tenant=ten_019a0000000170008000000000000001')).status).toBe(503);
    });
    it('uses session identity, rejects spoofed scope and CSRF, persists drafts through actual routes', async () => {
        const { service } = setup();
        const { app } = createApp({ config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(), directory: new TestDirectory(), accounts: new FakeAccounts(), onboarding: service });
        expect((await request(app).get('/api/v1/onboarding/options')).status).toBe(401);
        const agent = request.agent(app);
        await signIn(agent, 'merchant.owner');
        expect((await agent.post('/api/v1/onboarding/applications?tenant=ten_019a0000000170008000000000000001').send({ profile: profile() })).status).toBe(403);
        expect((await agent.post('/api/v1/onboarding/applications?tenant=ten_019a0000000270008000000000000002').set('Origin', ORIGIN).set('X-Tenant-ID', 'ten_019a0000000170008000000000000001').set('Idempotency-Key', randomUUID()).send({ profile: profile() })).status).toBe(403);
        const response = await agent.post('/api/v1/onboarding/applications?tenant=ten_019a0000000170008000000000000001').set('Origin', ORIGIN).set('Idempotency-Key', randomUUID()).send({ profile: profile() });
        expect(response.status).toBe(201);
        expect(response.body.data.state).toBe('DRAFT');
        expect(response.body.data.paymentEligibility.liveEnabled).toBe(false);
        const saved = await agent.get('/api/v1/onboarding/applications/' + response.body.data.id + '?tenant=ten_019a0000000170008000000000000001');
        expect(saved.status).toBe(200);
        expect(saved.body.data.profile.legalName).toBe('Fictional Shoes');
        const activation = '/api/v1/onboarding/applications/' + response.body.data.id + '/activation';
        expect((await request(app).get(activation+'?tenant=ten_019a0000000170008000000000000001')).status).toBe(401);
        const readiness = await agent.get(activation+'?tenant=ten_019a0000000170008000000000000001'); expect(readiness.status).toBe(200);expect(readiness.body.data.eligible).toBe(false);
        expect((await agent.get(activation+'?tenant=ten_019a0000000270008000000000000002').set('X-Tenant-ID','ten_019a0000000170008000000000000001')).status).toBe(403);
        const other = request.agent(app);await signIn(other, 'merchant.ops');
        expect((await other.get(activation+'?tenant=ten_019a0000000170008000000000000001')).status).not.toBe(200);

    });
});
describe('additional KYC correction and recovery guards', () => {
    it('rejects idempotent replays after the actor loses the necessary legal-entity scope', async () => { const { service } = setup(), key = randomUUID(), p = profile(); await service.command(actor(), tenant, undefined, 'create', { profile: p }, key, 'one'); await expect(service.command({ ...actor(), scope: { ...actor().scope, legalEntityIds: [] } }, tenant, undefined, 'create', { profile: p }, key, 'two')).rejects.toThrow(); });
    it('preserves the original file while retrying an unavailable scanner without changing its content', async () => { const repo = new MemoryRepository(); let available = false; const service = new OnboardingService(repo, async () => ({ methods: [], confirmed: false, accountUrl: '' }), async () => available ? 'CLEAN' : 'UNAVAILABLE'); const a = await create(service); const uploaded = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'PAN:business', type: 'PAN_CARD', filename: 'fictional.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-fictional scanner fixture').toString('base64'), testDataOnly: true }, randomUUID(), 'upload'); available = true; const rescanned = await service.command(actor(), tenant, a.id, 'rescan', { version: uploaded.version, document: uploaded.documents[0]!.id }, randomUUID(), 'rescan'); expect(rescanned.documents).toHaveLength(1); expect(rescanned.documents[0]?.scan).toBe('CLEAN'); expect(rescanned.checks).toEqual([]); expect(rescanned.paymentEligibility.eligible).toBe(false); });
    it('requires explicit current-address confirmation for compatible OVD reuse', async () => { const { service } = setup(), a = await create(service); const person = a.profile.people[0]!; const uploaded = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'IDENTITY:' + person.id, type: 'PASSPORT', filename: 'fictional-passport.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-fictional passport fixture').toString('base64'), expiry: '2030-01-01', testDataOnly: true }, randomUUID(), 'upload'); const body = { version: uploaded.version, slot: 'ADDRESS:' + person.id, source: uploaded.documents[0]!.id }; await expect(service.command(actor(), tenant, a.id, 'reuse', body, randomUUID(), 'no-confirmation')).rejects.toThrow(); const linked = await service.command(actor(), tenant, a.id, 'reuse', { ...body, currentAddressMatches: true }, randomUUID(), 'explicit'); expect(linked.documents.find(d => d.slot === body.slot)?.type).toBe('GOVERNMENT_ADDRESS'); expect(linked.checks).toEqual([]); });
    it('blocks company submission without any declared natural owner or controller', () => { const p = profile('COMPANY'); p.people[0]!.roles = ['REPRESENTATIVE', 'DIRECTOR']; p.people[0]!.ownership = 0; expect(issues(p, true).some(i => i.message.includes('ultimate control'))).toBe(true); });
});

it('completes fictional submission, information request, partial replacement and resubmission without faking verification', async () => {
    const { service } = setup();
    let a = await create(service);
    const p = a.profile;
    for (const r of requirements(p)) {
        a = await service.command(actor(), tenant, a.id, 'upload', {
            version: a.version, slot: r.key, type: r.types[0], filename: r.key.split(':')[0] + '.pdf', mime: 'application/pdf',
            content: Buffer.from('%PDF-fictional complete-flow fixture ' + r.key).toString('base64'), expiry: r.key.startsWith('IDENTITY:') ? '2030-01-01' : undefined, testDataOnly: true,
        }, randomUUID(), 'complete-flow-upload');
    }
    a = await service.command(actor(), tenant, a.id, 'submit', { version: a.version, terms: TERMS, authority: true, accuracy: true, externalConsent: true, testDataOnly: true }, randomUUID(), 'submit');
    expect(a.state).toBe('VERIFICATION_PENDING');
    expect(a.checks.length).toBeGreaterThan(0);
    expect(a.checks.every(c => c.state === 'UNAVAILABLE' && c.source === 'NOT_CONNECTED')).toBe(true);
    expect(a.profile.pan).not.toBe(p.pan);
    expect(a.paymentEligibility.eligible).toBe(false);
    const corrected = a.documents.find(d => d.slot === 'PAN:business')!;
    const retained = a.documents.filter(d => d.id !== corrected.id).map(d => d.id);
    a = await service.command(actor('compliance.officer'), tenant, a.id, 'review', { version: a.version, decision: 'request_information', reason: 'Provide a clearer fictional business PAN document.', documents: [corrected.id] }, randomUUID(), 'request-information');
    expect(a.state).toBe('INFORMATION_REQUIRED');
    await expect(service.command(actor(), tenant, a.id, 'submit', { version: a.version, terms: TERMS, authority: true, accuracy: true, testDataOnly: true }, randomUUID(), 'premature-resubmit')).rejects.toThrow();
    a = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'PAN:business', type: 'PAN_CARD', filename: 'corrected-pan.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-fictional corrected PAN fixture').toString('base64'), testDataOnly: true }, randomUUID(), 'correction');
    expect(a.documents.find(d => d.id === corrected.id)?.active).toBe(false);
    expect(retained.every(id => a.documents.some(d => d.id === id && d.active))).toBe(true);
    a = await service.command(actor(), tenant, a.id, 'submit', { version: a.version, terms: TERMS, authority: true, accuracy: true, externalConsent: true, testDataOnly: true }, randomUUID(), 'resubmit');
    expect(a.state).toBe('VERIFICATION_PENDING');
    expect(a.checks.every(c => c.state !== 'PASSED')).toBe(true);
    await expect(service.command(actor('compliance.officer'), tenant, a.id, 'review', { version: a.version, decision: 'recommend', reason: 'This cannot override unavailable verification checks.' }, randomUUID(), 'unsafe-approval')).rejects.toThrow();
});

describe('review assignment, escalation and merchant confidentiality', () => {
    it('persists independent reviewer claim and blocks another reviewer taking over', async () => {
        const { service, repo } = setup(); const a = await create(service); const stored = repo.records.get(tenant + a.id)!; stored.state = 'VERIFICATION_PENDING'; stored.binding = 'fictional';
        const claimed = await service.command(actor('risk.analyst'), tenant, a.id, 'review', { version: a.version, decision: 'claim', reason: 'Claim fictional review case' }, randomUUID(), 'claim');
        expect(claimed.reviewAssignment?.actor).toBe(actor('risk.analyst').sub);
        await expect(service.command(actor('compliance.officer'), tenant, a.id, 'review', { version: claimed.version, decision: 'claim', reason: 'Attempt conflicting assignment' }, randomUUID(), 'claim-other')).rejects.toThrow();
        expect((await service.get(actor(), tenant, a.id)).reviewAssignment).toBeUndefined();
    });
    it('requires a different compliance officer to resolve escalation', async () => {
        const { service, repo } = setup(); const a = await create(service); repo.records.get(tenant + a.id)!.state = 'VERIFICATION_PENDING';
        const escalated = await service.command(actor('risk.analyst'), tenant, a.id, 'review', { version: a.version, decision: 'escalate', reason: 'Fictional internal escalation' }, randomUUID(), 'escalate');
        await expect(service.command(actor('risk.analyst'), tenant, a.id, 'review', { version: escalated.version, decision: 'resolve_escalation', reason: 'Cannot resolve own escalation' }, randomUUID(), 'resolve-self')).rejects.toThrow();
        expect((await service.get(actor(), tenant, a.id)).escalation).toBeUndefined();
        const resolved = await service.command(actor('compliance.officer'), tenant, a.id, 'review', { version: escalated.version, decision: 'resolve_escalation', reason: 'Independent fictional resolution' }, randomUUID(), 'resolve');
        expect(resolved.escalation?.resolvedBy).toBe(actor('compliance.officer').sub); expect(resolved.state).toBe('VERIFICATION_PENDING');
    });
    it('keeps internal notes in reviewer-only immutable history', async () => {
        const { service, repo } = setup(); const a = await create(service); repo.records.get(tenant + a.id)!.state = 'VERIFICATION_PENDING';
        await service.command(actor('compliance.officer'), tenant, a.id, 'review', { version: a.version, decision: 'note', reason: 'Fictional internal review note' }, randomUUID(), 'note');
        expect(JSON.stringify(await service.get(actor(), tenant, a.id))).not.toContain('Fictional internal review note');
        expect(JSON.stringify(await service.history(actor('compliance.officer'), tenant, a.id, 0))).toContain('Fictional internal review note');
        await expect(service.history(actor(), tenant, a.id, 0)).rejects.toThrow();
    });
});

it('blocks an approved-looking record that omits mandatory verification jobs', async () => {
    const { repo, service } = setup(); const created = await create(service); const a = repo.records.get(tenant + created.id)!;
    a.documents = requirements(a.profile).map(r => ({ id: randomUUID(), slot: r.key, type: r.types[0]!, filename: 'fictional.pdf', mime: 'application/pdf', hash: randomUUID(), content: '', scan: 'CLEAN', active: true, expiry: '2030-01-01', version: 1 }));
    a.consent = { actor: a.owner, version: 1, terms: TERMS, at: new Date().toISOString(), expiresAt: new Date(Date.now()+86400000).toISOString(), external: true };
    a.binding = hash([a.profile,a.documents.map(d=>[d.id,d.hash]),a.consent]);
    a.recommendation = { actor: 'fictional-independent-reviewer', binding: a.binding };
    a.checks = [{ id: randomUUID(),slot:'PAN:business',kind:'PAN',state:'PASSED',source:'PROVIDER_SANDBOX',reason:'synthetic contract only',binding:a.binding,reference:'fictional-reference',attempts:1 }];
    expect(approvalIssues(a)).toBe(true);
});

import { issuesForStep, onboardingSteps, countryPolicies } from '../src/onboarding/policy.js';
import { activationReadiness } from '../src/onboarding/service.js';
describe('reference onboarding server-side step and activation rules',()=>{
    it.each(entityTypes)('validates %s only against the relevant step without US defaults',entity=>{
        const p=profile(entity);p.pan='';p.bank.account='';p.support.email='';
        expect(issuesForStep(p,'tax').map(x=>x.path)).toContain('pan');expect(issuesForStep(p,'tax').some(x=>x.path.startsWith('bank'))).toBe(false);
        expect(issuesForStep(p,'bank').map(x=>x.path)).toContain('bank.account');expect(issuesForStep(p,'public').map(x=>x.path)).toContain('support.email');
        expect(JSON.stringify(issues(p,true))).not.toMatch(/SSN|EIN|25%/);expect(countryPolicies.filter(x=>x.available).map(x=>x.code)).toEqual(['IN','GB','US']);
    });
    it('supports explicit bank and documents steps while preserving old saved-step compatibility',async()=>{
        const {service}=setup();let a=await create(service);for(const step of ['bank','documents','extras','fraud','taxExtra','climate','review']){a=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:a.profile,step},randomUUID(),'steps');expect(a.step).toBe(step);}expect(onboardingSteps).toContain('fraud');
    });
    it('persists optional preferences without enabling services or financial capabilities',async()=>{
        const {service}=setup();let a=await create(service);
        const extraPreferences={fraud:'PLUS' as const,taxCategory:'Software' as const,climateBasisPoints:100 as const,deferClimate:true,thresholdMinor:'100000'};
        a=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:{...a.profile,extraPreferences},step:'climate'},randomUUID(),'extras');
        expect(a.profile.extraPreferences).toEqual(extraPreferences);
        expect(a.profile.extras).toEqual({fraud:'BASELINE',tax:false,climate:false});
        expect(a.paymentEligibility.eligible).toBe(false);expect(a.paymentEligibility.liveEnabled).toBe(false);
    });
    it('does not expose internal review information or create activation by selecting capabilities',async()=>{
        const {service}=setup();const a=await create(service,actor(),{...profile(),capabilities:['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER'],website:'https://fictional.example.test',sourceOfFunds:'Fictional trading revenue'});const ready=a.paymentEligibility;
        expect(ready.eligible).toBe(false);expect(ready.liveEnabled).toBe(false);expect(ready.capabilities).toHaveLength(3);expect(ready.capabilities.every(x=>x.activation==='RESTRICTED')).toBe(true);
        await expect(service.command(actor(),tenant,a.id,'activate',{version:a.version},randomUUID(),'cannot-activate')).rejects.toThrow();
    });
    it.each(['DRAFT','VERIFICATION_PENDING','INFORMATION_REQUIRED','UNDER_REVIEW','APPROVED','REJECTED','SUSPENDED'] as const)('keeps %s independently restricted without valid authoritative evidence',async state=>{
        const {repo,service}=setup();const view=await create(service);const a=repo.records.get(tenant+view.id)!;a.state=state;const ready=activationReadiness(a);expect(ready.eligible).toBe(false);expect(ready.kyc).toBe('NOT_VERIFIED');expect(ready.capabilities[0]?.activation).toBe('RESTRICTED');
    });
    it('keeps even a fully bound synthetic approval separate from financial authorisation',async()=>{
        const {repo,service}=setup();const created=await create(service);const a=repo.records.get(tenant+created.id)!;
        a.state='APPROVED';a.documents=requirements(a.profile).map(r=>({id:randomUUID(),slot:r.key,type:r.types[0]!,filename:'fictional.pdf',mime:'application/pdf',hash:randomUUID(),content:'',scan:'CLEAN',active:true,version:1}));
        a.consent={actor:a.owner,version:1,terms:TERMS,at:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),external:true};a.binding=hash([a.profile,a.documents.map(d=>[d.id,d.hash]),a.consent]);
        a.checks=requirements(a.profile).flatMap(r=>r.checks.map(kind=>({id:randomUUID(),slot:r.key,kind,state:'PASSED',source:'PROVIDER_SANDBOX',reason:'Synthetic contract double only',binding:a.binding!,reference:randomUUID(),attempts:1})));
        a.recommendation={actor:'fictional-risk-reviewer',binding:a.binding};a.decisions=[{actor:'fictional-compliance-reviewer',action:'approve',reason:'Synthetic independent contract only',version:2,binding:a.binding,at:new Date().toISOString()}];
        expect(approvalIssues(a)).toBe(false);const ready=activationReadiness(a);expect(ready.kyc).toBe('SANDBOX_APPROVED');expect(ready.capabilities[0]?.decision).toBe('APPROVED');expect(ready.eligible).toBe(false);expect(ready.settlement).toBe('NOT_ACTIVATED');
        a.documents[0]!.scan='INFECTED';expect(activationReadiness(a).kyc).toBe('NOT_VERIFIED');
    });
    it('requires all address fields when an optional public address is provided',()=>{const p=profile();p.support.address={line1:'',line2:'',city:'',region:'',postal:''};expect(issuesForStep(p,'public').filter(x=>x.path.startsWith('support.address'))).toHaveLength(4);});
});

describe('country tax drafts fail closed', () => {
 it.each([['CA','123456789'],['DE','FICTIONAL-TAX']])('persists %s tax drafts without substituting PAN or permitting submission', async (country, identifier) => {
  const {service,repo}=setup(); const value=profileSchema.parse({...profile(),country,pan:'',taxIdentifiers:{[country]:identifier}});
  const a=await create(service,actor(),value);
  const saved=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:value,step:'tax'},randomUUID(),'test');
  expect((await repo.get(tenant,a.id))?.profile.taxIdentifiers?.[country]).toBe(identifier);
  expect(saved.profile.pan).toBe(''); if(country==='DE')expect(requirements(value)).toEqual([]);else expect(requirements(value).every(r=>r.basis==='GLOBAL_COLLECTION_1:DRAFT_COLLECTION')).toBe(true);
  expect(approvalIssues({...((await repo.get(tenant,a.id)) as Application),state:'APPROVED'})).toBe(true);
  for(const action of ['submit','verify','review']) await expect(service.command(actor(),tenant,a.id,action,{version:saved.version},randomUUID(),'test')).rejects.toThrow(/draft saving only/);
 });
 it.each([['US','invalid'],['GB','123'],['CA','123']])('rejects invalid %s formats', (country,identifier)=>{
  const p=profileSchema.parse({...profile(),country,taxIdentifiers:{[country]:identifier}});
  expect(issues(p).some(x=>x.path==='taxIdentifiers.'+country)).toBe(true);
 });
 it('preserves India identifiers and per-country tax history',()=>{
  const p=profileSchema.parse({...profile(),taxIdentifiers:{US:'12-3456789',GB:'1234567890'}});
  expect(issues(p,true)).toEqual([]);expect(p.pan).toBe('ABCPV1234D');expect(p.taxIdentifiers?.US).toBe('12-3456789');
  expect(profileSchema.safeParse({...p,country:'ZZ'}).success).toBe(false);
 });
});

it.each(['SINGLE_MEMBER_LLC','MULTI_MEMBER_LLC'] as const)('retains %s in draft but blocks India verification and approval',async businessStructure=>{
 const {service,repo}=setup();const a=await create(service,actor(),{...profile('COMPANY'),businessStructure});
 const saved=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:a.profile,step:'businessType'},randomUUID(),'structure-test');
 expect((await repo.get(tenant,a.id))?.profile.businessStructure).toBe(businessStructure);expect(requirements(saved.profile)).toEqual([]);
 expect(issues(saved.profile,true).length).toBeGreaterThan(0);expect(approvalIssues({...((await repo.get(tenant,a.id)) as Application),state:'APPROVED'})).toBe(true);
 await expect(service.command(actor(),tenant,a.id,'submit',{version:saved.version},randomUUID(),'test')).rejects.toThrow(/draft saving only/);
});

it('accepts optional representative name parts and preserves legacy full names', () => {
 const legacy = profile();
 expect(profileSchema.parse(legacy).people[0]!.name).toBe('Fictional Person');
 expect(profileSchema.parse(legacy).people[0]!.nameParts).toBeUndefined();
 legacy.people[0]!.nameParts = { first: 'Fictional', last: 'Person' };
 const parsed = profileSchema.parse(legacy);
 expect(parsed.people[0]!.nameParts).toEqual({ first: 'Fictional', last: 'Person' });
 expect(issues(parsed, true)).toEqual(issues(profile(), true));
 expect(profileSchema.safeParse({ ...parsed, people: [{ ...parsed.people[0], nameParts: { first: 'x'.repeat(151), last: '' } }] }).success).toBe(false);
});

it('validates country-specific representative identity and declaration (SSN only for US businesses)',()=>{
 const p=profile();p.people[0]!.identityMethod='SSN_LAST4';p.people[0]!.ssnLast4='1234';
 expect(issues(p,true).some(i=>i.path.endsWith('.identityMethod'))).toBe(true);
 p.country='US';p.people[0]!.residenceCountry='US';
 expect(issues(p,true).some(i=>i.path.endsWith('.identityMethod'))).toBe(false);
 expect(profileSchema.safeParse({...p,people:[{...p.people[0],ssnLast4:'123456789'}]}).success).toBe(false);
 p.country='IN';p.people[0]!.identityMethod='GOVERNMENT_ID';p.people[0]!.residenceCountry='IN';p.people[0]!.owns25Percent=false;
 expect(issues(p,true).some(i=>i.path.endsWith('.ownership'))).toBe(true);
});

it('persists representative country and identity drafts, encrypts them and masks SSN in review',async()=>{
 const {repo,service}=setup();const a=await create(service);const p=profile();p.country='US';
 p.people[0]={...p.people[0]!,residenceCountry:'US',phoneCountry:'US',phone:'+12015550123',identityMethod:'SSN_LAST4',ssnLast4:'1234',owns25Percent:true};
 const saved=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:p,step:'representative'},randomUUID(),'fictional-identity-save');
 const resumed=await service.get(actor(),tenant,a.id);expect(resumed.profile.people[0]!.ssnLast4).toBe('1234');
 const c=cipher('11'.repeat(32));const envelope=c.seal(p,tenant+a.id);expect(envelope).not.toContain('1234');expect(c.open<Profile>(envelope,tenant+a.id)).toEqual(p);
 const raw=repo.records.get(tenant+a.id)!;const reviewed=service.view({...raw,state:'UNDER_REVIEW'},actor());expect(reviewed.profile.people[0]!.ssnLast4).toBe('••••');
 expect(approvalIssues(raw)).toBe(true);expect(saved.paymentEligibility.eligible).toBe(false);
});

it.each(['CA'])('collects %s fictional draft evidence without permitting verification or approval',async country=>{
 const {service,repo}=setup();const a=await create(service,actor(),profileSchema.parse({...profile(),country}));
 const result=await service.command(actor(),tenant,a.id,'upload',{version:a.version,slot:'BANK:business',type:'BANK_STATEMENT',filename:'fictional.pdf',mime:'application/pdf',content:Buffer.from('%PDF-1.4 fictional global bank').toString('base64'),testDataOnly:true},randomUUID(),'global-upload');
 expect(result.documents[0]?.scan).toBe('CLEAN');expect((await repo.get(tenant,a.id))?.documents).toHaveLength(1);
 expect(result.checks).toHaveLength(0);expect(approvalIssues((await repo.get(tenant,a.id))!)).toBe(true);
 await expect(service.command(actor(),tenant,a.id,'submit',{version:result.version},randomUUID(),'submit')).rejects.toThrow(/draft saving only/);
});

it('checks India CIN, LLPIN and Udyam formats without blocking a valid company', () => {
 expect(issues(profile('COMPANY'), true)).toEqual([]);
 expect(issues({ ...profile('COMPANY'), registration: 'FICTIONAL-REG' }, true).some(i => i.path === 'registration')).toBe(true);
 expect(issues({ ...profile('LLP'), registration: 'AAA1234' }, true).some(i => i.path === 'registration')).toBe(true);
 expect(issues({ ...profile('PARTNERSHIP'), registration: 'FICTIONAL-REG' }, true)).toEqual([]);
 expect(issues({ ...profile(), udyam: 'UDYAM-MH-12-1234567' }, true)).toEqual([]);
 expect(issues({ ...profile(), udyam: 'UDYAM-12' }, true).some(i => i.path === 'udyam')).toBe(true);
});

it.each(['US', 'GB'])('submits a complete fictional %s application for TEST review, like India', async country => {
 const { service } = setup();
 const base = profile('COMPANY'), us = country === 'US';
 const address = us ? { line1: '1 Fictional Way', line2: '', city: 'Test City', region: 'Delaware', postal: '19801' } : { line1: '1 Fictional Street', line2: '', city: 'London', region: '', postal: 'SW1A 1AA' };
 const phone = us ? '+12015550123' : '+442071234567';
 const value = profileSchema.parse({ ...base, country, pan: '', businessStructure: us ? 'PRIVATE_CORPORATION' : 'UK_LTD', stateOfFormation: us ? 'Delaware' : undefined,
  taxIdentifiers: { [country]: us ? '12-3456789' : '1234567890' }, registration: us ? '' : '12345678', pscConfirmed: us ? undefined : true, address, phone,
  support: { ...base.support, email: 'help@example.test' }, descriptor: 'FICTIONAL GOODS', capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false,
  people: [{ ...base.people[0]!, address, phone, residenceCountry: country, pan: '', roles: [...new Set([...base.people[0]!.roles, 'DIRECTOR', 'CONTROLLER'] as const)] }],
  bank: us ? { holder: 'Fictional Goods', account: '000123456789', ifsc: '', aba: '011000015', accountType: 'CHECKING', routingCountry: 'US' } : { holder: 'Fictional Goods', account: '12345678', ifsc: '', sortCode: '123456', routingCountry: 'GB' } });
 expect(issues(value, true)).toEqual([]);
 let a = await create(service, actor(), value);
 for (const r of requirements(value)) a = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: r.key, type: r.types[0], filename: r.key.split(':')[0] + '.pdf', mime: 'application/pdf',
  content: Buffer.from('%PDF-fictional ' + country + ' ' + r.key).toString('base64'), expiry: r.key.startsWith('IDENTITY:') ? '2030-01-01' : undefined, testDataOnly: true }, randomUUID(), 'local-upload');
 a = await service.command(actor(), tenant, a.id, 'submit', { version: a.version, terms: TERMS, authority: true, accuracy: true, externalConsent: true, testDataOnly: true }, randomUUID(), 'local-submit');
 expect(a.state).toBe('VERIFICATION_PENDING');
 expect(a.checks.length).toBeGreaterThan(0);
 expect(a.checks.every(c => c.state === 'UNAVAILABLE')).toBe(true); // no provider is connected: nothing is faked as passed
});
