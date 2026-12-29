/**
 * ZOIKO_COMPANIES_HOUSE: free TEST business check for UK companies against the official
 * Companies House Public Data API (https://developer.company-information.service.gov.uk, free API key).
 * Off unless ONBOARDING_COMPANIES_HOUSE_KEY_FILE names a private file holding the key, and never built in
 * production (app.ts).
 *
 * BUSINESS (slot BUSINESS:business): the company number exists, the company is active and its registered name
 * matches the legal business name ("Limited" and "Ltd" count as the same). A match is PASSED with the company
 * number as reference. Anything else (not found, dissolved, other name) goes to a person (PENDING,
 * provider_review): nothing is rejected automatically.
 * Ownership is not decided here: it passes only once every owner's identity is verified by an identity
 * provider (ownership.ts), which a public register cannot do.
 * Only the company number is sent; this module never logs or stores the key or the register's answer.
 */
import type { ProviderResult, VerificationAdapter } from './providers.js';
import type { Repository } from './repository.js';
import type { Application } from './service.js';
import { DEFAULT_GOVERNANCE, type GateResult, type Governance } from './verificationGate.js';
import { VerificationWorker } from './verificationWorker.js';
import { tenantApplications, type Logger } from './sanctions/dispatcher.js';

export const COMPANIES_HOUSE_PROVIDER_ID = 'ZOIKO_COMPANIES_HOUSE';
export const COMPANIES_HOUSE_URL = 'https://api.company-information.service.gov.uk';
export const COMPANIES_HOUSE_SWEEP_INTERVAL_MS = 60_000;
const IN_REVIEW = ['VERIFICATION_PENDING', 'UNDER_REVIEW'];
const SLOTS: Readonly<Record<string, string>> = { BUSINESS: 'BUSINESS:business' };

type Check = Application['checks'][number];
export type RegisterFetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status?: number; json(): Promise<unknown> }>;

/** A company number as Companies House writes it: 8 characters, digits padded with leading zeros. */
export function companyNumber(value: string): string | undefined {
    const v = value.replace(/\s+/g, '').toUpperCase();
    if (/^\d{1,8}$/.test(v)) return v.padStart(8, '0');
    return /^[A-Z]{2}\d{6}$/.test(v) || /^R\d{7}$/.test(v) ? v : undefined;
}

/** Compares company names the way people write them: case, punctuation and "Limited"/"Ltd" do not matter. */
export function sameCompanyName(a: string, b: string): boolean {
    const norm = (s: string) => ' ' + s.toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9]+/g, ' ').trim() + ' ';
    const short = (s: string) => norm(s).replace(/ PUBLIC LIMITED COMPANY /g, ' PLC ').replace(/ LIMITED /g, ' LTD ').replace(/ LIMITED LIABILITY PARTNERSHIP /g, ' LLP ').replace(/^ THE /, ' ').trim();
    return short(a) !== '' && short(a) === short(b);
}

/** What the business check sends to the register: the company number and the legal business name. */
export function companyInputs(app: Application, check: Check): Readonly<Record<string, string>> | undefined {
    if (SLOTS[check.kind] !== check.slot) return undefined;
    const crn = companyNumber(app.profile.registration ?? '');
    if (!crn) return undefined;
    return app.profile.legalName.trim() ? { crn, name: app.profile.legalName.trim() } : undefined;
}

/** Admits ZOIKO_COMPANIES_HOUSE for the business check of UK companies and LLPs only. */
export function companiesHouseGate(governance: Governance = DEFAULT_GOVERNANCE) {
    return (app: Application, check: Check, provider: string): GateResult => {
        if (provider !== COMPANIES_HOUSE_PROVIDER_ID || SLOTS[check.kind] !== check.slot) return { allowed: false, reason: 'provider_not_eligible_for_check' };
        if (app.profile.country !== 'GB' || !['COMPANY', 'LLP'].includes(app.profile.entity)) return { allowed: false, reason: 'country_not_covered' };
        if (governance.restrictions.GB?.level === 'BLOCK_VERIFICATION') return { allowed: false, reason: 'jurisdiction_blocked' };
        return { allowed: true };
    };
}

export class CompaniesHouseAdapter implements VerificationAdapter {
    readonly id = COMPANIES_HOUSE_PROVIDER_ID;
    readonly environment = 'sandbox' as const;
    readonly checks = ['BUSINESS'];
    /** A read-only lookup: after an uncertain response it is simply asked again. */
    readonly repeatable = true;

    constructor(private apiKey: () => Promise<string>, private fetcher: RegisterFetch = fetch, private now: () => number = Date.now, private baseUrl = COMPANIES_HOUSE_URL, private timeoutMs = 15_000) {}

    private async get(path: string): Promise<{ status: number; body?: unknown }> {
        const key = await this.apiKey();
        const response = await this.fetcher(this.baseUrl + path, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json', authorization: 'Basic ' + Buffer.from(key + ':').toString('base64') } });
        if (!response.ok) return { status: response.status ?? 500 };
        return { status: 200, body: await response.json() };
    }

    async verify(request: Parameters<VerificationAdapter['verify']>[0]): Promise<ProviderResult> {
        const base = { provider: COMPANIES_HOUSE_PROVIDER_ID, source: 'PROVIDER_SANDBOX' as const, binding: request.binding };
        const at = () => new Date(this.now()).toISOString();
        const review = (why: string): ProviderResult => ({ ...base, outcome: 'PENDING', reference: 'ch_' + why + '_' + request.reference, reason: 'provider_review', checkedAt: at() });
        const input = request.input;
        if (!input?.crn) return { ...base, outcome: 'UNAVAILABLE', reason: 'company_number_missing', checkedAt: at() };
        const crn = encodeURIComponent(input.crn);
        const company = await this.get(`/company/${crn}`);
        if (company.status === 404) return review('company_not_found');
        if (company.status !== 200) return { ...base, outcome: 'UNAVAILABLE', reason: 'companies_house_unavailable', checkedAt: at() };
        const profile = company.body as { company_name?: unknown; company_status?: unknown };
        if (typeof profile?.company_name !== 'string') return { ...base, outcome: 'UNAVAILABLE', reason: 'companies_house_unexpected_response', checkedAt: at() };
        if (profile.company_status !== 'active') return review('company_not_active');
        if (!sameCompanyName(profile.company_name, input.name ?? '')) return review('name_mismatch');
        return { ...base, outcome: 'PASSED', reference: 'ch_' + input.crn, reason: 'company_active_name_matched', checkedAt: at() };
    }

    inquire(): Promise<ProviderResult> { throw new Error('ZOIKO_COMPANIES_HOUSE is asked again, never inquired'); }

    verifyCallback(): ProviderResult { throw new Error('ZOIKO_COMPANIES_HOUSE has no callbacks'); }
}

/** A business check that has not been answered yet and may be attempted now. A review waits for a person. */
function due(app: Application, check: Check, now: number) {
    const latest = check.recovery?.attempts.at(-1);
    return SLOTS[check.kind] === check.slot && ['UNAVAILABLE', 'UNKNOWN'].includes(check.state) && check.binding === app.binding
        && !check.recovery?.exhausted && (check.recovery?.attempts.length ?? 0) < 5
        && !(latest && !latest.completedAt && Date.parse(latest.leaseUntil) > now)
        && !(check.recovery?.nextAttemptAt && Date.parse(check.recovery.nextAttemptAt) > now);
}

export interface RegisterSweepResult { checked: number; failed: number }

/** Sweeps submitted UK company applications every minute and runs their due business checks. */
export class CompaniesHouseRuntime {
    private worker: VerificationWorker;
    private timer?: ReturnType<typeof setInterval>;
    private running?: Promise<RegisterSweepResult>;
    pageSize = 100;

    constructor(private repo: Repository, private tenants: () => string[] | Promise<string[]>, adapter: VerificationAdapter, private log?: Logger, governance: Governance = DEFAULT_GOVERNANCE, private now: () => number = Date.now) {
        this.worker = new VerificationWorker(repo, new Map([[adapter.id, adapter]]), now, { gate: companiesHouseGate(governance), inputs: companyInputs, governance });
    }

    start() {
        if (this.timer) return;
        this.timer = setInterval(this.tick, COMPANIES_HOUSE_SWEEP_INTERVAL_MS);
        this.timer.unref();
        this.tick();
    }

    stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

    private tick = () => { void this.sweep().catch((e: unknown) => this.log?.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'Companies House sweep failed')); };

    sweep(): Promise<RegisterSweepResult> {
        this.running ??= this.sweepOnce().finally(() => { this.running = undefined; });
        return this.running;
    }

    private async sweepOnce(): Promise<RegisterSweepResult> {
        let checked = 0, failed = 0;
        for (const tenant of new Set(await this.tenants())) {
            try {
                for await (const app of tenantApplications(this.repo, tenant, this.pageSize)) {
                    if (!IN_REVIEW.includes(app.state) || app.profile.country !== 'GB' || !app.binding || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now()) continue;
                    for (const check of app.checks) {
                        if (!due(app, check, this.now()) || !companyInputs(app, check)) continue;
                        try { await this.worker.run(tenant, app.id, check.id, COMPANIES_HOUSE_PROVIDER_ID); checked++; }
                        catch (e) { failed++; this.log?.warn({ applicationId: app.id, checkId: check.id, error: e instanceof Error ? e.message : 'unknown' }, 'Companies House check attempt failed'); }
                    }
                }
            } catch { failed++; }
        }
        return { checked, failed };
    }
}
