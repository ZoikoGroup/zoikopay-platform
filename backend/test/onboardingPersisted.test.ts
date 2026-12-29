import { syntheticOcrMatches } from './ocrFixture.js';
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { profileSchema, issues, requirements, reusable, entityTypes, forCountry, TERMS, type Profile } from '../src/onboarding/policy.js';
import { countryRegistration } from '../src/onboarding/countryTax.js';
import { OnboardingService, approvalIssues, type Application } from '../src/onboarding/service.js';
import { cipher, hash, type Repository, type Event } from '../src/onboarding/repository.js';
import { decode } from '../src/onboarding/documents.js';
import { buildPrincipal, type Principal } from '../src/authorization/principal.js';
import { TEST_MEMBERSHIPS as DEV_MEMBERSHIPS, TestDirectory } from './memberships.js';
function actor(username = 'merchant.owner') { const m = DEV_MEMBERSHIPS.find(x => x.username === username)!; return buildPrincipal({ sub: m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m); }
function profile(entity: Profile['entity'] = 'SOLE_PROPRIETOR'): Profile { return profileSchema.parse({ country: 'IN', entity, legalName: 'Fictional Shoes', pan: 'ABC' + (({ COMPANY: 'C', LLP: 'F', PARTNERSHIP: 'F', TRUST: 'T' } as Record<string, string>)[entity] ?? 'P') + 'V1234D', gstApplies: false, gstin: '', registration: ['INDIVIDUAL', 'SOLE_PROPRIETOR'].includes(entity) ? '' : entity === 'COMPANY' ? 'U12345MH2020PTC123456' : entity === 'LLP' ? 'AAA-1234' : 'FICTIONAL-REG', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, operatingAddress: null, phone: '+919000000000', category: 'RETAIL', description: 'Fictional shoes', people: [{ id: randomUUID(), name: 'Fictional Person', email: 'person@example.test', phone: '+919000000000', dob: '1990-01-01', pan: 'ABCPV1234D', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, identityType: 'PASSPORT', identityReference: 'A1234567', ownership: entity === 'TRUST' ? 0 : 100, roles: entity === 'TRUST' ? ['REPRESENTATIVE', 'TRUSTEE', 'SETTLOR'] : ['REPRESENTATIVE', 'OWNER', ...(entity === 'COMPANY' ? ['DIRECTOR'] : ['PARTNERSHIP', 'LLP'].includes(entity) ? ['PARTNER'] : [])] }], support: { email: 'support@example.test', showPhone: false, address: null }, bank: { holder: 'Fictional Person', account: '0000000000', ifsc: 'ABCD0123456' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, beneficiaryClass: entity === 'TRUST' ? 'Fictional beneficiary class' : '', extras: { fraud: 'BASELINE', tax: false, climate: false }, descriptor: 'FICTIONAL SHOES' }); }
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
    it('accepts incomplete drafts but not incomplete submissions or unsupported jurisdictions', () => { const p = profile(); p.legalName = ''; p.pan = ''; p.people = []; expect(issues(p)).toEqual([]); expect(issues(p, true).length).toBeGreaterThan(0); const us = profileSchema.parse({ ...p, country: 'US', address: { line1: '4600 Silver Hill Rd', line2: '', city: 'Suitland', region: 'Maryland', postal: '20746' } }); expect(issues(us)).toEqual([]); expect(issues(us,true).some(i=>i.path==='country')).toBe(false); const ca = profileSchema.parse({ ...p, country: 'CA' }); expect(issues(ca,true).some(i=>i.path==='country')).toBe(true); });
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
        expect(JSON.stringify(issues(p,true))).not.toMatch(/SSN|EIN|25%/);expect(countryPolicies.filter(x=>x.available).map(x=>x.code)).toEqual(['IN']);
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
        syntheticOcrMatches(a);expect(approvalIssues(a)).toBe(false);const ready=activationReadiness(a);expect(ready.kyc).toBe('SANDBOX_APPROVED');expect(ready.capabilities[0]?.decision).toBe('APPROVED');expect(ready.eligible).toBe(false);expect(ready.settlement).toBe('NOT_ACTIVATED');
        a.documents[0]!.scan='INFECTED';expect(activationReadiness(a).kyc).toBe('NOT_VERIFIED');
    });
    it('requires all address fields when an optional public address is provided',()=>{const p=profile();p.support.address={line1:'',line2:'',city:'',region:'',postal:''};expect(issuesForStep(p,'public').filter(x=>x.path.startsWith('support.address'))).toHaveLength(4);});
});

describe('country tax drafts fail closed', () => {
 it.each([['US','12-3456789'],['GB','1234567890'],['CA','123456789'],['DE','FICTIONAL-TAX']])('persists %s tax drafts without substituting PAN or permitting submission', async (country, identifier) => {
  const {service,repo}=setup(); const value=profileSchema.parse({...profile(),country,pan:'',taxIdentifiers:{[country]:identifier},bank:{...profile().bank,account:({US:'123456789',GB:'12345678',CA:'1234567'} as Record<string,string>)[country]??profile().bank.account}});
  const a=await create(service,actor(),value);
  const saved=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:value,step:'tax'},randomUUID(),'test');
  expect((await repo.get(tenant,a.id))?.profile.taxIdentifiers?.[country]).toBe(identifier);
  expect(saved.profile.pan).toBe(''); expect(requirements(value).every(r=>r.basis==='GLOBAL_COLLECTION_1:DRAFT_COLLECTION')).toBe(true);
  expect(approvalIssues({...((await repo.get(tenant,a.id)) as Application),state:'APPROVED'})).toBe(true);
  // US and GB submission is open in TEST (lead approved); the other countries stay draft only.
  for(const action of ['submit','verify','review']) { const run=service.command(actor(),tenant,a.id,action,{version:saved.version},randomUUID(),'test'); if(country==='US'||country==='GB') await expect(run).rejects.not.toThrow(/draft saving only/); else await expect(run).rejects.toThrow(/draft saving only/); }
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

it('validates country-specific representative identity and declaration without authorising US verification',()=>{
 const p=profile();p.people[0]!.identityMethod='SSN_LAST4';p.people[0]!.ssnLast4='1234';
 expect(issues(p,true).some(i=>i.path.endsWith('.identityMethod'))).toBe(true);
 p.country='US';p.people[0]!.residenceCountry='US';
 expect(issues(p,true).some(i=>i.path==='country')).toBe(false);
 expect(issues({...p,country:'CA'},true).some(i=>i.path==='country')).toBe(true);
 expect(profileSchema.safeParse({...p,people:[{...p.people[0],ssnLast4:'123456789'}]}).success).toBe(false);
 p.country='IN';p.people[0]!.identityMethod='GOVERNMENT_ID';p.people[0]!.residenceCountry='IN';p.people[0]!.owns25Percent=false;
 expect(issues(p,true).some(i=>i.path.endsWith('.ownership'))).toBe(true);
});

it('persists representative country and identity drafts, encrypts them and masks SSN in review',async()=>{
 const {repo,service}=setup();const a=await create(service);const p=profile();p.country='US';p.address={ line1: '4600 Silver Hill Rd', line2: '', city: 'Suitland', region: 'Maryland', postal: '20746' };
 p.people[0]={...p.people[0]!,address:{ line1: '4600 Silver Hill Rd', line2: '', city: 'Suitland', region: 'Maryland', postal: '20746' },residenceCountry:'US',phoneCountry:'US',phone:'+12015550123',identityMethod:'SSN_LAST4',ssnLast4:'1234',owns25Percent:true};
 const saved=await service.command(actor(),tenant,a.id,'save',{version:a.version,profile:p,step:'representative'},randomUUID(),'fictional-identity-save');
 const resumed=await service.get(actor(),tenant,a.id);expect(resumed.profile.people[0]!.ssnLast4).toBe('1234');
 const c=cipher('11'.repeat(32));const envelope=c.seal(p,tenant+a.id);expect(envelope).not.toContain('1234');expect(c.open<Profile>(envelope,tenant+a.id)).toEqual(p);
 const raw=repo.records.get(tenant+a.id)!;const reviewed=service.view({...raw,state:'UNDER_REVIEW'},actor());expect(reviewed.profile.people[0]!.ssnLast4).toBe('••••');
 expect(approvalIssues(raw)).toBe(true);expect(saved.paymentEligibility.eligible).toBe(false);
});

it.each(['US','GB','CA'])('collects %s fictional draft evidence without permitting verification or approval',async country=>{
 const {service,repo}=setup();const a=await create(service,actor(),profileSchema.parse({...profile(),country}));
 const result=await service.command(actor(),tenant,a.id,'upload',{version:a.version,slot:'BANK:business',type:'BANK_STATEMENT',filename:'fictional.pdf',mime:'application/pdf',content:Buffer.from('%PDF-1.4 fictional global bank').toString('base64'),testDataOnly:true},randomUUID(),'global-upload');
 expect(result.documents[0]?.scan).toBe('CLEAN');expect((await repo.get(tenant,a.id))?.documents).toHaveLength(1);
 expect(result.checks).toHaveLength(0);expect(approvalIssues((await repo.get(tenant,a.id))!)).toBe(true);
 const submit=service.command(actor(),tenant,a.id,'submit',{version:result.version},randomUUID(),'submit');
 if(country==='US'||country==='GB') await expect(submit).rejects.not.toThrow(/draft saving only/); else await expect(submit).rejects.toThrow(/draft saving only/);
});

describe('country-specific information and documents', () => {
 it('labels and format-checks registration identifiers by country and legal structure', () => {
  expect(countryRegistration('IN','COMPANY').label).toBe('Corporate Identification Number (CIN)');
  expect(countryRegistration('IN','LLP').label).toBe('LLP Identification Number (LLPIN)');
  expect(countryRegistration('GB','COMPANY').label).toBe('Company registration number (CRN)');
  expect(countryRegistration('DE','COMPANY').label).toBe('Commercial register number (HRA/HRB and register court)');
  expect(countryRegistration('AQ','COMPANY').label).toBe('Business registration number');
  const bad = (country:string, entity:Profile['entity'], registration:string) => issues(profileSchema.parse({...profile(entity),country,registration,pan:country==='IN'?'ABCPV1234D':''})).some(x=>x.path==='registration');
  expect(bad('IN','COMPANY','FICTIONAL-REG')).toBe(true); expect(bad('IN','COMPANY','U12345MH2020PTC123456')).toBe(false);
  expect(bad('IN','LLP','AAA1234')).toBe(true); expect(bad('IN','LLP','AAA-1234')).toBe(false);
  expect(bad('GB','COMPANY','1234')).toBe(true); expect(bad('GB','COMPANY','SC123456')).toBe(false); expect(bad('GB','COMPANY','R0000123')).toBe(false); expect(bad('GB','COMPANY','12345678')).toBe(false);
  const utr = (value:string) => issues(profileSchema.parse({...profile(),country:'GB',pan:'',bank:{...profile().bank,ifsc:'',account:''},taxIdentifiers:{GB:value}})).some(x=>x.path==='taxIdentifiers.GB');
  expect(utr('1234567890')).toBe(false); expect(utr('1231234567890')).toBe(true); expect(utr('12345678901')).toBe(true);
  expect(bad('DE','COMPANY','HRB 12345')).toBe(false);
 });
 it('names country-specific documents without inventing requirements for unsupported countries', () => {
  expect(requirements(profile('COMPANY')).find(r=>r.key==='BUSINESS:business')?.name).toBe('Certificate of incorporation (CIN)');
  expect(requirements(profile('LLP')).find(r=>r.key==='BUSINESS:business')?.name).toBe('LLP certificate of incorporation (LLPIN)');
  expect(requirements(profile()).some(r=>r.key==='PAN:business')).toBe(true);
  const us = profileSchema.parse({...profile('COMPANY'),country:'US',pan:'',registration:''});
  expect(requirements(us).find(r=>r.key==='TAX:business')?.name).toBe('IRS EIN confirmation letter (CP 575 or 147C)');
  expect(requirements(us).some(r=>r.key.startsWith('PAN:'))).toBe(false);
  expect(requirements(profileSchema.parse({...profile('COMPANY'),country:'GB',pan:'',registration:''})).find(r=>r.key==='TAX:business')?.name).toBe('HMRC letter showing your UTR');
  const baseline = requirements(profileSchema.parse({...profile(),country:'AQ',pan:''}));
  expect(baseline.find(r=>r.key==='TAX:business')?.name).toBe('Tax registration document'); expect(baseline.some(r=>r.key.startsWith('PAN:'))).toBe(false);
 });
 it('accepts masked Aadhaar for India only and never the full number', () => {
  const withId = (country:string, identityType:string, identityReference:string) => { const p = profile(); p.country = country; if (country!=='IN') p.pan=''; p.people[0] = {...p.people[0]!, identityType: identityType as never, identityReference, pan: country==='IN'?p.people[0]!.pan:''}; return issues(p).filter(x=>x.path.endsWith('identityReference')||x.path.endsWith('identityType')); };
  expect(withId('IN','AADHAAR','1234')).toEqual([]);
  expect(withId('IN','AADHAAR','123412341234')[0]?.message).toMatch(/last 4 digits of Aadhaar/);
  expect(withId('IN','PASSPORT','FICTIONAL')[0]?.message).toMatch(/Indian passport/);
  expect(withId('IN','VOTER_ID','ABC1234567')).toEqual([]);
  expect(withId('IN','VOTER_ID','UP/12/345/123456')).toEqual([]); // legacy EPIC formats remain valid documents
  expect(withId('US','AADHAAR','1234').some(x=>x.path.endsWith('identityType'))).toBe(true);
 });
 it('checks domestic account number formats for configured countries only', () => {
  const account = (country:string, value:string) => issues(profileSchema.parse({...profile(),country,pan:'',bank:{...profile().bank,ifsc:'',account:value}})).some(x=>x.path==='bank.account');
  expect(account('GB','1234567')).toBe(true); expect(account('GB','12345678')).toBe(false);
  expect(account('US','123')).toBe(true); expect(account('US','123456789')).toBe(false);
  expect(account('CA','123456')).toBe(true); expect(account('CA','1234567')).toBe(false);
  expect(account('FR','anything')).toBe(false);
 });
 it('drops details that only apply to the previous country and keeps new-country entries', () => {
  const india = profileSchema.parse({...profile(),gstApplies:true,gstin:'36ABCPV1234D1Z5',taxIdentifiers:{IN:'x'}});
  india.people[0] = {...india.people[0]!, identityType:'AADHAAR', identityReference:'1234'};
  const us = forCountry({...india,country:'US',taxIdentifiers:{...india.taxIdentifiers,US:'12-3456789'},bank:{...india.bank,aba:'011000015'}}, india);
  expect([us.pan,us.gstin,us.gstApplies,us.bank.ifsc,us.people[0]?.pan,us.bank.account,us.address.line1,us.people[0]?.address.line1]).toEqual(['','',false,'','','','','']);
  expect(us.taxIdentifiers).toEqual({US:'12-3456789'}); expect(us.bank.aba).toBe('011000015');
  expect(us.people[0]?.identityType).toBe('OTHER'); expect(us.people[0]?.identityReference).toBe('');
  expect(us.bank.holder).toBe(india.bank.holder); expect(us.legalName).toBe(india.legalName);
  const typed = forCountry({...india,country:'GB',address:{...india.address,line1:'1 Fictional Street',postal:'SW1A 1AA'}}, india);
  expect(typed.address.line1).toBe('1 Fictional Street');
  expect(forCountry(india, india)).toEqual(india);
 });
 it('deactivates evidence from the previous country on save and keeps it in history', async () => {
  const { service, repo } = setup(); const a = await create(service);
  const uploaded = await service.command(actor(), tenant, a.id, 'upload', { version: a.version, slot: 'BANK:business', type: 'CANCELLED_CHEQUE', filename: 'bank.pdf', mime: 'application/pdf', content: Buffer.from('%PDF-fictional bank evidence').toString('base64'), testDataOnly: true }, randomUUID(), 'bank');
  expect(uploaded.documents.filter(d=>d.active)).toHaveLength(1);
  const gb = profileSchema.parse({...uploaded.profile,country:'GB'});
  const saved = await service.command(actor(), tenant, a.id, 'save', { version: uploaded.version, profile: gb, step: 'businessType' }, randomUUID(), 'country');
  const stored = await repo.get(tenant, a.id);
  expect(stored?.documents).toHaveLength(1); expect(stored?.documents.some(d=>d.active)).toBe(false);
  expect(saved.profile.country).toBe('GB'); expect(stored?.profile.pan).toBe(''); expect(stored?.profile.bank.ifsc).toBe(''); expect(stored?.profile.bank.account).toBe('');
  expect(requirements(stored!.profile).some(r=>r.key==='BANK:business')).toBe(true);
  await expect(service.command(actor(), tenant, a.id, 'reuse', { version: saved.version, slot: 'BANK:business', source: uploaded.documents[0]!.id }, randomUUID(), 'reuse')).rejects.toThrow();
  const back = await service.command(actor(), tenant, a.id, 'save', { version: saved.version, profile: profileSchema.parse({...saved.profile,country:'IN'}), step: 'businessType' }, randomUUID(), 'back');
  expect(back.documents.some(d=>d.active)).toBe(false);
 });
 it('preserves a historical 13-digit UK UTR until its owner explicitly corrects it', async () => {
  const { service, repo } = setup(); const a = await create(service);
  const stored = (await repo.get(tenant, a.id))!; stored.profile = {...stored.profile,country:'GB',pan:'',taxIdentifiers:{GB:'1231234567890'},bank:{...stored.profile.bank,ifsc:'',account:''}};
  repo.records.set(tenant+a.id,stored);
  const resumed = await service.command(actor(),tenant,a.id,'save',{version:stored.version,profile:stored.profile,step:'bank'},randomUUID(),'utr-resume');
  expect(resumed.profile.taxIdentifiers?.GB).toBe('1231234567890');
  expect(resumed.issues.some(x=>x.path==='taxIdentifiers.GB')).toBe(true);
  await expect(service.command(actor(),tenant,a.id,'save',{version:resumed.version,profile:{...resumed.profile,taxIdentifiers:{GB:'9991234567890'}},step:'tax'},randomUUID(),'utr-invalid')).rejects.toThrow();
  await expect(service.command(actor(),tenant,a.id,'submit',{version:resumed.version},randomUUID(),'utr-submit')).rejects.toThrow();
  const corrected = await service.command(actor(),tenant,a.id,'save',{version:resumed.version,profile:{...resumed.profile,taxIdentifiers:{GB:'0123456789'}},step:'tax'},randomUUID(),'utr-correct');
  expect(corrected.profile.taxIdentifiers?.GB).toBe('0123456789');
  expect(corrected.issues.some(x=>x.path==='taxIdentifiers.GB')).toBe(false);
 });
 it('keeps an outdated pre-existing draft saveable and navigable but blocks submission until corrected', async () => {
  const { service, repo } = setup(); const a = await create(service, actor(), profile('COMPANY'));
  const stored = (await repo.get(tenant, a.id))!; stored.profile.registration = 'FICTIONAL-REG'; repo.records.set(tenant + a.id, stored);
  const resumed = await service.command(actor(), tenant, a.id, 'save', { version: stored.version, profile: stored.profile, step: 'bank' }, randomUUID(), 'resume');
  expect(resumed.step).toBe('bank'); expect(resumed.issues.some(x=>x.path==='registration')).toBe(true);
  await expect(service.command(actor(), tenant, a.id, 'save', { version: resumed.version, profile: {...resumed.profile,registration:'STILL-WRONG'}, step: 'tax' }, randomUUID(), 'wrong')).rejects.toThrow(/Correct the highlighted fields/);
  await expect(service.command(actor(), tenant, a.id, 'submit', { version: resumed.version }, randomUUID(), 'submit')).rejects.toThrow();
  const fixed = await service.command(actor(), tenant, a.id, 'save', { version: resumed.version, profile: {...resumed.profile,registration:'U12345MH2020PTC123456'}, step: 'tax' }, randomUUID(), 'fixed');
  expect(fixed.issues.some(x=>x.path==='registration')).toBe(false);
 });
});
describe('worldwide verification HTTP surface (registry v3, no provider configured)', () => {
    const t = 'ten_019a0000000170008000000000000001';
    it('shows separate decisions with payments never enabled, keeps metrics reviewer-only, and refuses unsigned provider callbacks', async () => {
        const { service } = setup();
        const { app } = createApp({ config: testConfig, log: pino({ level: 'silent' }), idp: new FakeIdp(), directory: new TestDirectory(), accounts: new FakeAccounts(), onboarding: service });
        const agent = request.agent(app); await signIn(agent, 'merchant.owner');
        const created = await agent.post('/api/v1/onboarding/applications?tenant=' + t).set('Origin', ORIGIN).set('Idempotency-Key', randomUUID()).send({ profile: profile() });
        expect(created.status).toBe(201);
        expect(created.body.data.verification).toMatchObject({ registry: 'v3', merchantApproved: false, paymentsEnabled: false });
        const read = await agent.get('/api/v1/onboarding/applications/' + created.body.data.id + '?tenant=' + t);
        expect(read.body.data.verification.paymentsEnabled).toBe(false);
        expect((await agent.get('/api/v1/onboarding/verification/metrics?tenant=' + t)).status).toBe(403);
        const reviewerAgent = request.agent(app); await signIn(reviewerAgent, 'compliance.officer');
        const metrics = await reviewerAgent.get('/api/v1/onboarding/verification/metrics?tenant=' + t);
        expect(metrics.status).toBe(200);
        expect(metrics.body.data.evidence).toBe('STORED_TEST_APPLICATIONS_ONLY');
        expect(metrics.body.data.target.achieved).toBe(false);
        expect(metrics.body.data.falseApprovalRate).toBeNull();
        expect(JSON.stringify(metrics.body)).not.toMatch(/Fictional Shoes/);
        for (const path of ['veriff', 'sumsub']) {
            const forged = await request(app).post('/api/v1/onboarding/providers/' + path + '/callback').set('content-type', 'application/json').set('x-hmac-signature', '0'.repeat(64)).send(JSON.stringify({ verification: { id: randomUUID(), vendorData: 'x' } }));
            expect(forged.status).toBe(503);
        }
    });
});

// Explicit synthetic OCR/scanner doubles: no genuine provider or document authenticity claim.
describe('persisted upload OCR guards',()=>{
 it('persists value-free mismatch evidence without adding authoritative checks',async()=>{
  const repo=new MemoryRepository();const service=new OnboardingService(repo,async()=>({methods:[],confirmed:false,accountUrl:''}),async()=> 'CLEAN',undefined,undefined,undefined,{extract:async()=>({language:'en',pages:1,lines:[{text:'Name: Fictional Person',confidence:1},{text:'PAN: ABCPV1234E',confidence:1}]})});
  const a=await create(service);const out=await service.command(actor(),tenant,a.id,'upload',{version:a.version,slot:'PAN:business',type:'PAN_CARD',filename:'fictional.pdf',mime:'application/pdf',content:Buffer.from('%PDF-synthetic OCR test').toString('base64'),testDataOnly:true},randomUUID(),'ocr-upload');
  expect(out.documents[0]?.ocr?.status).toBe('MISMATCH');expect(out.checks).toEqual([]);expect(out.paymentEligibility.eligible).toBe(false);
  expect(JSON.stringify(out.documents[0]?.ocr)).not.toContain('ABCPV1234E');
 });
 it('refuses OCR-detected Aadhaar content and never persists the prohibited upload',async()=>{
  const repo=new MemoryRepository();const service=new OnboardingService(repo,async()=>({methods:[],confirmed:false,accountUrl:''}),async()=> 'CLEAN',undefined,undefined,undefined,{extract:async()=>({language:'en',pages:1,lines:[{text:'AADHAAR',confidence:1}]})});
  const a=await create(service);await expect(service.command(actor(),tenant,a.id,'upload',{version:a.version,slot:'PAN:business',type:'PAN_CARD',filename:'fictional.pdf',mime:'application/pdf',content:Buffer.from('%PDF-synthetic OCR privacy test').toString('base64'),testDataOnly:true},randomUUID(),'ocr-privacy')).rejects.toThrow('prohibited identity');
  expect((await repo.get(tenant,a.id))?.documents).toHaveLength(0);
 });
});

// End-to-end service state machine in a disposable memory repository. All scanner/OCR/provider passes below
// are explicitly synthetic test fixtures, never results from an external account or a real merchant.
it('completes isolated merchant submission and two-independent-reviewer approval only after every required fixture check',async()=>{
 const {repo,service}=setup();let response=await create(service);
 for(const req of requirements(response.profile)) response=await service.command(actor(),tenant,response.id,'upload',{version:response.version,slot:req.key,type:req.types[0],filename:'isolated-'+req.key.split(':')[0]+'.pdf',mime:'application/pdf',content:Buffer.from('%PDF-isolated workflow '+req.key).toString('base64'),expiry:req.key.startsWith('IDENTITY:')?'2099-01-01':undefined,testDataOnly:true},randomUUID(),'isolated-upload');
 response=await service.command(actor(),tenant,response.id,'submit',{version:response.version,terms:TERMS,authority:true,accuracy:true,externalConsent:true,testDataOnly:true},randomUUID(),'isolated-submit');
 const stored=(await repo.get(tenant,response.id))!;expect(stored.state).toBe('VERIFICATION_PENDING');expect(stored.checks.every(c=>c.state==='UNAVAILABLE')).toBe(true);
 syntheticOcrMatches(stored);repo.records.set(tenant+stored.id,stored);
 const review=async(who:ReturnType<typeof actor>,decision:string)=>{const current=(await repo.get(tenant,stored.id))!;return service.command(who,tenant,stored.id,'review',{version:current.version,decision,reason:'Explicit isolated synthetic acceptance fixture'},randomUUID(),'isolated-review')};
 await review(actor('risk.analyst'),'claim');
 await expect(review(actor('risk.analyst'),'recommend')).rejects.toThrow(); // OCR alone cannot recommend/approve.
 let current=(await repo.get(tenant,stored.id))!;
 // Test-only stand-ins permit exercising the success branch. No live service configuration is modified.
 current.checks=current.checks.map(c=>({...c,state:'PASSED',source:'PROVIDER_SANDBOX',reference:'ISOLATED-FIXTURE-NOT-REAL',binding:current.binding!}));repo.records.set(tenant+current.id,current);
 await expect(review(actor(),'approve')).rejects.toThrow();
 await review(actor('risk.analyst'),'recommend');
 await expect(review(actor('risk.analyst'),'approve')).rejects.toThrow();
 const approved=await review(actor('compliance.officer'),'approve');
 expect(approved.state).toBe('APPROVED');expect(approved.paymentEligibility.liveEnabled).toBe(false);expect(approved.paymentEligibility.eligible).toBe(false);
 current=(await repo.get(tenant,stored.id))!;expect(current.recommendation?.actor).not.toBe(current.decisions.at(-1)?.actor);
});
