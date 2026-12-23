import { syntheticOcrMatches } from './ocrFixture.js';
import { describe, it, expect } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countries } from '../src/onboarding/countries.js';
import { COVERAGE_VERSION, checkKinds, providerCoverage } from '../src/onboarding/verificationCoverage.js';
import { COVERAGE_VERSION_2, COVERAGE_2_APPROVAL, SUPERSESSIONS, providerCoverage2, routeFor } from '../src/onboarding/verificationCoverage2.js';
import { DEFAULT_GOVERNANCE, NEVER_MANUAL, loadGovernance, manualPolicyFor, providerGate, type Governance } from '../src/onboarding/verificationGate.js';
import { profileSchema, requirements, TERMS, type Profile } from '../src/onboarding/policy.js';
import { OnboardingService, approvalIssues, type Application } from '../src/onboarding/service.js';
import { hash, type Repository, type Event } from '../src/onboarding/repository.js';
import { buildPrincipal, type Principal } from '../src/authorization/principal.js';
import { TEST_MEMBERSHIPS } from './memberships.js';
import { fixture } from './verificationFixture.js';
import { CashfreeRuntime, cashfreeConfiguration, type CashfreeGateway } from '../src/onboarding/cashfree.js';

/** SHA-256 of the owner-approved Phase 1 registry (identical in the Phase 1 and pre-Phase-2 backup manifests). */
const PHASE_1_APPROVED_SHA256 = 'af4965c14767939fdd046a6e8e86c41032e0b683198dfce1f680da2eca017e05';
const req = (row: string, entity?: string) => ({ row, entity });
const scoped = (id: string, scope?: string[]): Governance => ({ ...DEFAULT_GOVERNANCE, manualPolicies: [{ id, kind: 'BUSINESS', countries: ['IN'], status: 'APPROVED', approvalReference: 'FICTIONAL-COMPLIANCE-REF', approvedBy: 'Fictional Compliance Head', approvedAt: '2026-12-15', ...(scope ? { scope } : {}) }] });

describe('registry version 2 preserves and supersedes version 1', () => {
    it('leaves the approved Phase 1 registry byte-for-byte unchanged', async () => {
        const bytes = await readFile(new URL('../src/onboarding/verificationCoverage.ts', import.meta.url));
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(PHASE_1_APPROVED_SHA256);
        expect(COVERAGE_VERSION).toBe('PROVIDER_COVERAGE_1');
        expect(COVERAGE_2_APPROVAL).toMatchObject({ decision: 'B5', supersedes: 'PROVIDER_COVERAGE_1' });
    });
    it('supersedes only Indian business evidence without a confirmed endpoint', () => {
        expect(SUPERSESSIONS.map(s => s.id)).toEqual(['IN_BUSINESS_LLPIN', 'IN_BUSINESS_PARTNERSHIP', 'IN_BUSINESS_SOLE_PROPRIETOR', 'IN_BUSINESS_TRUST', 'IN_CONSTITUTION']);
        for (const s of SUPERSESSIONS) expect(s).toMatchObject({ country: 'IN', kind: 'BUSINESS', route: 'REVIEWER_ONLY', manualEligibility: 'SUBJECT_TO_COMPLIANCE_APPROVAL' });
    });
    it.each([
        ['BUSINESS', 'COMPANY', 'AUTOMATED', 'CASHFREE_SECUREID', undefined],
        ['BUSINESS', 'LLP', 'REVIEWER_ONLY', null, 'IN_BUSINESS_LLPIN'],
        ['BUSINESS', 'PARTNERSHIP', 'REVIEWER_ONLY', null, 'IN_BUSINESS_PARTNERSHIP'],
        ['BUSINESS', 'SOLE_PROPRIETOR', 'REVIEWER_ONLY', null, 'IN_BUSINESS_SOLE_PROPRIETOR'],
        ['BUSINESS_SECOND', 'SOLE_PROPRIETOR', 'REVIEWER_ONLY', null, 'IN_BUSINESS_SOLE_PROPRIETOR'],
        ['BUSINESS', 'TRUST', 'REVIEWER_ONLY', null, 'IN_BUSINESS_TRUST'],
        ['CONSTITUTION', 'COMPANY', 'REVIEWER_ONLY', null, 'IN_CONSTITUTION'],
        ['CONSTITUTION', 'LLP', 'REVIEWER_ONLY', null, 'IN_CONSTITUTION'],
    ])('India %s row for %s routes to %s', (row, entity, route, provider, supersession) => {
        const r = routeFor('IN', 'BUSINESS', req(row, entity));
        expect(r).toMatchObject({ route, provider, version: supersession ? COVERAGE_VERSION_2 : COVERAGE_VERSION });
        expect(r?.supersession).toBe(supersession);
    });
    it('falls back to version 1 without a requirement context (manual review stays refused)', () => {
        expect(routeFor('IN', 'BUSINESS')).toMatchObject({ route: 'AUTOMATED', provider: 'CASHFREE_SECUREID', version: COVERAGE_VERSION });
        expect(manualPolicyFor('IN', 'BUSINESS', scoped('X_MANUAL', ['IN_CONSTITUTION']))).toEqual({ reason: 'provider_check_required' });
    });
    it('is identical to version 1 for every other country, check and row', () => {
        const rows = ['BUSINESS', 'BUSINESS_SECOND', 'CONSTITUTION', 'TAX', 'IDENTITY', 'ADDRESS', 'BANK'];
        for (const { code } of countries) {
            const base = providerCoverage(code), v2 = providerCoverage2(code);
            expect(v2.checks).toEqual(base.checks); expect(v2.registryVersion).toBe(COVERAGE_VERSION_2);
            if (code !== 'IN') expect(v2.supersessions).toEqual([]);
            for (const kind of checkKinds) for (const row of rows) for (const entity of ['COMPANY', 'LLP', 'PARTNERSHIP', 'SOLE_PROPRIETOR', 'TRUST', 'INDIVIDUAL']) {
                const r = routeFor(code, kind, req(row, entity)), b = base.checks.find(c => c.kind === kind);
                if (code === 'IN' && kind === 'BUSINESS' && r?.supersession) continue;
                expect(r ? { route: r.route, provider: r.provider } : undefined).toEqual(b ? { route: b.route, provider: b.provider } : undefined);
            }
        }
        expect(providerCoverage2('IN').supersessions).toHaveLength(5);
    });
    it('never supersedes identity, sanctions, document, address, PAN, GST or bank anywhere', () => {
        for (const kind of ['IDENTITY', 'SANCTIONS', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'PAN', 'GST', 'BANK'])
            for (const row of ['BUSINESS', 'CONSTITUTION', 'IDENTITY', 'PAN', 'GST', 'BANK', 'ADDRESS']) expect(routeFor('IN', kind, req(row, 'LLP'))?.supersession).toBeUndefined();
        expect(NEVER_MANUAL).toEqual(['SANCTIONS', 'IDENTITY', 'DOCUMENT_AUTHENTICITY', 'PAN', 'GST']);
    });
});

describe('gate and manual policy under version 2', () => {
    it('keeps company CIN on Cashfree and refuses Cashfree for superseded rows', () => {
        expect(providerGate('CASHFREE_SECUREID', 'BUSINESS', { country: 'IN', requirement: req('BUSINESS', 'COMPANY') }).allowed).toBe(true);
        for (const [row, entity] of [['BUSINESS', 'LLP'], ['BUSINESS', 'PARTNERSHIP'], ['BUSINESS_SECOND', 'SOLE_PROPRIETOR'], ['CONSTITUTION', 'COMPANY']])
            expect(providerGate('CASHFREE_SECUREID', 'BUSINESS', { country: 'IN', requirement: req(row!, entity) })).toEqual({ allowed: false, reason: 'superseded_to_reviewer_only' });
    });
    it('makes superseded rows eligible only under a Compliance policy that names them', () => {
        const llp = req('BUSINESS', 'LLP');
        expect(manualPolicyFor('IN', 'BUSINESS', DEFAULT_GOVERNANCE, llp)).toEqual({ reason: 'manual_policy_not_approved' });
        expect(manualPolicyFor('IN', 'BUSINESS', scoped('IN_BUSINESS_ANY'), llp)).toEqual({ reason: 'manual_policy_not_approved' });
        expect(manualPolicyFor('IN', 'BUSINESS', scoped('IN_CONSTITUTION_ONLY', ['IN_CONSTITUTION']), llp)).toEqual({ reason: 'manual_policy_not_approved' });
        expect(manualPolicyFor('IN', 'BUSINESS', scoped('IN_LLPIN_REVIEW', ['IN_BUSINESS_LLPIN']), llp)).toHaveProperty('policy.id', 'IN_LLPIN_REVIEW');
        expect(manualPolicyFor('IN', 'BUSINESS', scoped('IN_LLPIN_REVIEW', ['IN_BUSINESS_LLPIN']), req('BUSINESS', 'COMPANY'))).toEqual({ reason: 'provider_check_required' });
        const disabled = scoped('IN_LLPIN_REVIEW', ['IN_BUSINESS_LLPIN']); (disabled.manualPolicies[0] as { status: string }).status = 'DISABLED';
        expect(manualPolicyFor('IN', 'BUSINESS', disabled, llp)).toEqual({ reason: 'manual_policy_not_approved' });
        const withRestriction: Governance = { ...scoped('IN_LLPIN_REVIEW', ['IN_BUSINESS_LLPIN']), restrictions: { ...DEFAULT_GOVERNANCE.restrictions, IN: { level: 'BLOCK_VERIFICATION', reason: 'Fictional block', source: 'https://example.test/', asOf: '2026-12-15', review: 'PENDING_COMPLIANCE_REVIEW' } } };
        expect(manualPolicyFor('IN', 'BUSINESS', withRestriction, llp)).toEqual({ reason: 'jurisdiction_blocked' });
    });
    it('refuses mandatory kinds as manual even with an approved file', () => {
        for (const kind of NEVER_MANUAL) expect('policy' in manualPolicyFor('IN', kind, DEFAULT_GOVERNANCE, req('IDENTITY', 'LLP'))).toBe(false);
    });
    it('validates policy scope and mandatory kinds when loading a governance file', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'zoiko-governance2-'));
        try {
            const base = { version: 'GOV-2', reviewedBy: 'Fictional Compliance', reviewedAt: '2026-12-15', approvalReference: 'FICTIONAL-COMPLIANCE-REF', restrictions: {}, eddLevels: ['ENHANCED_DUE_DILIGENCE'] };
            const policy = { id: 'IN_LLPIN_REVIEW', kind: 'BUSINESS', countries: ['IN'], status: 'APPROVED', approvalReference: 'FICTIONAL-REF-0001', approvedBy: 'Fictional', approvedAt: '2026-12-15' };
            let n = 0; const load = async (manualPolicies: unknown[]) => { const f = join(dir, 'g' + n++ + '.json'); await writeFile(f, JSON.stringify({ ...base, manualPolicies }), { mode: 0o600 }); return loadGovernance(f); };
            expect((await load([{ ...policy, scope: ['IN_BUSINESS_LLPIN'] }])).manualPolicies[0]?.scope).toEqual(['IN_BUSINESS_LLPIN']);
            await expect(load([{ ...policy, scope: ['NOT_A_SUPERSESSION'] }])).rejects.toThrow();
            await expect(load([{ ...policy, kind: 'OWNERSHIP', scope: ['IN_BUSINESS_LLPIN'] }])).rejects.toThrow('scope');
            await expect(load([{ ...policy, countries: ['IN', 'GB'], scope: ['IN_BUSINESS_LLPIN'] }])).rejects.toThrow('scope');
            for (const kind of ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'PAN', 'GST']) await expect(load([{ ...policy, kind }])).rejects.toThrow('never');
        } finally { await rm(dir, { recursive: true }); }
    });
    it('sends no LLP registration to Cashfree through the worker', async () => {
        const s = fixture('IN'), app = structuredClone(s.get());
        app.profile = profileSchema.parse({ ...app.profile, entity: 'LLP', registration: 'AAA-1234', legalName: 'Fictional LLP' });
        app.checks = [{ id: randomUUID(), kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', binding: 'bound', attempts: 0, reason: 'unavailable' }];
        s.set(app);
        const calls: string[] = [];
        const gateway: CashfreeGateway = { config: cashfreeConfiguration.parse({ environment: 'sandbox', clientIdFile: '/f/id', clientSecretFile: '/f/s', tenants: ['fictional'], approvedFictionalApplications: [s.id], policyApprovalReference: 'FICTIONAL-POLICY-APPROVAL', checks: ['BUSINESS'], apiVersion: '2024-12-01', ipAllowlistConfirmed: { confirmedBy: 'fictional', confirmedAt: '2026-12-15' } }), webhookSecret: 'fictional-cashfree-secret-only', request: async (_m, p) => { calls.push(p); return {}; } };
        const results = await new CashfreeRuntime(s.repo, undefined, gateway).verifyChecks('fictional', s.id);
        expect(calls).toEqual([]); expect(results[0]).toMatchObject({ outcome: 'UNAVAILABLE', reason: 'superseded_to_reviewer_only' });
        expect(s.get().checks[0]).toMatchObject({ state: 'UNAVAILABLE', source: 'NOT_CONNECTED' });
    });
});

/** Fictional end-to-end: an Indian LLP whose LLPIN check is closed by an approved, scoped manual procedure. */
function actor(username: string): Principal { const m = TEST_MEMBERSHIPS.find(x => x.username === username)!; return buildPrincipal({ sub: m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m); }
const owner = actor('merchant.owner'), risk = actor('risk.analyst'), compliance = actor('compliance.officer');
const tenant = 'ten_019a0000000170008000000000000001';
function llp(): Application {
    const p: Profile = profileSchema.parse({ country: 'IN', entity: 'LLP', legalName: 'Fictional LLP', pan: 'ABCFV1234D', gstApplies: false, gstin: '', registration: 'AAA-1234', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, operatingAddress: null, phone: '+919000000000', category: 'RETAIL', description: 'Fictional', people: [{ id: randomUUID(), name: 'Fictional Partner', email: 'p@example.test', phone: '+919000000000', dob: '1990-01-01', pan: 'ABCPV1234D', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, identityType: 'PASSPORT', identityReference: 'A1234567', ownership: 100, roles: ['REPRESENTATIVE', 'OWNER', 'PARTNER'] }], support: { email: 's@example.test', showPhone: false, address: null }, bank: { holder: 'Fictional LLP', account: '0000000000', ifsc: 'ABCD0123456' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, beneficiaryClass: '', extras: { fraud: 'BASELINE', tax: false, climate: false }, descriptor: 'FICTIONAL LLP' });
    const documents = requirements(p).map((r, i) => ({ id: randomUUID(), slot: r.key, type: r.types[0]!, filename: 'f' + i + '.pdf', mime: 'application/pdf', hash: 'h' + i, content: 'JVBERi0=', scan: 'CLEAN' as const, active: true, version: 1, ...(r.types[0] === 'PASSPORT' ? { expiry: '2099-01-01' } : {}) }));
    const consent = { actor: 'owner', version: 1, terms: TERMS, at: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), external: true };
    const binding = hash([p, documents.map(d => [d.id, d.hash]), consent]);
    const checks = requirements(p).flatMap(r => r.checks.map(kind => ({ id: randomUUID(), slot: r.key, kind, state: 'PASSED' as const, source: 'PROVIDER_SANDBOX' as const, reference: 'fictional-ref', reason: 'fixture', binding, attempts: 1 })));
    const a: Application = { id: randomUUID(), tenant, legalEntity: owner.scope.legalEntityIds[0]!, owner: owner.sub, version: 3, state: 'UNDER_REVIEW', profile: p, step: 'review', documents, checks, consent, binding, decisions: [], updated: new Date().toISOString() }; syntheticOcrMatches(a); return a;
}
class MemoryRepository implements Repository {
    records = new Map<string, Application>(); events: Event[] = [];
    async list(t: string) { return [...this.records.values()].filter(a => a.tenant === t).map(a => structuredClone(a)); }
    async get(t: string, id: string) { return structuredClone(this.records.get(t + id)); }
    async command(t: string, _a: string, _k: string, _d: string, id: string, _r: string, change: (a: Application | undefined) => Promise<{ app: Application; event: Event }>) { const c = await change(await this.get(t, id)); this.records.set(t + c.app.id, structuredClone(c.app)); this.events.push(c.event); return c.app; }
    async history() { return []; }
}
describe('controlled manual review of a superseded row (fictional)', () => {
    it('closes the LLPIN check only with a scoped policy and independent confirmation; CIN-style provider checks are untouched', async () => {
        const a = llp(), c = a.checks.find(x => x.slot === 'BUSINESS:business')!; c.state = 'UNAVAILABLE'; c.source = 'NOT_CONNECTED'; delete c.reference;
        const evidence = [a.documents.find(d => d.slot === 'BUSINESS:business')!.id];
        const run = async (g: Governance) => { const repo = new MemoryRepository(); repo.records.set(tenant + a.id, structuredClone(a)); return { repo, s: new OnboardingService(repo, async () => ({ methods: ['otp'], confirmed: true, accountUrl: '' }), async () => 'CLEAN', undefined, undefined, g) }; };
        const body = (v: number, extra: Record<string, unknown>) => ({ version: v, reason: 'Fictional reviewer reasoning for the record', ...extra });
        const unscoped = await run(scoped('IN_BUSINESS_ANY'));
        await expect(unscoped.s.command(risk, tenant, a.id, 'review', body(a.version, { decision: 'manual_review', check: c.id, outcome: 'PASSED', evidence }), randomUUID(), 't')).rejects.toThrow('manual_policy_not_approved');
        const g = scoped('IN_LLPIN_REVIEW', ['IN_BUSINESS_LLPIN']), ok = await run(g);
        const first = await ok.s.command(risk, tenant, a.id, 'review', body(a.version, { decision: 'manual_review', check: c.id, outcome: 'PASSED', evidence }), randomUUID(), 't');
        await ok.s.command(compliance, tenant, a.id, 'review', body(first.version, { decision: 'manual_review_confirm', check: c.id }), randomUUID(), 't');
        const stored = (await ok.repo.get(tenant, a.id))!;
        expect(stored.checks.find(x => x.id === c.id)).toMatchObject({ state: 'PASSED', source: 'MANUAL_REVIEW', manual: { policy: 'IN_LLPIN_REVIEW', confirmedBy: compliance.sub } });
        expect(approvalIssues({ ...stored, recommendation: { actor: risk.sub, binding: stored.binding! } }, g)).toBe(false);
        expect(approvalIssues({ ...stored, recommendation: { actor: risk.sub, binding: stored.binding! } }, DEFAULT_GOVERNANCE)).toBe(true);
        // Sanctions, identity and PAN for the same LLP stay provider-only.
        for (const kind of ['SANCTIONS', 'IDENTITY', 'PAN']) { const k = stored.checks.find(x => x.kind === kind)!; expect('policy' in manualPolicyFor('IN', kind, g, { row: k.slot.split(':')[0]!, entity: 'LLP' })).toBe(false); }
    });
});
