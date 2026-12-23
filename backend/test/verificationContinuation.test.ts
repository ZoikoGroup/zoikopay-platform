import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { fixture } from './verificationFixture.js';
import { profileSchema } from '../src/onboarding/policy.js';
import { evaluateOwnership, ownershipSatisfied } from '../src/onboarding/ownership.js';
import { matchOwnership } from '../src/onboarding/truliooOwnership.js';
import { mapTruliooBusiness, truliooConfiguration, truliooFieldRequirements, TruliooRuntime, type TruliooGateway } from '../src/onboarding/trulioo.js';
import { sanitizeMatches, sanitizeRecord } from '../src/onboarding/verificationEvidence.js';
import { compareIdentifier } from '../src/onboarding/matching.js';
import { attemptMetrics } from '../src/onboarding/verificationStatus.js';
import { identityNumberMatches } from '../src/onboarding/aadhaar.js';
import type { Application } from '../src/onboarding/service.js';

const personId = randomUUID();
const graph = () => ({ Ownerships: [
    { UniqueId: 'root', FullName: 'Fictional Shoes', BusinessEntityType: 'Business', BeneficiaryType: 'Root Business', DirectOwnershipPercentage: 100 },
    { UniqueId: 'owner', FullName: 'Fictional Owner', BusinessEntityType: 'Individual', BeneficiaryType: 'Beneficial Owner', DirectOwnershipPercentage: 100 },
], OwnershipSummary: { UnknownsCount: 0, TotalAllocatedOwnershipPercentage: 100 } });
const owners = () => [{ id: personId, name: 'Fictional Owner', ownership: 100 }];
const businessReply = () => ({ Record: { TransactionRecordID: 'rec-1', RecordStatus: 'match', DatasourceResults: [
    { DatasourceFields: [{ FieldName: 'BusinessName', Status: 'match' }, { FieldName: 'BusinessRegistrationNumber', Status: 'match' }], AppendedFields: [{ FieldName: 'BusinessName', Data: 'Fictional Shoes' }, { FieldName: 'BusinessRegistrationNumber', Data: 'FICTIONAL-REG' }, { FieldName: 'BusinessStatus', Data: 'Active' }] },
    { DatasourceName: 'UBO Discovery', DatasourceFields: [{ FieldName: 'BusinessName', Status: 'match' }, { FieldName: 'BusinessRegistrationNumber', Status: 'match' }], AppendedFields: [{ FieldName: 'CompanyOwnershipHierarchy', Data: graph() }] },
] } });
const config = (id: string, country = 'GB') => truliooConfiguration.parse({ environment: 'sandbox', sandboxConfirmation: { confirmedBy: 'fictional operator', confirmedAt: '2026-12-16' }, region: 'eu', clientIdFile: '/fictional/id', clientSecretFile: '/fictional/secret', packageId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', verificationType: 'Demo', countries: [country], tenants: ['fictional'], approvedFictionalApplications: [id], policyApprovalReference: 'FICTIONAL-POLICY-0001' });
function withOwner() {
    const f = fixture(); const a = f.get();
    a.profile = profileSchema.parse({ ...a.profile, people: [{ id: personId, name: 'Fictional Owner', ownership: 100, roles: ['OWNER'], address: {} }] });
    a.checks.push({ id: 'ownership', kind: 'OWNERSHIP', slot: 'BUSINESS:business', state: 'PENDING', source: 'PROVIDER_SANDBOX', reason: 'awaiting_structure', attempts: 0, binding: 'bound' }, { id: 'identity', kind: 'IDENTITY', slot: 'IDENTITY:' + personId, state: 'PASSED', source: 'PROVIDER_SANDBOX', reference: 'veriff-person', reason: 'fields_matched', attempts: 1, binding: 'bound' });
    a.hostedSessions = [{ id: 'capture', provider: 'VERIFF', subject: personId, applicantId: 'veriff-person', country: 'GB', externalUserId: 'fictional', binding: 'bound', level: 'identity', state: 'COMPLETED', createdAt: new Date().toISOString(), expiresAt: new Date().toISOString(), attempts: 1, events: [] }];
    f.set(a); return f;
}

describe('independent ownership and identity', () => {
    it('completes ownership using Trulioo structure and a Veriff identity, without Sumsub links', async () => {
        const f = withOwner(), cfg = config(f.id); cfg.ownershipCountries = ['GB'];
        const sent: Record<string, unknown>[] = [];
        const gateway: TruliooGateway = { config: cfg, request: async (_m, _p, body) => { if (body) sent.push(body); return businessReply(); } };
        await new TruliooRuntime(f.repo, undefined, gateway).verifyChecks('fictional', f.id);
        expect(sent[0]?.BusinessDataFields).toMatchObject({ UBODiscovery: true, Entities: true, EnhancedProfile: true });
        expect(f.get().checks.find(c => c.kind === 'OWNERSHIP')).toMatchObject({ state: 'PASSED', structure: { confirmed: [personId], binding: 'bound', provider: 'TRULIOO' } });
        expect(ownershipSatisfied(f.get())).toBe(true);
        expect(f.get().state).toBe('VERIFICATION_PENDING');
    });
    it('runs UBO independently when the business check was already decided', async () => {
        const f = withOwner(), cfg = config(f.id); cfg.ownershipCountries = ['GB'];
        const a = f.get(); a.checks[0]!.state = 'PASSED'; a.checks[0]!.source = 'PROVIDER_SANDBOX'; a.checks[0]!.reference = 'existing-business'; f.set(a);
        let calls = 0;
        const gateway: TruliooGateway = { config: cfg, request: async () => { calls++; return businessReply(); } };
        await new TruliooRuntime(f.repo, undefined, gateway).verifyChecks('fictional', f.id);
        expect(calls).toBe(1);
        expect(f.get().checks[0]!.reference).toBe('existing-business');
        expect(f.get().checks.find(c => c.kind === 'OWNERSHIP')!.state).toBe('PASSED');
    });
    it('never substitutes identity for ownership structure, or structure for identity', () => {
        const f = withOwner(), a = f.get(); a.checks[0]!.state = 'PASSED'; a.checks[0]!.source = 'PROVIDER_SANDBOX'; a.checks[0]!.reference = 'registry';
        expect(ownershipSatisfied(a)).toBe(false);
        a.checks.find(c => c.kind === 'OWNERSHIP')!.structure = { provider: 'TRULIOO', reference: 'registry', at: new Date().toISOString(), binding: 'bound', confirmed: [personId] };
        expect(ownershipSatisfied(a)).toBe(true);
        a.checks.find(c => c.kind === 'IDENTITY')!.state = 'FAILED'; evaluateOwnership(a);
        expect(a.checks.find(c => c.kind === 'OWNERSHIP')!.state).toBe('PENDING');
        a.checks.find(c => c.kind === 'OWNERSHIP')!.state = 'FAILED'; evaluateOwnership(a);
        expect(a.checks.find(c => c.kind === 'OWNERSHIP')!.state).toBe('FAILED');
    });
    it('rejects stale structure or identity sessions and incomplete confirmed owners', () => {
        const a = withOwner().get(); a.checks[0]!.state = 'PASSED'; a.checks[0]!.source = 'PROVIDER_SANDBOX'; a.checks[0]!.reference = 'registry';
        const c = a.checks.find(c => c.kind === 'OWNERSHIP')!;
        c.structure = { provider: 'TRULIOO', reference: 'registry', at: new Date().toISOString(), binding: 'old', confirmed: [personId] };
        expect(ownershipSatisfied(a)).toBe(false); c.structure.binding = 'bound'; a.hostedSessions![0]!.binding = 'old'; expect(ownershipSatisfied(a)).toBe(false);
    });
});

describe('documented UBO graph, strict matching and incomplete evidence', () => {
    it('matches names and exact percentages but returns only internal person IDs', () => {
        const result = matchOwnership(graph(), owners(), 'Fictional Shoes');
        expect(result).toEqual({ outcome: 'CONFIRMED', reason: 'ownership_structure_matched', confirmed: [personId] });
        expect(JSON.stringify(result)).not.toContain('Fictional Owner');
    });
    it('blocks a one-character name change, percentage change or undeclared owner', () => {
        expect(matchOwnership(graph(), [{ ...owners()[0]!, name: 'Fictional Ownez' }], 'Fictional Shoes').outcome).toBe('FAILED');
        expect(matchOwnership(graph(), [{ ...owners()[0]!, ownership: 99 }], 'Fictional Shoes').reason).toBe('ownership_percentage_mismatch');
        expect(matchOwnership(graph(), [...owners(), { id: randomUUID(), name: 'Other Owner', ownership: 1 }], 'Fictional Shoes').outcome).toBe('FAILED');
    });
    it('does not trust incomplete, ambiguous, empty or unresolved graphs', () => {
        expect(matchOwnership({}, owners(), 'Fictional Shoes').outcome).toBe('REVIEW');
        const g = graph(); g.OwnershipSummary.UnknownsCount = 1; expect(matchOwnership(g, owners(), 'Fictional Shoes').outcome).toBe('REVIEW');
        expect(matchOwnership(graph(), [], 'Fictional Shoes').outcome).toBe('REVIEW');
        const duplicate = graph(); duplicate.Ownerships.push({ ...duplicate.Ownerships[1]! }); expect(matchOwnership(duplicate, owners(), 'Fictional Shoes').outcome).toBe('REVIEW');
    });
    it('requires the UBO datasource itself to match the business inputs', () => {
        const raw = businessReply(); raw.Record.DatasourceResults[1]!.DatasourceFields = [];
        const result = mapTruliooBusiness(raw, { name: 'Fictional Shoes', registration: 'FICTIONAL-REG', owners: JSON.stringify(owners()) });
        expect(result.structure?.outcome).toBe('REVIEW');
    });
    it('requires actual returned business identifiers and active status, beyond provider flags', () => {
        const raw = businessReply(); const fields = raw.Record.DatasourceResults[0]!.AppendedFields;
        fields.splice(1, 1);
        expect(mapTruliooBusiness(raw, { name: 'Fictional Shoes', registration: 'FICTIONAL-REG' }).outcome).toBe('UNAVAILABLE');
    });
    it('preserves document punctuation and letter case where no official canonical form exists', () => {
        expect(identityNumberMatches('PASSPORT', 'AB-123', 'AB123')).toBe('MISMATCH');
        expect(identityNumberMatches('PASSPORT', 'AB123', 'ab123')).toBe('MISMATCH');
    });
});

describe('Trulioo field requirements', () => {
    it.each(['US', 'CA', 'DE'])('uses only a bound operator-confirmed literal JOI for %s', async country => {
        const f = fixture(country), cfg = config(f.id, country); const sent: Record<string, unknown>[] = [];
        const g: TruliooGateway = { config: cfg, request: async (_m, _p, body) => { if (body) sent.push(body); return businessReply(); } };
        const runtime = new TruliooRuntime(f.repo, undefined, g);
        await runtime.verifyChecks('fictional', f.id); expect(sent).toHaveLength(0);
        f.advance();
        cfg.fieldApprovals.push({ applicationId: f.id, binding: 'bound', country, jurisdiction: 'ACCOUNT-CONFIRMED-LITERAL', requiredFields: ['BusinessName', 'BusinessRegistrationNumber', 'JurisdictionOfIncorporation'], evidenceReference: 'FICTIONAL-ACCOUNT-CONFIRMATION' });
        // Fresh fixture avoids the previous attempt's backoff; no merchant fields are inferred as JOI.
        const next = fixture(country); cfg.approvedFictionalApplications = [next.id]; cfg.fieldApprovals[0]!.applicationId = next.id;
        await new TruliooRuntime(next.repo, undefined, g).verifyChecks('fictional', next.id);
        expect(sent[0]?.BusinessDataFields).toMatchObject({ JurisdictionOfIncorporation: 'ACCOUNT-CONFIRMED-LITERAL' });
    });
    it('retrieves opaque account fields and JOI metadata without inventing a schema', async () => {
        const paths: string[] = []; const g: TruliooGateway = { config: config(randomUUID(), 'CA'), request: async (_m, path) => { paths.push(path); return { opaque: true }; } };
        expect(await truliooFieldRequirements(g, 'CA')).toEqual({ fields: { opaque: true }, jurisdictions: { opaque: true } });
        expect(paths).toEqual(['/v3/configuration/fields/' + g.config.packageId + '/CA', '/v3/business/countryJOI/CA']);
        await expect(truliooFieldRequirements(g, 'IN')).rejects.toThrow();
        expect(config(randomUUID()).ownershipCountries).toEqual([]);
    });
});

describe('secure evidence and attempt metrics', () => {
    it('preserves mismatch positions through both fresh and database shapes without storing values', () => {
        const fresh = compareIdentifier('REGISTRATION', 'ABC123', 'ABC124');
        const stored = sanitizeMatches([fresh]);
        expect(stored[0]).toMatchObject({ position: 6, submittedLength: 6, returnedLength: 6 });
        expect(sanitizeMatches(stored)).toEqual(stored);
        expect(JSON.stringify(stored)).not.toMatch(/ABC123|ABC124/);
    });
    it('drops unsafe metadata and rejects value-like reasons', () => {
        const c: Application['checks'][number] = withOwner().get().checks[0]!;
        expect(sanitizeRecord({ checkId: c.id, kind: c.kind, slot: c.slot, provider: 'TRULIOO', outcome: 'FAILED', reason: 'Fictional Shoes', country: 'GB', binding: 'bound', fallback: false, matches: [] })).toBeUndefined();
        expect(sanitizeMatches([{ field: 'registration', status: 'MISMATCH', reason: 'registration_mismatch', position: -1, submittedLength: 3, returnedLength: 3 }])[0]).not.toHaveProperty('position');
    });
    it('reports measured attempts and no invented accuracy rate', () => {
        const m = attemptMetrics([{ at: new Date().toISOString(), country: 'GB', provider: 'VERIFF', kind: 'IDENTITY', outcome: 'FAILED', reason: 'identity_number_mismatch', fallback: true, matches: [{ field: 'document_number', status: 'MISMATCH', reason: 'number_mismatch' }] }]);
        expect(m.groups['GB:VERIFF:IDENTITY']).toEqual({ attempts: 1, mismatches: 1, unavailable: 0, fallback: 1 }); expect(m.accuracy).toBeNull();
    });
});

describe('official registry contracts remain offline', () => {
    it('maps Norway names, numbers and status without inferring beneficial ownership or enabling a registry', async () => {
        const { mapNorwayEntity, REGISTRY_ADAPTERS } = await import('../src/onboarding/officialRegistries.js');
        const input = { name: 'Fictional Company', registration: '123456789' };
        const response = { navn: input.name, organisasjonsnummer: input.registration, konkurs: false, underAvvikling: false, underTvangsavviklingEllerTvangsopplosning: false };
        expect(mapNorwayEntity(response, input).outcome).toBe('PASSED');
        expect(mapNorwayEntity({ ...response, organisasjonsnummer: '123456788' }, input).outcome).toBe('FAILED');
        expect(mapNorwayEntity({ ...response, slettedato: '2026-01-01' }, input).outcome).toBe('PENDING');
        expect(mapNorwayEntity({ navn: input.name, organisasjonsnummer: input.registration }, input).outcome).toBe('PENDING');
        expect(REGISTRY_ADAPTERS.size).toBe(0);
    });
});
