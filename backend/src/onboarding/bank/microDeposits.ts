/**
 * ZOIKO_MICRODEPOSIT: simulated micro-deposit bank account ownership check for US and UK applications (TEST only).
 * Off unless ONBOARDING_MICRODEPOSITS=enabled, never built in production (app.ts).
 *
 * After submission two small amounts (1-99 cents) are "sent" to the business bank account. No money moves:
 * in TEST the amounts appear on a simulated bank statement on the status page. The owner types them back,
 * with three attempts. A confirmed pair lets the verification worker pass the BANK check, always marked
 * MOCK_SIMULATION ("DEMO / NOT GOVERNMENT VERIFIED"), so it can never activate a real account or payments.
 */
import { randomInt, randomUUID } from 'node:crypto';
import type { ProviderResult, VerificationAdapter } from '../providers.js';
import { hash, type Repository } from '../repository.js';
import type { Application } from '../service.js';
import { DEFAULT_GOVERNANCE, type GateResult, type Governance } from '../verificationGate.js';
import { VerificationWorker } from '../verificationWorker.js';
import { stableUuid, tenantApplications, type Logger } from '../sanctions/dispatcher.js';

export const DEPOSIT_PROVIDER_ID = 'ZOIKO_MICRODEPOSIT';
export const DEPOSIT_ACTOR = 'zoiko-microdeposits';
export const DEPOSIT_ATTEMPTS = 3;
/** Countries with simulated deposits: US (cents) and GB (pence). */
export const DEPOSIT_COUNTRIES = ['US', 'GB'];
export const DEPOSIT_SWEEP_INTERVAL_MS = 60_000;
const IN_REVIEW = ['VERIFICATION_PENDING', 'UNDER_REVIEW'];
const SLOT = 'BANK:business';

type Check = Application['checks'][number];
export interface MicroDeposits {
    id: string;
    /** Simulated amounts in cents. TEST money only; shown on the simulated bank statement. */
    amounts: [number, number];
    accountLast4: string;
    binding: string;
    sentAt: string;
    attempts: number;
    lastResult?: 'WRONG' | 'CONFIRMED' | 'LOCKED';
    confirmedAt?: string;
    simulated: true;
}

const bankCheck = (app: Application) => app.checks.find(c => c.kind === 'BANK' && c.slot === SLOT && c.binding === app.binding);

/** Deposits for the current submission are due when the BANK check is still open and none were sent for this binding. */
export function depositsDue(app: Application) {
    const check = bankCheck(app);
    return DEPOSIT_COUNTRIES.includes(app.profile.country) && Boolean(app.binding) && Boolean(check) && check?.state !== 'PASSED' && check?.state !== 'FAILED' && app.microDeposits?.binding !== app.binding;
}

/** Two distinct simulated amounts between 1 and 99 cents. */
export function newDeposits(app: Application, now: number, pick: (min: number, max: number) => number = randomInt): MicroDeposits {
    const first = pick(1, 100);
    let second = pick(1, 100);
    while (second === first) second = pick(1, 100);
    return { id: randomUUID(), amounts: [first, second], accountLast4: app.profile.bank.account.slice(-4), binding: app.binding ?? '', sentAt: new Date(now).toISOString(), attempts: 0, simulated: true };
}

/** The owner's attempt, in cents, in any order. Wrong attempts are recorded (never thrown) so they count. */
export function confirmDeposits(app: Application, amounts: unknown, now: number): 'CONFIRMED' | 'WRONG' | 'LOCKED' | 'INVALID' {
    const d = app.microDeposits;
    if (!d || d.binding !== app.binding || d.confirmedAt || d.attempts >= DEPOSIT_ATTEMPTS) return 'INVALID';
    if (!Array.isArray(amounts) || amounts.length !== 2 || !amounts.every(x => Number.isInteger(x) && x >= 1 && x <= 99)) return 'INVALID';
    d.attempts++;
    const given = [...(amounts as number[])].sort((x, y) => x - y), sent = [...d.amounts].sort((x, y) => x - y);
    if (given[0] === sent[0] && given[1] === sent[1]) { d.confirmedAt = new Date(now).toISOString(); d.lastResult = 'CONFIRMED'; }
    else d.lastResult = d.attempts >= DEPOSIT_ATTEMPTS ? 'LOCKED' : 'WRONG';
    return d.lastResult;
}

/** The worker's input: only a confirmed pair for the current submission and the business bank check. */
export function depositInputs(app: Application, check: Check): Readonly<Record<string, string>> | undefined {
    const d = app.microDeposits;
    return check.kind === 'BANK' && check.slot === SLOT && d?.confirmedAt && d.binding === app.binding ? { confirmed: 'yes', deposits: d.id } : undefined;
}

export function depositGate(governance: Governance = DEFAULT_GOVERNANCE) {
    return (app: Application, check: Check, provider: string): GateResult => {
        if (provider !== DEPOSIT_PROVIDER_ID || check.kind !== 'BANK' || check.slot !== SLOT) return { allowed: false, reason: 'provider_not_eligible_for_check' };
        if (!DEPOSIT_COUNTRIES.includes(app.profile.country)) return { allowed: false, reason: 'country_not_covered' };
        if (governance.restrictions[app.profile.country]?.level === 'BLOCK_VERIFICATION') return { allowed: false, reason: 'jurisdiction_blocked' };
        return { allowed: true };
    };
}

export class MicroDepositAdapter implements VerificationAdapter {
    readonly id = DEPOSIT_PROVIDER_ID;
    readonly environment = 'sandbox' as const;
    readonly checks = ['BANK'];
    readonly repeatable = true;
    constructor(private now: () => number = Date.now) {}
    verify(request: Parameters<VerificationAdapter['verify']>[0]): Promise<ProviderResult> {
        const base = { provider: DEPOSIT_PROVIDER_ID, source: 'PROVIDER_SANDBOX' as const, binding: request.binding, checkedAt: new Date(this.now()).toISOString() };
        if (request.input?.confirmed !== 'yes' || !request.input.deposits) return Promise.resolve({ ...base, outcome: 'UNAVAILABLE', reason: 'microdeposits_not_confirmed' });
        return Promise.resolve({ ...base, outcome: 'PASSED', reference: 'md_' + request.input.deposits, reason: 'microdeposits_confirmed', simulated: true, mode: 'MOCK_SIMULATION' });
    }
    inquire(): Promise<ProviderResult> { throw new Error('ZOIKO_MICRODEPOSIT is asked again, never inquired'); }
    verifyCallback(): ProviderResult { throw new Error('ZOIKO_MICRODEPOSIT has no callbacks'); }
}

export interface DepositSweepResult { sent: number; verified: number; failed: number }

/** Every minute: sends simulated deposits for newly submitted US and UK applications and passes confirmed ones through the worker. */
export class MicroDepositRuntime {
    private worker: VerificationWorker;
    private timer?: ReturnType<typeof setInterval>;
    private running?: Promise<DepositSweepResult>;
    pageSize = 100;

    constructor(private repo: Repository, private tenants: () => string[] | Promise<string[]>, private log?: Logger, governance: Governance = DEFAULT_GOVERNANCE, private now: () => number = Date.now, private pick?: (min: number, max: number) => number) {
        this.worker = new VerificationWorker(repo, new Map([[DEPOSIT_PROVIDER_ID, new MicroDepositAdapter(now)]]), now, { gate: depositGate(governance), inputs: depositInputs, governance });
    }

    start() {
        if (this.timer) return;
        this.timer = setInterval(this.tick, DEPOSIT_SWEEP_INTERVAL_MS);
        this.timer.unref();
        this.tick();
    }
    stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
    private tick = () => { void this.sweep().catch((e: unknown) => this.log?.warn({ error: e instanceof Error ? e.message : 'unknown' }, 'micro-deposit sweep failed')); };

    sweep(): Promise<DepositSweepResult> {
        this.running ??= this.sweepOnce().finally(() => { this.running = undefined; });
        return this.running;
    }

    private async send(tenant: string, app: Application) {
        const digest = hash(['microdeposits.sent', tenant, app.id, app.binding]);
        await this.repo.command(tenant, DEPOSIT_ACTOR, stableUuid(digest), digest, app.id, digest.slice(0, 32), async current => {
            if (!current || !IN_REVIEW.includes(current.state) || !depositsDue(current)) throw new Error('Deposits not due');
            const next = structuredClone(current);
            next.microDeposits = newDeposits(next, this.now(), this.pick);
            next.version++; next.updated = new Date(this.now()).toISOString();
            // The audit trail never holds the amounts.
            return { app: next, event: { name: 'bank.microdeposits.sent', detail: { depositsId: next.microDeposits.id, accountLast4: next.microDeposits.accountLast4, simulated: true, environment: 'TEST' } } };
        });
    }

    private async sweepOnce(): Promise<DepositSweepResult> {
        let sent = 0, verified = 0, failed = 0;
        for (const tenant of new Set(await this.tenants())) {
            try {
                for await (const app of tenantApplications(this.repo, tenant, this.pageSize)) {
                    if (!IN_REVIEW.includes(app.state) || !DEPOSIT_COUNTRIES.includes(app.profile.country) || !app.binding || !app.consent?.external || Date.parse(app.consent.expiresAt) <= this.now()) continue;
                    try {
                        if (depositsDue(app)) { await this.send(tenant, app); sent++; continue; }
                        const check = bankCheck(app);
                        if (check && check.state !== 'PASSED' && check.state !== 'FAILED' && depositInputs(app, check)) { await this.worker.run(tenant, app.id, check.id, DEPOSIT_PROVIDER_ID); verified++; }
                    } catch (e) { failed++; this.log?.warn({ applicationId: app.id, error: e instanceof Error ? e.message : 'unknown' }, 'micro-deposit step failed'); }
                }
            } catch { failed++; }
        }
        return { sent, verified, failed };
    }
}
