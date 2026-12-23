/**
 * Cashfree Secure ID sandbox integration (Phase 3, TEST only). Owner decisions D2 and D6.
 *
 * Contract source: Cashfree Secure ID OpenAPI (vrsv2) and the Secure ID webhook signature guide. Only documented
 * endpoints and fields are used: POST /pan, POST /gstin, POST /cin, POST /bank-account/sync, POST /digilocker,
 * GET /digilocker, GET /digilocker/document/AADHAAR.
 *
 * Fail-closed rules:
 * - The base URL is fixed to the sandbox host; production is never reachable from this module.
 * - Credentials come only from private files (mode 0600). They are never logged, stored or returned.
 * - A result passes only when every documented status field says so AND our own comparison of the returned
 *   name/number with the bound application matches. Free text from the provider is never stored.
 * - DigiLocker Aadhaar: only the masked uid (last four digits), name and date of birth are read. The photo,
 *   XML file and address are never stored. A full 12-digit number from the provider is refused.
 * - Services not configured stay UNAVAILABLE. Callbacks never carry an outcome: they only schedule a status read.
 */
import { compareDate, compareIdentifier, compareName } from './matching.js';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../types/errors.js';
import { hash, type Repository } from './repository.js';
import type { Application } from './service.js';
import type { HostedSession } from './hostedProvider.js';
import type { ProviderResult, VerificationAdapter } from './providers.js';
import { privateConfigFile, privateCredential } from './providerSecurity.js';
import { identityNumberMatches } from './aadhaar.js';
import { DEFAULT_GOVERNANCE, providerGate, type Governance } from './verificationGate.js';
import { VerificationWorker } from './verificationWorker.js';

export const CASHFREE_SANDBOX_BASE = 'https://sandbox.cashfree.com/verification';
export const CASHFREE_PROVIDER = 'CASHFREE_SECUREID';
const workerChecks = ['PAN', 'GST', 'BUSINESS', 'BANK'] as const;

export const cashfreeConfiguration = z.object({
    environment: z.literal('sandbox'),
    clientIdFile: z.string().startsWith('/'), clientSecretFile: z.string().startsWith('/'),
    tenants: z.array(z.string().regex(/^[\w-]{1,100}$/)).min(1),
    approvedFictionalApplications: z.array(z.uuid()).min(1),
    policyApprovalReference: z.string().min(10).max(200),
    /** Only these services are enabled; every other service stays UNAVAILABLE. IDENTITY means DigiLocker Aadhaar. */
    checks: z.array(z.enum(['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY'])).min(1),
    apiVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** Cashfree requires IP whitelisting; the signature header does not replace it. Recorded by the operator. */
    ipAllowlistConfirmed: z.object({ confirmedBy: z.string().min(3).max(100), confirmedAt: z.iso.date() }).strict(),
    digilocker: z.object({
        redirectUrl: z.url().startsWith('https://'),
        /** Origins the provider-returned consent URL may use, recorded from the sandbox account. */
        hostedOrigins: z.array(z.url().startsWith('https://')).min(1),
        purpose: z.string().regex(/^[A-Za-z0-9 _]{1,50}$/),
        userFlow: z.enum(['signin', 'signup']),
    }).strict().optional(),
}).strict().refine(c => !c.checks.includes('IDENTITY') || Boolean(c.digilocker), 'DigiLocker settings are required for IDENTITY');
export type CashfreeConfiguration = z.infer<typeof cashfreeConfiguration>;

export class CashfreeError extends Error {
    constructor(readonly kind: 'AUTH' | 'REFUSED' | 'TRANSIENT' | 'MALFORMED') { super('Cashfree request ' + kind.toLowerCase()); }
}
export interface CashfreeGateway {
    config: CashfreeConfiguration;
    /** Webhook signatures use the client secret (Secure ID webhook guide). */
    webhookSecret: string;
    mockSimulation?: boolean;
    request(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<unknown>;
}

async function bounded(response: Response) {
    if (!response.body) throw new CashfreeError('MALFORMED');
    const reader = response.body.getReader(), chunks: Buffer[] = [];
    let length = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 262144) throw new CashfreeError('MALFORMED');
            chunks.push(Buffer.from(value));
        }
    } finally { await reader.cancel(); }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown; } catch { throw new CashfreeError('MALFORMED'); }
}
/** Sandbox-only request with fixed host, no redirects, 10 s timeout, bounded body and typed failures. */
export async function cashfreeSandboxRequest(clientId: string, secret: string, apiVersion: string, method: 'GET' | 'POST', path: string, body: Record<string, unknown> | undefined, transport: typeof fetch = fetch) {
    if (!/^\/[a-z/-]+(\?[\w=&.-]*)?$/i.test(path) || path.includes('..')) throw new CashfreeError('REFUSED');
    let response: Response;
    try {
        response = await transport(CASHFREE_SANDBOX_BASE + path, {
            method, redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { 'x-client-id': clientId, 'x-client-secret': secret, 'x-api-version': apiVersion, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
    } catch { throw new CashfreeError('TRANSIENT'); }
    if (response.status === 401 || response.status === 403) throw new CashfreeError('AUTH');
    if (response.status === 429 || response.status >= 500) throw new CashfreeError('TRANSIENT');
    if (!response.ok) throw new CashfreeError('REFUSED');
    return bounded(response);
}
export async function loadCashfreeGateway(path: string, transport: typeof fetch = fetch): Promise<CashfreeGateway> {
    const config = cashfreeConfiguration.parse(await privateConfigFile(path));
    for (const origin of config.digilocker?.hostedOrigins ?? []) { const u = new URL(origin); if (u.origin !== origin || u.username || u.password) throw new Error('Plain HTTPS origin required'); }
    const [clientId, secret] = await Promise.all([privateCredential(config.clientIdFile), privateCredential(config.clientSecretFile)]);
    if (secret.length < 16) throw new Error('Client secret too short');
    return { config, webhookSecret: secret, request: (method, p, body) => cashfreeSandboxRequest(clientId, secret, config.apiVersion, method, p, body, transport) };
}

// ---- Input building and result mapping (pure; tested with contract doubles only) ----
const upper = (v: unknown) => typeof v === 'string' ? v.replace(/\s/g, '').toUpperCase() : '';
const CIN = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;
type Check = Application['checks'][number];

/** Inputs from the bound application. Undefined when a value is missing or the check type is not supported. */
export function cashfreeInputs(app: Application, check: Check): Readonly<Record<string, string>> | undefined {
    const p = app.profile, [row, subject] = check.slot.split(':');
    const person = p.people.find(x => x.id === subject);
    const out = (v: Record<string, string>) => Object.values(v).every(Boolean) ? v : undefined;
    if (p.country !== 'IN') return undefined;
    if (check.kind === 'PAN' && row === 'PAN') return subject === 'business' ? out({ pan: upper(p.pan), name: p.legalName }) : person ? out({ pan: upper(person.pan), name: person.name }) : undefined;
    if (check.kind === 'GST' && row === 'GST' && p.gstApplies) return out({ gstin: upper(p.gstin), name: p.legalName });
    // Only a company CIN is verifiable here. LLPIN, partnership and proprietor registrations remain reviewer work.
    if (check.kind === 'BUSINESS' && check.slot === 'BUSINESS:business' && p.entity === 'COMPANY' && CIN.test(upper(p.registration))) return out({ cin: upper(p.registration), name: p.legalName });
    if (check.kind === 'BANK' && row === 'BANK') return out({ account: p.bank.account.replace(/\s/g, ''), ifsc: upper(p.bank.ifsc), name: p.bank.holder });
    return undefined;
}

const ref = z.union([z.number().int(), z.string().regex(/^[\w-]{1,100}$/)]).transform(String);
const panResponse = z.object({ reference_id: ref, pan: z.string().optional(), valid: z.boolean(), pan_status: z.string().optional(), registered_name: z.string().optional() }).passthrough();
const gstResponse = z.object({ reference_id: ref, GSTIN: z.string().optional(), valid: z.boolean(), gst_in_status: z.string().optional(), legal_name_of_business: z.string().optional() }).passthrough();
const cinResponse = z.object({ reference_id: ref, cin: z.string().optional(), cin_status: z.string().optional(), company_name: z.string().optional() }).passthrough();
const bankResponse = z.object({ reference_id: ref, account_status: z.string(), account_status_code: z.string().optional(), name_at_bank: z.string().optional() }).passthrough();
type Mapped = { outcome: ProviderResult['outcome']; reason: string; reference?: string };

export function mapPan(raw: unknown, input: Readonly<Record<string, string>>): Mapped {
    const r = panResponse.safeParse(raw); if (!r.success) return { outcome: 'UNKNOWN', reason: 'provider_response_invalid' };
    const v = r.data, reference = v.reference_id;
    if (!v.valid || (v.pan_status !== undefined && v.pan_status !== 'VALID')) return { outcome: 'FAILED', reason: 'pan_not_valid', reference };
    if (compareIdentifier('PAN', input.pan, v.pan).status !== 'MATCH') return { outcome: 'FAILED', reason: 'pan_number_mismatch', reference };
    if (v.pan_status !== 'VALID') return { outcome: 'PENDING', reason: 'pan_status_not_confirmed', reference };
    return compareName(input.name, v.registered_name).status === 'MATCH' ? { outcome: 'PASSED', reason: 'pan_valid_name_matched', reference } : { outcome: 'FAILED', reason: 'pan_name_mismatch', reference };
}
export function mapGst(raw: unknown, input: Readonly<Record<string, string>>): Mapped {
    const r = gstResponse.safeParse(raw); if (!r.success) return { outcome: 'UNKNOWN', reason: 'provider_response_invalid' };
    const v = r.data, reference = v.reference_id;
    if (!v.valid || compareIdentifier('GSTIN', input.gstin, v.GSTIN).status !== 'MATCH') return { outcome: 'FAILED', reason: 'gstin_not_valid', reference };
    if (v.gst_in_status !== 'Active') return { outcome: 'FAILED', reason: 'gstin_not_active', reference };
    return compareName(input.name, v.legal_name_of_business).status === 'MATCH' ? { outcome: 'PASSED', reason: 'gstin_active_name_matched', reference } : { outcome: 'FAILED', reason: 'gstin_name_mismatch', reference };
}
export function mapCin(raw: unknown, input: Readonly<Record<string, string>>): Mapped {
    const r = cinResponse.safeParse(raw); if (!r.success) return { outcome: 'UNKNOWN', reason: 'provider_response_invalid' };
    const v = r.data, reference = v.reference_id;
    if (compareIdentifier('CIN', input.cin, v.cin).status !== 'MATCH') return { outcome: 'FAILED', reason: 'cin_mismatch', reference };
    if (v.cin_status !== 'ACTIVE') return { outcome: 'FAILED', reason: 'cin_not_active', reference };
    return compareName(input.name, v.company_name).status === 'MATCH' ? { outcome: 'PASSED', reason: 'cin_active_name_matched', reference } : { outcome: 'FAILED', reason: 'cin_name_mismatch', reference };
}
export function mapBank(raw: unknown, input: Readonly<Record<string, string>>): Mapped {
    const r = bankResponse.safeParse(raw); if (!r.success) return { outcome: 'UNKNOWN', reason: 'provider_response_invalid' };
    const v = r.data, reference = v.reference_id;
    if (v.account_status === 'RECEIVED') return { outcome: 'PENDING', reason: 'bank_validation_pending', reference };
    if (v.account_status === 'FAILED' || v.account_status === 'UNABLE_TO_VALIDATE') return { outcome: 'UNKNOWN', reason: 'bank_validation_unavailable', reference };
    if (v.account_status !== 'VALID' || v.account_status_code !== 'ACCOUNT_IS_VALID') return { outcome: 'FAILED', reason: v.account_status_code === 'FRAUD_ACCOUNT' ? 'bank_account_flagged' : 'bank_account_not_valid', reference };
    return compareName(input.name, v.name_at_bank).status === 'MATCH' ? { outcome: 'PASSED', reason: 'bank_valid_name_matched', reference } : { outcome: 'FAILED', reason: 'bank_name_mismatch', reference };
}

/** Synchronous, read-only lookups: safe to repeat after an uncertain response. */
export class CashfreeAdapter implements VerificationAdapter {
    readonly id = CASHFREE_PROVIDER; readonly environment = 'sandbox' as const; readonly repeatable = true;
    readonly checks: string[];
    constructor(private gateway: CashfreeGateway, private now = () => Date.now()) { this.checks = workerChecks.filter(c => gateway.config.checks.includes(c)); }
    private result(binding: string, m: Mapped): ProviderResult { return { outcome: m.outcome, provider: this.id, reference: m.reference, reason: m.reason, source: 'PROVIDER_SANDBOX', ...(this.gateway.mockSimulation ? { simulated: true, mode: 'MOCK_SIMULATION' as const } : {}), binding, checkedAt: new Date(this.now()).toISOString() }; }
    async verify(request: Parameters<VerificationAdapter['verify']>[0]): Promise<ProviderResult> {
        const input = request.input;
        if (!this.checks.includes(request.check)) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'service_not_configured' });
        if (!input) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: request.check === 'BUSINESS' ? 'registration_type_not_supported' : 'verification_input_missing' });
        try {
            switch (request.check) {
                case 'PAN': return this.result(request.binding, mapPan(await this.gateway.request('POST', '/pan', { pan: input.pan, name: input.name }), input));
                case 'GST': return this.result(request.binding, mapGst(await this.gateway.request('POST', '/gstin', { GSTIN: input.gstin, business_name: input.name }), input));
                case 'BUSINESS': return this.result(request.binding, mapCin(await this.gateway.request('POST', '/cin', { verification_id: request.reference, cin: input.cin }), input));
                case 'BANK': return this.result(request.binding, mapBank(await this.gateway.request('POST', '/bank-account/sync', { bank_account: input.account, ifsc: input.ifsc, name: input.name }), input));
            }
        } catch (e) {
            if (e instanceof CashfreeError && e.kind === 'AUTH') return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'provider_authentication_failed' });
            if (e instanceof CashfreeError && e.kind === 'REFUSED') return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'provider_request_refused' });
            throw e; // TRANSIENT/MALFORMED: the worker records UNKNOWN and backs off.
        }
        return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'service_not_configured' });
    }
    async inquire(): Promise<ProviderResult> { throw new CashfreeError('TRANSIENT'); }
    verifyCallback(): ProviderResult { throw new Error('Cashfree callbacks are handled by CashfreeRuntime.callback'); }
}

export const CASHFREE_SECUREID_EVENT_TYPES = [
    'DIGILOCKER_VERIFICATION_SUCCESS',
    'DIGILOCKER_VERIFICATION_LINK_EXPIRED',
    'DIGILOCKER_VERIFICATION_CONSENT_DENIED',
    'DIGILOCKER_VERIFICATION_CONSENT_EXPIRED',
    'DIGILOCKER_VERIFICATION_FAILURE',
    'BANK_ACCOUNT_VERIFICATION_SUCCESS',
    'BANK_ACCOUNT_VERIFICATION_PENDING',
    'BANK_ACCOUNT_VERIFICATION_REJECTED',
    'BANK_ACCOUNT_VERIFICATION_FAILED',
    'RPD_BANK_ACCOUNT_VERIFICATION_SUCCESS',
    'RPD_BANK_ACCOUNT_VERIFICATION_EXPIRED',
    'RPD_BANK_ACCOUNT_VERIFICATION_FAILURE',
    'PAN_VERIFICATION_SUCCESS',
    'PAN_VERIFICATION_FAILED',
    'GSTIN_VERIFICATION_SUCCESS',
    'GSTIN_VERIFICATION_FAILED',
    'CIN_VERIFICATION_SUCCESS',
    'CIN_VERIFICATION_FAILED',
] as const;
export type CashfreeSecureIdEventType = typeof CASHFREE_SECUREID_EVENT_TYPES[number];

export interface ParsedCashfreeCallback {
    digest: string;
    verificationId?: string;
    referenceId?: string;
    eventType?: string;
    timestampMs: number;
    data?: Record<string, unknown>;
}

/** Secure ID webhook: Base64(HMAC-SHA256(x-webhook-timestamp + raw body, client secret)). Timestamp window 5 min. */
export function authenticateCashfreeCallback(raw: Buffer, headers: Record<string, string>, secret: string, now: number): ParsedCashfreeCallback {
    const signature = headers['x-webhook-signature'] ?? '', stamp = headers['x-webhook-timestamp'] ?? '';
    if (!raw.length || raw.length > 262144 || secret.length < 16 || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) throw new Error('Invalid callback');
    // The timestamp unit is not documented; only epoch seconds or milliseconds inside the window are accepted.
    const at = /^\d{10}$/.test(stamp) ? Number(stamp) * 1000 : /^\d{13}$/.test(stamp) ? Number(stamp) : NaN;
    if (!Number.isFinite(at) || Math.abs(at - now) > 300000) throw new Error('Invalid callback');
    const expected = createHmac('sha256', secret).update(stamp).update(raw).digest();
    const given = Buffer.from(signature, 'base64');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('Invalid callback');
    const body = z.object({
        event_type: z.string().max(100).optional(),
        type: z.string().max(100).optional(),
        verification_id: z.string().optional(),
        reference_id: z.union([z.string(), z.number().int()]).optional(),
        data: z.object({
            verification_id: z.string().optional(),
            reference_id: z.union([z.string(), z.number().int()]).optional(),
        }).passthrough().optional(),
    }).passthrough().parse(JSON.parse(raw.toString('utf8')));
    const verificationId = body.data?.verification_id ?? body.verification_id;
    const rawRef = body.data?.reference_id ?? body.reference_id;
    const referenceId = rawRef !== undefined ? String(rawRef) : undefined;
    const eventType = body.event_type ?? body.type;
    return {
        digest: createHmac('sha256', 'cashfree-callback-digest').update(raw).digest('hex'),
        verificationId: verificationId && /^[\w.-]{1,50}$/.test(verificationId) ? verificationId : undefined,
        referenceId: referenceId && /^[\w.-]{1,100}$/.test(referenceId) ? referenceId : undefined,
        ...(eventType ? { eventType } : {}),
        timestampMs: at,
        data: (body.data ?? body) as Record<string, unknown>,
    };
}

const digilockerStatus = z.object({ status: z.enum(['PENDING', 'AUTHENTICATED', 'EXPIRED', 'CONSENT_DENIED', 'FAILURE', 'PENDING_APPROVAL']), reference_id: ref.optional() }).passthrough();
/** Only these Aadhaar fields are read. photo_link, xml_file and addresses are deliberately not parsed or kept. */
const digilockerAadhaar = z.object({ status: z.string(), uid: z.string().max(20), name: z.string().max(200), dob: z.string().regex(/^\d{2}-\d{2}-\d{4}$/) });
const unavailable = () => new AppError(503, 'INVALID_STATE', 'Authorised Cashfree sandbox verification is not configured');
const conflict = (m: string) => new AppError(409, 'INVALID_STATE', m);
const stableKey = (d: string) => d.slice(0, 8) + '-' + d.slice(8, 12) + '-4' + d.slice(13, 16) + '-8' + d.slice(17, 20) + '-' + d.slice(20, 32);
function eligible(a: Application, now: number) {
    return ['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(a.state) && Boolean(a.binding) && a.consent?.external === true && Date.parse(a.consent.expiresAt) > now;
}

/** Worker drain for PAN/GST/BUSINESS/BANK and DigiLocker identity sessions. Disabled without a private config file. */
export class CashfreeRuntime {
    private gateway?: Promise<CashfreeGateway>;
    private timer?: ReturnType<typeof setInterval>;
    private draining = false;
    constructor(private repo: Repository, private path?: string, private supplied?: CashfreeGateway, private now = () => Date.now(), private governance: Governance = DEFAULT_GOVERNANCE) {}
    private async provider() {
        if (this.supplied) return this.supplied;
        if (!this.path) throw unavailable();
        this.gateway ??= loadCashfreeGateway(this.path).catch(() => { this.gateway = undefined; throw unavailable(); });
        return this.gateway;
    }
    async gatewayStatus() {
        return this.provider();
    }
    private worker(g: CashfreeGateway) {
        return new VerificationWorker(this.repo, new Map([[CASHFREE_PROVIDER, new CashfreeAdapter(g, this.now)]]), this.now, { inputs: cashfreeInputs, governance: this.governance });
    }
    async availability() {
        try {
            const g = await this.provider();
            if (g.mockSimulation) {
                return { provider: 'CASHFREE_SECUREID', configured: true, environment: 'sandbox', checks: g.config.checks, digilocker: g.config.checks.includes('IDENTITY'), biometricCapture: false, simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const, reason: 'MOCK/SIMULATION mode active (DEMO / NOT GOVERNMENT VERIFIED). Uses fictional test data only; no external provider calls.' };
            }
            return { provider: 'CASHFREE_SECUREID', configured: true, environment: 'sandbox', checks: g.config.checks, digilocker: g.config.checks.includes('IDENTITY'), biometricCapture: false, reason: 'Configured; external connectivity has not been established by this status response.' };
        }
        catch { return { provider: 'CASHFREE_SECUREID', configured: false, environment: 'sandbox', checks: [], digilocker: false, biometricCapture: false, reason: 'Authorised Cashfree sandbox credentials, IP allowlisting and approved fictional applications required.' }; }
    }
    private scoped(g: CashfreeGateway, tenant: string, id: string) {
        if (g.mockSimulation) {
            if (!/^[\w-]{1,100}$/.test(tenant) || !z.uuid().safeParse(id).success) throw unavailable();
            return;
        }
        if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
    }
    /** Run due PAN/GST/BUSINESS/BANK checks through the existing worker. */
    async verifyChecks(tenant: string, id: string) {
        const g = await this.provider(); this.scoped(g, tenant, id);
        const a = await this.repo.get(tenant, id);
        if (!a || !eligible(a, this.now()) || a.profile.country !== 'IN') return [];
        const w = this.worker(g), results = [];
        for (const c of a.checks) if ((workerChecks as readonly string[]).includes(c.kind) && g.config.checks.includes(c.kind as typeof workerChecks[number]) && !['PASSED', 'FAILED'].includes(c.state) && !c.recovery?.exhausted && !(c.recovery?.nextAttemptAt && Date.parse(c.recovery.nextAttemptAt) > this.now()))
            try { results.push({ check: c.id, ...(await w.run(tenant, id, c.id, CASHFREE_PROVIDER)) }); } catch { /* Lease, binding or consent changed; the next sweep reconciles. */ }
        return results;
    }
    async startDigiLocker(tenant: string, id: string, actor: string, body: Record<string, unknown>, key: string) {
        const g = await this.provider(); this.scoped(g, tenant, id);
        const dl = g.config.digilocker;
        if (!dl || !g.config.checks.includes('IDENTITY')) throw unavailable();
        if (!z.uuid().safeParse(key).success) throw new AppError(400, 'VALIDATION_FAILED', 'Use a UUID Idempotency-Key');
        const sessionId = stableKey(hash([tenant, id, actor, key, 'digilocker']));
        await this.repo.command(tenant, actor, key, hash(['digilocker.start', id, body]), id, key, async current => {
            if (!current || current.owner !== actor || !eligible(current, this.now()) || current.version !== body.version) throw conflict('Reload the submitted application and its current consent before starting DigiLocker');
            if (body.testDataOnly !== true || body.hostedConsent !== true) throw new AppError(400, 'VALIDATION_FAILED', 'Explicit DigiLocker disclosure consent is required');
            const person = current.profile.people.find(p => p.id === body.subject);
            if (!person) throw new AppError(400, 'VALIDATION_FAILED', 'Choose a person for DigiLocker identity');
            if (person.identityType !== 'AADHAAR') throw new AppError(400, 'VALIDATION_FAILED', 'DigiLocker identity is available for Aadhaar only in this integration');
            const gate = providerGate('CASHFREE_SECUREID', 'IDENTITY', { country: current.profile.country, residence: person.residenceCountry }, this.governance);
            if (!gate.allowed) throw conflict('DigiLocker is not eligible here: ' + gate.reason);
            const app = structuredClone(current), sessions = app.hostedSessions ?? [];
            if (sessions.length >= 60 || sessions.some(s => s.binding === app.binding && s.subject === person.id && !['FAILED', 'EXHAUSTED'].includes(s.state))) throw conflict('Resume the existing DigiLocker session or refresh its status');
            const session: HostedSession = { id: sessionId, provider: 'CASHFREE_DIGILOCKER', subject: person.id, country: 'IN', externalUserId: sessionId, binding: app.binding ?? '', level: 'DIGILOCKER_AADHAAR', state: 'CREATING', createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + 600000).toISOString(), attempts: 1, leaseUntil: new Date(this.now() + 60000).toISOString(), ...(g.mockSimulation ? { simulated: true, mode: 'MOCK_SIMULATION' as const } : {}), events: [] };
            app.hostedSessions = [...sessions, session]; app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name: 'verification.digilocker.requested', detail: { sessionId, subject: person.id, binding: session.binding, consentVersion: app.consent?.version, policyApproval: g.config.policyApprovalReference } } };
        });
        const current = await this.repo.get(tenant, id), live = current?.hostedSessions?.find(s => s.id === sessionId);
        if (live?.state === 'CAPTURE_REQUIRED' && live.captureUrl && Date.parse(live.expiresAt) > this.now()) return { sessionId, state: live.state, url: live.captureUrl };
        if (!live || live.state !== 'CREATING' || !live.leaseUntil) throw conflict('DigiLocker session is pending recovery; refresh its status');
        let url: string | undefined;
        try {
            const created = z.object({ url: z.url(), status: z.string().optional() }).passthrough().parse(await g.request('POST', '/digilocker', { verification_id: sessionId, document_requested: ['AADHAAR'], redirect_url: dl.redirectUrl, user_flow: dl.userFlow, purpose: dl.purpose }));
            const u = new URL(created.url);
            if (u.protocol !== 'https:' || u.username || u.password || !dl.hostedOrigins.includes(u.origin)) throw new Error('Untrusted consent URL');
            url = created.url;
        } catch { /* Persisted as UNKNOWN; status inquiry by verification_id recovers without a second POST. */ }
        await this.update(tenant, id, sessionId, s => { s.leaseUntil = undefined; s.state = url ? 'CAPTURE_REQUIRED' : 'UNKNOWN'; s.reason = url ? 'complete_digilocker_consent' : 'provider_creation_unknown'; if (url) s.captureUrl = url; s.nextAttemptAt = new Date(this.now() + 30000).toISOString(); }, url ? 'verification.digilocker.capture_required' : 'verification.digilocker.unknown');
        return { sessionId, state: url ? 'CAPTURE_REQUIRED' : 'UNKNOWN', url };
    }
    private update(tenant: string, id: string, sid: string, change: (s: HostedSession, app: Application) => void, name: string) {
        return this.repo.command(tenant, 'verification-worker', randomUUID(), hash([sid, name, this.now()]), id, sid, async current => {
            if (!current || !eligible(current, this.now())) throw conflict('Application or consent changed');
            const app = structuredClone(current), s = app.hostedSessions?.find(x => x.id === sid);
            if (!s || s.provider !== 'CASHFREE_DIGILOCKER' || s.binding !== app.binding) throw conflict('DigiLocker session changed');
            change(s, app); app.version++; app.updated = new Date(this.now()).toISOString();
            return { app, event: { name, detail: { sessionId: sid, state: s.state, reason: s.reason, binding: app.binding } } };
        });
    }
    /** Status read by verification_id. Identity passes only on AUTHENTICATED, masked uid last-four, name and DOB match. */
    async refreshDigiLocker(tenant: string, id: string, sid: string) {
        const g = await this.provider(); this.scoped(g, tenant, id);
        const a = await this.repo.get(tenant, id), s = a?.hostedSessions?.find(x => x.id === sid);
        if (!a || !eligible(a, this.now()) || !s || s.provider !== 'CASHFREE_DIGILOCKER' || s.binding !== a.binding || ['COMPLETED', 'FAILED', 'EXHAUSTED'].includes(s.state)) throw conflict('DigiLocker refresh is not due');
        if (s.attempts >= 10) return this.update(tenant, id, sid, x => { x.state = 'EXHAUSTED'; x.reason = 'retry_exhausted'; }, 'verification.recovery.exhausted');
        let status: z.infer<typeof digilockerStatus> | undefined, doc: z.infer<typeof digilockerAadhaar> | undefined;
        try {
            status = digilockerStatus.parse(await g.request('GET', '/digilocker?verification_id=' + encodeURIComponent(sid)));
            if (status.status === 'AUTHENTICATED') doc = digilockerAadhaar.parse(await g.request('GET', '/digilocker/document/AADHAAR?verification_id=' + encodeURIComponent(sid)));
        } catch { status = undefined; doc = undefined; }
        return this.update(tenant, id, sid, (x, app) => {
            x.attempts++; x.nextAttemptAt = new Date(this.now() + Math.min(3600000, 30000 * 2 ** x.attempts)).toISOString();
            if (!status) { x.state = 'UNKNOWN'; x.reason = 'provider_refresh_unavailable'; return; }
            if (['EXPIRED', 'CONSENT_DENIED', 'FAILURE'].includes(status.status)) { x.state = 'FAILED'; x.reason = 'digilocker_' + status.status.toLowerCase(); x.captureUrl = undefined; return; }
            if (status.status !== 'AUTHENTICATED') { x.state = 'PENDING'; x.reason = 'digilocker_' + status.status.toLowerCase(); return; }
            x.captureUrl = undefined;
            const person = app.profile.people.find(p => p.id === x.subject);
            const number = doc && person ? identityNumberMatches('AADHAAR', person.identityReference, doc.uid) : 'MISSING';
            const dob = doc ? doc.dob.slice(6) + '-' + doc.dob.slice(3, 5) + '-' + doc.dob.slice(0, 2) : '';
            const matched = Boolean(doc && person && doc.status === 'SUCCESS' && number === 'MATCH' && compareName(person.name, doc.name).status === 'MATCH' && compareDate(person.dob, dob).status === 'MATCH');
            x.state = matched ? 'COMPLETED' : 'FAILED';
            x.reason = number === 'UNMASKED_AADHAAR' ? 'provider_returned_unmasked_aadhaar_refused' : matched ? 'digilocker_identity_matched' : 'digilocker_identity_mismatch';
            x.applicantId = status.reference_id;
            for (const c of app.checks) if (c.kind === 'IDENTITY' && c.slot === 'IDENTITY:' + x.subject && c.binding === app.binding) {
                c.state = matched ? 'PASSED' : 'FAILED'; c.source = 'PROVIDER_SANDBOX'; c.reference = status.reference_id ?? sid; c.attempts++;
                c.reason = matched ? 'digilocker_aadhaar_masked_match' : x.reason;
                if (g.mockSimulation) { c.simulated = true; c.mode = 'MOCK_SIMULATION'; }
            }
            if (app.checks.some(c => c.state !== 'PASSED')) app.recommendation = undefined;
        }, 'verification.digilocker.refreshed');
    }
    /** Authenticated callbacks only record an event and schedule a status read; they never carry an outcome. */
    async callback(raw: Buffer, headers: Record<string, string>) {
        const g = await this.provider();
        let event: ReturnType<typeof authenticateCashfreeCallback>;
        try { event = authenticateCashfreeCallback(raw, headers, g.webhookSecret, this.now()); } catch { throw new AppError(401, 'FORBIDDEN', 'Invalid provider callback'); }
        if (!event.verificationId) return { accepted: true, bound: false };
        for (const tenant of g.config.tenants) for (const id of g.config.approvedFictionalApplications) {
            const a = await this.repo.get(tenant, id), s = a?.hostedSessions?.find(x => x.id === event.verificationId && x.provider === 'CASHFREE_DIGILOCKER');
            if (!a || !s) continue;
            const key = stableKey(event.digest);
            await this.repo.command(tenant, 'provider:CASHFREE', key, hash(['callback', event.digest]), id, key, async current => {
                if (!current) throw conflict('Provider application unavailable');
                const app = structuredClone(current), session = app.hostedSessions?.find(x => x.id === s.id);
                if (!session) throw conflict('Provider session does not match');
                const active = eligible(app, this.now()) && session.binding === app.binding;
                if (active) { session.events = [...session.events.slice(-99), { digest: event.digest, receivedAt: new Date(this.now()).toISOString(), providerAt: new Date(this.now()).toISOString() }]; session.nextAttemptAt = new Date(this.now()).toISOString(); }
                app.version++; app.updated = new Date(this.now()).toISOString();
                return { app, event: { name: active ? 'verification.callback.received' : 'verification.callback.stale', detail: { sessionId: session.id, digest: event.digest, provider: 'CASHFREE', binding: session.binding } } };
            });
            return { accepted: true, bound: true };
        }
        return { accepted: true, bound: false };
    }
    startRecovery() { if (!this.timer) this.timer = setInterval(() => { void this.drain(); }, 30000).unref(); }
    stopRecovery() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
    async drain() {
        if (this.draining) return;
        this.draining = true;
        try {
            const g = await this.provider();
            for (const tenant of g.config.tenants) for (const id of g.config.approvedFictionalApplications) {
                try { await this.verifyChecks(tenant, id); } catch { /* Reconciled next sweep. */ }
                const a = await this.repo.get(tenant, id);
                if (a && eligible(a, this.now())) for (const s of a.hostedSessions ?? []) if (s.provider === 'CASHFREE_DIGILOCKER' && (['UNKNOWN', 'CAPTURE_REQUIRED', 'PENDING'].includes(s.state) || (s.state === 'CREATING' && Boolean(s.leaseUntil) && Date.parse(s.leaseUntil ?? '') <= this.now())) && !(s.nextAttemptAt && Date.parse(s.nextAttemptAt) > this.now()))
                    try { await this.refreshDigiLocker(tenant, id, s.id); } catch { /* Reconciled next sweep. */ }
            }
        } catch { /* Missing configuration is visible through availability, never a synthetic success. */ }
        finally { this.draining = false; }
    }
}
