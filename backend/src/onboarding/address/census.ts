/**
 * ZOIKO_ADDRESS: free TEST address check for US applications against the US Census Bureau geocoder
 * (https://geocoding.geo.census.gov, no key). Off unless ONBOARDING_ADDRESS_CHECK=enabled, and never
 * built in production (app.ts).
 *
 * It runs the ADDRESS checks of submitted US applications through the verification worker, like the
 * self-hosted sanctions screening. A matched address is PASSED with the Census TIGER line as its
 * reference. No match goes to a person (PENDING, provider_review): nothing is rejected automatically.
 * The address is sent only to the Census geocoder; this module never logs or stores it.
 */
import type { ProviderResult, VerificationAdapter } from '../providers.js';
import type { Repository } from '../repository.js';
import type { Application } from '../service.js';
import { DEFAULT_GOVERNANCE, type GateResult, type Governance } from '../verificationGate.js';
import { VerificationWorker } from '../verificationWorker.js';
import { tenantApplications, type Logger } from '../sanctions/dispatcher.js';

export const ADDRESS_PROVIDER_ID = 'ZOIKO_ADDRESS';
export const CENSUS_URL = 'https://geocoding.geo.census.gov/geocoder/locations/address';
export const ADDRESS_SWEEP_INTERVAL_MS = 60_000;
const IN_REVIEW = ['VERIFICATION_PENDING', 'UNDER_REVIEW'];

type Check = Application['checks'][number];
export type CensusFetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

/** The address an ADDRESS check refers to ("ADDRESS:business" or "ADDRESS:<person id>"), or undefined when incomplete. */
export function addressFor(app: Application, check: Check): Readonly<Record<string, string>> | undefined {
    if (check.kind !== 'ADDRESS') return undefined;
    const ref = check.slot.split(':')[1] ?? '';
    const a = ref === 'business' ? app.profile.address : app.profile.people.find(p => p.id === ref)?.address;
    if (!a) return undefined;
    const street = (a.line1 ?? '').trim(), city = (a.city ?? '').trim(), state = (a.region ?? '').trim(), zip = (a.postal ?? '').trim();
    if (!street || !(zip || (city && state))) return undefined;
    return { street, city, state, zip };
}

/** Admits ZOIKO_ADDRESS for ADDRESS checks of US applications only, never where verification is blocked. */
export function addressGate(governance: Governance = DEFAULT_GOVERNANCE) {
    return (app: Application, check: Check, provider: string): GateResult => {
        if (provider !== ADDRESS_PROVIDER_ID || check.kind !== 'ADDRESS') return { allowed: false, reason: 'provider_not_eligible_for_check' };
        if (app.profile.country !== 'US') return { allowed: false, reason: 'country_not_covered' };
        const person = app.profile.people.find(p => p.id === check.slot.split(':')[1]);
        if (person?.residenceCountry && person.residenceCountry !== 'US') return { allowed: false, reason: 'country_not_covered' };
        for (const code of [app.profile.country, person?.residenceCountry])
            if (code && governance.restrictions[code]?.level === 'BLOCK_VERIFICATION') return { allowed: false, reason: 'jurisdiction_blocked' };
        return { allowed: true };
    };
}

export class CensusAddressAdapter implements VerificationAdapter {
    readonly id = ADDRESS_PROVIDER_ID;
    readonly environment = 'sandbox' as const;
    readonly checks = ['ADDRESS'];
    /** A read-only lookup: after an uncertain response it is simply asked again. */
    readonly repeatable = true;

    constructor(private fetcher: CensusFetch = fetch, private now: () => number = Date.now, private timeoutMs = 15_000) {}

    async verify(request: Parameters<VerificationAdapter['verify']>[0]): Promise<ProviderResult> {
        const base = { provider: ADDRESS_PROVIDER_ID, source: 'PROVIDER_SANDBOX' as const, binding: request.binding };
        const at = () => new Date(this.now()).toISOString();
        const input = request.input;
        // No reference: the worker keeps these UNAVAILABLE, never a pass.
        if (!input?.street) return { ...base, outcome: 'UNAVAILABLE', reason: 'address_incomplete', checkedAt: at() };
        const url = CENSUS_URL + '?' + new URLSearchParams({ street: input.street, city: input.city ?? '', state: input.state ?? '', zip: input.zip ?? '', benchmark: 'Public_AR_Current', format: 'json' }).toString();
        const response = await this.fetcher(url, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json' } });
        if (!response.ok) return { ...base, outcome: 'UNAVAILABLE', reason: 'census_unavailable', checkedAt: at() };
        const body = await response.json() as { result?: { addressMatches?: { tigerLine?: { tigerLineId?: unknown } }[] } };
        const matches = body?.result?.addressMatches;
        if (!Array.isArray(matches)) return { ...base, outcome: 'UNAVAILABLE', reason: 'census_unexpected_response', checkedAt: at() };
        if (matches.length === 0) return { ...base, outcome: 'PENDING', reference: 'census_nomatch_' + request.reference, reason: 'provider_review', checkedAt: at() };
        const tiger = matches[0]?.tigerLine?.tigerLineId;
        const line = typeof tiger === 'string' && /^\d{1,20}$/.test(tiger) ? tiger : 'match';
        return { ...base, outcome: 'PASSED', reference: 'census_tl_' + line, reason: 'address_matched', checkedAt: at() };
    }

    inquire(): Promise<ProviderResult> { throw new Error('ZOIKO_ADDRESS is asked again, never inquired'); }

    verifyCallback(): ProviderResult { throw new Error('ZOIKO_ADDRESS has no callbacks'); }
}

/** An ADDRESS check that has not been answered yet and may be attempted now. A no-match waits for a person. */
function due(app: Application, check: Check, now: number) {
    const latest = check.recovery?.attempts.at(-1);
    return check.kind === 'ADDRESS' && ['UNAVAILABLE', 'UNKNOWN'].includes(check.state) && check.binding === app.binding
        && !check.recovery?.exhausted && (check.recovery?.attempts.length ?? 0) < 5
        && !(latest && !latest.completedAt && Date.parse(latest.leaseUntil) > now)
        && !(check.recovery?.nextAttemptAt && Date.parse(check.recovery.nextAttemptAt) > now);
}

export interface AddressSweepResult { checked: number; failed: number }

/** Sweeps submitted US applications every minute and runs their due ADDRESS checks. */
export class AddressCheckRuntime {
    private worker: VerificationWorker;
    private timer?: ReturnType<typeof setInterval>;
    private running?: Promise<AddressSweepResult>;
    /** Applications read per database page. */
    pageSize = 100;

    constructor(
        private repo: Repository,
        private tenants: () => string[] | Promise<string[]>,
        private log?: Logger,
        governance: Governance = DEFAULT_GOVERNANCE,
        adapter: VerificationAdapter = new CensusAddressAdapter(),
        private now: () => number = Date.now,
    ) {
        this.worker = new VerificationWorker(repo, new Map([[adapter.id, adapter]]), now, { gate: addressGate(governance), inputs: addressFor, governance });
    }

    start() {
        if (this.timer) return;
        this.timer = setInterval(this.tick, ADDRESS_SWEEP_INTERVAL_MS);
        this.timer.unref();
        this.tick();
    }

    stop() {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
    }

    private tick = () => { void this.sweep().catch((e: unknown) => this.log?.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'address check sweep failed')); };

    /** One sweep at a time; a second call joins the running one. */
    sweep(): Promise<AddressSweepResult> {
        this.running ??= this.sweepOnce().finally(() => { this.running = undefined; });
        return this.running;
    }

    private async sweepOnce(): Promise<AddressSweepResult> {
        let checked = 0;
        let failed = 0;
        for (const tenant of new Set(await this.tenants())) {
            try {
                for await (const app of tenantApplications(this.repo, tenant, this.pageSize)) {
                    if (!IN_REVIEW.includes(app.state) || app.profile.country !== 'US' || !app.binding || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now()) continue;
                    for (const check of app.checks) {
                        if (!due(app, check, this.now())) continue;
                        try { await this.worker.run(tenant, app.id, check.id, ADDRESS_PROVIDER_ID); checked++; }
                        catch (e) { failed++; this.log?.warn({ applicationId: app.id, checkId: check.id, error: e instanceof Error ? e.message : 'unknown' }, 'address check attempt failed'); }
                    }
                }
            } catch { failed++; }
        }
        return { checked, failed };
    }
}
