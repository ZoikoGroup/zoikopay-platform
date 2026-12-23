/**
 * Reviewers deciding sanctions alerts, and the four-eyes rule on approval (Q44 44.2).
 * Invented people and fixture lists only.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildPrincipal, type Principal } from '../src/authorization/principal.js';
import { profileSchema, requirements, TERMS } from '../src/onboarding/policy.js';
import { hash } from '../src/onboarding/repository.js';
import { OnboardingService, activationReadiness, approvalIssues, type Application } from '../src/onboarding/service.js';
import { SanctionsScreener, subjectFor } from '../src/onboarding/sanctions/adapter.js';
import { ScreeningAlerts } from '../src/onboarding/sanctions/alerts.js';
import express from 'express';
import { pino } from 'pino';
import request from 'supertest';
import { errorHandler } from '../src/middleware/http.js';
import { screeningRoutes } from '../src/onboarding/sanctions/routes.js';
import { TEST_MEMBERSHIPS } from './memberships.js';
import { MemoryScreeningRecords, fixtureLists, memoryRepository } from './sanctionsHelpers.js';
import { syntheticOcrMatches } from './ocrFixture.js';
import type { SanctionsScreeningRecord } from '../src/onboarding/kycWorkflows.js';

const tenant = 'ten_019a0000000170008000000000000001';
function actor(username: string, sub?: string): Principal {
    const m = TEST_MEMBERSHIPS.find(x => x.username === username)!;
    return buildPrincipal({ sub: sub ?? m.sub, username: m.username, displayName: m.displayName, loginAt: Date.now(), authTime: Date.now() / 1000, environment: 'TEST' }, m);
}
const owner = actor('merchant.owner');
const compliance = actor('compliance.officer');
const secondCompliance = actor('compliance.officer', '00000000-0000-4000-8000-0000000000c2');
const risk = actor('risk.analyst');

/** Submitted, recommended by risk, every check passed except SANCTIONS, which waits on a possible match. */
function readyApplication(personName: string): Application {
    const profile = profileSchema.parse({
        country: 'IN', entity: 'SOLE_PROPRIETOR', legalName: 'Fictional Lantern Shoes', pan: 'ABCPV1234D', gstApplies: false, gstin: '', registration: '',
        address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, operatingAddress: null, phone: '+919000000000', category: 'RETAIL', description: 'Fictional shoes',
        people: [{ id: randomUUID(), name: personName, email: 'person@example.test', phone: '+919000000000', dob: '1971-03-14', pan: 'ABCPV1234D', address: { line1: 'Fictional test address', city: 'Test city', region: 'Test state', postal: '500001' }, identityType: 'PASSPORT', identityReference: 'A1234567', ownership: 100, roles: ['REPRESENTATIVE', 'OWNER'] }],
        support: { email: 'support@example.test', showPhone: false, address: null }, bank: { holder: 'Fictional Person', account: '0000000000', ifsc: 'ABCD0123456' }, capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, extras: { fraud: 'BASELINE', tax: false, climate: false }, descriptor: 'FICTIONAL SHOES',
    });
    const a: Application = { id: randomUUID(), tenant, legalEntity: owner.scope.legalEntityIds[0]!, owner: owner.sub, version: 3, state: 'UNDER_REVIEW', profile, step: 'review', documents: [], checks: [], decisions: [], updated: new Date().toISOString() };
    a.documents = requirements(profile).map(r => ({ id: randomUUID(), slot: r.key, type: r.types[0]!, filename: 'fictional.pdf', mime: 'application/pdf', hash: randomUUID(), content: '', scan: 'CLEAN' as const, active: true, expiry: '2030-01-01', version: 1 }));
    syntheticOcrMatches(a); // main's approval rules need a current OCR match on every document
    a.consent = { actor: a.owner, version: 1, terms: TERMS, at: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(), external: true };
    a.binding = hash([a.profile, a.documents.map(d => [d.id, d.hash]), a.consent]);
    a.checks = requirements(profile).flatMap(r => r.checks.map(kind => ({ id: randomUUID(), slot: r.key, kind, state: kind === 'SANCTIONS' ? 'PENDING' as const : 'PASSED' as const, source: 'PROVIDER_SANDBOX' as const, reason: 'synthetic', binding: a.binding!, reference: 'zsr_fictional', attempts: 1 })));
    a.recommendation = { actor: risk.sub, binding: a.binding };
    return a;
}

async function setup(personName = 'Torvald Quenbridge') {
    const app = readyApplication(personName);
    const memory = memoryRepository([app]);
    const service = new OnboardingService(memory.repo, async () => ({ methods: ['otp'], confirmed: true, accountUrl: 'https://idp.example.test/account' }), async () => 'CLEAN');
    const { lists } = await fixtureLists();
    const records = new MemoryScreeningRecords();
    const screener = new SanctionsScreener(lists, records);
    const check = app.checks.find(c => c.kind === 'SANCTIONS')!;
    const screening = await screener.screen({ tenant, applicationId: app.id, subject: subjectFor(app, check.slot), purpose: 'ONBOARDING', checkId: check.id, binding: app.binding });
    const alerts = new ScreeningAlerts(records, lists, service, () => undefined, screener.threshold);
    const review = (p: Principal, decision: string, reason = 'Fictional approval decision for the test') => service.command(p, tenant, app.id, 'review', { version: memory.app(app.id)!.version, decision, reason }, randomUUID(), 'test');
    return { app, memory, service, records, alerts, alertId: screening.run.alertId!, check: () => memory.app(app.id)!.checks.find(c => c.kind === 'SANCTIONS')!, review };
}

describe('deciding a sanctions alert', () => {
    it('clears the check as MANUAL_REVIEW, and the person who cleared it cannot approve', async () => {
        const s = await setup();
        expect(approvalIssues(s.memory.app(s.app.id)!)).toBe(true);
        const out = await s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: 'Different person: date of birth and nationality differ' });
        expect(out.alert).toMatchObject({ status: 'CLEARED', decidedBy: compliance.sub });
        expect(s.check()).toMatchObject({ state: 'PASSED', source: 'MANUAL_REVIEW', clearedBy: compliance.sub, reference: 'zsa_' + s.alertId, reason: 'manual_review_cleared' });
        expect(s.memory.audit.at(-1)).toMatchObject({ actor: compliance.sub, name: 'screening.alert.cleared' });
        expect(approvalIssues(s.memory.app(s.app.id)!)).toBe(false);
        await expect(s.review(compliance, 'approve')).rejects.toThrow(/cleared a sanctions match cannot approve/);
        const approved = await s.review(secondCompliance, 'approve');
        expect(approved.state).toBe('APPROVED');
        expect(activationReadiness(s.memory.app(s.app.id)!).kyc).toBe('SANDBOX_APPROVED');
    });

    it('does not count an approval by the person who cleared the match', async () => {
        const s = await setup();
        await s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: 'Different person: date of birth and nationality differ' });
        const forged = structuredClone(s.memory.app(s.app.id)!);
        forged.state = 'APPROVED';
        forged.decisions.push({ actor: compliance.sub, action: 'approve', reason: 'Fictional forged record', version: forged.version, binding: forged.binding!, at: new Date().toISOString() });
        expect(activationReadiness(forged).kyc).toBe('NOT_VERIFIED');
    });

    it('confirms a match by failing the check, without rejecting the application', async () => {
        const s = await setup();
        await s.alerts.decide(risk, tenant, s.alertId, { decision: 'confirm', reason: 'Name, date of birth and programme agree' });
        expect(s.check()).toMatchObject({ state: 'FAILED', source: 'MANUAL_REVIEW', reason: 'manual_review_confirmed_match' });
        expect(s.check().clearedBy).toBeUndefined();
        expect(s.memory.app(s.app.id)!.state).toBe('UNDER_REVIEW');
        expect(approvalIssues(s.memory.app(s.app.id)!)).toBe(true);
        expect(s.memory.audit.at(-1)!.name).toBe('screening.alert.confirmed');
    });

    it('is decided once; the same reviewer repeating the same decision changes nothing', async () => {
        const s = await setup();
        const body = { decision: 'clear', reason: 'Different person: date of birth and nationality differ' };
        await s.alerts.decide(compliance, tenant, s.alertId, body);
        const version = s.memory.app(s.app.id)!.version;
        await s.alerts.decide(compliance, tenant, s.alertId, body);
        expect(s.memory.app(s.app.id)!.version).toBe(version);
        await expect(s.alerts.decide(risk, tenant, s.alertId, { decision: 'confirm', reason: 'Name, date of birth and programme agree' })).rejects.toThrow(/already decided/);
    });

    it('finishes the application update when the same reviewer retries after a failure', async () => {
        const s = await setup();
        await s.records.decide(tenant, s.alertId, 'CLEARED', compliance.sub, 'Different person: date of birth and nationality differ');
        expect(s.check().state).toBe('PENDING');
        await s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: 'Retried with other wording, same decision' });
        expect(s.check()).toMatchObject({ state: 'PASSED', source: 'MANUAL_REVIEW' });
        expect(s.memory.audit.at(-1)!.detail.reason).toBe('Different person: date of birth and nationality differ');
    });

    it('is for independent reviewers only, never the owner, and asks for a clean reason', async () => {
        const s = await setup();
        await expect(s.alerts.decide(owner, tenant, s.alertId, { decision: 'clear', reason: 'I am not on any list at all' })).rejects.toThrow(/reviewer/);
        const reviewingOwner: Principal = { ...compliance, sub: owner.sub };
        await expect(s.alerts.decide(reviewingOwner, tenant, s.alertId, { decision: 'clear', reason: 'I am not on any list at all' })).rejects.toThrow(/reviewer/);
        await expect(s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: 'too short' })).rejects.toThrow(/reason/);
        await expect(s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: 'Passport 123456789 differs from the list' })).rejects.toThrow(/reason/);
        await expect(s.alerts.decide(compliance, tenant, s.alertId, { decision: 'approve', reason: 'Different person entirely, checked' })).rejects.toThrow(/clear or confirm/);
        await expect(s.alerts.decide({ ...compliance, environment: 'LIVE' }, tenant, s.alertId, { decision: 'clear', reason: 'Different person entirely, checked' })).rejects.toThrow();
        await expect(s.alerts.decide(compliance, 'ten_not_in_scope', s.alertId, { decision: 'clear', reason: 'Different person entirely, checked' })).rejects.toThrow();
        expect((await s.records.alert(tenant, s.alertId))!.status).toBe('OPEN');
        expect(s.check().state).toBe('PENDING');
    });

    it('accepts MANUAL_REVIEW only for SANCTIONS checks', async () => {
        const s = await setup();
        const app = structuredClone(s.memory.app(s.app.id)!);
        for (const c of app.checks) Object.assign(c, { state: 'PASSED', source: 'MANUAL_REVIEW', clearedBy: risk.sub });
        expect(approvalIssues(app)).toBe(true);
        for (const c of app.checks) if (c.kind !== 'SANCTIONS') Object.assign(c, { source: 'PROVIDER_SANDBOX', clearedBy: undefined });
        expect(approvalIssues(app)).toBe(false);
    });
});

describe('with main\'s onboarding rules (merge of PR #16, 2026-12-24)', () => {
    const clearReason = 'Different person: date of birth and nationality differ';

    it('(a) whoever cleared a sanctions match cannot approve, though every other approval rule is met', async () => {
        const s = await setup();
        await s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: clearReason });
        const app = s.memory.app(s.app.id)!;
        // Main's rules (OCR, consents, restrictions, profile) all pass, so only the four-eyes rule is left.
        expect(approvalIssues(app)).toBe(false);
        await expect(s.review(compliance, 'approve')).rejects.toThrow(/cleared a sanctions match cannot approve/);
        expect(s.memory.app(s.app.id)!.state).toBe('UNDER_REVIEW');
        // A stored approval by the clearer never counts as an independent approval.
        const forged = structuredClone(s.memory.app(s.app.id)!);
        forged.state = 'APPROVED';
        forged.decisions.push({ actor: compliance.sub, action: 'approve', reason: 'Fictional forged record', version: forged.version, binding: forged.binding!, at: new Date().toISOString() });
        expect(activationReadiness(forged).kyc).toBe('NOT_VERIFIED');
        // A different reviewer may approve.
        expect((await s.review(secondCompliance, 'approve')).state).toBe('APPROVED');
        expect(activationReadiness(s.memory.app(s.app.id)!).kyc).toBe('SANDBOX_APPROVED');
    });

    it('(b) our cleared check does not get past an open match in main\'s own sanctions screening', async () => {
        const s = await setup();
        await s.alerts.decide(compliance, tenant, s.alertId, { decision: 'clear', reason: clearReason });
        const app = s.memory.app(s.app.id)!;
        expect(approvalIssues(app)).toBe(false);
        const person = app.profile.people[0]!;
        // A possible match from main's screening (screenSanctions), for the same person and binding.
        const record: SanctionsScreeningRecord = {
            id: randomUUID(), subject: person.id, subjectType: 'INDIVIDUAL', provider: 'FICTIONAL_SCREENING_PROVIDER', reference: 'fictional-ref-1',
            binding: app.binding!, screenedAt: new Date().toISOString(), outcome: 'POTENTIAL_MATCH', reason: 'fictional_possible_match', hits: [], matches: [],
        };
        app.sanctionsScreenings = [record];
        expect(approvalIssues(app)).toBe(true);
        await expect(s.review(secondCompliance, 'approve')).rejects.toThrow(/authoritative checks/);
        // One reviewer dismissing it is not enough; main needs a second compliance officer to confirm.
        Object.assign(record, { reviewDecision: 'DISMISS_FALSE_POSITIVE', reviewedBy: secondCompliance.sub, reviewedAt: new Date().toISOString() });
        expect(approvalIssues(app)).toBe(true);
        // A confirmed hit blocks approval whatever our check says.
        Object.assign(record, { outcome: 'CONFIRMED_HIT', reviewDecision: undefined, reviewedBy: undefined });
        expect(approvalIssues(app)).toBe(true);
        // Main's two-person dismissal lifts the block; our clearer still may not approve.
        Object.assign(record, { outcome: 'POTENTIAL_MATCH', reviewDecision: 'DISMISS_FALSE_POSITIVE', reviewedBy: secondCompliance.sub, confirmedBy: '00000000-0000-4000-8000-0000000000c3' });
        expect(approvalIssues(app)).toBe(false);
        await expect(s.review(compliance, 'approve')).rejects.toThrow(/cleared a sanctions match cannot approve/);
    });
});

describe('reading alerts and status', () => {
    it('shows reviewers the alert, its run and the listed entry, but no applicant data', async () => {
        const s = await setup();
        expect((await s.alerts.list(compliance, tenant, 'OPEN')).map(a => a.id)).toEqual([s.alertId]);
        expect(await s.alerts.list(compliance, tenant, 'CLEARED')).toEqual([]);
        const detail = await s.alerts.get(compliance, tenant, s.alertId);
        expect(detail.run).toMatchObject({ purpose: 'ONBOARDING', outcome: 'POSSIBLE_MATCH', algorithm: 'ZP_NAME_DOB_1', threshold: 85 });
        expect(detail.candidates[0]).toMatchObject({ source: 'OFAC_SDN', uid: '900001', score: 100 });
        expect(detail.candidates[0]!.listed?.names.map(n => n.full)).toContain('Torvald QUENBRIDGE');
        expect(JSON.stringify(detail)).not.toMatch(/1971-03-14|Lantern Shoes|person@example/);
        await expect(s.alerts.get(owner, tenant, s.alertId)).rejects.toThrow();
        await expect(s.alerts.get(compliance, tenant, randomUUID())).rejects.toThrow(/not found/);
    });

    it('reports list freshness and settings to reviewers only', async () => {
        const s = await setup();
        expect(s.alerts.status(compliance)).toMatchObject({ environment: 'TEST', provider: 'ZOIKO_SANCTIONS', algorithm: 'ZP_NAME_DOB_1', threshold: 85, freshnessHours: 36, fresh: true, refused: null });
        expect(s.alerts.status(compliance).lists).toHaveLength(4);
        expect(() => s.alerts.status(owner)).toThrow();
    });
});

describe('screening HTTP routes', () => {
    async function server(principal: Principal | undefined, alerts: ScreeningAlerts | undefined) {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => { if (principal) req.principal = principal; next(); });
        app.use('/api/v1/onboarding/screening', screeningRoutes(alerts));
        app.use(errorHandler(pino({ level: 'silent' })));
        return app;
    }

    it('refuses anonymous, LIVE and not-enabled use', async () => {
        const s = await setup();
        expect((await request(await server(undefined, s.alerts)).get('/api/v1/onboarding/screening/status')).status).toBe(401);
        const live = await request(await server({ ...compliance, environment: 'LIVE' }, s.alerts)).get('/api/v1/onboarding/screening/status');
        expect([live.status, live.body.error?.code ?? live.body.code]).toEqual([503, 'LIVE_DATA_UNAVAILABLE']);
        expect((await request(await server(compliance, undefined)).get('/api/v1/onboarding/screening/status')).status).toBe(503);
        expect((await request(await server(owner, s.alerts)).get('/api/v1/onboarding/screening/status')).status).toBe(403);
    });

    it('lists, reads and decides an alert for a reviewer', async () => {
        const s = await setup();
        const app = await server(compliance, s.alerts);
        const base = '/api/v1/onboarding/screening';
        expect((await request(app).get(base + '/alerts?tenant=' + tenant + '&status=OPEN')).body.data.map((a: { id: string }) => a.id)).toEqual([s.alertId]);
        expect((await request(app).get(base + '/alerts?tenant=' + tenant + '&status=MAYBE')).status).toBe(400);
        expect((await request(app).get(base + '/alerts?status=OPEN')).status).toBe(400);
        expect((await request(app).get(base + '/alerts/not-a-uuid?tenant=' + tenant)).status).toBe(404);
        expect((await request(app).get(base + '/alerts/' + s.alertId + '?tenant=' + tenant)).body.data.alert.id).toBe(s.alertId);
        const decided = await request(app).post(base + '/alerts/' + s.alertId + '/decision?tenant=' + tenant).send({ decision: 'clear', reason: 'Different person: date of birth and nationality differ' });
        expect(decided.status).toBe(200);
        expect(decided.body.data.alert.status).toBe('CLEARED');
        expect(s.check().source).toBe('MANUAL_REVIEW');
    });
});
