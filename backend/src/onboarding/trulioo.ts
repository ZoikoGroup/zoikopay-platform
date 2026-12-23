import { declaredOwner, matchOwnership } from './truliooOwnership.js';
import { ownershipPeople } from './ownership.js';
import type { MatchResult } from './matching.js';
import type { StructureResult } from './verificationEvidence.js';
/**
 * Trulioo KYB Business Verification sandbox integration (registry v3, TEST only).
 *
 * Contract source: developer.trulioo.com, Normalized API v3 (researched 2026-12-16): OAuth2 client credentials at
 * https://auth-api.trulioo.com/connect/token; POST /v3/business/verify; GET /v3/verifications/transactionrecord/{id}.
 *
 * Fail-closed rules:
 * - Hosts are fixed to the documented API hosts. Sandbox is selected by credentials only, so the operator must record
 *   that the issued credentials are sandbox credentials; VerificationType is the single documented value "Demo".
 * - Credentials come only from private files (mode 0600). Tokens and secrets are never logged, stored or returned.
 * - Never India (decision D2). Only countries approved in the private configuration may run.
 * - A pass needs RecordStatus "match", name and registration number each reported "match" by a datasource with no
 *   "nomatch", and every value Trulioo returns for them equal to the application's value character by character.
 *   "missing" and "censored" are not evidence. Free text from the provider is never stored.
 * - No callback is mounted: callback signing for business verification is not documented.
 */
import { z } from 'zod';
import type { Repository } from './repository.js';
import type { Application } from './service.js';
import type { ProviderResult, VerificationAdapter } from './providers.js';
import { privateConfigFile, privateCredential, authenticateTruliooCallback, NonSandboxTruliooEventError } from './providerSecurity.js';
import { compareIdentifier, compareName } from './matching.js';
import { DEFAULT_GOVERNANCE, type Governance } from './verificationGate.js';
import { VerificationWorker } from './verificationWorker.js';
import type { ProviderId3 } from './verificationCoverage3.js';
import { AppError } from '../types/errors.js';

export const TRULIOO_PROVIDER = 'TRULIOO';
export const TRULIOO_TOKEN_URL = 'https://auth-api.trulioo.com/connect/token';
export const TRULIOO_HOSTS = { global: 'https://api.trulioo.com', us: 'https://api-us.trulioo.com', eu: 'https://api-eu.trulioo.com', apac: 'https://api-apac.trulioo.com', ca: 'https://api-ca.trulioo.com' } as const;
const iso = z.string().regex(/^[A-Z]{2}$/);

export const truliooConfiguration = z.object({
    environment: z.literal('sandbox'),
    /** Trulioo has no sandbox host: the operator records that the issued credentials are sandbox credentials. */
    sandboxConfirmation: z.object({ confirmedBy: z.string().min(3).max(100), confirmedAt: z.iso.date() }).strict(),
    region: z.enum(['global', 'us', 'eu', 'apac', 'ca']),
    clientIdFile: z.string().startsWith('/'), clientSecretFile: z.string().startsWith('/'),
    webhookSecretFile: z.string().startsWith('/').optional(),
    callbackUrl: z.url().startsWith('https://').optional(),
    packageId: z.string().regex(/^[\w-]{36}$/),
    verificationType: z.literal('Demo'),
    /** Countries listed for the package by /v3/configuration/countrycodes and approved by Compliance. Never IN. */
    countries: z.array(iso.refine(c => c !== 'IN', 'India is excluded (decision D2)')).min(1),
    tenants: z.array(z.string().regex(/^[\w-]{1,100}$/)).min(1),
    approvedFictionalApplications: z.array(z.uuid()).min(1),
    policyApprovalReference: z.string().min(10).max(200),
    /** Explicit package entitlement; empty by default. Never infer country coverage from product marketing. */
    ownershipCountries: z.array(iso.refine(c => c !== 'IN')).default([]),
    /** Account-confirmed literal JOI and required fields for one fictional application/version binding.
     * No mapping from address.region: residence is not jurisdiction of incorporation. */
    fieldApprovals: z.array(z.object({ applicationId: z.uuid(), binding: z.string().min(1).max(200), country: iso.refine(c => c !== 'IN'), jurisdiction: z.string().min(1).max(100), requiredFields: z.array(z.enum(['BusinessName', 'BusinessRegistrationNumber', 'JurisdictionOfIncorporation'])).min(1), evidenceReference: z.string().min(10).max(200) }).strict()).default([]),
}).strict();
export type TruliooConfiguration = z.infer<typeof truliooConfiguration>;

export class TruliooError extends Error {
    constructor(readonly kind: 'AUTH' | 'REFUSED' | 'TRANSIENT' | 'MALFORMED') { super('Trulioo request ' + kind.toLowerCase()); }
}
export interface TruliooGateway { config: TruliooConfiguration; webhookSecret?: string; mockSimulation?: boolean; request(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<unknown> }

async function bounded(response: Response): Promise<unknown> {
    const text = await response.text();
    if (text.length > 524288) throw new TruliooError('MALFORMED');
    try { return JSON.parse(text) as unknown; } catch { throw new TruliooError('MALFORMED'); }
}
function classify(status: number) {
    if (status === 401 || status === 403) return new TruliooError('AUTH');
    if (status === 408 || status === 409 || status === 429 || status >= 500) return new TruliooError('TRANSIENT');
    return new TruliooError('REFUSED');
}
export async function loadTruliooGateway(path: string, transport: typeof fetch = fetch, now = () => Date.now()): Promise<TruliooGateway> {
    const config = truliooConfiguration.parse(await privateConfigFile(path));
    const [clientId, secret, webhookSecret] = await Promise.all([
        privateCredential(config.clientIdFile),
        privateCredential(config.clientSecretFile),
        config.webhookSecretFile ? privateCredential(config.webhookSecretFile) : Promise.resolve(undefined),
    ]);
    let token: { value: string; until: number } | undefined;
    const accessToken = async () => {
        if (token && token.until > now()) return token.value;
        let response: Response;
        try {
            response = await transport(TRULIOO_TOKEN_URL, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
                body: new URLSearchParams({ grant_type: 'client_credentials', scope: 'napi.api', client_id: clientId, client_secret: secret }).toString() });
        } catch { throw new TruliooError('TRANSIENT'); }
        if (!response.ok) throw response.status === 400 ? new TruliooError('AUTH') : classify(response.status);
        const parsed = z.object({ access_token: z.string().min(16).max(8192), expires_in: z.number().int().positive().max(86400) }).passthrough().safeParse(await bounded(response));
        if (!parsed.success) throw new TruliooError('MALFORMED');
        token = { value: parsed.data.access_token, until: now() + Math.max(0, parsed.data.expires_in - 60) * 1000 };
        return token.value;
    };
    return {
        config,
        ...(webhookSecret ? { webhookSecret } : {}),
        async request(method, p, body) {
            if (!/^\/v3\/(?:[a-z]+\/)*[\w-]{1,64}(?:\/[A-Z]{2})?$/i.test(p) || p.includes('..')) throw new TruliooError('REFUSED');
            let response: Response;
            const bearer = await accessToken();
            try {
                response = await transport(TRULIOO_HOSTS[config.region] + p, { method, redirect: 'error', signal: AbortSignal.timeout(30000),
                    headers: { authorization: 'Bearer ' + bearer, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
            } catch { throw new TruliooError('TRANSIENT'); }
            if (response.status === 401) token = undefined;
            if (!response.ok) throw classify(response.status);
            return bounded(response);
        },
    };
}

/** Operator diagnostics only; callers must inspect the account-specific schema before approving a field mapping. */
export async function truliooFieldRequirements(g: TruliooGateway, country: string) {
    if (!g.config.countries.includes(country) || !/^[A-Z]{2}$/.test(country) || country === 'IN') throw new TruliooError('REFUSED');
    return {
        fields: await g.request('GET', '/v3/configuration/fields/' + g.config.packageId + '/' + country),
        jurisdictions: await g.request('GET', '/v3/business/countryJOI/' + country),
    };
}

type Check = Application['checks'][number];
/** JOI is documented for US/CA/DE Comprehensive View. Hold these routes until the package's literal inputs are confirmed. */
export const JURISDICTION_REQUIRED: readonly string[] = Object.freeze(['US', 'CA', 'DE']);
/** Inputs for the business registry check, or undefined when the application lacks them. Never India. */
export function truliooInputs(app: Application, check: Check): Readonly<Record<string, string>> | undefined {
    const p = app.profile;
    if (p.country === 'IN' || !['BUSINESS', 'OWNERSHIP'].includes(check.kind) || check.slot !== 'BUSINESS:business') return undefined;
    const name = p.legalName.trim(), registration = p.registration.trim();
    return name && registration ? { country: p.country, name, registration } : undefined;
}

const field = z.object({}).catchall(z.unknown());
/** Case-insensitive property read: the published schema and examples differ in capitalisation. */
function prop(o: unknown, name: string): unknown {
    if (!o || typeof o !== 'object') return undefined;
    const key = Object.keys(o).find(k => k.toLowerCase() === name.toLowerCase());
    return key === undefined ? undefined : (o as Record<string, unknown>)[key];
}
const list = (v: unknown) => Array.isArray(v) ? v.filter(x => field.safeParse(x).success) : [];
const text = (v: unknown) => typeof v === 'string' ? v : undefined;
type Mapped = { outcome: ProviderResult['outcome']; reason: string; reference?: string; matches?: MatchResult[]; structure?: StructureResult };
const TRANSIENT_CODES = ['1002', '1003', '1010'];

/** Map a business verify response. Pure; tested with contract doubles only. */
export function mapTruliooBusiness(raw: unknown, input: Readonly<Record<string, string>>): Mapped {
    const record = prop(raw, 'Record');
    const reference = text(prop(record, 'TransactionRecordID')) ?? text(prop(raw, 'TransactionID'));
    const errors = [...list(prop(raw, 'Errors')), ...list(prop(record, 'Errors'))].map(e => String(prop(e, 'Code') ?? ''));
    if (errors.some(c => TRANSIENT_CODES.includes(c))) throw new TruliooError('TRANSIENT');
    if (!record || !reference || !/^[\w-]{1,100}$/.test(reference)) return { outcome: 'UNKNOWN', reason: 'provider_response_invalid' };
    const status = String(prop(record, 'RecordStatus') ?? '').toLowerCase();
    const sources = list(prop(record, 'DatasourceResults'));
    const statuses = (name: string) => sources.flatMap(s => list(prop(s, 'DatasourceFields'))).filter(f => String(prop(f, 'FieldName') ?? '').toLowerCase() === name.toLowerCase()).map(f => String(prop(f, 'Status') ?? '').toLowerCase());
    const appended = (name: string) => sources.flatMap(s => list(prop(s, 'AppendedFields'))).filter(f => String(prop(f, 'FieldName') ?? '').toLowerCase() === name.toLowerCase()).map(f => prop(f, 'Data'));
    const matches: MatchResult[] = [
        ...appended('BusinessRegistrationNumber').map(v => compareIdentifier('REGISTRATION', input.registration, v, 'registration')),
        ...appended('BusinessName').map(v => compareName(input.name, v)),
    ];
    // A value the registry returned that differs by one character is a mismatch, whatever the provider's own status says.
    for (const v of appended('BusinessRegistrationNumber')) if (compareIdentifier('REGISTRATION', input.registration, v).status === 'MISMATCH') return { outcome: 'FAILED', reason: 'business_registration_number_mismatch', reference, matches };
    for (const v of appended('BusinessName')) if (compareName(input.name, v).status === 'MISMATCH') return { outcome: 'FAILED', reason: 'business_name_mismatch', reference, matches };
    const reg = statuses('BusinessRegistrationNumber'), name = statuses('BusinessName');
    if (reg.includes('nomatch')) return { outcome: 'FAILED', reason: 'business_registration_number_mismatch', reference, matches };
    if (name.includes('nomatch')) return { outcome: 'FAILED', reason: 'business_name_mismatch', reference, matches };
    if (status !== 'match' || !reg.includes('match') || !name.includes('match')) return { outcome: 'UNAVAILABLE', reason: 'inconclusive_no_record_source', reference };
    if (errors.length || sources.some(s => list(prop(s, 'Errors')).length > 0)) return { outcome: 'PENDING', reason: 'provider_review', reference, matches };
    if (!appended('BusinessRegistrationNumber').length || !appended('BusinessName').length || matches.some(m => m.status !== 'MATCH')) return { outcome: 'UNAVAILABLE', reason: 'inconclusive_no_record_source', reference, matches };
    const states = appended('BusinessStatus').map(v => String(v ?? '').trim().toLowerCase());
    if (!states.length) return { outcome: 'PENDING', reason: 'business_status_requires_review', reference, matches };
    if (states.some(s => s !== 'active')) return { outcome: 'PENDING', reason: 'business_status_requires_review', reference };
    let structure: StructureResult | undefined;
    if (input.owners) {
        const parsedOwners = (() => { try { return z.array(declaredOwner).max(30).safeParse(JSON.parse(input.owners)); } catch { return undefined; } })();
        const graphs = sources.filter(s => prop(s, 'DatasourceName') === 'UBO Discovery' && !list(prop(s, 'Errors')).length && ['BusinessName', 'BusinessRegistrationNumber'].every(name => {
            const flags = list(prop(s, 'DatasourceFields')).filter(f => prop(f, 'FieldName') === name).map(f => prop(f, 'Status'));
            return flags.length > 0 && flags.every(flag => flag === 'match');
        })).flatMap(s => list(prop(s, 'AppendedFields'))).filter(f => prop(f, 'FieldName') === 'CompanyOwnershipHierarchy').map(f => prop(f, 'Data'));
        structure = graphs.length === 1 && parsedOwners?.success ? matchOwnership(graphs[0], parsedOwners.data, input.name ?? '') : { outcome: 'REVIEW', reason: 'ownership_structure_incomplete', confirmed: [] };
    }
    return { outcome: 'PASSED', reason: 'business_registry_matched', reference, matches, structure };
}

/** Synchronous read-only registry lookups (sandbox not billed): safe to repeat after an uncertain response. */
export class TruliooAdapter implements VerificationAdapter {
    readonly id = TRULIOO_PROVIDER; readonly environment = 'sandbox' as const; readonly repeatable = true; readonly checks = ['BUSINESS', 'OWNERSHIP'];
    constructor(private gateway: TruliooGateway, private now = () => Date.now()) {}
    private result(binding: string, m: Mapped): ProviderResult {
        // An inconclusive answer still carries no pass: the worker keeps it UNAVAILABLE with its machine reason.
        return { outcome: m.outcome, provider: this.id, reference: m.outcome === 'UNAVAILABLE' ? undefined : m.reference, reason: m.reason, source: 'PROVIDER_SANDBOX', ...(this.gateway.mockSimulation ? { simulated: true, mode: 'MOCK_SIMULATION' as const } : {}), binding, matches: m.matches, structure: m.structure, checkedAt: new Date(this.now()).toISOString() };
    }
    async verify(request: Parameters<VerificationAdapter['verify']>[0]): Promise<ProviderResult> {
        const input = request.input;
        if (!this.checks.includes(request.check)) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'service_not_configured' });
        if (!input) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'verification_input_missing' });
        if (request.check === 'OWNERSHIP' && !this.gateway.config.ownershipCountries.includes(input.country ?? '')) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'service_not_configured' });
        if (!this.gateway.config.countries.includes(input.country ?? '')) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'country_not_entitled' });
        if (JURISDICTION_REQUIRED.includes(input.country ?? '') && !input.jurisdiction) return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'registration_type_not_supported' });
        try {
            const raw = await this.gateway.request('POST', '/v3/business/verify', {
                VerificationType: this.gateway.config.verificationType, PackageId: this.gateway.config.packageId, CountryCode: input.country,
                CustomerReferenceID: request.reference, Timeout: 25,
                ...(this.gateway.config.callbackUrl ? { CallBackUrl: this.gateway.config.callbackUrl } : {}),
                BusinessDataFields: { BusinessName: input.name, BusinessRegistrationNumber: input.registration, ...(input.jurisdiction ? { JurisdictionOfIncorporation: input.jurisdiction } : {}), ...(this.gateway.config.ownershipCountries.includes(input.country ?? '') ? { EnhancedProfile: true, Entities: true, UBODiscovery: true } : {}) },
            });
            const mapped = mapTruliooBusiness(raw, this.gateway.config.ownershipCountries.includes(input.country ?? '') ? input : { ...input, owners: '' });
            if (request.check === 'OWNERSHIP' && mapped.outcome === 'PASSED') {
                return this.result(request.binding, { ...mapped, outcome: mapped.structure?.outcome === 'FAILED' ? 'FAILED' : 'PENDING', reason: mapped.structure?.reason ?? 'ownership_structure_incomplete' });
            }
            return this.result(request.binding, mapped);
        } catch (e) {
            if (e instanceof TruliooError && e.kind === 'AUTH') return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'provider_authentication_failed' });
            if (e instanceof TruliooError && e.kind === 'REFUSED') return this.result(request.binding, { outcome: 'UNAVAILABLE', reason: 'provider_request_refused' });
            throw e; // TRANSIENT/MALFORMED: the worker records UNKNOWN and backs off.
        }
    }
    /** Authoritative Normalized API v3 status inquiry: GET /v3/verifications/transactionrecord/{id}. */
    async inquire(reference: string, input: Readonly<Record<string, string>> = {}, binding = 'inquire'): Promise<ProviderResult> {
        if (!/^[\w-]{1,100}$/.test(reference)) return this.result(binding, { outcome: 'UNKNOWN', reason: 'provider_response_invalid' });
        try {
            const raw = await this.gateway.request('GET', '/v3/verifications/transactionrecord/' + encodeURIComponent(reference));
            return this.result(binding, mapTruliooBusiness(raw, input));
        } catch (e) {
            if (e instanceof TruliooError && e.kind === 'AUTH') return this.result(binding, { outcome: 'UNAVAILABLE', reason: 'provider_authentication_failed' });
            if (e instanceof TruliooError && e.kind === 'REFUSED') return this.result(binding, { outcome: 'UNAVAILABLE', reason: 'provider_request_refused' });
            throw e;
        }
    }
    verifyCallback(raw: Buffer, headers: Record<string, string>): ProviderResult {
        const secret = this.gateway.webhookSecret;
        if (!secret) throw new Error('Trulioo webhook secret is not configured');
        const verified = authenticateTruliooCallback(raw, headers, secret, this.now());
        return {
            outcome: 'PENDING',
            provider: this.id,
            reference: verified.transactionRecordId ?? verified.transactionId ?? verified.customerReferenceId,
            reason: 'trulioo_callback_requires_reconciliation',
            source: 'PROVIDER_SANDBOX',
            binding: 'callback',
            checkedAt: new Date(verified.timestampMs).toISOString(),
        };
    }
}

const unavailable = () => new AppError(503, 'INVALID_STATE', 'Authorised Trulioo sandbox access is not configured');
const eligible = (a: Application, now: number) => ['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(a.state) && Boolean(a.binding) && Boolean(a.consent?.external) && Date.parse(a.consent?.expiresAt ?? '') > now;

/** Worker drain for BUSINESS checks outside India. Disabled without a private configuration file. */
export class TruliooRuntime {
    private gateway?: Promise<TruliooGateway>;
    private timer?: ReturnType<typeof setInterval>;
    private draining = false;
    private disabled?: string;
    constructor(private repo: Repository, private path?: string, private supplied?: TruliooGateway, private now = () => Date.now(), private governance: Governance = DEFAULT_GOVERNANCE, private configured?: (p: ProviderId3) => boolean) {}
    private async provider() {
        if (this.disabled) throw unavailable();
        if (this.supplied) return this.supplied;
        if (!this.path) throw unavailable();
        this.gateway ??= loadTruliooGateway(this.path).catch(() => { this.gateway = undefined; throw unavailable(); });
        return this.gateway;
    }
    async gatewayStatus() {
        const g = await this.provider();
        return g;
    }
    disable(reason = 'non_sandbox_event') {
        this.disabled = reason;
        this.stopRecovery();
    }
    async availability() {
        try {
            const g = await this.provider();
            if (g.mockSimulation) {
                return { provider: TRULIOO_PROVIDER, configured: true, environment: 'sandbox', checks: ['BUSINESS', ...(g.config.ownershipCountries.length ? ['OWNERSHIP'] : [])], countries: g.config.countries, simulated: true, mode: 'MOCK_SIMULATION' as const, disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED' as const, reason: 'MOCK/SIMULATION mode active (DEMO / NOT GOVERNMENT VERIFIED). Fictional test data only; no external provider calls.' };
            }
            return { provider: TRULIOO_PROVIDER, configured: true, environment: 'sandbox', checks: ['BUSINESS', ...(g.config.ownershipCountries.length ? ['OWNERSHIP'] : [])], countries: g.config.countries, reason: 'Configured; external connectivity has not been established by this status response.' };
        }
        catch { return { provider: TRULIOO_PROVIDER, configured: false, environment: 'sandbox', checks: [], countries: [], reason: this.disabled ? 'Disabled: a signed provider event was not in sandbox mode. Rotate credentials and obtain compliance review.' : 'Authorised Trulioo sandbox credentials, package entitlement, approved countries and approved fictional applications required.' }; }
    }
    /** Retrieve authoritative Normalized API v3 transaction record for reconciliation. */
    async inquireTransaction(reference: string, app: Application, check: Check): Promise<ProviderResult> {
        const g = await this.provider();
        const input = truliooInputs(app, check);
        if (!input) return { outcome: 'UNAVAILABLE', provider: TRULIOO_PROVIDER, reason: 'verification_input_missing', source: 'PROVIDER_SANDBOX', binding: app.binding ?? '', checkedAt: new Date(this.now()).toISOString() };
        const approved = g.config.fieldApprovals.find(v => v.applicationId === app.id && v.country === app.profile.country && v.binding === app.binding);
        const enriched = { ...input, ...(approved ? { jurisdiction: approved.jurisdiction } : {}), ...(g.config.ownershipCountries.includes(app.profile.country) ? { owners: JSON.stringify(ownershipPeople(app).map(p => ({ id: p.id, name: p.name, ownership: p.ownership }))) } : {}) };
        const adapter = new TruliooAdapter(g, this.now);
        const result = await adapter.inquire(reference, enriched, app.binding ?? '');
        if (check.kind === 'OWNERSHIP' && result.outcome === 'PASSED') {
            return { ...result, outcome: result.structure?.outcome === 'FAILED' ? 'FAILED' : 'PENDING', reason: result.structure?.reason ?? 'ownership_structure_incomplete' };
        }
        return result;
    }
    async verifyCallback(raw: Buffer, headers: Record<string, string>, fallbackSecret?: string) {
        const g = await this.provider();
        const secret = g.webhookSecret ?? fallbackSecret;
        if (!secret) throw unavailable();
        try {
            return { gateway: g, event: authenticateTruliooCallback(raw, headers, secret, this.now()) };
        } catch (e) {
            if (e instanceof NonSandboxTruliooEventError) { this.disable('non_sandbox_event'); throw new AppError(403, 'FORBIDDEN', 'Non-sandbox provider event refused; provider disabled'); }
            throw new AppError(401, 'FORBIDDEN', 'Invalid provider callback');
        }
    }
    async verifyChecks(tenant: string, id: string) {
        const g = await this.provider();
        if (g.mockSimulation) {
            if (!/^[\w-]{1,100}$/.test(tenant) || !z.uuid().safeParse(id).success) throw unavailable();
        } else if (!g.config.tenants.includes(tenant) || !g.config.approvedFictionalApplications.includes(id)) throw unavailable();
        const a = await this.repo.get(tenant, id);
        if (!a || !eligible(a, this.now()) || a.profile.country === 'IN') return [];
        const w = new VerificationWorker(this.repo, new Map([[TRULIOO_PROVIDER, new TruliooAdapter(g, this.now)]]), this.now, { inputs: (app, check) => {
            const input = truliooInputs(app, check);
            if (!input) return undefined;
            const approved = g.config.fieldApprovals.find(v => v.applicationId === app.id && v.country === app.profile.country && v.binding === app.binding);
            return { ...input, ...(approved ? { jurisdiction: approved.jurisdiction } : {}), ...(g.config.ownershipCountries.includes(app.profile.country) ? { owners: JSON.stringify(ownershipPeople(app).map(p => ({ id: p.id, name: p.name, ownership: p.ownership }))) } : {}) };
        }, governance: this.governance, configured: this.configured ?? (p => p === TRULIOO_PROVIDER) });
        const results = [];
        for (const c of a.checks) if (['BUSINESS', 'OWNERSHIP'].includes(c.kind) && !['PASSED', 'FAILED'].includes(c.state) && !c.recovery?.exhausted && !(c.recovery?.nextAttemptAt && Date.parse(c.recovery.nextAttemptAt) > this.now()))
            try { results.push({ check: c.id, ...(await w.run(tenant, id, c.id, TRULIOO_PROVIDER)) }); } catch { /* Lease, binding or consent changed; the next sweep reconciles. */ }
        return results;
    }
    startRecovery() { if (!this.timer) this.timer = setInterval(() => { void this.drain(); }, 30000).unref(); }
    stopRecovery() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
    async drain() {
        if (this.draining) return;
        this.draining = true;
        try {
            const g = await this.provider();
            for (const tenant of g.config.tenants) for (const id of g.config.approvedFictionalApplications) try { await this.verifyChecks(tenant, id); } catch { /* Reconciled next sweep. */ }
        } catch { /* Missing configuration is visible through availability, never a synthetic success. */ }
        finally { this.draining = false; }
    }
}
