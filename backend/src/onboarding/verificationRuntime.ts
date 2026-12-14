import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../types/errors.js';
import { hash, type Repository } from './repository.js';
import type { Application } from './service.js';
import { authenticateSumsubCallback } from './providerSecurity.js';
import { loadHostedGateway, type HostedGateway, type HostedSession } from './hostedProvider.js';

const unavailable = () => new AppError(503, 'INVALID_STATE', 'Authorised sandbox verification is not configured');
const conflict = (message: string) => new AppError(409, 'INVALID_STATE', message);
const stableKey = (digest: string) => digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-4' + digest.slice(13, 16) + '-8' + digest.slice(17, 20) + '-' + digest.slice(20, 32);
function eligible(a: Application, now: number) {
    return ['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(a.state) && Boolean(a.binding) && a.consent?.external === true && Number.isFinite(Date.parse(a.consent.expiresAt)) && Date.parse(a.consent.expiresAt) > now;
}
/** No provider bytes are logged or stored. Encrypted application aggregate and immutable audit own the workflow. */
export class VerificationRuntime {
    private gateway?: Promise<HostedGateway>;
    private timer?: ReturnType<typeof setInterval>;
    private draining = false;
    constructor(private repo: Repository, private path?: string, private supplied?: HostedGateway, private now = () => Date.now()) {}
    private async provider() {
        if (this.supplied) return this.supplied;
        if (!this.path) throw unavailable();
        this.gateway ??= loadHostedGateway(this.path).catch(() => { this.gateway = undefined; throw unavailable(); });
        return this.gateway;
    }
    async availability() {
        try { const g = await this.provider(); return { provider: 'SUMSUB', configured: true, environment: 'sandbox', biometricCapture: g.config.biometricCapture, reason: 'Configured; external connectivity has not been established by this status response.' }; }
        catch { return { provider: 'SUMSUB', configured: false, environment: 'sandbox', biometricCapture: false, reason: 'Authorised provider account, entitled levels, approved fictional applications and private credentials required.' }; }
    }
    async start(tenant: string, id: string, actor: string, body: Record<string, unknown>, key: string) {
        const g = await this.provider();
        if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
        if (!z.uuid().safeParse(key).success) throw new AppError(400, 'VALIDATION_FAILED', 'Use a UUID Idempotency-Key');
        const sessionId = stableKey(hash([tenant, id, actor, key]));
        const claimed = await this.repo.command(tenant, actor, key, hash(['hosted.start', id, body]), id, key, async current => {
            if (!current || current.owner !== actor || !eligible(current, this.now()) || current.version !== body.version) throw conflict('Reload the submitted application and its current consent before starting capture');
            if (body.testDataOnly !== true || body.hostedConsent !== true || (g.config.biometricCapture && body.biometricConsent !== true)) throw new AppError(400, 'VALIDATION_FAILED', 'Explicit hosted disclosure consent and separate biometric consent where applicable are required');
            const subject = String(body.subject);
            if (subject !== 'business' && !current.profile.people.some(p => p.id === subject)) throw new AppError(400, 'VALIDATION_FAILED', 'Choose a current application subject');
            const app = structuredClone(current), sessions = app.hostedSessions ?? [];
            if (sessions.length >= 60 || sessions.some(s => s.binding === app.binding && s.subject === subject && !['FAILED', 'EXHAUSTED'].includes(s.state))) throw conflict('Resume the existing capture or request provider status before creating another');
            const level = subject === 'business' ? g.config.businessLevel : g.config.individualLevel;
            const session: HostedSession = { id: sessionId, provider: 'SUMSUB', subject, externalUserId: tenant + ':' + id + ':' + sessionId, binding: app.binding ?? '', level, state: 'CREATING', createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + 600000).toISOString(), attempts: 0, events: [] };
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
        try { event = authenticateSumsubCallback(raw, headers, g.webhookSecret); } catch { throw new AppError(401, 'FORBIDDEN', 'Invalid provider callback'); }
        const parsed = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
        const stamp = typeof parsed.createdAtMs === 'string' ? parsed.createdAtMs : typeof parsed.createdAt === 'string' ? parsed.createdAt : '';
        const utc = /Z$|[+-]\d\d:\d\d$/.test(stamp) ? stamp : stamp.replace(' ', 'T') + 'Z';
        const timestamp = Date.parse(utc);
        if (!Number.isFinite(timestamp) || timestamp > this.now() + 300000 || timestamp < this.now() - 86400000) throw new AppError(400, 'VALIDATION_FAILED', 'Provider callback timestamp is outside the accepted window; reconcile current status');
        const [tenant, id, sid, extra] = event.externalUserId.split(':');
        if (!tenant || !id || !sid || extra || !g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id) || !z.uuid().safeParse(id).success || !z.uuid().safeParse(sid).success) throw new AppError(400, 'VALIDATION_FAILED', 'Unbound provider callback');
        const key = stableKey(event.eventDigest);
        await this.repo.command(tenant, 'provider:SUMSUB', key, hash(['callback', event.eventDigest]), id, key, async current => {
            if (!current) throw conflict('Provider application unavailable');
            const app = structuredClone(current), s = app.hostedSessions?.find(s => s.id === sid);
            if (!s || s.externalUserId !== event.externalUserId || (s.applicantId && s.applicantId !== event.applicantId)) throw conflict('Provider session does not match');
            // Stale events are retained as audit evidence but cannot reactivate prior application versions.
            const active = eligible(app, this.now()) && s.binding === app.binding;
            if (active) { s.events = [...s.events.slice(-99), { digest: event.eventDigest, receivedAt: new Date(this.now()).toISOString(), providerAt: new Date(timestamp).toISOString() }]; s.nextAttemptAt = new Date(this.now()).toISOString(); }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: active ? 'verification.callback.received' : 'verification.callback.stale', detail: { sessionId: sid, digest: event.eventDigest, type: event.eventType, binding: s.binding } } };
        });
        return { accepted: true };
    }
    async refresh(tenant: string, id: string, sid: string) {
        const g = await this.provider();
        if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
        const lease = randomUUID();
        const claimed = await this.repo.command(tenant, 'verification-worker', randomUUID(), hash([sid, lease]), id, lease, async current => {
            if (!current || !eligible(current, this.now())) throw conflict('Current submitted application and consent required');
            const app = structuredClone(current), s = app.hostedSessions?.find(x => x.id === sid);
            if (!s || s.binding !== app.binding || (s.leaseUntil && Date.parse(s.leaseUntil) > this.now()) || s.state === 'EXHAUSTED' || (s.nextAttemptAt && Date.parse(s.nextAttemptAt) > this.now())) throw conflict('Provider refresh is not due');
            if (s.attempts >= 10) { s.state = 'EXHAUSTED'; s.reason = 'retry_exhausted'; }
            else { s.attempts++; s.leaseUntil = new Date(this.now() + 60000).toISOString(); s.refreshLease = lease; }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: s.state === 'EXHAUSTED' ? 'verification.recovery.exhausted' : 'verification.refresh.started', detail: { sessionId: sid, lease, attempt: s.attempts } } };
        });
        const s = claimed.hostedSessions?.find(x => x.id === sid);
        if (!s || s.state === 'EXHAUSTED') return;
        let result: Awaited<ReturnType<HostedGateway['refresh']>> | undefined;
        try { result = await g.refresh(s.externalUserId, s.level); } catch { /* Persist unknown and backoff below; no pass from transport failure. */ }
        await this.repo.command(tenant, 'verification-worker', lease, hash([sid, lease, result ?? 'unknown']), id, lease, async current => {
            if (!current || !eligible(current, this.now())) throw conflict('Application or consent changed during refresh');
            const app = structuredClone(current), session = app.hostedSessions?.find(x => x.id === sid);
            if (!session || session.binding !== app.binding || session.refreshLease !== lease || !session.leaseUntil || Date.parse(session.leaseUntil) <= this.now() || (session.applicantId && result && session.applicantId !== result.applicantId)) throw conflict('Stale provider refresh');
            session.state = result?.state ?? 'UNKNOWN'; session.reason = result ? 'provider_' + result.state.toLowerCase() : 'provider_refresh_unavailable';
            session.leaseUntil = undefined; session.refreshLease = undefined;
            session.nextAttemptAt = new Date(this.now() + Math.min(3600000, 30000 * 2 ** session.attempts)).toISOString();
            if (result) {
                session.applicantId = result.applicantId; session.reviewId = result.reviewId; session.reviewAttempt = result.attempt;
                const normal = (v: string | undefined) => (v ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleUpperCase('en-IN');
                const person = app.profile.people.find(p => p.id === session.subject);
                const identityMatches = session.subject === 'business'
                    ? normal(result.identity?.name) === normal(app.profile.legalName) && Boolean(result.identity?.registration) && normal(result.identity?.registration) === normal(app.profile.registration)
                    : Boolean(person && result.identity?.dob && result.identity?.documentNumber && normal(result.identity.name) === normal(person.name) && result.identity.dob === person.dob && normal(result.identity.documentNumber) === normal(person.identityReference));
                const address = person?.address ?? app.profile.address;
                for (const c of app.checks) if (c.binding === session.binding && c.slot.split(':')[1] === session.subject && (g.config.coverage[session.level] ?? []).some(kind => kind === c.kind)) {
                    c.state = result.state === 'COMPLETED' && identityMatches && result.coverage.includes(c.kind) && result.reviewId && (c.kind !== 'ADDRESS' || normal(result.identity?.address) === normal([address.line1, address.line2, address.city, address.region, address.postal].filter(Boolean).join(' '))) ? 'PASSED' : result.state === 'FAILED' ? 'FAILED' : 'PENDING';
                    c.source = 'PROVIDER_SANDBOX'; c.reference = result.applicantId; c.attempts++; c.reason = c.state === 'PASSED' ? 'provider_level_coverage_confirmed' : 'provider_' + c.state.toLowerCase();
                }
                // A mandatory check regression immediately removes approval authority.
                if (app.checks.some(c => c.state !== 'PASSED')) app.recommendation = undefined;
            }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.refresh.completed', detail: { sessionId: sid, lease, state: session.state, reviewId: result?.reviewId ?? null, binding: session.binding } } };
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
                if (s.binding !== a.binding || s.state === 'EXHAUSTED' || (s.nextAttemptAt && Date.parse(s.nextAttemptAt) > this.now()) || (s.leaseUntil && Date.parse(s.leaseUntil) > this.now())) continue;
                try { await this.refresh(tenant, id, s.id); } catch { /* Next sweep reconciles persisted sessions; no sensitive exception logging. */ }
            }
        } } catch { /* Missing configuration is visible through availability, never a synthetic success. */ }
        finally { this.draining = false; }
    }
}
