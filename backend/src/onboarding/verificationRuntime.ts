import { checkEvidence, hostedAttemptRecords } from './verificationEvidence.js';
import { compareName, compareIdentifier, compareDate } from './matching.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../types/errors.js';
import { hash, type Repository } from './repository.js';
import type { Application } from './service.js';
import { authenticateSumsubCallback, NonSandboxEventError } from './providerSecurity.js';
import { levelsFor, loadHostedGateway, screeningFrom, type HostedGateway, type HostedSession } from './hostedProvider.js';
import { identityNumberMatches } from './aadhaar.js';
import { DEFAULT_GOVERNANCE, providerGate, requirementOf, type Governance } from './verificationGate.js';
import { nextProvider, routePlan, type ProviderId3 } from './verificationCoverage3.js';
import { identityProviderFor } from './verificationOrchestrator.js';
import { classifyProviderFraudLabels } from './documentFraud.js';

const unavailable = () => new AppError(503, 'INVALID_STATE', 'Authorised sandbox verification is not configured');
const conflict = (message: string) => new AppError(409, 'INVALID_STATE', message);
const stableKey = (digest: string) => digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-4' + digest.slice(13, 16) + '-8' + digest.slice(17, 20) + '-' + digest.slice(20, 32);
import { evaluateOwnership, beneficiaryTypes } from './ownership.js';
export { beneficiaryTypes, ownershipSatisfied } from './ownership.js';
function eligible(a: Application, now: number) {
    return ['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(a.state) && Boolean(a.binding) && a.consent?.external === true && Number.isFinite(Date.parse(a.consent.expiresAt)) && Date.parse(a.consent.expiresAt) > now;
}
/** No provider bytes are logged or stored. Encrypted application aggregate and immutable audit own the workflow. */
export class VerificationRuntime {
    private gateway?: Promise<HostedGateway>;
    private timer?: ReturnType<typeof setInterval>;
    private draining = false;
    /** Circuit breaker: set when a correctly signed event proves the credentials are not sandbox-only. */
    private disabled?: string;
    /** Registry v3 order across runtimes (set by the application). Absent: single-provider behaviour of earlier phases. */
    private order?: () => Promise<(p: ProviderId3) => boolean>;
    constructor(private repo: Repository, private path?: string, private supplied?: HostedGateway, private now = () => Date.now(), private governance: Governance = DEFAULT_GOVERNANCE) {}
    useOrder(order: () => Promise<(p: ProviderId3) => boolean>) { this.order = order; }
    private async provider() {
        if (this.disabled) throw unavailable();
        if (this.supplied) return this.supplied;
        if (!this.path) throw unavailable();
        this.gateway ??= loadHostedGateway(this.path).catch(() => { this.gateway = undefined; throw unavailable(); });
        return this.gateway;
    }
    async gatewayStatus() {
        return this.provider();
    }
    async triggerDisable(externalUserId = 'unknown:unknown:unknown') {
        try {
            const g = await this.provider();
            await this.disable(g, externalUserId);
        } catch {
            this.disabled = 'non_sandbox_event';
            this.stopRecovery();
        }
    }
    private scoped(g: HostedGateway, tenant: string, id: string) {
        if (g.mockSimulation) {
            if (!/^[\w-]{1,100}$/.test(tenant) || !z.uuid().safeParse(id).success) throw unavailable();
            return;
        }
        if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
    }
    async availability() {
        try {
            const g = await this.provider();
            if (g.mockSimulation) {
                return { provider: 'SUMSUB', configured: true, environment: 'sandbox', biometricCapture: g.config.biometricCapture, simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const, reason: 'MOCK/SIMULATION mode active (DEMO / NOT GOVERNMENT VERIFIED). Uses fictional test data only; no external provider calls.' };
            }
            return { provider: 'SUMSUB', configured: true, environment: 'sandbox', biometricCapture: g.config.biometricCapture, reason: 'Configured; external connectivity has not been established by this status response.' };
        }
        catch { return { provider: 'SUMSUB', configured: false, environment: 'sandbox', biometricCapture: false, reason: this.disabled ? 'Disabled: a signed provider event was not in sandbox mode. Rotate credentials and obtain compliance review.' : 'Authorised provider account, entitled levels, approved fictional applications and private credentials required.' }; }
    }
    async start(tenant: string, id: string, actor: string, body: Record<string, unknown>, key: string) {
        const g = await this.provider();
        this.scoped(g, tenant, id);
        if (!z.uuid().safeParse(key).success) throw new AppError(400, 'VALIDATION_FAILED', 'Use a UUID Idempotency-Key');
        const sessionId = stableKey(hash([tenant, id, actor, key]));
        const configured = this.order ? await this.order() : undefined;
        const claimed = await this.repo.command(tenant, actor, key, hash(['hosted.start', id, body]), id, key, async current => {
            if (!current || current.owner !== actor || !eligible(current, this.now()) || current.version !== body.version) throw conflict('Reload the submitted application and its current consent before starting capture');
            if (body.testDataOnly !== true || body.hostedConsent !== true || (g.config.biometricCapture && body.biometricConsent !== true)) throw new AppError(400, 'VALIDATION_FAILED', 'Explicit hosted disclosure consent and separate biometric consent where applicable are required');
            const subject = String(body.subject);
            if (subject !== 'business' && !current.profile.people.some(p => p.id === subject)) throw new AppError(400, 'VALIDATION_FAILED', 'Choose a current application subject');
            const country = current.profile.country, residence = current.profile.people.find(p => p.id === subject)?.residenceCountry;
            // D2: never India. Registry, restrictions and approved account countries must all allow the subject.
            if (country === 'IN' || !g.config.countries.includes(country) || (residence && !g.config.countries.includes(residence))) throw conflict('This provider is not approved for this country');
            if (configured && subject !== 'business') {
                const choice = identityProviderFor(current, subject, configured, this.governance, this.now());
                if (!choice.allowed || choice.provider !== 'SUMSUB') throw conflict('Identity capture with this provider is not permitted: ' + (choice.allowed ? 'fallback_provider_selected' : choice.reason));
            }
            const levels = levelsFor(g.config, country), chosen = subject === 'business' ? levels.business : levels.individual;
            const gates = (g.config.coverage[chosen] ?? []).map(kind => providerGate('SUMSUB', kind, { country, residence }, this.governance));
            if (!gates.some(x => x.allowed)) throw conflict('Provider verification is not eligible here: ' + (gates.find(x => !x.allowed && x.reason === 'jurisdiction_blocked') ? 'jurisdiction_blocked' : 'provider_not_eligible_for_check'));
            const app = structuredClone(current), sessions = app.hostedSessions ?? [];
            if (sessions.length >= 60 || sessions.some(s => s.binding === app.binding && s.subject === subject && !['FAILED', 'EXHAUSTED'].includes(s.state))) throw conflict('Resume the existing capture or request provider status before creating another');
            const level = chosen;
            const session: HostedSession = { id: sessionId, provider: 'SUMSUB', subject, country, externalUserId: tenant + ':' + id + ':' + sessionId, binding: app.binding ?? '', level, state: 'CREATING', createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + 600000).toISOString(), attempts: 0, ...(g.mockSimulation ? { simulated: true, mode: 'MOCK_SIMULATION' as const } : {}), events: [] };
            app.hostedSessions = [...sessions, session]; app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.hosted.requested', detail: { sessionId, subject, binding: session.binding, consentVersion: app.consent?.version, biometricConsent: body.biometricConsent === true, policyApproval: g.config.policyApprovalReference } } };
        });
        const s = claimed.hostedSessions?.find(s => s.id === sessionId);
        if (!s) throw conflict('Capture session unavailable');
        // Persist creation before sending any provider request. Retry never repeats this POST after uncertainty.
        const current = await this.repo.get(tenant, id);
        const live = current?.hostedSessions?.find(x => x.id === sessionId);
        if (current && live && eligible(current, this.now()) && live.binding === current.binding && live.state === 'CAPTURE_REQUIRED' && live.captureUrl && Date.parse(live.expiresAt) > this.now()) return { sessionId, state: live.state, url: live.captureUrl };
        if (!current || !live || !eligible(current, this.now()) || live.state !== 'CREATING' || live.binding !== current.binding) throw conflict('Capture is pending recovery; refresh provider status');
        const deliveryKey = stableKey(hash(['hosted.send', sessionId]));
        let claimedSend = false;
        await this.repo.command(tenant, 'verification-worker', deliveryKey, hash(['send', sessionId]), id, sessionId, async record => {
            if (!record || !eligible(record, this.now())) throw conflict('Consent expired');
            const app = structuredClone(record), session = app.hostedSessions?.find(x => x.id === sessionId);
            if (!session || session.state !== 'CREATING' || session.attempts !== 0) throw conflict('Capture already dispatched');
            session.attempts = 1; session.leaseUntil = new Date(this.now() + 60000).toISOString();
            app.version++; app.updated = new Date(this.now()).toISOString(); claimedSend = true;
            return { app, event: { name: 'verification.hosted.dispatched', detail: { sessionId, binding: session.binding } } };
        });
        if (!claimedSend) throw conflict('Capture already dispatched; refresh provider status');
        let url: string | undefined;
        try { url = await g.create(s.externalUserId, s.level); }
        catch { await this.mark(tenant, id, sessionId, 'UNKNOWN', 'provider_creation_unknown'); return { sessionId, state: 'UNKNOWN', url: undefined }; }
        await this.mark(tenant, id, sessionId, 'CAPTURE_REQUIRED', 'complete_provider_hosted_capture', url);
        return { sessionId, state: 'CAPTURE_REQUIRED', url };
    }
    private async mark(t: string, id: string, sid: string, state: HostedSession['state'], reason: string, captureUrl?: string) {
        return this.repo.command(t, 'verification-worker', randomUUID(), hash([sid, state, reason]), id, sid, async current => {
            if (!current || !eligible(current, this.now())) throw conflict('Consent expired or application changed');
            const app = structuredClone(current), s = app.hostedSessions?.find(x => x.id === sid);
            if (!s || s.binding !== app.binding || !['CREATING', 'UNKNOWN'].includes(s.state)) throw conflict('Capture changed during provider request');
            s.state = state; s.reason = reason; if (captureUrl) s.captureUrl = captureUrl; s.leaseUntil = undefined; s.nextAttemptAt = new Date(this.now() + 30000).toISOString();
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.hosted.' + state.toLowerCase(), detail: { sessionId: sid, reason, binding: app.binding } } };
        });
    }
    async callback(raw: Buffer, headers: Record<string, string>) {
        const g = await this.provider();
        let event: ReturnType<typeof authenticateSumsubCallback>;
        try { event = authenticateSumsubCallback(raw, headers, g.webhookSecret); }
        catch (e) {
            if (e instanceof NonSandboxEventError) { await this.disable(g, e.externalUserId); throw new AppError(403, 'FORBIDDEN', 'Non-sandbox provider event refused; provider disabled'); }
            throw new AppError(401, 'FORBIDDEN', 'Invalid provider callback');
        }
        const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const stamp = typeof parsed.createdAtMs === 'string' ? parsed.createdAtMs : typeof parsed.createdAt === 'string' ? parsed.createdAt : '';
        const utc = /Z$|[+-]\d\d:\d\d$/.test(stamp) ? stamp : stamp.replace(' ', 'T') + 'Z';
        const timestamp = Date.parse(utc);
        if (!Number.isFinite(timestamp) || timestamp > this.now() + 300000 || timestamp < this.now() - 86400000) throw new AppError(400, 'VALIDATION_FAILED', 'Provider callback timestamp is outside the accepted window; reconcile current status');
        const [tenant, id, sid, extra] = event.externalUserId.split(':');
        if (!tenant || !id || !sid || extra || (!g.mockSimulation && (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id))) || !z.uuid().safeParse(id).success || !z.uuid().safeParse(sid).success) throw new AppError(400, 'VALIDATION_FAILED', 'Unbound provider callback');
        const key = stableKey(event.eventDigest);
        await this.repo.command(tenant, 'provider:SUMSUB', key, hash(['callback', event.eventDigest]), id, key, async current => {
            if (!current) throw conflict('Provider application unavailable');
            const app = structuredClone(current), s = app.hostedSessions?.find(s => s.id === sid);
            if (!s || s.provider !== 'SUMSUB' || s.externalUserId !== event.externalUserId || (s.applicantId && s.applicantId !== event.applicantId)) throw conflict('Provider session does not match');
            // Stale events are retained as audit evidence but cannot reactivate prior application versions.
            const active = eligible(app, this.now()) && s.binding === app.binding;
            if (active) { s.events = [...s.events.slice(-99), { digest: event.eventDigest, receivedAt: new Date(this.now()).toISOString(), providerAt: new Date(timestamp).toISOString() }]; s.nextAttemptAt = new Date(this.now()).toISOString(); }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: active ? 'verification.callback.received' : 'verification.callback.stale', detail: { sessionId: sid, digest: event.eventDigest, type: event.eventType, binding: s.binding } } };
        });
        return { accepted: true };
    }
    async refresh(tenant: string, id: string, sid: string, options: { allowApprovedAdverse?: boolean } = {}) {
        const g = await this.provider();
        this.scoped(g, tenant, id);
        const lease = randomUUID();
        const canUpdate = (a: Application) => eligible(a, this.now()) || (options.allowApprovedAdverse === true && a.state === 'APPROVED' && Boolean(a.binding));
        const claimed = await this.repo.command(tenant, 'verification-worker', randomUUID(), hash([sid, lease]), id, lease, async current => {
            if (!current || !canUpdate(current)) throw conflict('Current submitted application and consent required');
            const app = structuredClone(current), s = app.hostedSessions?.find(x => x.id === sid);
            if (!s || s.provider !== 'SUMSUB' || s.binding !== app.binding || (s.leaseUntil && Date.parse(s.leaseUntil) > this.now()) || s.state === 'EXHAUSTED' || (!options.allowApprovedAdverse && s.nextAttemptAt && Date.parse(s.nextAttemptAt) > this.now())) throw conflict('Provider refresh is not due');
            if (s.attempts >= 10) { s.state = 'EXHAUSTED'; s.reason = 'retry_exhausted'; }
            else { s.attempts++; s.leaseUntil = new Date(this.now() + 60000).toISOString(); s.refreshLease = lease; }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: s.state === 'EXHAUSTED' ? 'verification.recovery.exhausted' : 'verification.refresh.started', detail: { sessionId: sid, lease, attempt: s.attempts } } };
        });
        const s = claimed.hostedSessions?.find(x => x.id === sid);
        if (!s || s.state === 'EXHAUSTED') return;
        const configured = this.order ? await this.order() : undefined;
        let result: Awaited<ReturnType<HostedGateway['refresh']>> | undefined;
        try { result = await g.refresh(s.externalUserId, s.level); } catch { /* Persist unknown and backoff below; no pass from transport failure. */ }
        await this.repo.command(tenant, 'verification-worker', lease, hash([sid, lease, result ?? 'unknown']), id, lease, async current => {
            if (!current || !canUpdate(current)) throw conflict('Application or consent changed during refresh');
            const app = structuredClone(current), session = app.hostedSessions?.find(x => x.id === sid);
            if (!session || session.binding !== app.binding || session.refreshLease !== lease || !session.leaseUntil || Date.parse(session.leaseUntil) <= this.now() || (session.applicantId && result && session.applicantId !== result.applicantId)) throw conflict('Stale provider refresh');
            session.state = result?.state ?? 'UNKNOWN'; session.reason = result ? 'provider_' + result.state.toLowerCase() : 'provider_refresh_unavailable';
            session.leaseUntil = undefined; session.refreshLease = undefined;
            session.nextAttemptAt = new Date(this.now() + Math.min(3600000, 30000 * 2 ** session.attempts)).toISOString();
            if (result) {
                session.applicantId = result.applicantId; session.reviewId = result.reviewId; session.reviewAttempt = result.attempt;
                const normal = (v: string | undefined) => (v ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('en-IN');
                const person = app.profile.people.find(p => p.id === session.subject);
                const number = person && result.identity?.documentNumber ? identityNumberMatches(person.identityType, person.identityReference, result.identity.documentNumber) : 'MISSING';
                const matches = session.subject === 'business'
                    ? [compareName(app.profile.legalName, result.identity?.name), compareIdentifier('REGISTRATION', app.profile.registration, result.identity?.registration, 'registration')]
                    : person ? [compareName(person.name, result.identity?.name), compareDate(person.dob, result.identity?.dob, 'date_of_birth'), ...(person.identityType === 'AADHAAR' ? [] : [compareIdentifier('DOCUMENT_NUMBER', person.identityReference, result.identity?.documentNumber, 'document_number')])] : [];
                const identityMatches = matches.length > 0 && matches.every(m => m.status === 'MATCH') && (session.subject === 'business' || number === 'MATCH');
                const address = person?.address ?? app.profile.address;
                const levelCoverage = g.config.coverage[session.level] ?? [];
                const screening = screeningFrom(result.state, result.labels ?? [], levelCoverage.includes('SANCTIONS'));
                session.screening = screening; session.rejectType = result.rejectType;
                if (number === 'UNMASKED_AADHAAR') session.reason = 'provider_returned_unmasked_aadhaar_refused';
                const residence = person?.residenceCountry;
                for (const c of app.checks) if (c.binding === session.binding && c.slot.split(':')[1] === session.subject && levelCoverage.some(kind => kind === c.kind)) {
                    const gate = providerGate('SUMSUB', c.kind, { country: app.profile.country, residence }, this.governance);
                    if (!gate.allowed) { c.reason = 'provider_gate_' + gate.reason; continue; }
                    // A decision already recorded by another provider or session stands.
                    if (['PASSED', 'FAILED'].includes(c.state) && c.reference && c.reference !== result.applicantId) continue;
                    // A possible sanctions match from another screening waits for a person; a later clear result never overrides it.
                    if (c.kind === 'SANCTIONS' && c.state === 'PENDING' && c.reference && c.reference !== result.applicantId) continue;
                    // Registry v3: the business registry check belongs to Trulioo while it still has the turn.
                    if (configured && c.kind === 'BUSINESS') {
                        const plan = routePlan(app.profile.country, 'BUSINESS', requirementOf(c.slot, app.profile.entity), this.governance.restrictions);
                        const prior = (c.recovery?.attempts ?? []).filter(x => x.completedAt).map(x => ({ provider: x.provider ?? 'TRULIOO', outcome: x.outcome, reason: x.reason }));
                        const next = plan ? nextProvider(plan, prior, configured) : undefined;
                        if (next?.allowed && next.provider !== 'SUMSUB') { c.reason = 'provider_order_registry_first'; continue; }
                    }
                    if (c.kind === 'SANCTIONS') {
                        c.state = screening.sanctions === 'HIT' ? 'FAILED' : screening.sanctions === 'CLEAR' && identityMatches && result.reviewId ? 'PASSED' : 'PENDING';
                        c.reason = c.state === 'FAILED' ? 'sanctions_hit' : c.state === 'PASSED' ? 'sanctions_screening_clear' : 'sanctions_screening_' + screening.sanctions.toLowerCase();
                    } else if (c.kind === 'OWNERSHIP') {
                        // Evaluated after every linked individual is verified (see below).
                        c.state = result.state === 'FAILED' ? 'FAILED' : 'PENDING'; c.reason = c.state === 'FAILED' ? 'provider_failed' : 'awaiting_linked_individuals';
                    } else {
                        c.state = result.state === 'COMPLETED' && identityMatches && result.coverage.includes(c.kind) && result.reviewId && (c.kind !== 'ADDRESS' || normal(result.identity?.address) === normal([address.line1, address.line2, address.city, address.region, address.postal].filter(Boolean).join(' '))) ? 'PASSED' : result.state === 'FAILED' ? 'FAILED' : 'PENDING';
                        if (g.mockSimulation && c.state === 'FAILED' && result.labels?.length) {
                            c.reason = classifyProviderFraudLabels(result.labels, result.rejectType).reason;
                        } else {
                            c.reason = c.state === 'PASSED' ? 'provider_level_coverage_confirmed' : 'provider_' + c.state.toLowerCase();
                        }
                    }
                    c.evidence = checkEvidence('SUMSUB', result.applicantId, new Date(this.now()).toISOString(), matches);
                    c.source = 'PROVIDER_SANDBOX'; c.reference = result.applicantId; c.attempts++;
                    if (g.mockSimulation) { c.simulated = true; c.mode = 'MOCK_SIMULATION'; }
                }
                // PEP and adverse-media hits are reviewer work: an EDD check is added and can only be closed by review.
                if ((screening.pep === 'HIT' || screening.adverseMedia === 'HIT') && !app.checks.some(c => c.kind === 'EDD' && c.slot === 'EDD:' + session.subject && c.binding === app.binding))
                    app.checks.push({ id: randomUUID(), slot: 'EDD:' + session.subject, kind: 'EDD', state: 'PENDING', source: 'NOT_CONNECTED', reason: screening.pep === 'HIT' ? 'pep_hit_requires_edd' : 'adverse_media_hit_requires_edd', binding: app.binding ?? '', attempts: 0 });
                evaluateOwnership(app);
                // A mandatory check regression immediately removes approval authority.
                if (app.checks.some(c => c.state !== 'PASSED')) {
                    app.recommendation = undefined;
                    if (app.state === 'APPROVED') {
                        const severe = result.state === 'FAILED' && (result.rejectType === 'FINAL' || screening.sanctions === 'HIT');
                        app.state = severe ? 'SUSPENDED' : 'INFORMATION_REQUIRED';
                        app.information = severe ? 'Verification was suspended after an adverse provider update.' : 'Additional verification information is required after a provider update.';
                    }
                }
            }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.refresh.completed', detail: { sessionId: sid, lease, state: session.state, reviewId: result?.reviewId ?? null, binding: session.binding } }, records: hostedAttemptRecords(current, app, 'SUMSUB') };
        });
    }
    /** Persist the circuit-breaker decision in the bound application's audit trail when the event can be bound. */
    private async disable(g: HostedGateway, externalUserId: string) {
        this.disabled = 'non_sandbox_event';
        this.stopRecovery();
        const [tenant, id, sid] = externalUserId.split(':');
        if (!tenant || !id || !sid || !g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) return;
        try {
            await this.repo.command(tenant, 'provider:SUMSUB', randomUUID(), hash(['disabled', externalUserId]), id, sid, async current => {
                if (!current) throw conflict('Provider application unavailable');
                const app = structuredClone(current);
                for (const s of app.hostedSessions ?? []) if (s.state !== 'COMPLETED') { s.state = 'EXHAUSTED'; s.reason = 'provider_disabled_non_sandbox_event'; }
                app.version++; app.updated = new Date(this.now()).toISOString();
                return { app, event: { name: 'verification.provider.disabled', detail: { provider: 'SUMSUB', reason: 'non_sandbox_event', sessionId: sid } } };
            });
        } catch { /* The in-memory breaker already refuses every provider operation. */ }
    }
    /** Link a completed individual to the company applicant with the documented beneficiary endpoint. One attempt; uncertainty needs reconciliation. */
    async link(tenant: string, id: string, sid: string) {
        const g = await this.provider();
        this.scoped(g, tenant, id);
        const a = await this.repo.get(tenant, id);
        const s = a?.hostedSessions?.find(x => x.id === sid), person = a?.profile.people.find(p => p.id === s?.subject);
        const business = a?.hostedSessions?.find(x => x.subject === 'business' && x.binding === a.binding && x.state === 'COMPLETED' && x.applicantId);
        if (!a || !eligible(a, this.now()) || !s || s.provider !== 'SUMSUB' || !person || s.binding !== a.binding || s.state !== 'COMPLETED' || !s.applicantId || s.linked || s.reason === 'beneficiary_link_unknown' || !business?.applicantId) throw conflict('Link requires completed business and individual sessions');
        const types = beneficiaryTypes(person);
        if (!types.length) throw conflict('This individual has no role that is linked to the company');
        const shareSize = person.ownership > 0 ? person.ownership : undefined;
        let ok = false;
        try { await g.linkBeneficiary(business.applicantId, s.applicantId, types, shareSize); ok = true; } catch { /* Recorded below. */ }
        await this.repo.command(tenant, 'verification-worker', randomUUID(), hash(['link', sid, ok]), id, sid, async current => {
            if (!current || !eligible(current, this.now())) throw conflict('Application or consent changed during link');
            const app = structuredClone(current), session = app.hostedSessions?.find(x => x.id === sid);
            if (!session || session.binding !== app.binding || session.applicantId !== s.applicantId) throw conflict('Stale link');
            if (ok && s.applicantId) session.linked = { applicantId: s.applicantId, types, ...(shareSize !== undefined ? { shareSize } : {}), at: new Date(this.now()).toISOString() };
            else session.reason = 'beneficiary_link_unknown';
            evaluateOwnership(app);
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: ok ? 'verification.beneficiary.linked' : 'verification.beneficiary.link_unknown', detail: { sessionId: sid, company: business.applicantId, types, binding: app.binding } } };
        });
    }
    startRecovery() { if (!this.timer) this.timer = setInterval(() => { void this.drain(); }, 30000).unref(); }
    stopRecovery() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
    async drain() {
        if (this.draining) return;
        this.draining = true;
        try { const g = await this.provider(); for (const tenant of g.config.tenants) for (const id of g.config.approvedFictionalApplications) {
            const a = await this.repo.get(tenant, id);
            if (a && eligible(a, this.now())) for (const s of a.hostedSessions ?? []) {
                if (s.provider !== 'SUMSUB' || s.binding !== a.binding || s.state === 'EXHAUSTED' || (s.nextAttemptAt && Date.parse(s.nextAttemptAt) > this.now()) || (s.leaseUntil && Date.parse(s.leaseUntil) > this.now())) continue;
                try { await this.refresh(tenant, id, s.id); } catch { /* Next sweep reconciles persisted sessions; no sensitive exception logging. */ }
            }
            const linked = await this.repo.get(tenant, id);
            if (linked && eligible(linked, this.now())) for (const s of linked.hostedSessions ?? []) if (s.subject !== 'business' && s.state === 'COMPLETED' && !s.linked && s.reason !== 'beneficiary_link_unknown' && linked.profile.people.some(p => p.id === s.subject && beneficiaryTypes(p).length))
                try { await this.link(tenant, id, s.id); } catch { /* Retried on the next sweep only when no request was sent. */ }
        } } catch { /* Missing configuration is visible through availability, never a synthetic success. */ }
        finally { this.draining = false; }
    }
}
