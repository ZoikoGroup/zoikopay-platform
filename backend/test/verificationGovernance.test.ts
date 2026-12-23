import { syntheticOcrMatches } from './ocrFixture.js';
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { profileSchema, requirements, TERMS, type Profile } from '../src/onboarding/policy.js';
import { OnboardingService, approvalIssues, activationReadiness, manualResultValid, restrictionIssues, type Application } from '../src/onboarding/service.js';
import { hash, type Repository, type Event } from '../src/onboarding/repository.js';
import { buildPrincipal, type Principal } from '../src/authorization/principal.js';
import { TEST_MEMBERSHIPS } from './memberships.js';
import { countries } from '../src/onboarding/countries.js';
import { DEFAULT_RESTRICTIONS, PROVIDERS, providerCoverage, requiredChecks } from '../src/onboarding/verificationCoverage.js';
import { DEFAULT_GOVERNANCE, loadGovernance, manualPolicyFor, providerGate, restrictionRequiresEdd, type Governance } from '../src/onboarding/verificationGate.js';
import { supportsVerification } from '../src/onboarding/policy.js';

/** Fictional data and contract doubles only. No result here is genuine verification evidence. */
function actor(username: string): Principal { const m = TEST_MEMBERSHIPS.find(x => x.username === username)!; return buildPrincipal({ sub: m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m); }
const owner = actor('merchant.owner'), risk = actor('risk.analyst'), compliance = actor('compliance.officer');
const secondCompliance: Principal = { ...compliance, sub: randomUUID() };
const tenant = 'ten_019a0000000170008000000000000001';
function profile(): Profile {
    return profileSchema.parse({ country: 'IN', entity: 'COMPANY', legalName: 'Fictional Shoes', pan: 'ABCCV1234D', gstApplies: false, gstin: '', registration: 'U12345MH2020PTC123456', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, operatingAddress: null, phone: '+919000000000', category: 'RETAIL', description: 'Fictional shoes', people: [{ id: randomUUID(), name: 'Fictional Person', email: 'person@example.test', phone: '+919000000000', dob: '1990-01-01', pan: 'ABCPV1234D', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, identityType: 'PASSPORT', identityReference: 'A1234567', ownership: 100, roles: ['REPRESENTATIVE', 'OWNER', 'DIRECTOR'] }], support: { email: 'support@example.test', showPhone: false, address: null }, bank: { holder: 'Fictional Person', account: '0000000000', ifsc: 'ABCD0123456' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, beneficiaryClass: '', extras: { fraud: 'BASELINE', tax: false, climate: false }, descriptor: 'FICTIONAL SHOES' });
}
/** An application whose every check is a fictional provider-sandbox pass, bound to its exact evidence and consent. */
function approvable(p = profile()): Application {
    const documents = requirements(p).map((r, i) => ({ id: randomUUID(), slot: r.key, type: r.types[0]!, filename: 'f' + i + '.pdf', mime: 'application/pdf', hash: 'h' + i, content: 'JVBERi0=', scan: 'CLEAN' as const, active: true, version: 1, ...(r.types[0] === 'PASSPORT' ? { expiry: '2099-01-01' } : {}) }));
    const consent = { actor: 'owner', version: 1, terms: TERMS, at: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), external: true };
    const binding = hash([p, documents.map(d => [d.id, d.hash]), consent]);
    const checks = requirements(p).flatMap(r => r.checks.map(kind => ({ id: randomUUID(), slot: r.key, kind, state: 'PASSED' as const, source: 'PROVIDER_SANDBOX' as const, reference: 'fictional-ref', reason: 'fixture', binding, attempts: 1 })));
    const a: Application = { id: randomUUID(), tenant, legalEntity: owner.scope.legalEntityIds[0]!, owner: owner.sub, version: 3, state: 'UNDER_REVIEW', profile: p, step: 'review', documents, checks, consent, binding, recommendation: { actor: risk.sub, binding }, decisions: [], updated: new Date().toISOString() }; syntheticOcrMatches(a); return a;
}
const approved = (reference = 'COMPLIANCE-REF-0001'): Governance => ({ ...DEFAULT_GOVERNANCE, manualPolicies: [{ id: 'IN_OWNERSHIP_MANUAL', kind: 'OWNERSHIP', countries: ['IN'], status: 'APPROVED', approvalReference: reference, approvedBy: 'Fictional Compliance Head', approvedAt: '2026-12-15' }, { id: 'IN_EDD_MANUAL', kind: 'EDD', countries: ['IN'], status: 'APPROVED', approvalReference: reference, approvedBy: 'Fictional Compliance Head', approvedAt: '2026-12-15' }] });
class MemoryRepository implements Repository {
    records = new Map<string, Application>(); events: Event[] = [];
    async list(t: string) { return [...this.records.values()].filter(a => a.tenant === t).map(a => structuredClone(a)); }
    async get(t: string, id: string) { return structuredClone(this.records.get(t + id)); }
    async command(t: string, _actor: string, _key: string, _digest: string, id: string, _r: string, change: (a: Application | undefined) => Promise<{ app: Application; event: Event }>) { const changed = await change(await this.get(t, id)); this.records.set(t + changed.app.id, structuredClone(changed.app)); this.events.push(changed.event); return changed.app; }
    async history() { return this.events.map(e => ({ event: e.name, detail: e.detail })); }
}
function service(app: Application, governance: Governance = DEFAULT_GOVERNANCE) {
    const repo = new MemoryRepository(); repo.records.set(tenant + app.id, structuredClone(app));
    return { repo, s: new OnboardingService(repo, async () => ({ methods: ['otp'], confirmed: true, accountUrl: '' }), async () => 'CLEAN', undefined, undefined, governance) };
}
const review = (s: OnboardingService, p: Principal, a: Application, body: Record<string, unknown>) => s.command(p, tenant, a.id, 'review', { version: a.version, reason: 'Fictional reviewer reasoning for the record', ...body }, randomUUID(), 'gov');

describe('registry applied to all 249 countries', () => {
    it('has a gate decision and required checks for every country, KP/IR blocked and India never Sumsub', () => {
        expect(countries).toHaveLength(249);
        for (const { code } of countries) {
            const coverage = providerCoverage(code);
            expect(coverage.checks.map(c => c.kind)).toEqual(requiredChecks(code));
            expect(coverage.verificationAvailable).toBe(false);
            for (const c of coverage.checks) {
                const sumsub = providerGate('SUMSUB', c.kind, { country: code }), cashfree = providerGate('CASHFREE_SECUREID', c.kind, { country: code });
                if (['KP', 'IR'].includes(code)) { expect(sumsub).toEqual({ allowed: false, reason: 'jurisdiction_blocked' }); expect(cashfree.allowed).toBe(false); continue; }
                expect(sumsub.allowed).toBe(c.provider === 'SUMSUB');
                expect(cashfree.allowed).toBe(c.provider === 'CASHFREE_SECUREID');
                expect(providerGate('CKYCR', c.kind, { country: code }).allowed).toBe(false);
            }
            expect(providerGate('SUMSUB', 'IDENTITY', { country: 'IN' })).toEqual({ allowed: false, reason: 'provider_excluded_for_country' });
            expect(manualPolicyFor(code, 'SANCTIONS', approved())).toEqual({ reason: 'sanctions_never_manual' });
            expect(manualPolicyFor(code, 'OWNERSHIP')).not.toHaveProperty('policy');
        }
    });
    it('keeps submission India-only and Cashfree India-only', () => {
        const allowed = countries.filter(c => supportsVerification(profileSchema.parse({ ...profile(), country: c.code }))).map(c => c.code);
        expect(allowed).toEqual(['IN']);
        for (const { code } of countries) if (code !== 'IN') expect(providerGate('CASHFREE_SECUREID', 'PAN', { country: code }).allowed).toBe(false);
    });
    it('refuses a provider for a person resident in a blocked or ineligible country', () => {
        expect(providerGate('CASHFREE_SECUREID', 'IDENTITY', { country: 'IN', residence: 'IR' })).toEqual({ allowed: false, reason: 'jurisdiction_blocked' });
        expect(providerGate('SUMSUB', 'IDENTITY', { country: 'GB', residence: 'IN' })).toEqual({ allowed: false, reason: 'provider_excluded_for_residence' });
        expect(providerGate('SUMSUB', 'IDENTITY', { country: 'GB', residence: 'DE' }).allowed).toBe(true);
    });
});

describe('configurable restrictions and EDD', () => {
    it('defaults: KP/IR block, MM requires EDD, monitoring alone does not', () => {
        expect(DEFAULT_GOVERNANCE.restrictionsReview.status).toBe('PENDING_COMPLIANCE_REVIEW');
        expect(restrictionRequiresEdd('MM')).toBe(true); expect(restrictionRequiresEdd('VE')).toBe(false); expect(restrictionRequiresEdd('GB')).toBe(false);
        expect(DEFAULT_RESTRICTIONS.KP?.level).toBe('BLOCK_VERIFICATION');
    });
    it('loads a private Compliance file, refuses sanctions policies and always keeps KP/IR blocked', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'zoiko-governance-'));
        try {
            const file = (body: unknown, mode = 0o600) => writeFile(join(dir, 'g.json'), JSON.stringify(body), { mode });
            const base = { version: 'GOV-1', reviewedBy: 'Fictional Compliance', reviewedAt: '2026-12-15', approvalReference: 'FICTIONAL-COMPLIANCE-REF', restrictions: { VE: { level: 'ENHANCED_DUE_DILIGENCE', reason: 'Fictional review outcome', source: 'https://www.fatf-gafi.org/', asOf: '2026-12-15' } }, eddLevels: ['ENHANCED_DUE_DILIGENCE'], manualPolicies: [] };
            await file(base); const g = await loadGovernance(join(dir, 'g.json'));
            expect(restrictionRequiresEdd('VE', g)).toBe(true); expect(g.restrictions.KP?.level).toBe('BLOCK_VERIFICATION'); expect(g.restrictions.IR?.level).toBe('BLOCK_VERIFICATION');
            expect(g.restrictionsReview).toEqual({ status: 'COMPLIANCE_APPROVED', reference: 'FICTIONAL-COMPLIANCE-REF' });
            await file({ ...base, restrictions: { KP: { level: 'INCREASED_MONITORING', reason: 'Attempted downgrade', source: 'https://example.test/', asOf: '2026-12-15' } } });
            expect((await loadGovernance(join(dir, 'g.json'))).restrictions.KP?.level).toBe('BLOCK_VERIFICATION');
            await file({ ...base, manualPolicies: [{ id: 'SANCTIONS_MANUAL', kind: 'SANCTIONS', countries: ['IN'], status: 'APPROVED', approvalReference: 'FICTIONAL-REF-0001', approvedBy: 'Fictional', approvedAt: '2026-12-15' }] });
            await expect(loadGovernance(join(dir, 'g.json'))).rejects.toThrow('Sanctions');
            await writeFile(join(dir, 'loose.json'), JSON.stringify(base), { mode: 0o644 }); await expect(loadGovernance(join(dir, 'loose.json'))).rejects.toThrow();
            await file({ ...base, restrictions: { ZZ: base.restrictions.VE } }); await expect(loadGovernance(join(dir, 'g.json'))).rejects.toThrow();
            expect(await loadGovernance(undefined)).toBe(DEFAULT_GOVERNANCE);
        } finally { await rm(dir, { recursive: true }); }
    });
    it('blocks approval for a blocked residence and for missing restriction-driven EDD', () => {
        const a = approvable(); expect(approvalIssues(a)).toBe(false);
        const blocked = approvable(); blocked.profile.people[0]!.residenceCountry = 'KP';
        expect(restrictionIssues(blocked).blocked).toBe(true); expect(approvalIssues(blocked)).toBe(true);
        const g: Governance = { ...DEFAULT_GOVERNANCE, restrictions: { ...DEFAULT_RESTRICTIONS, IN: { level: 'ENHANCED_DUE_DILIGENCE', reason: 'Fictional test restriction', source: 'https://example.test/', asOf: '2026-12-15', review: 'PENDING_COMPLIANCE_REVIEW' } } };
        expect(restrictionIssues(a, g).eddMissing).toBe(true); expect(approvalIssues(a, g)).toBe(true);
    });
    it('refuses to start verification for a blocked residence and preserves the draft', async () => {
        const a = approvable(); a.state = 'DRAFT'; a.profile.people[0]!.residenceCountry = 'IR';
        const { s, repo } = service(a);
        await expect(s.command(owner, tenant, a.id, 'submit', { version: a.version, terms: TERMS, authority: true, accuracy: true, testDataOnly: true, externalConsent: true }, randomUUID(), 'gov')).rejects.toThrow();
        expect((await repo.get(tenant, a.id))!.state).toBe('DRAFT');
    });
});

describe('controlled manual review', () => {
    function withManualOwnership() { const a = approvable(); const c = a.checks.find(x => x.kind === 'OWNERSHIP')!; c.state = 'UNAVAILABLE'; c.source = 'NOT_CONNECTED'; delete c.reference; a.recommendation = undefined; return { a, c }; }
    it('is disabled until Compliance approves a policy', async () => {
        const { a, c } = withManualOwnership(), { s } = service(a);
        await expect(review(s, risk, a, { decision: 'manual_review', check: c.id, outcome: 'PASSED', evidence: [a.documents[0]!.id] })).rejects.toThrow('manual_policy_not_approved');
    });
    it('needs evidence, a reviewer and a different compliance officer; then counts toward approval', async () => {
        const { a, c } = withManualOwnership(), g = approved(), { s, repo } = service(a, g);
        const ownership = a.documents.find(d => d.slot === 'OWNERSHIP:business')!.id;
        await expect(review(s, risk, a, { decision: 'manual_review', check: c.id, outcome: 'PASSED', evidence: [] })).rejects.toThrow('evidence');
        await expect(review(s, owner, a, { decision: 'manual_review', check: c.id, outcome: 'PASSED', evidence: [ownership] })).rejects.toThrow();
        const current = await review(s, risk, a, { decision: 'manual_review', check: c.id, outcome: 'PASSED', evidence: [ownership] });
        let stored = (await repo.get(tenant, a.id))!;
        expect(stored.checks.find(x => x.id === c.id)).toMatchObject({ state: 'PENDING', source: 'MANUAL_REVIEW', manual: { by: risk.sub, policy: 'IN_OWNERSHIP_MANUAL', evidence: [ownership] } });
        expect(approvalIssues({ ...stored, recommendation: { actor: risk.sub, binding: stored.binding! } }, g)).toBe(true);
        await expect(review(s, risk, { ...a, version: current.version }, { decision: 'manual_review_confirm', check: c.id })).rejects.toThrow('different compliance officer');
        await review(s, compliance, { ...a, version: current.version }, { decision: 'manual_review_confirm', check: c.id });
        stored = (await repo.get(tenant, a.id))!;
        expect(stored.checks.find(x => x.id === c.id)).toMatchObject({ state: 'PASSED', reason: 'manual_review_confirmed', manual: { confirmedBy: compliance.sub } });
        expect(approvalIssues({ ...stored, recommendation: { actor: risk.sub, binding: stored.binding! } }, g)).toBe(false);
        // The same record is not authoritative once Compliance withdraws the policy.
        expect(approvalIssues({ ...stored, recommendation: { actor: risk.sub, binding: stored.binding! } }, DEFAULT_GOVERNANCE)).toBe(true);
        expect(repo.events.map(e => e.name)).toEqual(['review.manual_review', 'review.manual_review_confirm']);
        expect(repo.events[0]!.detail).toMatchObject({ kind: 'OWNERSHIP', outcome: 'PASSED', policy: 'IN_OWNERSHIP_MANUAL' });
    });
    it('never replaces sanctions, provider-covered or provider-failed checks', async () => {
        const g = approved(), a = approvable(), { s } = service(a, g), ev = [a.documents[0]!.id];
        const sanctions = a.checks.find(x => x.kind === 'SANCTIONS')!; sanctions.state = 'UNAVAILABLE';
        const { s: s2 } = service(a, g);
        await expect(review(s2, risk, a, { decision: 'manual_review', check: sanctions.id, outcome: 'PASSED', evidence: ev })).rejects.toThrow('sanctions_never_manual');
        const pan = a.checks.find(x => x.kind === 'PAN')!;
        await expect(review(s, risk, a, { decision: 'manual_review', check: pan.id, outcome: 'PASSED', evidence: ev })).rejects.toThrow('mandatory_check_never_manual');
        const bank = a.checks.find(x => x.kind === 'BANK')!;
        await expect(review(s, risk, a, { decision: 'manual_review', check: bank.id, outcome: 'PASSED', evidence: ev })).rejects.toThrow('provider_check_required');
        const edd = approvable(); const e = edd.checks.find(x => x.kind === 'OWNERSHIP')!; e.state = 'FAILED';
        const { s: s3 } = service(edd, g);
        await expect(review(s3, risk, edd, { decision: 'manual_review', check: e.id, outcome: 'PASSED', evidence: ev })).rejects.toThrow('Provider results');
    });
    it('a manual record that self-confirms or cites withdrawn evidence never counts', () => {
        const { a, c } = withManualOwnership(), g = approved();
        c.source = 'MANUAL_REVIEW'; c.state = 'PASSED';
        c.manual = { policy: 'IN_OWNERSHIP_MANUAL', approvalReference: 'x', outcome: 'PASSED', evidence: [a.documents[0]!.id], reason: 'r', by: risk.sub, at: '', binding: a.binding!, confirmedBy: risk.sub };
        expect(manualResultValid(a, c, g)).toBe(false);
        c.manual.confirmedBy = secondCompliance.sub; expect(manualResultValid(a, c, g)).toBe(true);
        a.documents[0]!.active = false; expect(manualResultValid(a, c, g)).toBe(false);
    });
});

describe('payment activation stays restricted', () => {
    it('reports TEST, live disabled and not activated even after independent approval', () => {
        const a = approvable(); a.state = 'APPROVED'; a.decisions = [{ actor: compliance.sub, action: 'approve', reason: 'fixture', version: 3, binding: a.binding!, at: '' }];
        const r = activationReadiness(a);
        expect(r).toMatchObject({ environment: 'TEST', liveEnabled: false, eligible: false, kyc: 'SANDBOX_APPROVED', settlement: 'NOT_ACTIVATED' });
        expect(r.capabilities.every(c => c.activation === 'RESTRICTED' && c.providerAuthorised === false)).toBe(true);
        a.decisions = [{ actor: risk.sub, action: 'approve', reason: 'fixture', version: 3, binding: a.binding!, at: '' }];
        expect(activationReadiness(a).kyc).toBe('NOT_VERIFIED');
        expect(PROVIDERS.SUMSUB.status).toBe('NOT_CONFIGURED'); expect(PROVIDERS.CASHFREE_SECUREID.status).toBe('NOT_CONFIGURED');
    });
});

describe('two independent reviewers: isolated TEST fixtures only', () => {
 it('requires recommendation and independent compliance approval; never activates payments', async () => {
  const a = approvable(); a.recommendation = undefined;
  const { s, repo } = service(a);
  await expect(review(s, owner, a, { decision: 'approve' })).rejects.toThrow();
  await expect(review(s, compliance, a, { decision: 'approve' })).rejects.toThrow();
  await review(s, compliance, a, { decision: 'claim' });
  const first = await review(s, compliance, (await repo.get(tenant, a.id))!, { decision: 'recommend' });
  expect(first.state).toBe('UNDER_REVIEW');
  await expect(review(s, compliance, (await repo.get(tenant, a.id))!, { decision: 'approve' })).rejects.toThrow();
  await review(s, secondCompliance, (await repo.get(tenant, a.id))!, { decision: 'approve' });
  const final = (await repo.get(tenant, a.id))!;
  expect(final.state).toBe('APPROVED');
  expect(final.recommendation?.actor).not.toBe(final.decisions.at(-1)?.actor);
  expect(activationReadiness(final)).toMatchObject({ environment: 'TEST', liveEnabled: false, eligible: false, settlement: 'NOT_ACTIVATED' });
  expect(repo.events.map(e => e.name)).toEqual(['review.claim','review.recommend','review.approve']);
 });
 it('blocks missing, failed and stale evidence even with independent reviewers', async () => {
  for (const state of ['UNAVAILABLE','FAILED','PASSED'] as const) {
   const a = approvable(); a.checks[0]!.state = state;
   if (state === 'PASSED') a.checks[0]!.binding = 'stale-evidence-binding';
   const { s } = service(a);
   await expect(review(s, compliance, a, { decision: 'approve' })).rejects.toThrow();
  }
 });
});

it('requires current OCR consistency in addition to every authoritative provider check',()=>{
 const a=approvable();expect(approvalIssues(a)).toBe(false);
 const doc=a.documents[0]!;delete doc.ocr;expect(approvalIssues(a)).toBe(true);
 syntheticOcrMatches(a);doc.ocr!.status='MISMATCH';expect(approvalIssues(a)).toBe(true);
 syntheticOcrMatches(a);doc.ocr!.status='REVIEW_REQUIRED';expect(approvalIssues(a)).toBe(true);
 syntheticOcrMatches(a);a.profile.legalName+='X';expect(approvalIssues(a)).toBe(true);
});

it('gives existing reviewer controls an actionable resubmission error without allowing an OCR override',async()=>{
 const a=approvable();a.documents[0]!.ocr!.status='MISMATCH';const {s}=service(a);
 await expect(review(s,compliance,a,{decision:'approve'})).rejects.toThrow('Document extraction is unresolved');
});
