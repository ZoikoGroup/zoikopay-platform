import { checkEvidence, hostedAttemptRecords } from './verificationEvidence.js';
import { evaluateOwnership } from './ownership.js';
/**
 * Veriff identity sandbox integration: controlled fallback after Sumsub (registry v3, TEST only).
 *
 * Contract source: devdocs.veriff.com (researched 2026-12-16): POST /v1/sessions (X-AUTH-CLIENT);
 * GET /v1/sessions/{id}/decision (X-AUTH-CLIENT, X-HMAC-SIGNATURE = hex HMAC-SHA256 of the session id with the
 * shared secret); decision webhook signed with X-HMAC-SIGNATURE = hex HMAC-SHA256 of the raw body.
 *
 * Fail-closed rules:
 * - Test integration only: separate test API keys, recorded by the operator. The API host must be one of the
 *   published hosts and the capture URL must use an origin recorded from the portal.
 * - Data minimisation: the session request carries only internal references, never names or document numbers.
 * - Never India (decision D2). Only countries approved in the private configuration may run.
 * - A callback never carries an outcome: it only schedules a decision read through the signed API.
 * - "approved" passes only when the returned name, date of birth and document number equal the application's
 *   values character by character and the document is unexpired. Declines, resubmissions and expiries never pass and
 *   never trigger another provider. Free text from the provider is never stored.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../types/errors.js';
import { hash, type Repository } from './repository.js';
import type { Application } from './service.js';
import type { HostedSession } from './hostedProvider.js';
import { privateConfigFile, privateCredential } from './providerSecurity.js';
import { compareDate, compareIdentifier, compareName } from './matching.js';
import { DEFAULT_GOVERNANCE, providerGate, type Governance } from './verificationGate.js';
import type { ProviderId3 } from './verificationCoverage3.js';
import { identityProviderFor } from './verificationOrchestrator.js';

export const VERIFF_PROVIDER = 'VERIFF';
export const VERIFF_API_HOSTS = ['api-saas.veriff.com', 'api-eu.veriff.com', 'api-us.veriff.com'] as const;
const iso = z.string().regex(/^[A-Z]{2}$/);

export const veriffConfiguration = z.object({
    environment: z.literal('sandbox'),
    /** Veriff separates test and live integrations by API keys: the operator records that these are test keys. */
    testIntegrationConfirmation: z.object({ confirmedBy: z.string().min(3).max(100), confirmedAt: z.iso.date() }).strict(),
    apiHost: z.enum(VERIFF_API_HOSTS),
    /** Origins the provider-returned capture URL may use, recorded from the Customer Portal. */
    hostedOrigins: z.array(z.url().startsWith('https://')).min(1),
    apiKeyFile: z.string().startsWith('/'), secretFile: z.string().startsWith('/'),
    callbackUrl: z.url().startsWith('https://'),
    countries: z.array(iso.refine(c => c !== 'IN', 'India is excluded (decision D2)')).min(1),
    tenants: z.array(z.string().regex(/^[\w-]{1,100}$/)).min(1),
    approvedFictionalApplications: z.array(z.uuid()).min(1),
    policyApprovalReference: z.string().min(10).max(200),
}).strict();
export type VeriffConfiguration = z.infer<typeof veriffConfiguration>;

export class VeriffError extends Error { constructor(readonly kind: 'AUTH' | 'REFUSED' | 'TRANSIENT' | 'MALFORMED') { super('Veriff request ' + kind.toLowerCase()); } }
export interface VeriffDecision {
    status: 'approved' | 'declined' | 'resubmission_requested' | 'review' | 'expired' | 'abandoned' | 'none';
    id?: string; reasonCode?: number | null;
    person?: { firstName?: string; lastName?: string; fullName?: string; dateOfBirth?: string };
    document?: { number?: string; type?: string; country?: string; validUntil?: string };
}
export interface VeriffGateway {
    config: VeriffConfiguration;
    secret: string;
    create(vendorData: string, endUserId: string): Promise<{ id: string; url: string }>;
    decision(sessionId: string): Promise<VeriffDecision>;
}

export const veriffSignature = (secret: string, payload: string | Buffer) => createHmac('sha256', secret).update(payload).digest('hex');
const sameHex = (a: string, b: string) => /^[0-9a-f]{64}$/i.test(a) && a.length === b.length && timingSafeEqual(Buffer.from(a.toLowerCase()), Buffer.from(b.toLowerCase()));

const text = z.string().max(500).optional().nullable().transform(v => v ?? undefined);
const decisionSchema = z.object({
    status: z.string().max(50),
    verification: z.object({
        id: z.uuid(), status: z.string().max(50), reasonCode: z.number().int().nullable().optional(),
        person: z.object({ firstName: text, lastName: text, fullName: text, dateOfBirth: text }).passthrough().nullable().optional(),
        document: z.object({ number: text, type: text, country: text, validUntil: text }).passthrough().nullable().optional(),
    }).passthrough().nullable(),
}).passthrough();
const STATUSES = ['approved', 'declined', 'resubmission_requested', 'review', 'expired', 'abandoned'] as const;
/** Parse a decision response or webhook body. Unknown statuses are never treated as a decision. */
export function parseDecision(raw: unknown): VeriffDecision {
    const r = decisionSchema.safeParse(raw);
    if (!r.success) throw new VeriffError('MALFORMED');
    const v = r.data.verification;
    if (!v) return { status: 'none' };
    const status = (STATUSES as readonly string[]).includes(v.status) ? v.status as VeriffDecision['status'] : 'review';
    return { status, id: v.id, reasonCode: v.reasonCode ?? null, person: v.person ?? undefined, document: v.document ?? undefined };
}

export async function loadVeriffGateway(path: string, transport: typeof fetch = fetch): Promise<VeriffGateway> {
    const config = veriffConfiguration.parse(await privateConfigFile(path));
    for (const origin of config.hostedOrigins) { const u = new URL(origin); if (u.origin !== origin || u.username || u.password || !/\.veriff\.(com|me)$/.test(u.hostname)) throw new Error('Veriff HTTPS origin required'); }
    const [apiKey, secret] = await Promise.all([privateCredential(config.apiKeyFile), privateCredential(config.secretFile)]);
    const base = 'https://' + config.apiHost + '/v1';
    const send = async (method: 'GET' | 'POST', p: string, headers: Record<string, string>, body?: string) => {
        let response: Response;
        try { response = await transport(base + p, { method, redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'x-auth-client': apiKey, accept: 'application/json', ...headers }, ...(body ? { body } : {}) }); }
        catch { throw new VeriffError('TRANSIENT'); }
        if (response.status === 401 || response.status === 403) throw new VeriffError('AUTH');
        if (response.status === 429 || response.status >= 500) throw new VeriffError('TRANSIENT');
        if (!response.ok) throw new VeriffError('REFUSED');
        const raw = await response.text();
        if (raw.length > 262144) throw new VeriffError('MALFORMED');
        const signature = response.headers.get('vrf-hmac-signature') ?? response.headers.get('x-hmac-signature');
        if (signature && !sameHex(signature, veriffSignature(secret, raw))) throw new VeriffError('MALFORMED');
        try { return JSON.parse(raw) as unknown; } catch { throw new VeriffError('MALFORMED'); }
    };
    return {
        config, secret,
        async create(vendorData, endUserId) {
            const body = JSON.stringify({ verification: { callback: config.callbackUrl, vendorData, endUserId } });
            const r = z.object({ verification: z.object({ id: z.uuid(), url: z.url().startsWith('https://') }).passthrough() }).passthrough().safeParse(await send('POST', '/sessions', { 'content-type': 'application/json' }, body));
            if (!r.success) throw new VeriffError('MALFORMED');
            if (!config.hostedOrigins.includes(new URL(r.data.verification.url).origin)) throw new VeriffError('REFUSED');
            return { id: r.data.verification.id, url: r.data.verification.url };
        },
        async decision(sessionId) {
            if (!z.uuid().safeParse(sessionId).success) throw new VeriffError('REFUSED');
            return parseDecision(await send('GET', '/sessions/' + sessionId + '/decision', { 'x-hmac-signature': veriffSignature(secret, sessionId) }));
        },
    };
}

/** Webhook: authenticate the exact raw bytes before parsing. Returns the session reference and our vendorData. */
export function authenticateVeriffCallback(raw: Buffer, headers: Record<string, string>, secret: string) {
    const signature = headers['x-hmac-signature'] ?? '';
    if (!sameHex(signature, veriffSignature(secret, raw))) throw new AppError(401, 'FORBIDDEN', 'Invalid provider callback');
    let body: unknown;
    try { body = JSON.parse(raw.toString('utf8')); } catch { throw new AppError(400, 'VALIDATION_FAILED', 'Invalid provider callback'); }
    const r = z.object({ verification: z.object({ id: z.uuid(), vendorData: z.string().max(1000) }).passthrough() }).passthrough().safeParse(body);
    if (!r.success) throw new AppError(400, 'VALIDATION_FAILED', 'Unbound provider callback');
    return { veriffId: r.data.verification.id, vendorData: r.data.verification.vendorData, digest: hash(['veriff', raw.toString('base64')]) };
}

type Check = Application['checks'][number];
const TAMPERING = [102, 504, 505, 506, 507, 508, 524, 525];
const FACE_MISMATCH = [103, 120, 509];
const LIVENESS = [515, 519, 520, 526];
const DOCUMENT_TYPES: Record<string, string> = { PASSPORT: 'PASSPORT', DRIVING_LICENSE: 'DRIVERS_LICENSE', NATIONAL_ID: 'ID_CARD' };

/** Check outcomes for one person's identity from a Veriff decision. Pure; tested with contract doubles only. */
export function mapVeriffDecision(d: VeriffDecision, person: Application['profile']['people'][number], today: string): { session: HostedSession['state']; reason: string; identity: Check['state']; authenticity: Check['state'] } {
    switch (d.status) {
        case 'none': case 'review': return { session: 'PENDING', reason: d.status === 'none' ? 'decision_not_available' : 'provider_review', identity: 'PENDING', authenticity: 'PENDING' };
        case 'expired': case 'abandoned': return { session: 'FAILED', reason: 'session_' + d.status, identity: 'UNAVAILABLE', authenticity: 'UNAVAILABLE' };
        case 'resubmission_requested': return { session: 'FAILED', reason: 'resubmission_requested', identity: 'FAILED', authenticity: 'FAILED' };
        case 'declined': {
            const code = d.reasonCode ?? 0;
            const reason = TAMPERING.includes(code) ? 'document_tampering_suspected' : FACE_MISMATCH.includes(code) ? 'face_mismatch' : LIVENESS.includes(code) ? 'liveness_failed' : 'identity_declined';
            return { session: 'FAILED', reason, identity: 'FAILED', authenticity: 'FAILED' };
        }
        case 'approved': {
            const returnedName = d.person?.fullName ?? [d.person?.firstName, d.person?.lastName].filter(Boolean).join(' ');
            const expected = DOCUMENT_TYPES[person.identityType];
            const checks: [string, boolean][] = [
                ['identity_name_mismatch', compareName(person.name, returnedName).status === 'MATCH'],
                ['identity_date_of_birth_mismatch', compareDate(person.dob, d.person?.dateOfBirth).status === 'MATCH'],
                ['identity_document_type_mismatch', Boolean(expected) && d.document?.type === expected],
                ['identity_document_number_mismatch', compareIdentifier('DOCUMENT_NUMBER', person.identityReference, d.document?.number).status === 'MATCH'],
                ['document_expired', Boolean(d.document?.validUntil) && /^\d{4}-\d{2}-\d{2}$/.test(d.document?.validUntil ?? '') && (d.document?.validUntil ?? '') > today],
            ];
            const failed = checks.find(([, ok]) => !ok);
            return failed ? { session: 'FAILED', reason: failed[0], identity: 'FAILED', authenticity: failed[0] === 'document_expired' ? 'FAILED' : 'PASSED' } : { session: 'COMPLETED', reason: 'veriff_approved_fields_matched', identity: 'PASSED', authenticity: 'PASSED' };
        }
    }
}

const unavailable = () => new AppError(503, 'INVALID_STATE', 'Authorised Veriff sandbox access is not configured');
const conflict = (message: string) => new AppError(409, 'INVALID_STATE', message);
const stableKey = (digest: string) => digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-4' + digest.slice(13, 16) + '-8' + digest.slice(17, 20) + '-' + digest.slice(20, 32);
const eligible = (a: Application, now: number) => ['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(a.state) && Boolean(a.binding) && a.consent?.external === true && Date.parse(a.consent.expiresAt) > now;
const KINDS = ['IDENTITY', 'DOCUMENT_AUTHENTICITY'];

export class VeriffRuntime {
    private gateway?: Promise<VeriffGateway>;
    private timer?: ReturnType<typeof setInterval>;
    private draining = false;
    constructor(private repo: Repository, private path?: string, private supplied?: VeriffGateway, private now = () => Date.now(), private governance: Governance = DEFAULT_GOVERNANCE, private configured: () => Promise<(p: ProviderId3) => boolean> = async () => p => p === 'VERIFF') {}
    private async provider() {
        if (this.supplied) return this.supplied;
        if (!this.path) throw unavailable();
        this.gateway ??= loadVeriffGateway(this.path).catch(() => { this.gateway = undefined; throw unavailable(); });
        return this.gateway;
    }
    async availability() {
        try { const g = await this.provider(); return { provider: VERIFF_PROVIDER, configured: true, environment: 'sandbox', countries: g.config.countries, reason: 'Configured; external connectivity has not been established by this status response.' }; }
        catch { return { provider: VERIFF_PROVIDER, configured: false, environment: 'sandbox', countries: [], reason: 'Authorised Veriff test integration, data-processing agreement, approved countries and approved fictional applications required.' }; }
    }
    /** Start a fallback identity capture for one person. Only when the registry v3 order selects Veriff. */
    async start(tenant: string, id: string, actor: string, body: Record<string, unknown>, key: string) {
        const g = await this.provider();
        if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
        if (!z.uuid().safeParse(key).success) throw new AppError(400, 'VALIDATION_FAILED', 'Use a UUID Idempotency-Key');
        const configured = await this.configured();
        const sessionId = stableKey(hash([tenant, id, actor, key, 'veriff']));
        await this.repo.command(tenant, actor, key, hash(['veriff.start', id, body]), id, key, async current => {
            if (!current || current.owner !== actor || !eligible(current, this.now()) || current.version !== body.version) throw conflict('Reload the submitted application and its current consent before starting capture');
            if (body.testDataOnly !== true || body.hostedConsent !== true || body.biometricConsent !== true) throw new AppError(400, 'VALIDATION_FAILED', 'Explicit hosted disclosure consent and separate biometric consent are required');
            const person = current.profile.people.find(p => p.id === body.subject);
            if (!person) throw new AppError(400, 'VALIDATION_FAILED', 'Veriff verifies people only; choose a person');
            const country = current.profile.country, residence = person.residenceCountry;
            if (country === 'IN' || !g.config.countries.includes(country) || (residence && !g.config.countries.includes(residence))) throw conflict('This provider is not approved for this country');
            const gate = providerGate('VERIFF', 'IDENTITY', { country, residence }, this.governance);
            if (!gate.allowed) throw conflict('Provider verification is not eligible here: ' + gate.reason);
            const choice = identityProviderFor(current, person.id, configured, this.governance, this.now());
            if (!choice.allowed || choice.provider !== 'VERIFF') throw conflict('Fallback identity capture is not permitted: ' + (choice.allowed ? 'primary_provider_selected' : choice.reason));
            const app = structuredClone(current), sessions = app.hostedSessions ?? [];
            if (sessions.length >= 60 || sessions.some(s => s.binding === app.binding && s.subject === person.id && ['CREATING', 'CAPTURE_REQUIRED', 'PENDING', 'UNKNOWN'].includes(s.state))) throw conflict('Resume the existing capture or request provider status before creating another');
            const session: HostedSession = { id: sessionId, provider: 'VERIFF', subject: person.id, country, externalUserId: tenant + ':' + id + ':' + sessionId, binding: app.binding ?? '', level: 'VERIFF_IDENTITY', state: 'CREATING', createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + 7 * 86400000).toISOString(), attempts: 1, leaseUntil: new Date(this.now() + 60000).toISOString(), events: [] };
            app.hostedSessions = [...sessions, session]; app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.hosted.requested', detail: { sessionId, provider: VERIFF_PROVIDER, subject: person.id, binding: session.binding, fallback: true, policyApproval: g.config.policyApprovalReference } } };
        });
        const current = await this.repo.get(tenant, id), live = current?.hostedSessions?.find(s => s.id === sessionId);
        if (live?.state === 'CAPTURE_REQUIRED' && live.captureUrl) return { sessionId, state: live.state, url: live.captureUrl };
        if (!current || !live || live.state !== 'CREATING' || !live.leaseUntil || Date.parse(live.leaseUntil) <= this.now()) throw conflict('Capture is pending recovery; refresh provider status');
        // One creation request only: Veriff documents no idempotency key, so uncertainty is never retried by POST.
        let created: { id: string; url: string } | undefined;
        try { created = await g.create(live.externalUserId, sessionId); } catch { /* Recorded as UNKNOWN below. */ }
        await this.repo.command(tenant, 'verification-worker', stableKey(hash(['veriff.created', sessionId])), hash(['veriff.created', sessionId, Boolean(created)]), id, sessionId, async record => {
            if (!record) throw conflict('Application unavailable');
            const app = structuredClone(record), s = app.hostedSessions?.find(x => x.id === sessionId);
            if (!s || s.state !== 'CREATING') throw conflict('Capture changed during provider request');
            s.leaseUntil = undefined; s.nextAttemptAt = new Date(this.now() + 30000).toISOString();
            if (created) { s.state = 'CAPTURE_REQUIRED'; s.reason = 'complete_provider_hosted_capture'; s.captureUrl = created.url; s.applicantId = created.id; }
            else { s.state = 'UNKNOWN'; s.reason = 'provider_creation_unknown'; }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.hosted.' + s.state.toLowerCase(), detail: { sessionId, provider: VERIFF_PROVIDER, reason: s.reason, binding: s.binding } } };
        });
        return created ? { sessionId, state: 'CAPTURE_REQUIRED', url: created.url } : { sessionId, state: 'UNKNOWN', url: undefined };
    }
    /** Signed webhook: records the event and schedules a decision read. It never sets a check outcome. */
    async callback(raw: Buffer, headers: Record<string, string>) {
        const g = await this.provider();
        const event = authenticateVeriffCallback(raw, headers, g.secret);
        const [tenant, id, sid, extra] = event.vendorData.split(':');
        if (!tenant || !id || !sid || extra || !g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id) || !z.uuid().safeParse(id).success) throw new AppError(400, 'VALIDATION_FAILED', 'Unbound provider callback');
        const key = stableKey(event.digest);
        await this.repo.command(tenant, 'provider:VERIFF', key, hash(['veriff.callback', event.digest]), id, key, async current => {
            if (!current) throw conflict('Provider application unavailable');
            const app = structuredClone(current), s = app.hostedSessions?.find(x => x.id === sid);
            if (!s || s.provider !== 'VERIFF' || s.externalUserId !== event.vendorData || s.applicantId !== event.veriffId) throw conflict('Provider session does not match');
            const active = eligible(app, this.now()) && s.binding === app.binding;
            if (active) { s.events = [...s.events.slice(-99), { digest: event.digest, receivedAt: new Date(this.now()).toISOString(), providerAt: new Date(this.now()).toISOString() }]; s.nextAttemptAt = new Date(this.now()).toISOString(); }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: active ? 'verification.callback.received' : 'verification.callback.stale', detail: { sessionId: sid, provider: VERIFF_PROVIDER, digest: event.digest, binding: s.binding } } };
        });
        return { accepted: true };
    }
    /** Read the decision through the signed API and apply it to this person's IDENTITY and DOCUMENT_AUTHENTICITY checks. */
    async refresh(tenant: string, id: string, sid: string) {
        const g = await this.provider();
        if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
        const before = await this.repo.get(tenant, id), session = before?.hostedSessions?.find(x => x.id === sid);
        if (!before || !eligible(before, this.now()) || !session || session.provider !== 'VERIFF' || !session.applicantId || session.binding !== before.binding) throw conflict('Current submitted application and capture session required');
        if (session.nextAttemptAt && Date.parse(session.nextAttemptAt) > this.now()) throw conflict('Provider status was requested recently; try again shortly');
        let decision: VeriffDecision | undefined;
        try { decision = await g.decision(session.applicantId); } catch { /* Persist unknown and back off below. */ }
        await this.repo.command(tenant, 'verification-worker', stableKey(hash(['veriff.refresh', sid, session.attempts, this.now()])), hash(['veriff.refresh', sid, decision ?? 'unknown']), id, sid, async current => {
            if (!current || !eligible(current, this.now())) throw conflict('Application or consent changed during refresh');
            const app = structuredClone(current), s = app.hostedSessions?.find(x => x.id === sid);
            if (!s || s.binding !== app.binding || s.applicantId !== session.applicantId) throw conflict('Stale capture session');
            s.attempts++;
            s.nextAttemptAt = new Date(this.now() + Math.min(3600000, 30000 * 2 ** Math.min(s.attempts, 7))).toISOString();
            if (!decision) { s.reason = 'provider_refresh_unavailable'; if (s.attempts >= 20) { s.state = 'EXHAUSTED'; s.reason = 'provider_timeout'; } }
            else {
                const person = app.profile.people.find(p => p.id === s.subject);
                if (!person) throw conflict('Person no longer on the application');
                const m = mapVeriffDecision(decision, person, new Date(this.now()).toISOString().slice(0, 10));
                s.state = m.session; s.reason = m.reason; if (m.session !== 'PENDING') s.captureUrl = undefined;
                for (const c of app.checks) if (c.binding === s.binding && c.slot.split(':')[1] === s.subject && KINDS.includes(c.kind)) {
                    // A decision already recorded by another provider or session stands.
                    if (['PASSED', 'FAILED'].includes(c.state) && c.reference && c.reference !== s.applicantId) continue;
                    const gate = providerGate('VERIFF', c.kind, { country: app.profile.country, residence: person.residenceCountry }, this.governance);
                    if (!gate.allowed) { c.reason = 'provider_gate_' + gate.reason; continue; }
                    c.state = c.kind === 'IDENTITY' ? m.identity : m.authenticity;
                    c.evidence = checkEvidence('VERIFF', s.applicantId, new Date(this.now()).toISOString(), [compareName(person.name, decision.person?.fullName ?? [decision.person?.firstName, decision.person?.lastName].filter(Boolean).join(' ')), compareDate(person.dob, decision.person?.dateOfBirth, 'date_of_birth'), compareIdentifier('DOCUMENT_NUMBER', person.identityReference, decision.document?.number, 'document_number')]);
                    c.reason = m.reason; c.source = c.state === 'UNAVAILABLE' ? 'NOT_CONNECTED' : 'PROVIDER_SANDBOX'; c.reference = s.applicantId; c.attempts++;
                }
                evaluateOwnership(app);
                if (app.checks.some(c => c.state !== 'PASSED')) app.recommendation = undefined;
            }
            app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.refresh.completed', detail: { sessionId: sid, provider: VERIFF_PROVIDER, state: s.state, reason: s.reason, binding: s.binding } }, records: hostedAttemptRecords(current, app, 'VERIFF') };
        });
    }
    startRecovery() { if (!this.timer) this.timer = setInterval(() => { void this.drain(); }, 30000).unref(); }
    stopRecovery() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
    async drain() {
        if (this.draining) return;
        this.draining = true;
        try {
            const g = await this.provider();
            for (const tenant of g.config.tenants) for (const id of g.config.approvedFictionalApplications) {
                const a = await this.repo.get(tenant, id);
                if (a && eligible(a, this.now())) for (const s of a.hostedSessions ?? []) if (s.provider === 'VERIFF' && s.applicantId && ['CAPTURE_REQUIRED', 'PENDING'].includes(s.state) && !(s.nextAttemptAt && Date.parse(s.nextAttemptAt) > this.now()))
                    try { await this.refresh(tenant, id, s.id); } catch { /* Reconciled next sweep. */ }
            }
        } catch { /* Missing configuration is visible through availability, never a synthetic success. */ }
        finally { this.draining = false; }
    }
}
