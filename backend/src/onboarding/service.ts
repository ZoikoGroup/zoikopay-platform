import { countryConfig } from './countryConfig.js';
import { notify, type OnboardingNotification } from './notifications.js';
import type { HostedSession } from './hostedProvider.js';
import type { VerificationRuntime } from './verificationRuntime.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Principal } from '../authorization/principal.js';
import { AppError, errors } from '../types/errors.js';
import { profileSchema, issues, supportsVerification, requirements, reusable, POLICY, TERMS, onboardingSteps, type Profile } from './policy.js';
import type { Repository } from './repository.js';
import { hash } from './repository.js';
import { decode, digest, scan } from './documents.js';
import type { JobRecovery } from './verificationWorker.js';
import { providerDependencies } from './providers.js';
export interface Evidence {
    id: string;
    slot: string;
    type: string;
    filename: string;
    mime: string;
    hash: string;
    content: string;
    scan: 'CLEAN' | 'INFECTED' | 'UNAVAILABLE';
    active: boolean;
    source?: string;
    issued?: string;
    expiry?: string;
    version: number;
}
export interface Application {
    draftName?: string;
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
        reason: string;
        binding: string;
        attempts: number;
        recovery?: JobRecovery;
        reference?: string;
        /** MANUAL_REVIEW only: the reviewer who cleared a possible sanctions match (Q44). */
        clearedBy?: string;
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
/** A provider's result, or for SANCTIONS only a reviewer clearing a possible match (Q44 44.2). */
const authoritative = (a: Application, c: Check) => c.state === 'PASSED' && Boolean(c.reference) && c.binding === a.binding
    && (c.source === 'PROVIDER_SANDBOX' || (c.source === 'MANUAL_REVIEW' && c.kind === 'SANCTIONS' && Boolean(c.clearedBy)));
/** Four-eyes: whoever cleared a sanctions match may not approve the same application. */
export const sanctionsClearers = (a: Application) => a.checks.filter(c => c.source === 'MANUAL_REVIEW' && c.binding === a.binding && c.clearedBy).map(c => c.clearedBy as string);
export const reviewReason = (reason: unknown): reason is string => typeof reason === 'string' && reason.trim().length >= 10 && reason.length <= 1000 && !/[0-9]{8,}|[A-Z]{5}[0-9]{4}[A-Z]/.test(reason);
function independentlyApproved(a: Application) {
    const clearers = sanctionsClearers(a);
    return a.state === 'APPROVED' && !approvalIssues(a) && a.decisions.some(d => d.action === 'approve' && d.binding === a.binding && d.actor !== a.owner && d.actor !== a.recommendation?.actor && !clearers.includes(d.actor));
}
export function approvalIssues(a: Application) {
    const required = requirements(a.profile);
    const today = new Date().toISOString().slice(0, 10);
    const missingEvidence = required.some(r => !a.documents.some(d => d.slot === r.key && d.active && d.scan === 'CLEAN' && r.types.includes(d.type) && (!d.expiry || d.expiry > today)));
    const missingChecks = required.some(r => r.checks.some(kind => !a.checks.some(c => c.slot === r.key && c.kind === kind && authoritative(a, c))));
    const consentExpiry = Date.parse(a.consent?.expiresAt ?? '');
    return issues(a.profile, true).length > 0 || missingEvidence || missingChecks || !a.checks.length || a.checks.some(c => !authoritative(a, c)) || !a.consent?.external || !Number.isFinite(consentExpiry) || consentExpiry <= Date.now() || a.binding !== hash([a.profile, a.documents.filter(d => d.active).map(d => [d.id, d.hash]), a.consent]) || !a.recommendation || a.recommendation.actor === a.owner || a.recommendation.binding !== a.binding;
}

export function activationReadiness(a: Application) {
    const validApproval = independentlyApproved(a);
    return { environment: 'TEST', liveEnabled: false, eligible: false, kyc: validApproval ? 'SANDBOX_APPROVED' : 'NOT_VERIFIED', settlement: 'NOT_ACTIVATED', reason: validApproval ? 'Independent sandbox KYC approval recorded. Provider authorisation and separate financial activation are still required.' : 'Complete current verification and independent review before requesting financial activation.', capabilities: a.profile.capabilities.map(capability => ({ capability, decision: a.state === 'REJECTED' ? 'REJECTED' : validApproval ? 'APPROVED' : ['VERIFICATION_PENDING','UNDER_REVIEW'].includes(a.state) ? 'UNDER_REVIEW' : 'REQUESTED', activation: 'RESTRICTED', providerAuthorised: false, ...(capability === 'CROSS_BORDER' ? { reason: 'Separate cross-border compliance and provider authorisation required.' } : {}) })) };
}

export class OnboardingService {
    constructor(private repo: Repository, private security: (sub: string) => Promise<{
        methods: string[];
        confirmed: boolean;
        accountUrl: string;
    }>, private scanner = scan, private verification?: VerificationRuntime) { }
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
        const dashboardAllowed = Boolean(app && independentlyApproved(app));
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
        throw errors.notFound('Application'); access(p, a); return this.view(a, p); }
    view(a: Application, p: Principal) {
        const profile = structuredClone(a.profile);
        if (a.state !== 'DRAFT' && a.state !== 'INFORMATION_REQUIRED') {
            if (profile.taxIdentifiers) profile.taxIdentifiers = Object.fromEntries(Object.entries(profile.taxIdentifiers).map(([country, value]) => [country, value.replace(/.(?=.{4})/g, '•')]));
            profile.pan = profile.pan.replace(/.(?=.{4})/g, '•');
            if (profile.bank.iban) profile.bank.iban = profile.bank.iban.replace(/.(?=.{4})/g, '•');
            profile.bank.account = profile.bank.account.replace(/.(?=.{4})/g, '•');
            profile.people = profile.people.map(x => ({ ...x, ssnLast4: x.ssnLast4 ? '••••' : x.ssnLast4, pan: x.pan.replace(/.(?=.{4})/g, '•'), identityReference: x.identityReference.replace(/.(?=.{4})/g, '•') }));
        }
        return { ...a, countryReadiness: { version: countryConfig(a.profile.country).version, collection: countryConfig(a.profile.country).collection, submission: supportsVerification(a.profile), provider: countryConfig(a.profile.country).provider, sources: countryConfig(a.profile.country).sources }, hostedSessions: (a.hostedSessions ?? []).map(({ captureUrl: _captureUrl, ...s }) => s), profile, documents: a.documents.map(({ content: _content, hash: _hash, ...d }) => d), requirements: requirements(a.profile).map(r => ({ ...r, reuseCandidates: a.documents.filter(d => d.active && d.scan === 'CLEAN' && !d.source && (!d.expiry || d.expiry > new Date().toISOString().slice(0, 10))).filter(d => { const from = requirements(a.profile).find(x => x.key === d.slot); return Boolean(from && reusable(a.profile, from, r)); }).map(d => ({ id: d.id, filename: d.filename, addressConfirmation: d.slot.startsWith('IDENTITY:') && r.key.startsWith('ADDRESS:') })) })), issues: issues(a.profile, true), providerDependencies, paymentEligibility: activationReadiness(a), ...(reviewer(p) ? {} : { reviewAssignment: undefined, escalation: undefined, recommendation: undefined, hostedSessions: (a.hostedSessions ?? []).map(({ id, subject, state, createdAt, reason }) => ({ id, subject, state, createdAt, reason })), checks: a.checks.map(({ kind, state, source, reason, slot }) => ({ kind, state, source, reason, slot })), decisions: a.decisions.map(({ action, at }) => ({ action, at })) }) };
    }
    async command(p: Principal, t: string, id: string | undefined, action: string, b: Record<string, unknown>, key: string, request: string, registration?: { businessName: string }) {
        checkScope(p, t);
        if (action === 'create' && id) throw invalid('Start registration through the applications endpoint.');
        if (registration && (action !== 'create' || p.scope.kind !== 'merchant' || !p.personas.includes('MOWN') || !p.scope.legalEntityIds[0])) throw errors.forbidden();
        if (!z.uuid().safeParse(key).success)
            throw invalid('Use a UUID Idempotency-Key.');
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
            if (!supportsVerification(a.profile) && action !== 'save' && action !== 'notification_read' && !(a.profile.country !== 'IN' && countryConfig(a.profile.country).collection && ['upload','rescan','reuse'].includes(action))) throw invalid('This country supports draft saving only. Approved local policy and authorized verification access are required.');
            if (action === 'save') {
                mutable(a);
                const parsed = profileSchema.safeParse(b.profile);
                if (!parsed.success)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid draft', undefined, parsed.error.issues.map(x => ({ path: x.path.join('.'), message: x.message })));
                const found = issues(parsed.data);
                if (found.length)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Correct the highlighted fields', undefined, found);
                if (typeof b.step !== 'string' || ![...onboardingSteps, 'fraud', 'taxExtra', 'climate'].includes(b.step as typeof onboardingSteps[number]))
                    throw invalid('Unknown onboarding step');
                a.profile = parsed.data;
                a.step = b.step;
                const needed = requirements(a.profile);
                const before = hash(current.profile);
                if (before !== hash(a.profile)) {
                    for (const d of a.documents)
                        if (!needed.some(r => r.key === d.slot && r.types.includes(d.type)))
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
                if (a.documents.some(d => d.active && d.hash === h && d.slot !== r.key))
                    throw invalid('This file already exists. Use compatible evidence reuse rather than uploading it again.');
                const scanning = await this.scanner(b.mime, bytes);
                this.invalidate(a, r.key);
                const doc: Evidence = { id: randomUUID(), slot: r.key, type: b.type, filename: b.filename, mime: b.mime, hash: h, content: b.content, scan: scanning, active: true, expiry, issued, version: a.version };
                a.documents.push(doc);
                detail = { documentId: doc.id, slot: r.key, scan: scanning };
            }
            else if (action === 'rescan') {
                mutable(a);
                const d = a.documents.find(d => d.id === b.document && d.active && !d.source && d.scan === 'UNAVAILABLE');
                if (!d)
                    throw invalid('Only interrupted security scans may be retried.');
                d.scan = await this.scanner(d.mime, decode(d.mime, d.content));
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
                if (!source || !from || !to || !reusable(a.profile, from, to) || !to.types.includes(from.key.startsWith('IDENTITY:') && to.key.startsWith('ADDRESS:') ? 'GOVERNMENT_ADDRESS' : source.type))
                    throw invalid('No compatible current evidence is available for this requirement.');
                if (from.key.startsWith('IDENTITY:') && b.currentAddressMatches !== true)
                    throw invalid('Confirm that this accepted identity document shows the current declared address.');
                if (a.documents.length >= 100 || a.documents.reduce((n, d) => n + d.content.length, 0) + source.content.length > 56000000)
                    throw invalid('Application evidence storage limit reached.');
                this.invalidate(a, to.key);
                a.documents.push({ ...source, type: from.key.startsWith('IDENTITY:') ? 'GOVERNMENT_ADDRESS' : source.type, id: randomUUID(), slot: to.key, source: source.id, version: a.version });
                detail = { source: source.id, slot: to.key };
            }
            else if (action === 'submit') {
                mutable(a);
                const found = issues(a.profile, true);
                if (found.length)
                    throw new AppError(400, 'VALIDATION_FAILED', 'Complete the required details', undefined, found);
                if (b.terms !== TERMS || b.authority !== true || b.accuracy !== true || b.testDataOnly !== true)
                    throw invalid('Accept the current sandbox terms, accuracy and authority declarations.');
                const missing = requirements(a.profile).filter(r => !a.documents.some(d => d.active && d.slot === r.key && r.types.includes(d.type) && d.scan === 'CLEAN' && (!d.expiry || d.expiry > new Date().toISOString().slice(0, 10))));
                if (missing.length)
                    throw invalid('Provide clean, current evidence for: ' + missing.map(x => x.name).join(', '));
                if (a.corrections?.some(id => a.documents.some(d => d.id === id && d.active)))
                    throw invalid('Replace the requested documents before resubmitting.');
                const security = await this.security(p.sub);
                if (!security.confirmed)
                    throw invalid('Complete account security with the identity provider before submitting.');
                a.consent = { actor: p.sub, version: a.version, terms: TERMS, at: a.updated, expiresAt: new Date(Date.now()+86400000).toISOString(), external: b.externalConsent === true };
                a.binding = hash([a.profile, a.documents.filter(d => d.active).map(d => [d.id, d.hash]), a.consent]);
                a.submitted = a.updated;
                a.state = 'VERIFICATION_PENDING';
                a.information = undefined;
                a.corrections = undefined;
                a.recommendation = undefined;
                a.reviewAssignment = undefined;
                a.checks = requirements(a.profile).flatMap(r => r.checks.map(kind => ({ id: randomUUID(), slot: r.key, kind, state: 'UNAVAILABLE' as const, source: 'NOT_CONNECTED' as const, reason: b.externalConsent === true ? 'Authorised provider access is not configured.' : 'External verification consent is required.', binding: a.binding ?? '', attempts: 0 })));
                detail = { policy: POLICY, terms: TERMS, binding: a.binding, securityMethods: security.methods };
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
                if (!['request_information', 'recommend', 'approve', 'reject', 'suspend', 'claim', 'note', 'escalate', 'resolve_escalation'].includes(decision))
                    throw invalid('Unknown decision');
                const reviewStates = ['VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED'];
                const allowed: Record<string, string[]> = { claim: reviewStates, note: reviewStates, escalate: reviewStates, resolve_escalation: reviewStates, request_information: ['VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED', 'APPROVED', 'REJECTED', 'SUSPENDED'], recommend: ['VERIFICATION_PENDING', 'UNDER_REVIEW'], approve: ['UNDER_REVIEW'], reject: ['VERIFICATION_PENDING', 'UNDER_REVIEW', 'INFORMATION_REQUIRED'], suspend: ['APPROVED'] };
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
                if (decision === 'reject')
                    a.state = 'REJECTED';
                if (decision === 'suspend')
                    a.state = 'SUSPENDED';
                if (decision === 'recommend') {
                    if (a.reviewAssignment?.actor !== p.sub || a.reviewAssignment.binding !== a.binding) throw errors.forbidden('Claim the current submission before recommending it.');
                    const check = { ...a, recommendation: { actor: p.sub, binding: a.binding ?? '' } };
                    if (approvalIssues(check))
                        throw invalid('Missing, failed or unavailable mandatory checks cannot be approved.');
                    a.recommendation = { actor: p.sub, binding: a.binding ?? '' };
                    a.state = 'UNDER_REVIEW';
                }
                if (decision === 'approve') {
                    if (!p.personas.includes('PCOMP')) throw errors.forbidden('Final approval requires compliance officer authority.');
                    if (sanctionsClearers(a).includes(p.sub)) throw errors.forbidden('Whoever cleared a sanctions match cannot approve the same application.');
                    if (a.state !== 'UNDER_REVIEW' || a.recommendation?.actor === p.sub || approvalIssues(a))
                        throw invalid('Current authoritative checks and a different reviewer’s recommendation are required.');
                    a.state = 'APPROVED';
                }
                if (!['claim', 'note', 'escalate', 'resolve_escalation'].includes(decision)) a.decisions.push({ actor: p.sub, action: decision, reason: b.reason, version: a.version, binding: a.binding ?? '', at: a.updated });
                event = 'review.' + decision;
                detail = { reason: b.reason, binding: a.binding ?? '', documents: a.corrections ?? [] };
            }
            else
                throw invalid('Unknown application command');
            notify(a, event);
            if (action === 'upload' && a.documents.at(-1)?.scan === 'INFECTED') notify(a, 'document.rejected');
            return { app: a, event: { name: event, detail } };
        }, registration ? {legalEntity:p.scope.legalEntityIds[0] ?? ''} : undefined);
        access(p, out, action !== 'review');
        return this.view(out, p);
    }
    private invalidate(a: Application, slot: string) { const roots = new Set(a.documents.filter(d => d.slot === slot && d.active).map(d => d.id)); for (const d of a.documents)
        if (roots.has(d.id) || d.source && roots.has(d.source))
            d.active = false; a.checks = []; a.binding = undefined; a.consent = undefined; a.recommendation = undefined; }
    async history(p: Principal, t: string, id: string, after: number) { checkScope(p, t); const a = await this.repo.get(t, id); if (!a)
        throw errors.notFound(); access(p, a); if (!reviewer(p))
        throw errors.forbidden(); return this.repo.history(t, id, after); }
    async preview(p: Principal, t: string, id: string, did: string) { checkScope(p, t); const a = await this.repo.get(t, id); if (!a)
        throw errors.notFound(); access(p, a); const d = a.documents.find(d => d.id === did); if (!d || d.scan !== 'CLEAN')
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
    async verificationAvailability() { return this.verification?.availability() ?? { configured: false, provider: 'SUMSUB', reason: 'Authorised provider access is not configured.' }; }
    async hosted(p: Principal, t: string, id: string, b: Record<string, unknown>, key: string) {
        checkScope(p, t); const a = await this.repo.get(t, id); if (!a) throw errors.notFound(); access(p, a, true);
        if (!this.verification) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
        return this.verification.start(t, id, p.sub, b, key);
    }
    async refreshHosted(p: Principal, t: string, id: string, session: string) {
        checkScope(p, t); const a = await this.repo.get(t, id); if (!a) throw errors.notFound(); access(p, a);
        if (!this.verification) throw new AppError(503, 'INVALID_STATE', 'Authorised verification is not configured');
        await this.verification.refresh(t, id, session); return this.get(p, t, id);
    }
    securityStatus(sub: string) { return this.security(sub); }
}
