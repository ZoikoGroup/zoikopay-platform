import { assessOcr, currentOcrMatches, type OcrAssessment, type OcrEngine } from './ocr.js';
import { confirmDeposits, type MicroDeposits } from './bank/microDeposits.js';
import { assessLicenceBarcode, localBarcodeEngine, type BarcodeAssessment, type BarcodeEngine } from './licenceBarcode.js';
import { inspectDocumentForensics, type DocumentFraudAssessment } from './documentFraud.js';
import { localOcrEngine } from './ocrEngine.js';
import { attemptMetrics, applicationLifecycle, type ApplicationLifecycle } from './verificationStatus.js';
import { countryConfig } from './countryConfig.js';
import { notify, type OnboardingNotification } from './notifications.js';
import type { HostedSession } from './hostedProvider.js';
import type { VerificationRuntime } from './verificationRuntime.js';
import type { CashfreeRuntime } from './cashfree.js';
import type { VeriffRuntime } from './veriff.js';
import { VerificationOrchestrator, identityProviderFor } from './verificationOrchestrator.js';
import { statusOf, providerOf, verificationMetrics, dashboardVerificationView, type VerificationStatus } from './verificationStatus.js';
import type { ProviderId3 } from './verificationCoverage3.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../authorization/principal.js';
import { AppError, errors } from '../types/errors.js';
import { profileSchema, issues, supportsVerification, requirements, reusable, forCountry, POLICY, TERMS, onboardingSteps, type Profile } from './policy.js';
import type { Repository } from './repository.js';
import { hash } from './repository.js';
import { decode, digest, scan } from './documents.js';
import type { JobRecovery } from './verificationWorker.js';
import { checkEvidence, type CheckEvidence, type OwnershipStructure } from './verificationEvidence.js';
import { providerDependencies, selfHostedScreeners } from './providers.js';
import { DEFAULT_GOVERNANCE, manualPolicyFor, requirementOf, restrictionRequiresEdd, type Governance } from './verificationGate.js';
import { AADHAAR_UPLOAD_REFUSAL, NON_UPLOADABLE_TYPES, containsFullAadhaar, fullAadhaarPaths, providerOnlyEvidence } from './aadhaar.js';
import {
    buildOfficialSourceRecord,
    indiaVerificationBreakdown,
    type OfficialSourceCheckRecord,
    type SignedIdentityEvidenceRecord,
    type TrustedSigningIssuer,
    verifySignedIdentityEvidence,
} from './indiaVerification.js';
import { ConfigurableVerificationEngine } from './verificationEngine.js';
import {
    beneficialOwnershipBreakdown,
    consentSummary,
    createInitialConsentGrants,
    documentEvidenceSummary,
    grantConsents,
    hasActiveConsentFor,
    reviewSanctionsSchema,
    revokeConsents,
    runSanctionsScreeningForApplication,
    sanctionsBreakdown,
    type ConsentGrantRecord,
    type SanctionsScreeningRecord,
} from './kycWorkflows.js';
export interface Evidence {
    id: string;
    slot: string;
    type: string;
    filename: string;
    mime: string;
    hash: string;
    content: string;
    scan: 'CLEAN' | 'INFECTED' | 'UNAVAILABLE';
    ocr?: OcrAssessment;
    /** US driving licence barcode comparison (outcomes only, never values). */
    barcode?: BarcodeAssessment;
    fraudSignals?: DocumentFraudAssessment;
    active: boolean;
    source?: string;
    issued?: string;
    expiry?: string;
    version: number;
}
export interface Application {
    draftName?: string;
    /** Simulated TEST micro-deposits for the US or UK business bank account (bank/microDeposits.ts). */
    microDeposits?: MicroDeposits;
    id: string;
    tenant: string;
    legalEntity: string;
    owner: string;
    version: number;
    state: 'DRAFT' | 'VERIFICATION_PENDING' | 'INFORMATION_REQUIRED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
    profile: Profile;
    step: string;
    documents: Evidence[];
    checks: {
        id: string;
        slot: string;
        kind: string;
        state: 'UNAVAILABLE' | 'PENDING' | 'PASSED' | 'FAILED' | 'UNKNOWN';
        source: 'PROVIDER_SANDBOX' | 'NOT_CONNECTED' | 'MANUAL_REVIEW';
        simulated?: boolean;
        mode?: 'SANDBOX' | 'MOCK_SIMULATION';
        reason: string;
        /** Controlled manual review: Compliance-approved policy, evidence, independent confirmation. Never SANCTIONS. */
        manual?: { policy: string; approvalReference: string; outcome: 'PASSED' | 'FAILED'; evidence: string[]; reason: string; by: string; at: string; binding: string; confirmedBy?: string; confirmedAt?: string };
        binding: string;
        attempts: number;
        recovery?: JobRecovery;
        reference?: string;
        /** MANUAL_REVIEW only: the reviewer who cleared a possible sanctions match (Q44). */
        clearedBy?: string;
        /** Latest provider evidence: per-field match outcomes and mismatch positions, never values. */
        evidence?: CheckEvidence;
        /** OWNERSHIP only: structure confirmed by a registry beneficial-owner source. Identities are checked separately. */
        structure?: OwnershipStructure;
    }[];
    consent?: {
        actor: string;
        version: number;
        terms: string;
        at: string;
        external: boolean;
        expiresAt: string;
    };
    hostedSessions?: HostedSession[];
    verificationLifecycle?: ApplicationLifecycle;
    submitted?: string;
    binding?: string;
    recommendation?: {
        actor: string;
        binding: string;
    };
    decisions: {
        actor: string;
        action: string;
        reason: string;
        version: number;
        binding: string;
        at: string;
    }[];
    notifications?: OnboardingNotification[];
    reviewAssignment?: { actor: string; at: string; binding: string };
    escalation?: { actor: string; reason: string; at: string; resolvedBy?: string; resolvedAt?: string };
    officialSourceChecks?: OfficialSourceCheckRecord[];
    signedIdentityEvidence?: SignedIdentityEvidenceRecord[];
    consentGrants?: ConsentGrantRecord[];
    sanctionsScreenings?: SanctionsScreeningRecord[];
    ownershipAttestation?: {
        actor: string;
        at: string;
        binding: string;
        notes: string;
        confirmedBy?: string;
        confirmedAt?: string;
        proofOfRegistryUboApi: false;
    };
    information?: string;
    corrections?: string[];
    updated: string;
}
export const reviewer = (p: Principal) => p.scope.kind === 'internal' && p.personas.some(x => ['PCOMP', 'PRISK'].includes(x));
function invalid(message: string) { return new AppError(400, 'VALIDATION_FAILED', message); }
function checkScope(p: Principal, t: string) { if (p.environment !== 'TEST' || !p.scope.environments.includes('TEST'))
    throw errors.liveUnavailable(); if (!p.permissions.has('area.merchants') || !p.scope.tenantIds.includes(t))
    throw errors.forbidden(); }
function access(p: Principal, a: Application, write = false) { checkScope(p, a.tenant); if (!p.scope.legalEntityIds.includes(a.legalEntity) || (!reviewer(p) && a.owner !== p.sub) || write && (p.scope.kind !== 'merchant' || !p.personas.includes('MOWN') || a.owner !== p.sub))
    throw errors.notFound('Application'); }
const mutable = (a: Application) => { if (!['DRAFT', 'INFORMATION_REQUIRED'].includes(a.state))
    throw new AppError(409, 'INVALID_STATE', 'Request corrected information before changing this application'); };
const version = (a: Application, b: Record<string, unknown>) => { if (b.version !== a.version)
    throw new AppError(409, 'STALE_VERSION', 'This application changed. Reload before saving.'); };
type Check = Application['checks'][number];
/** A manual result counts only under a current approved policy, with current clean evidence and a different confirmer. */
export function manualResultValid(a: Application, c: Application['checks'][number], governance: Governance = DEFAULT_GOVERNANCE) {
    const m = c.manual, policy = manualPolicyFor(a.profile.country, c.kind, governance, requirementOf(c.slot, a.profile.entity));
    return Boolean(c.source === 'MANUAL_REVIEW' && m && 'policy' in policy && policy.policy.id === m.policy && m.binding === a.binding && c.binding === a.binding
        && m.confirmedBy && m.confirmedBy !== m.by && m.confirmedBy !== a.owner && m.by !== a.owner && m.outcome === c.state
        && m.evidence.length > 0 && m.evidence.every(id => a.documents.some(d => d.id === id && d.active && d.scan === 'CLEAN' && !NON_UPLOADABLE_TYPES.includes(d.type))));
}
/** Our self-hosted screener (Q44 sanctions screening, 44.2): a reviewer cleared a possible match. Four-eyes is sanctionsClearers. */
const sanctionsCleared = (c: Check) => c.source === 'MANUAL_REVIEW' && c.kind === 'SANCTIONS' && Boolean(c.clearedBy) && Boolean(c.reference);
/** A provider's result, a manual result under an approved policy, or for SANCTIONS a reviewer clearing a possible match. */
const authoritative = (a: Application, c: Check, g: Governance) => c.state === 'PASSED' && c.binding === a.binding
    && (c.source === 'PROVIDER_SANDBOX' ? Boolean(c.reference) : manualResultValid(a, c, g) || sanctionsCleared(c));
/** Four-eyes: whoever cleared a sanctions match may not approve the same application. */
export const sanctionsClearers = (a: Application) => a.checks.filter(c => c.source === 'MANUAL_REVIEW' && c.binding === a.binding && c.clearedBy).map(c => c.clearedBy as string);
export const reviewReason = (reason: unknown): reason is string => typeof reason === 'string' && reason.trim().length >= 10 && reason.length <= 1000 && !/[0-9]{8,}|[A-Z]{5}[0-9]{4}[A-Z]/.test(reason);
/** Approved by someone other than the owner, the recommender and whoever cleared a sanctions match. */
function independentlyApproved(a: Application, governance: Governance = DEFAULT_GOVERNANCE) {
    const clearers = sanctionsClearers(a);
    return a.state === 'APPROVED' && !approvalIssues(a, governance) && a.decisions.some(d => d.action === 'approve' && d.binding === a.binding && d.actor !== a.owner && d.actor !== a.recommendation?.actor && !clearers.includes(d.actor));
}
/** Jurisdiction restrictions on the merchant country and every person's residence. */
export function restrictionIssues(a: Application, governance: Governance = DEFAULT_GOVERNANCE) {
    const codes = [a.profile.country, ...a.profile.people.map(p => p.residenceCountry).filter((c): c is string => Boolean(c))];
    const blocked = codes.some(c => governance.restrictions[c]?.level === 'BLOCK_VERIFICATION');
    const eddMissing = restrictionRequiresEdd(a.profile.country, governance) && !a.checks.some(c => c.kind === 'EDD' && authoritative(a, c, governance));
    return { blocked, eddMissing };
}
export function approvalIssues(a: Application, governance: Governance = DEFAULT_GOVERNANCE) {
    const required = requirements(a.profile);
    const today = new Date().toISOString().slice(0, 10);
    // DigiLocker-only identity is proven by its PASSED provider check (missingChecks), never by a document.
    const missingEvidence = required.some(r => !providerOnlyEvidence(r.types) && !a.documents.some(d => d.slot === r.key && d.active && d.scan === 'CLEAN' && r.types.includes(d.type) && (!d.expiry || d.expiry > today)));
    const missingChecks = required.some(r => r.checks.some(kind => !a.checks.some(c => c.slot === r.key && c.kind === kind && authoritative(a, c, governance))));
    const restricted = restrictionIssues(a, governance);
    const consentExpiry = Date.parse(a.consent?.expiresAt ?? '');
    const unsafeEvidence = a.documents.some(d => d.active && (NON_UPLOADABLE_TYPES.includes(d.type) || !currentOcrMatches(a.profile, d) || d.barcode?.status === 'MISMATCH' || (d.fraudSignals !== undefined && d.fraudSignals.status !== 'CLEAN')));
    const sanctionsIssues = (a.sanctionsScreenings ?? []).some(r => r.binding === a.binding && (r.outcome === 'CONFIRMED_HIT' || r.reviewDecision === 'CONFIRM_HIT' || (r.outcome === 'POTENTIAL_MATCH' && !(r.reviewDecision === 'DISMISS_FALSE_POSITIVE' && r.confirmedBy))));
    const consentBlocked = !hasActiveConsentFor(a, 'IDENTITY_VERIFICATION') || !hasActiveConsentFor(a, 'SANCTIONS_SCREENING');
    return issues(a.profile, true).length > 0 || missingEvidence || unsafeEvidence || missingChecks || restricted.blocked || restricted.eddMissing || sanctionsIssues || consentBlocked || !a.checks.length || a.checks.some(c => !authoritative(a, c, governance)) || !a.consent?.external || !Number.isFinite(consentExpiry) || consentExpiry <= Date.now() || a.binding !== hash([a.profile, a.documents.filter(d => d.active).map(d => [d.id, d.hash]), a.consent]) || !a.recommendation || a.recommendation.actor === a.owner || a.recommendation.binding !== a.binding;
}

export function activationReadiness(a: Application, governance: Governance = DEFAULT_GOVERNANCE) {
    const validApproval = independentlyApproved(a, governance);
    const hasSimulated = a.checks.some(c => c.simulated || c.mode === 'MOCK_SIMULATION') || Boolean(a.hostedSessions?.some(s => s.simulated || s.mode === 'MOCK_SIMULATION'));
    const approvedReason = hasSimulated
        ? 'Independent DEMO/simulated KYC review recorded (DEMO / NOT GOVERNMENT VERIFIED). Mock verification cannot activate real merchant accounts or payments.'
        : 'Independent sandbox KYC approval recorded. Provider authorisation and separate financial activation are still required.';
    return { environment: 'TEST', liveEnabled: false, eligible: false, ...(hasSimulated ? { simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const } : {}), kyc: validApproval ? (hasSimulated ? 'DEMO_APPROVED' : 'SANDBOX_APPROVED') : 'NOT_VERIFIED', settlement: 'NOT_ACTIVATED', reason: validApproval ? approvedReason : 'Complete current verification and independent review before requesting financial activation.', capabilities: a.profile.capabilities.map(capability => ({ capability, decision: a.state === 'REJECTED' ? 'REJECTED' : validApproval ? 'APPROVED' : ['VERIFICATION_PENDING','UNDER_REVIEW'].includes(a.state) ? 'UNDER_REVIEW' : 'REQUESTED', activation: 'RESTRICTED', providerAuthorised: false, ...(capability === 'CROSS_BORDER' ? { reason: 'Separate cross-border compliance and provider authorisation required.' } : {}) })) };
}

export class OnboardingService {
    constructor(private repo: Repository, private security: (sub: string) => Promise<{
        methods: string[];
        confirmed: boolean;
        accountUrl: string;
    }>, private scanner = scan, private verification?: VerificationRuntime, private cashfree?: CashfreeRuntime, private governance: Governance = DEFAULT_GOVERNANCE, private ocr: OcrEngine = localOcrEngine(), private mockMode = false, private trustedIssuers: ReadonlyMap<string, TrustedSigningIssuer> = new Map(), private engine: ConfigurableVerificationEngine = new ConfigurableVerificationEngine({ governance })) { }
    /** Local US driving licence barcode reader; undefined when the local OCR Python is not configured. */
    barcodeEngine: BarcodeEngine | undefined = localBarcodeEngine();
    async list(p: Principal, t: string) { checkScope(p, t); return (await this.repo.list(t)).filter(a => p.scope.legalEntityIds.includes(a.legalEntity) && (reviewer(p) || a.owner === p.sub)).map(a => ({ id: a.id, legalName: a.profile.legalName, draftName:a.draftName, state: a.state, version: a.version, updated: a.updated })); }
    async openRegistration(p: Principal, t: string) {
        checkScope(p,t);
        if (p.scope.kind !== 'merchant' || !p.personas.includes('MOWN')) throw errors.forbidden();
        const app=this.repo.openApplication ? await this.repo.openApplication(t,p.sub,p.scope.legalEntityIds) : (await this.repo.list(t)).filter(a=>a.owner===p.sub && p.scope.legalEntityIds.includes(a.legalEntity) && ['DRAFT','INFORMATION_REQUIRED'].includes(a.state)).sort((a,b)=>b.updated.localeCompare(a.updated)||b.id.localeCompare(a.id))[0];
        return app ? {id:app.id,legalName:app.profile.legalName,draftName:app.draftName,state:app.state,version:app.version} : null;
    }
    async customerJourney(p: Principal, tenant: string) {
        checkScope(p, tenant);
        const records = this.repo.applicationPage ? (await this.repo.applicationPage(tenant, { owner: p.sub, legalEntityIds: p.scope.legalEntityIds, limit: 1 })).records : (await this.repo.list(tenant)).filter(a => a.owner === p.sub && p.scope.legalEntityIds.includes(a.legalEntity));
        const app = records[0];
        const dashboardAllowed = Boolean(app && independentlyApproved(app, this.governance));
        return { state: app?.state === 'APPROVED' && !dashboardAllowed ? 'REVERIFICATION_REQUIRED' : app?.state ?? 'NOT_STARTED', destination: dashboardAllowed ? '/' : '/merchants?screen=ZP-BRW-002' + (app ? '&application=' + app.id : ''), applicationId: app?.id, resumeStep: app?.state === 'INFORMATION_REQUIRED' && app.corrections?.length ? 'tax' : app?.step, dashboardAllowed, financialServicesEnabled: false as const, emailVerified: true, reason: app?.state === 'APPROVED' && !dashboardAllowed ? 'This stored approval requires current verification before dashboard access.' : app?.information };
    }
    async applicationPage(p: Principal, t: string, cursor?: string, state?: string) {
        checkScope(p, t);
        if (cursor && !z.uuid().safeParse(cursor).success) throw invalid('Invalid application cursor');
        if (state && !['DRAFT','VERIFICATION_PENDING','INFORMATION_REQUIRED','UNDER_REVIEW','APPROVED','REJECTED','SUSPENDED'].includes(state)) throw invalid('Unsupported application status');
        const page = this.repo.applicationPage ? await this.repo.applicationPage(t, { owner: reviewer(p) ? undefined : p.sub, legalEntityIds: p.scope.legalEntityIds, cursor, state, limit: 20 }) : { records: (await this.repo.list(t)).filter(a => p.scope.legalEntityIds.includes(a.legalEntity) && (reviewer(p) || a.owner === p.sub) && (!state || a.state === state)), nextCursor: undefined };
        return { items: page.records.map(a => ({ id: a.id, legalName: a.profile.legalName, draftName:a.draftName, state: a.state, version: a.version, updated: a.updated })), nextCursor: page.nextCursor };
    }
    async get(p: Principal, t: string, id: string) { checkScope(p, t); const a = await this.repo.get(t, id); if (!a)
        throw errors.notFound('Application'); access(p, a); return this.view(a, p, await this.configured()); }
    private veriff?: VeriffRuntime;
    private orchestrator?: VerificationOrchestrator;
    /** Registry v3 providers beyond Sumsub and Cashfree. Never enables a provider: each reports its own configuration. */
    useProviders(providers: { veriff?: VeriffRuntime; orchestrator?: VerificationOrchestrator }) { this.veriff = providers.veriff; this.orchestrator = providers.orchestrator; }
    private async configured(): Promise<(p: ProviderId3) => boolean> {
        return (this.orchestrator ?? new VerificationOrchestrator({ SUMSUB: this.verification, CASHFREE_SECUREID: this.cashfree })).configured();
    }
    /**
     * Three separate decisions. Document verification never approves a merchant, and approval never enables payments:
     * payments stay disabled in TEST whatever the checks say.
     */
    verificationSummary(a: Application, configured: (p: ProviderId3) => boolean) {
        const checks = a.checks.map(c => { const status: VerificationStatus = statusOf(a, c, authoritative(a, c, this.governance), configured, this.governance); return { slot: c.slot, kind: c.kind, status, provider: providerOf(a, c) ?? null }; });
        const merchantApproved = a.state === 'APPROVED' && !approvalIssues(a, this.governance);
        const lifecycle = applicationLifecycle(a, configured);
        const dashboard = dashboardVerificationView(a, lifecycle, checks, { mockMode: this.mockMode });
        const simulated = Boolean(dashboard.simulated);
        const indiaStatuses = indiaVerificationBreakdown(a);
        const engine = this.engine.evaluateApplication(a, configured);
        const consents = consentSummary(a);
        const beneficialOwnership = beneficialOwnershipBreakdown(a);
        const sanctions = sanctionsBreakdown(a);
        const documentEvidence = documentEvidenceSummary(a);
        return {
            registry: 'v3', checks,
            lifecycle,
            dashboard,
            engine,
            consents,
            beneficialOwnership,
            sanctions,
            documentEvidence,
            ...(indiaStatuses ? { indiaStatuses } : {}),
            ...(simulated ? { simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const } : {}),
            documentsVerified: { verified: checks.filter(c => c.status === 'VERIFIED').length, total: checks.length, complete: checks.length > 0 && checks.every(c => c.status === 'VERIFIED') },
            merchantApproved, paymentsEnabled: false as const,
            paymentsReason: simulated
                ? 'DEMO / NOT GOVERNMENT VERIFIED: Mock verification never enables real merchant accounts or payments; separate financial activation and compliance authorisation remain blocked.'
                : 'Payments are never enabled by verification or approval; separate financial activation and compliance authorisation are required.',
        };
    }
    /** Reviewer-only completion metrics from stored TEST applications in one tenant. Never a claimed success rate. */
    async verificationMetrics(p: Principal, t: string) {
        checkScope(p, t); if (!reviewer(p)) throw errors.forbidden();
        const configured = await this.configured();
        const apps = (await this.repo.list(t)).filter(a => p.scope.legalEntityIds.includes(a.legalEntity));
        const history = await this.repo.verificationAttempts?.(t, apps.map(a => a.id));
        const completion = verificationMetrics(apps.map(app => ({ app, statuses: app.checks.map(check => ({ check, status: statusOf(app, check, authoritative(app, check, this.governance), configured, this.governance) })) })));
        return { ...completion, attempts: { storage: history?.storage ?? 'NOT_MIGRATED', ...attemptMetrics(history?.records ?? []) }, population: 'SCOPED_APPLICATIONS_MAX_100' };
    }
    view(a: Application, p: Principal, configured: (p: ProviderId3) => boolean = () => false) {
        const profile = structuredClone(a.profile);
        if (a.state !== 'DRAFT' && a.state !== 'INFORMATION_REQUIRED') {
            if (profile.taxIdentifiers) profile.taxIdentifiers = Object.fromEntries(Object.entries(profile.taxIdentifiers).map(([country, value]) => [country, value.replace(/.(?=.{4})/g, '•')]));
            profile.pan = profile.pan.replace(/.(?=.{4})/g, '•');
            if (profile.bank.iban) profile.bank.iban = profile.bank.iban.replace(/.(?=.{4})/g, '•');
            profile.bank.account = profile.bank.account.replace(/.(?=.{4})/g, '•');
            profile.people = profile.people.map(x => ({ ...x, ssnLast4: x.ssnLast4 ? '••••' : x.ssnLast4, pan: x.pan.replace(/.(?=.{4})/g, '•'), identityReference: x.identityReference.replace(/.(?=.{4})/g, '•') }));
        }
        return { ...a, verification: this.verificationSummary(a, configured), countryReadiness: { version: countryConfig(a.profile.country).version, collection: countryConfig(a.profile.country).collection, submission: supportsVerification(a.profile), provider: countryConfig(a.profile.country).provider, sources: countryConfig(a.profile.country).sources }, hostedSessions: (a.hostedSessions ?? []).map(({ captureUrl: _captureUrl, ...s }) => s), profile, documents: a.documents.map(({ content: _content, hash: _hash, ...d }) => d), requirements: requirements(a.profile).map(r => ({ ...r, reuseCandidates: a.documents.filter(d => d.active && d.scan === 'CLEAN' && !d.source && !NON_UPLOADABLE_TYPES.includes(d.type) && (!d.expiry || d.expiry > new Date().toISOString().slice(0, 10))).filter(d => { const from = requirements(a.profile).find(x => x.key === d.slot); return Boolean(from && reusable(a.profile, from, r)); }).map(d => ({ id: d.id, filename: d.filename, addressConfirmation: d.slot.startsWith('IDENTITY:') && r.key.startsWith('ADDRESS:') })) })), issues: issues(a.profile, true), providerDependencies: [...providerDependencies, ...selfHostedScreeners], paymentEligibility: activationReadiness(a, this.governance), ...(reviewer(p) ? {} : { reviewAssignment: undefined, escalation: undefined, recommendation: undefined, hostedSessions: (a.hostedSessions ?? []).map(({ id, subject, state, createdAt, reason, simulated, mode }) => ({ id, subject, state, createdAt, reason, ...(simulated ? { simulated, mode } : {}) })), checks: a.checks.map(({ kind, state, source, reason, slot, simulated, mode }) => ({ kind, state, source, reason, slot, ...(simulated ? { simulated, mode } : {}) })), decisions: a.decisions.map(({ action, at }) => ({ action, at })) }) };
    }
    async command(p: Principal, t: string, id: string | undefined, action: string, b: Record<string, unknown>, key: string, request: string, registration?: { businessName: string }) {
        checkScope(p, t);
        if (action === 'create' && id) throw invalid('Start registration through the applications endpoint.');
        if (registration && (action !== 'create' || p.scope.kind !== 'merchant' || !p.personas.includes('MOWN') || !p.scope.legalEntityIds[0])) throw errors.forbidden();
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        if (action === 'create' && (id || p.scope.kind !== 'merchant' || !p.personas.includes('MOWN') || !p.scope.legalEntityIds[0])) throw errors.forbidden();
        const appId = id ?? randomUUID();
        const out = await this.repo.command(t, p.sub, key, hash([id ?? 'new', action, b]), appId, request, async (current) => {
            if (action === 'create') {
                if (current)
                    throw invalid('Application already exists');
                if (p.scope.kind !== 'merchant' || !p.personas.includes('MOWN'))
                    throw errors.forbidden();
                const parsed = profileSchema.safeParse(b.profile);
                if (!parsed.success)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid draft', undefined, parsed.error.issues.map(x => ({ path: x.path.join('.'), message: x.message })));
                const a: Application = { ...(registration ? {draftName:registration.businessName.slice(0,150)} : {}), id: appId, tenant: t, legalEntity: p.scope.legalEntityIds[0] ?? '', owner: p.sub, version: 1, state: 'DRAFT', profile: parsed.data, step: 'businessType', documents: [], checks: [], decisions: [], updated: new Date().toISOString() };
                if (!a.legalEntity)
                    throw errors.forbidden();
                notify(a, 'application.created');
                return { app: a, event: { name: 'application.created', detail: { policy: supportsVerification(a.profile) ? POLICY : 'UNSUPPORTED_COUNTRY_DRAFT_1' } } };
            }
            if (!current)
                throw errors.notFound('Application');
            access(p, current, action !== 'review');
            version(current, b);
            const a = structuredClone(current);
            a.version++;
            a.updated = new Date().toISOString();
            let event = 'application.' + action;
            let detail: Record<string, unknown>;
            // Legacy Aadhaar card images (uploaded before this safeguard) are withdrawn and their content erased on
            // the owner's next change. They can never be previewed, reused or counted as evidence.
            let aadhaarImagesErased = 0;
            if (['save', 'upload', 'rescan', 'reuse', 'submit'].includes(action) && ['DRAFT', 'INFORMATION_REQUIRED'].includes(a.state))
                for (const d of a.documents) if (NON_UPLOADABLE_TYPES.includes(d.type) && d.content) {
                    if (d.active) { a.checks = []; a.binding = undefined; a.consent = undefined; a.recommendation = undefined; }
                    d.active = false; d.content = ''; aadhaarImagesErased++;
                }
            if (!(supportsVerification(a.profile) || (a.profile.country !== 'IN' && countryConfig(a.profile.country).submission)) && action !== 'save' && action !== 'notification_read' && !(a.profile.country !== 'IN' && countryConfig(a.profile.country).collection && ['upload','rescan','reuse'].includes(action))) throw invalid('This country supports draft saving only. Approved local policy and authorized verification access are required.');
            if (action === 'save') {
                mutable(a);
                const parsed = profileSchema.safeParse(b.profile);
                if (!parsed.success)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid draft', undefined, parsed.error.issues.map(x => ({ path: x.path.join('.'), message: x.message })));
                const profile = forCountry(parsed.data, current.profile);
                // Only where Aadhaar can apply (Indian merchant or Indian resident); elsewhere 12-digit identifiers are common.
                const aadhaarFields = profile.country === 'IN' || profile.people.some(x => x.residenceCountry === 'IN') ? fullAadhaarPaths(profile) : [];
                if (aadhaarFields.length)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Correct the highlighted fields', undefined, aadhaarFields.map(path => ({ path, message: 'Do not enter a full Aadhaar number. Only the last 4 digits are used.' })));
                // A draft saved before a format rule existed stays saveable and navigable while that value is
                // unchanged; it is still listed as an issue and blocks submission until the person corrects it.
                const at = (p: unknown, path: string) => path.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], p);
                const outdated = issues(current.profile);
                const found = issues(profile).filter(x => !(outdated.some(o => o.path === x.path && o.message === x.message) && hash([at(profile, x.path)]) === hash([at(current.profile, x.path)])));
                if (found.length)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Correct the highlighted fields', undefined, found);
                if (typeof b.step !== 'string' || ![...onboardingSteps, 'fraud', 'taxExtra', 'climate'].includes(b.step as typeof onboardingSteps[number]))
                    throw invalid('Unknown onboarding step');
                a.profile = profile;
                a.step = b.step;
                const needed = requirements(a.profile);
                const before = hash(current.profile);
                const countryChanged = current.profile.country !== a.profile.country;
                if (before !== hash(a.profile)) {
                    // Evidence collected for another jurisdiction never stays active; it remains in history.
                    for (const d of a.documents)
                        if (countryChanged || !needed.some(r => r.key === d.slot && r.types.includes(d.type)))
                            d.active = false;
                    a.checks = [];
                    a.binding = undefined;
                    a.consent = undefined;
                    a.recommendation = undefined;
                }
                detail = { step: b.step, policy: supportsVerification(a.profile) ? POLICY : 'UNSUPPORTED_COUNTRY_DRAFT_1' };
            }
            else if (action === 'upload') {
                mutable(a);
                if (b.testDataOnly !== true)
                    throw invalid('Only approved fictional sandbox documents may be uploaded.');
                if (typeof b.type === 'string' && NON_UPLOADABLE_TYPES.includes(b.type))
                    throw invalid(AADHAAR_UPLOAD_REFUSAL);
                const r = requirements(a.profile).find(x => x.key === b.slot);
                if (!r || typeof b.type !== 'string' || !r.types.includes(b.type))
                    throw invalid('This document type is not accepted for this requirement.');
                if (typeof b.filename !== 'string' || !/^[-\w .()]{1,100}$/.test(b.filename) || typeof b.mime !== 'string' || typeof b.content !== 'string')
                    throw invalid('Select a valid document file.');
                const expiry = typeof b.expiry === 'string' && b.expiry ? b.expiry : undefined, issued = typeof b.issued === 'string' && b.issued ? b.issued : undefined, today = new Date().toISOString().slice(0, 10);
                for (const d of [expiry, issued])
                    if (d && (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0, 10) !== d))
                        throw invalid('Enter a valid document date.');
                if (expiry && expiry <= today || issued && issued > today)
                    throw invalid('The document date is not current.');
                if (r.key.startsWith('IDENTITY:') && ['PASSPORT', 'DRIVING_LICENSE'].includes(b.type) && !expiry)
                    throw invalid('Enter the printed expiry.');
                if (r.key.startsWith('ADDRESS:') && r.subject !== 'business' && b.type === 'UTILITY_BILL' && (!issued || Date.now() - Date.parse(issued) > 62 * 86400000))
                    throw invalid('Provide a recent utility bill issue date and current-address follow-up evidence.');
                if (a.documents.length >= 100 || a.documents.reduce((n, d) => n + d.content.length, 0) + b.content.length > 56000000)
                    throw invalid('Application evidence storage limit reached. Contact compliance.');
                const bytes = decode(b.mime, b.content), h = digest(bytes);
                // Text layers (PDF) and file names are checked for a full Aadhaar number. Image pixels cannot be read
                // here; the type restriction above is the control for card images.
                if (containsFullAadhaar(b.filename) || (b.mime === 'application/pdf' && containsFullAadhaar(Buffer.from(bytes).toString('latin1'))))
                    throw invalid('This file appears to contain a full Aadhaar number. Remove or mask it before uploading.');
                if (a.documents.some(d => d.active && d.hash === h && d.slot !== r.key))
                    throw invalid('This file already exists. Use compatible evidence reuse rather than uploading it again.');
                const scanning = await this.scanner(b.mime, bytes);
                const tenantApps = await this.repo.list(t);
                const duplicateAcrossApplications = tenantApps.some(other => other.id !== a.id && other.documents.some(d => d.active && d.hash === h));
                this.invalidate(a, r.key);
                const doc: Evidence = { id: randomUUID(), slot: r.key, type: b.type, filename: b.filename, mime: b.mime, hash: h, content: b.content, scan: scanning, active: true, expiry, issued, version: a.version };
                doc.ocr = await assessOcr(this.ocr,a.profile,doc);
                doc.barcode = await assessLicenceBarcode(this.barcodeEngine, a.profile, doc);
                if (doc.ocr.status === 'PRIVACY_BLOCK') throw invalid('This document contains prohibited identity information. Mask it or choose another permitted document.');
                doc.fraudSignals = inspectDocumentForensics(b.mime, bytes, { duplicateAcrossApplications });
                a.documents.push(doc);
                detail = { documentId: doc.id, slot: r.key, scan: scanning, fraudStatus: doc.fraudSignals.status, fraudSignalCount: doc.fraudSignals.signals.length };
            }
            else if (action === 'rescan') {
                mutable(a);
                const d = a.documents.find(d => d.id === b.document && d.active && !d.source && (d.scan === 'UNAVAILABLE' || d.scan === 'CLEAN' && !currentOcrMatches(a.profile,d)));
                if (!d)
                    throw invalid('Only interrupted security scans or unresolved OCR may be retried.');
                const rescanBytes = decode(d.mime, d.content);
                d.scan = await this.scanner(d.mime, rescanBytes);
                d.ocr = await assessOcr(this.ocr,a.profile,d);
                d.barcode = await assessLicenceBarcode(this.barcodeEngine, a.profile, d);
                if (d.ocr.status === 'PRIVACY_BLOCK') { d.active = false; d.content = ''; }
                else { d.fraudSignals = inspectDocumentForensics(d.mime, rescanBytes, { duplicateAcrossApplications: d.fraudSignals?.signals.includes('duplicate_document_across_applications') }); }
                a.checks = [];
                a.binding = undefined;
                a.consent = undefined;
                a.recommendation = undefined;
                detail = { documentId: d.id, scan: d.scan };
            }
            else if (action === 'reuse') {
                mutable(a);
                const source = a.documents.find(d => d.id === b.source && d.active && d.scan === 'CLEAN' && !d.source && (!d.expiry || d.expiry > new Date().toISOString().slice(0, 10)));
                const from = requirements(a.profile).find(r => r.key === source?.slot), to = requirements(a.profile).find(r => r.key === b.slot);
                if (!source || NON_UPLOADABLE_TYPES.includes(source.type) || !from || !to || !reusable(a.profile, from, to) || !to.types.includes(from.key.startsWith('IDENTITY:') && to.key.startsWith('ADDRESS:') ? 'GOVERNMENT_ADDRESS' : source.type))
                    throw invalid('No compatible current evidence is available for this requirement.');
                if (from.key.startsWith('IDENTITY:') && b.currentAddressMatches !== true)
                    throw invalid('Confirm that this accepted identity document shows the current declared address.');
                if (a.documents.length >= 100 || a.documents.reduce((n, d) => n + d.content.length, 0) + source.content.length > 56000000)
                    throw invalid('Application evidence storage limit reached.');
                this.invalidate(a, to.key);
                const reused: Evidence = { ...source, type: from.key.startsWith('IDENTITY:') ? 'GOVERNMENT_ADDRESS' : source.type, id: randomUUID(), slot: to.key, source: source.id, version: a.version };
                reused.ocr = await assessOcr(this.ocr,a.profile,reused);
                if (reused.ocr.status === 'PRIVACY_BLOCK') throw invalid('This document contains prohibited identity information.');
                a.documents.push(reused);
                detail = { source: source.id, slot: to.key };
            }
            else if (action === 'submit') {
                mutable(a);
                const found = issues(a.profile, true);
                if (found.length)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Complete the required details', undefined, found);
                if (b.terms !== TERMS || b.authority !== true || b.accuracy !== true || b.testDataOnly !== true)
                    throw invalid('Accept the current sandbox terms, accuracy and authority declarations.');
                // D4: a blocked jurisdiction (merchant or any person's residence) never starts verification; the draft stays.
                if (restrictionIssues(a, this.governance).blocked)
                    throw new AppError(409, 'INVALID_STATE', 'Verification cannot start for a restricted jurisdiction. Your draft remains saved.');
                const digilocker = requirements(a.profile).filter(r => providerOnlyEvidence(r.types));
                if (digilocker.length && !(await this.cashfree?.availability())?.digilocker)
                    throw invalid('Aadhaar identity is verified only through DigiLocker, which is not available. Choose another accepted identity document for: ' + digilocker.map(x => x.name).join(', '));
                const missing = requirements(a.profile).filter(r => !providerOnlyEvidence(r.types) && !a.documents.some(d => d.active && d.slot === r.key && r.types.includes(d.type) && d.scan === 'CLEAN' && (!d.expiry || d.expiry > new Date().toISOString().slice(0, 10))));
                if (missing.length)
                    throw invalid('Provide clean, current evidence for: ' + missing.map(x => x.name).join(', '));
                if (a.corrections?.some(id => a.documents.some(d => d.id === id && d.active)))
                    throw invalid('Replace the requested documents before resubmitting.');
                const security = await this.security(p.sub);
                if (!security.confirmed)
                    throw invalid('Complete account security with the identity provider before submitting.');
                a.consent = { actor: p.sub, version: a.version, terms: TERMS, at: a.updated, expiresAt: new Date(Date.now()+86400000).toISOString(), external: b.externalConsent === true };
                a.binding = hash([a.profile, a.documents.filter(d => d.active).map(d => [d.id, d.hash]), a.consent]);
                if (b.externalConsent === true)
                    a.consentGrants = createInitialConsentGrants(p.sub, TERMS, a.updated, a.consent.expiresAt, a.binding);
                a.submitted = a.updated;
                a.state = 'VERIFICATION_PENDING';
                a.information = undefined;
                a.corrections = undefined;
                a.recommendation = undefined;
                a.reviewAssignment = undefined;
                a.checks = requirements(a.profile).flatMap(r => r.checks.map(kind => ({ id: randomUUID(), slot: r.key, kind, state: 'UNAVAILABLE' as const, source: 'NOT_CONNECTED' as const, reason: b.externalConsent === true ? 'Authorised provider access is not configured.' : 'External verification consent is required.', binding: a.binding ?? '', attempts: 0 })));
                // Restriction-driven enhanced due diligence is a reviewer check even when the profile did not trigger it.
                if (restrictionRequiresEdd(a.profile.country, this.governance) && !a.checks.some(c => c.kind === 'EDD'))
                    a.checks.push({ id: randomUUID(), slot: 'EDD:business', kind: 'EDD', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', reason: 'jurisdiction_requires_edd', binding: a.binding ?? '', attempts: 0 });
                a.verificationLifecycle = {
                    phase: b.externalConsent === true ? 'AWAITING_PROVIDER' : 'RESTRICTED',
                    reason: b.externalConsent === true ? 'verification_started_waiting_for_initial_check' : 'external_verification_consent_required',
                    updatedAt: a.updated,
                    deadlineAt: a.consent.expiresAt,
                    retries: 0,
                };
                detail = { policy: POLICY, terms: TERMS, binding: a.binding, securityMethods: security.methods };
            }
            else if (action === 'deposits_confirm') {
                // The owner types the two simulated deposit amounts (cents). A wrong pair is recorded, not thrown, so attempts count.
                if (p.sub !== a.owner || !['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(a.state)) throw errors.forbidden();
                const result = confirmDeposits(a, b.amounts, Date.now());
                if (result === 'INVALID') throw invalid('Enter the two deposit amounts in cents (1 to 99) for the current deposits.');
                detail = { depositsId: a.microDeposits?.id, result, attempts: a.microDeposits?.attempts };
            }
            else if (action === 'notification_read') {
                const notification = a.notifications?.find(n => n.id === b.notification);
                if (!notification) throw errors.notFound('Notification');
                notification.readAt ??= a.updated;
                detail = { notificationId: notification.id };
            }
            else if (action === 'review') {
                if (!reviewer(p) || p.sub === a.owner)
                    throw errors.forbidden('Independent compliance reviewer required.');
                if (!reviewReason(b.reason))
                    throw invalid('Give a decision reason without sensitive identifiers (10–1000 characters).');
                const decision = String(b.decision);
                if (!['request_information', 'recommend', 'approve', 'reject', 'suspend', 'claim', 'note', 'escalate', 'resolve_escalation', 'manual_review', 'manual_review_confirm'].includes(decision))
                    throw invalid('Unknown decision');
                const reviewStates = ['VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED'];
                const allowed: Record<string, string[]> = { claim: reviewStates, note: reviewStates, escalate: reviewStates, resolve_escalation: reviewStates, request_information: ['VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED', 'APPROVED', 'REJECTED', 'SUSPENDED'], recommend: ['VERIFICATION_PENDING', 'UNDER_REVIEW'], approve: ['UNDER_REVIEW'], manual_review: ['VERIFICATION_PENDING', 'UNDER_REVIEW'], manual_review_confirm: ['VERIFICATION_PENDING', 'UNDER_REVIEW'], reject: ['VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED'], suspend: ['APPROVED'] };
                if (!allowed[decision]?.includes(a.state))
                    throw new AppError(409, 'INVALID_STATE', 'Decision is not allowed in this state');
                if (decision === 'claim') {
                    if (a.reviewAssignment && a.reviewAssignment.actor !== p.sub) throw errors.forbidden('This application is assigned to another independent reviewer.');
                    a.reviewAssignment = { actor: p.sub, at: a.updated, binding: a.binding ?? '' };
                }
                if (decision === 'escalate') a.escalation = { actor: p.sub, at: a.updated, reason: b.reason };
                if (decision === 'resolve_escalation') {
                    if (!p.personas.includes('PCOMP') || !a.escalation || a.escalation.actor === p.sub || a.escalation.resolvedBy) throw errors.forbidden('A different compliance officer must resolve this escalation.');
                    a.escalation.resolvedBy = p.sub; a.escalation.resolvedAt = a.updated;
                }
                if (['recommend', 'approve'].includes(decision) && a.escalation && !a.escalation.resolvedBy) throw invalid('Resolve the compliance escalation before recommending or approving.');
                if (decision === 'request_information') {
                    const ids = b.documents;
                    if (!Array.isArray(ids) || ids.some(id => !a.documents.some(d => d.id === id && d.active)))
                        throw invalid('Choose current documents requiring correction.');
                    a.state = 'INFORMATION_REQUIRED';
                    a.information = b.reason;
                    a.corrections = ids as string[];
                }
                if (decision === 'manual_review') {
                    // Controlled manual review: only checks no provider can perform, under a Compliance-approved policy,
                    // with current clean evidence. Never sanctions, never a provider-failed check, never a blocked jurisdiction.
                    const c = a.checks.find(x => x.id === b.check && x.binding === a.binding);
                    if (!c) throw invalid('Choose a current check.');
                    const policy = manualPolicyFor(a.profile.country, c.kind, this.governance, requirementOf(c.slot, a.profile.entity));
                    if (!('policy' in policy)) throw errors.forbidden('Manual review is not permitted for this check: ' + policy.reason);
                    if (c.state === 'PASSED' || (c.source === 'PROVIDER_SANDBOX' && c.state === 'FAILED')) throw invalid('Provider results cannot be replaced by manual review.');
                    const evidence = b.evidence;
                    if (!Array.isArray(evidence) || !evidence.length || evidence.length > 20 || evidence.some(id => !a.documents.some(d => d.id === id && d.active && d.scan === 'CLEAN' && !NON_UPLOADABLE_TYPES.includes(d.type))))
                        throw invalid('Cite current, clean evidence documents for a manual review.');
                    if (b.outcome !== 'PASSED' && b.outcome !== 'FAILED') throw invalid('Choose a manual review outcome.');
                    c.source = 'MANUAL_REVIEW'; c.state = 'PENDING'; c.reason = 'manual_review_awaiting_independent_confirmation';
                    c.manual = { policy: policy.policy.id, approvalReference: policy.policy.approvalReference, outcome: b.outcome, evidence: evidence as string[], reason: b.reason, by: p.sub, at: a.updated, binding: a.binding ?? '' };
                    a.recommendation = undefined;
                }
                if (decision === 'manual_review_confirm') {
                    const c = a.checks.find(x => x.id === b.check && x.binding === a.binding);
                    if (!c?.manual || c.source !== 'MANUAL_REVIEW' || c.manual.confirmedBy) throw invalid('Choose a manual review awaiting confirmation.');
                    if (!p.personas.includes('PCOMP') || c.manual.by === p.sub) throw errors.forbidden('A different compliance officer must confirm a manual review.');
                    const policy = manualPolicyFor(a.profile.country, c.kind, this.governance, requirementOf(c.slot, a.profile.entity));
                    if (!('policy' in policy) || policy.policy.id !== c.manual.policy) throw errors.forbidden('The manual review policy is no longer approved.');
                    c.manual.confirmedBy = p.sub; c.manual.confirmedAt = a.updated;
                    if (!manualResultValid({ ...a, checks: [{ ...c, state: c.manual.outcome }] }, { ...c, state: c.manual.outcome }, this.governance)) throw invalid('Manual review evidence is no longer current.');
                    c.state = c.manual.outcome; c.reason = c.state === 'PASSED' ? 'manual_review_confirmed' : 'manual_review_failed';
                    a.recommendation = undefined;
                }
                if (decision === 'reject')
                    a.state = 'REJECTED';
                if (decision === 'suspend')
                    a.state = 'SUSPENDED';
                if (decision === 'recommend') {
                    if (a.reviewAssignment?.actor !== p.sub || a.reviewAssignment.binding !== a.binding) throw errors.forbidden('Claim the current submission before recommending it.');
                    const check = { ...a, recommendation: { actor: p.sub, binding: a.binding ?? '' } };
                    if (approvalIssues(check, this.governance))
                        throw invalid(a.documents.some(d => d.active && d.fraudSignals && d.fraudSignals.status !== 'CLEAN') ? 'Suspicious or flagged document evidence requires investigation or corrected resubmission before approval.' : a.documents.some(d => d.active && !currentOcrMatches(a.profile,d)) ? 'Document extraction is unresolved. Request corrected or clearer evidence through the existing information-request flow; OCR cannot replace provider verification.' : 'Missing, failed or unavailable mandatory checks cannot be approved.');
                    a.recommendation = { actor: p.sub, binding: a.binding ?? '' };
                    a.state = 'UNDER_REVIEW';
                }
                if (decision === 'approve') {
                    if (!p.personas.includes('PCOMP')) throw errors.forbidden('Final approval requires compliance officer authority.');
                    if (sanctionsClearers(a).includes(p.sub)) throw errors.forbidden('Whoever cleared a sanctions match cannot approve the same application.');
                    if (a.state !== 'UNDER_REVIEW' || a.recommendation?.actor === p.sub || approvalIssues(a, this.governance))
                        throw invalid(a.documents.some(d => d.active && d.fraudSignals && d.fraudSignals.status !== 'CLEAN') ? 'Suspicious or flagged document evidence requires investigation or corrected resubmission before approval.' : a.documents.some(d => d.active && !currentOcrMatches(a.profile,d)) ? 'Document extraction is unresolved. Request corrected or clearer evidence through the existing information-request flow; OCR cannot replace provider verification.' : 'Current authoritative checks and a different reviewer’s recommendation are required.');
                    a.state = 'APPROVED';
                }
                if (!['claim', 'note', 'escalate', 'resolve_escalation'].includes(decision)) a.decisions.push({ actor: p.sub, action: decision, reason: b.reason, version: a.version, binding: a.binding ?? '', at: a.updated });
                event = 'review.' + decision;
                detail = { reason: b.reason, binding: a.binding ?? '', documents: a.corrections ?? [], ...(decision.startsWith('manual_review') ? { check: b.check, kind: a.checks.find(x => x.id === b.check)?.kind, outcome: a.checks.find(x => x.id === b.check)?.manual?.outcome, policy: a.checks.find(x => x.id === b.check)?.manual?.policy, evidence: a.checks.find(x => x.id === b.check)?.manual?.evidence } : {}) };
            }
            else
                throw invalid('Unknown application command');
            if (aadhaarImagesErased) detail = { ...detail, aadhaarImagesErased };
            notify(a, event);
            if (action === 'upload' && a.documents.at(-1)?.scan === 'INFECTED') notify(a, 'document.rejected');
            return { app: a, event: { name: event, detail } };
        }, registration ? {legalEntity:p.scope.legalEntityIds[0] ?? ''} : undefined);
        access(p, out, action !== 'review');
        return this.view(out, p, await this.configured());
    }
    private invalidate(a: Application, slot: string) { const roots = new Set(a.documents.filter(d => d.slot === slot && d.active).map(d => d.id)); for (const d of a.documents)
        if (roots.has(d.id) || d.source && roots.has(d.source))
            d.active = false; a.checks = []; a.binding = undefined; a.consent = undefined; a.recommendation = undefined; }
    async history(p: Principal, t: string, id: string, after: number) { checkScope(p, t); const a = await this.repo.get(t, id); if (!a)
        throw errors.notFound(); access(p, a); if (!reviewer(p))
        throw errors.forbidden(); return this.repo.history(t, id, after); }
    async preview(p: Principal, t: string, id: string, did: string) { checkScope(p, t); const a = await this.repo.get(t, id); if (!a)
        throw errors.notFound(); access(p, a); const d = a.documents.find(d => d.id === did); if (!d || d.scan !== 'CLEAN' || !d.content || NON_UPLOADABLE_TYPES.includes(d.type))
        throw errors.notFound('Document'); return { mime: d.mime, content: d.content }; }
    /**
     * A reviewer's decision on a sanctions screening alert (Q44). Clearing passes only the SANCTIONS
     * check the alert was raised for, as MANUAL_REVIEW; confirming fails it. Neither approves, rejects
     * or suspends the application: those stay separate review decisions.
     */
    async screeningDecision(p: Principal, t: string, alert: { id: string; applicationId: string; runId: string; subject: string; purpose: string; checkId?: string }, decision: 'clear' | 'confirm', reason: unknown) {
        checkScope(p, t);
        if (!reviewer(p)) throw errors.forbidden('Independent compliance reviewer required.');
        if (!reviewReason(reason)) throw invalid('Give a decision reason without sensitive identifiers (10–1000 characters).');
        const key = hash(['screening.decision', t, alert.id, p.sub]);
        const stable = key.slice(0, 8) + '-' + key.slice(8, 12) + '-4' + key.slice(13, 16) + '-8' + key.slice(17, 20) + '-' + key.slice(20, 32);
        return this.repo.command(t, p.sub, stable, hash([decision, reason]), alert.applicationId, alert.id, async current => {
            if (!current) throw errors.notFound('Application');
            access(p, current);
            if (current.owner === p.sub) throw errors.forbidden('Independent compliance reviewer required.');
            const a = structuredClone(current);
            a.version++;
            a.updated = new Date().toISOString();
            const check = a.checks.find(c => c.id === alert.checkId && c.kind === 'SANCTIONS' && c.binding === a.binding && c.state === 'PENDING');
            if (check) {
                check.state = decision === 'clear' ? 'PASSED' : 'FAILED';
                check.source = 'MANUAL_REVIEW';
                check.reference = 'zsa_' + alert.id;
                check.reason = decision === 'clear' ? 'manual_review_cleared' : 'manual_review_confirmed_match';
                if (decision === 'clear') check.clearedBy = p.sub;
            }
            return { app: a, event: { name: 'screening.alert.' + (decision === 'clear' ? 'cleared' : 'confirmed'), detail: { alertId: alert.id, runId: alert.runId, subject: alert.subject, purpose: alert.purpose, ...(alert.checkId ? { checkId: alert.checkId } : {}), checkUpdated: Boolean(check), reason, binding: a.binding ?? '' } } };
        });
    }
    /** Same response shape as before. Cashfree DigiLocker (India) is reported only when Sumsub is not configured. */
    async verificationAvailability() {
        const sumsub = await this.verification?.availability();
        if (sumsub?.configured) return sumsub;
        const cashfree = await this.cashfree?.availability();
        if (cashfree?.configured && cashfree.digilocker) {
            if ('simulated' in cashfree && cashfree.simulated) return cashfree;
            return { ...cashfree, reason: 'DigiLocker identity for Indian applicants is configured in sandbox; external connectivity has not been established by this status response.' };
        }
        return sumsub ?? { configured: false, provider: 'SUMSUB', reason: 'Authorised provider access is not configured.' };
    }
    async hosted(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string) {
        checkScope(p, t); const a = await this.repo.get(t, id); if (!a) throw errors.notFound(); access(p, a, true);
        // D2: Indian applicants use Cashfree DigiLocker only; Sumsub refuses India independently.
        if (a.profile.country === 'IN') {
            if (!this.cashfree) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
            return this.cashfree.startDigiLocker(t, id, p.sub, b, key);
        }
        // Registry v3: a person's identity capture goes to Veriff only when the orchestrator selects it as fallback.
        const subject = typeof b.subject === 'string' ? b.subject : '';
        if (this.veriff && subject !== 'business' && a.profile.people.some(x => x.id === subject)) {
            const choice = identityProviderFor(a, subject, await this.configured(), this.governance);
            if (choice.allowed && choice.provider === 'VERIFF') return this.veriff.start(t, id, p.sub, b, key);
        }
        if (!this.verification) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
        return this.verification.start(t, id, p.sub, b, key);
    }
    async refreshHosted(p: Principal, t: string, id: string, session: string) {
        checkScope(p, t); const a = await this.repo.get(t, id); if (!a) throw errors.notFound(); access(p, a);
        if (a.hostedSessions?.find(s => s.id === session)?.provider === 'CASHFREE_DIGILOCKER') {
            if (!this.cashfree) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
            await this.cashfree.refreshDigiLocker(t, id, session); return this.get(p, t, id);
        }
        if (a.hostedSessions?.find(s => s.id === session)?.provider === 'VERIFF') {
            if (!this.veriff) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
            await this.veriff.refresh(t, id, session); return this.get(p, t, id);
        }
        if (!this.verification) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
        await this.verification.refresh(t, id, session); return this.get(p, t, id);
    }
    async recordOfficialSource(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        if (!reviewer(p))
            throw errors.forbidden();
        const out = await this.repo.command(t, p.sub, key, hash([id, 'official_source', b]), id, request, async current => {
            if (!current || !p.scope.legalEntityIds.includes(current.legalEntity))
                throw errors.notFound('Application');
            version(current, b);
            const now = new Date().toISOString();
            const record = buildOfficialSourceRecord(current, p.sub, b, now);
            const a = structuredClone(current);
            a.version++;
            a.updated = now;
            a.officialSourceChecks = [...(a.officialSourceChecks ?? []), record];
            if (record.outcome !== 'MATCH')
                a.recommendation = undefined;
            notify(a, 'application.review');
            return {
                app: a,
                event: {
                    name: 'india.official_source.recorded',
                    detail: {
                        recordId: record.id,
                        kind: record.kind,
                        slot: record.slot,
                        source: record.source,
                        outcome: record.outcome,
                        officialStatus: record.officialStatus,
                        binding: record.binding,
                        evidenceDigest: record.evidenceDigest,
                        proofOfGovernmentVerification: false,
                    },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async confirmOfficialSource(p: Principal, t: string, id: string, recordId: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        if (!reviewer(p) || !p.personas.includes('PCOMP'))
            throw errors.forbidden();
        const out = await this.repo.command(t, p.sub, key, hash([id, 'official_source_confirm', recordId, b]), id, request, async current => {
            if (!current || !p.scope.legalEntityIds.includes(current.legalEntity))
                throw errors.notFound('Application');
            if (p.sub === current.owner)
                throw errors.forbidden();
            version(current, b);
            const a = structuredClone(current);
            const rec = (a.officialSourceChecks ?? []).find(r => r.id === recordId && r.binding === a.binding);
            if (!rec)
                throw errors.notFound('Official source check');
            if (rec.reviewer === p.sub)
                throw errors.forbidden();
            const now = new Date().toISOString();
            rec.confirmedBy = p.sub;
            rec.confirmedAt = now;
            a.version++;
            a.updated = now;
            return {
                app: a,
                event: {
                    name: 'india.official_source.confirmed',
                    detail: {
                        recordId: rec.id,
                        kind: rec.kind,
                        slot: rec.slot,
                        source: rec.source,
                        confirmedBy: p.sub,
                        binding: rec.binding,
                        proofOfGovernmentVerification: false,
                    },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async submitSignedIdentity(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        const out = await this.repo.command(t, p.sub, key, hash([id, 'signed_identity', b]), id, request, async current => {
            if (!current)
                throw errors.notFound('Application');
            access(p, current, true);
            version(current, b);
            const record = verifySignedIdentityEvidence(current, b, this.trustedIssuers, Date.now());
            const a = structuredClone(current);
            a.version++;
            a.updated = record.verifiedAt;
            a.signedIdentityEvidence = [...(a.signedIdentityEvidence ?? []), record];
            if (record.status !== 'DOCUMENT_AUTHENTICATED')
                a.recommendation = undefined;
            return {
                app: a,
                event: {
                    name: 'india.signed_identity.submitted',
                    detail: {
                        recordId: record.id,
                        subject: record.subject,
                        issuer: record.issuer,
                        keyId: record.keyId,
                        documentType: record.documentType,
                        algorithm: record.algorithm,
                        status: record.status,
                        binding: record.binding,
                        payloadDigest: record.payloadDigest,
                        consentReference: record.consentReference,
                        proofOfGovernmentRegistryApi: false,
                    },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async countryReadinessSummary(focus?: string[]) {
        return this.engine.readinessSummary(await this.configured(), focus);
    }
    async manageConsent(p: Principal, t: string, id: string, mode: 'grant' | 'revoke', b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const out = await this.repo.command(t, p.sub, key, hash([id, 'consent', mode, b]), id, request, async current => {
            if (!current)
                throw errors.notFound('Application');
            access(p, current, true);
            version(current, b);
            const a = structuredClone(current);
            a.consentGrants = mode === 'grant' ? grantConsents(a, p.sub, b, nowMs) : revokeConsents(a, p.sub, b, nowMs);
            a.version++;
            a.updated = nowIso;
            if (mode === 'revoke') {
                a.recommendation = undefined;
                if (a.consent) {
                    a.consent.external = hasActiveConsentFor(a, 'IDENTITY_VERIFICATION', nowMs) && hasActiveConsentFor(a, 'SANCTIONS_SCREENING', nowMs);
                }
            } else if (a.consent && hasActiveConsentFor(a, 'IDENTITY_VERIFICATION', nowMs) && hasActiveConsentFor(a, 'SANCTIONS_SCREENING', nowMs)) {
                a.consent.external = true;
            }
            return {
                app: a,
                event: {
                    name: mode === 'grant' ? 'consent.granted' : 'consent.revoked',
                    detail: { mode, purposes: Array.isArray(b.purposes) ? b.purposes : [], binding: a.binding ?? 'draft' },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async screenSanctions(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        const nowMs = Date.now();
        const out = await this.repo.command(t, p.sub, key, hash([id, 'sanctions_screen', b]), id, request, async current => {
            if (!current || !p.scope.legalEntityIds.includes(current.legalEntity) || (!reviewer(p) && current.owner !== p.sub))
                throw errors.notFound('Application');
            version(current, b);
            const adapterId = typeof b.adapterId === 'string' && b.adapterId.length <= 40 ? b.adapterId : undefined;
            const screened = await runSanctionsScreeningForApplication(current, this.engine, nowMs, adapterId);
            const a = structuredClone(current);
            a.sanctionsScreenings = [...(a.sanctionsScreenings ?? []), ...screened.records];
            a.checks = screened.checks;
            if (screened.records.some(r => r.outcome !== 'CLEAR'))
                a.recommendation = undefined;
            a.version++;
            a.updated = new Date(nowMs).toISOString();
            a.verificationLifecycle = applicationLifecycle(a, await this.configured(), nowMs);
            return {
                app: a,
                event: {
                    name: 'sanctions.screening.completed',
                    detail: {
                        binding: a.binding,
                        records: screened.records.map(r => ({ id: r.id, subject: r.subject, outcome: r.outcome, provider: r.provider })),
                    },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async reviewSanctionsHit(p: Principal, t: string, id: string, sanctionId: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        if (!reviewer(p))
            throw errors.forbidden();
        const parsed = reviewSanctionsSchema.safeParse(b);
        if (!parsed.success)
            throw new AppError(400, 'VALIDATION_FAILED', 'Invalid sanctions hit review request', undefined, parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
        const out = await this.repo.command(t, p.sub, key, hash([id, 'sanctions_review', sanctionId, b]), id, request, async current => {
            if (!current || !p.scope.legalEntityIds.includes(current.legalEntity))
                throw errors.notFound('Application');
            if (p.sub === current.owner)
                throw errors.forbidden();
            version(current, b);
            const a = structuredClone(current);
            const rec = (a.sanctionsScreenings ?? []).find(r => r.id === sanctionId && r.binding === a.binding);
            if (!rec)
                throw errors.notFound('Sanctions record');
            if (rec.outcome === 'NOT_VERIFIED' || !rec.reference || rec.provider === 'NOT_CONFIGURED')
                throw errors.forbidden('Manual sanctions resolution cannot replace an authorized screening provider.');
            const now = new Date().toISOString();
            const { decision } = parsed.data;
            if (decision === 'DISMISS_FALSE_POSITIVE') {
                if (!rec.reviewedBy) {
                    rec.reviewDecision = decision;
                    rec.reviewedBy = p.sub;
                    rec.reviewedAt = now;
                } else {
                    if (!p.personas.includes('PCOMP') || rec.reviewedBy === p.sub)
                        throw errors.forbidden('A different compliance officer must confirm dismissal of a potential sanctions match.');
                    rec.confirmedBy = p.sub;
                    rec.confirmedAt = now;
                    for (const c of a.checks) {
                        if (c.kind === 'SANCTIONS' && c.binding === a.binding && c.slot === `IDENTITY:${rec.subject}` && rec.outcome === 'POTENTIAL_MATCH') {
                            c.state = 'PASSED';
                            c.source = 'PROVIDER_SANDBOX';
                            c.reference = rec.reference;
                            c.reason = 'sanctions_false_positive_two_reviewer_confirmed';
                        }
                    }
                }
            } else {
                rec.reviewDecision = decision;
                rec.reviewedBy = p.sub;
                rec.reviewedAt = now;
                a.recommendation = undefined;
                if (decision === 'CONFIRM_HIT') {
                    for (const c of a.checks) {
                        if (c.kind === 'SANCTIONS' && c.binding === a.binding && (rec.subject === 'business' || c.slot === `IDENTITY:${rec.subject}`)) {
                            c.state = 'FAILED';
                            c.reason = 'sanctions_confirmed_hit';
                        }
                    }
                }
            }
            a.version++;
            a.updated = now;
            return {
                app: a,
                event: {
                    name: 'sanctions.hit.reviewed',
                    detail: { recordId: rec.id, decision, confirmedBy: rec.confirmedBy, binding: rec.binding },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async executeOfficialRegistryCheck(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        if (!reviewer(p))
            throw errors.forbidden();
        const out = await this.repo.command(t, p.sub, key, hash([id, 'registry_check', b]), id, request, async current => {
            if (!current || !p.scope.legalEntityIds.includes(current.legalEntity))
                throw errors.notFound('Application');
            if (p.sub === current.owner)
                throw errors.forbidden();
            version(current, b);
            if (!hasActiveConsentFor(current, 'REGISTRY_AND_TAX_LOOKUP'))
                throw new AppError(409, 'INVALID_STATE', 'Active registry lookup consent is required.');
            const now = new Date().toISOString();
            const res = await this.engine.lookupOfficialRegistry(current, `${current.id}:business`);
            const a = structuredClone(current);
            const target = a.checks.find(c => c.kind === 'BUSINESS' && c.slot === 'BUSINESS:business' && c.binding === a.binding);
            if (target) {
                target.attempts++;
                if (res.outcome === 'PASSED' && res.reference) {
                    target.state = 'PASSED';
                    target.source = 'PROVIDER_SANDBOX';
                    target.reference = res.reference;
                    target.reason = res.reason;
                    target.evidence = checkEvidence(`REGISTRY_${a.profile.country}`, res.reference, now, [res.fields.name, res.fields.registration]);
                } else if (res.outcome === 'FAILED') {
                    target.state = 'FAILED';
                    target.source = 'PROVIDER_SANDBOX';
                    target.reason = res.reason;
                    target.evidence = checkEvidence(`REGISTRY_${a.profile.country}`, res.reference, now, [res.fields.name, res.fields.registration]);
                    a.recommendation = undefined;
                } else if (res.outcome === 'PENDING') {
                    target.state = 'PENDING';
                    target.reason = res.reason;
                } else {
                    target.state = 'UNAVAILABLE';
                    target.source = 'NOT_CONNECTED';
                    target.reason = res.reason;
                }
            }
            a.version++;
            a.updated = now;
            return {
                app: a,
                event: {
                    name: 'official_registry.checked',
                    detail: { country: a.profile.country, outcome: res.outcome, reason: res.reason, binding: a.binding },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    async attestBeneficialOwnership(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string, request: string) {
        checkScope(p, t);
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
        if (!reviewer(p))
            throw errors.forbidden();
        const out = await this.repo.command(t, p.sub, key, hash([id, 'ownership_attest', b]), id, request, async current => {
            if (!current || !p.scope.legalEntityIds.includes(current.legalEntity))
                throw errors.notFound('Application');
            if (p.sub === current.owner || !current.binding)
                throw errors.forbidden();
            const binding = current.binding;
            version(current, b);
            const notes = typeof b.notes === 'string' ? b.notes.trim() : '';
            if (notes.length < 10 || notes.length > 500 || /[0-9]{8,}|[A-Z]{5}[0-9]{4}[A-Z]/.test(notes))
                throw invalid('Provide beneficial ownership review notes without sensitive identifiers.');
            const now = new Date().toISOString();
            const a = structuredClone(current);
            if (!a.ownershipAttestation || a.ownershipAttestation.binding !== binding) {
                a.ownershipAttestation = { actor: p.sub, at: now, binding, notes, proofOfRegistryUboApi: false };
            } else {
                if (!p.personas.includes('PCOMP') || a.ownershipAttestation.actor === p.sub || a.ownershipAttestation.confirmedBy)
                    throw errors.forbidden('A different compliance officer must confirm beneficial ownership attestation.');
                a.ownershipAttestation.confirmedBy = p.sub;
                a.ownershipAttestation.confirmedAt = now;
            }
            const attestationConfirmed = Boolean(a.ownershipAttestation.confirmedBy);
            a.version++;
            a.updated = now;
            return {
                app: a,
                event: {
                    name: attestationConfirmed ? 'beneficial_ownership.confirmed' : 'beneficial_ownership.attested',
                    detail: { binding, proofOfRegistryUboApi: false },
                },
            };
        });
        return this.view(out, p, await this.configured());
    }
    securityStatus(sub: string) { return this.security(sub); }
}
