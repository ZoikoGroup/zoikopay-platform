// ZOIKO_MICRODEPOSIT: simulated TEST micro-deposits for US and UK business bank accounts, through the verification worker.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEPOSIT_ATTEMPTS, MicroDepositRuntime, confirmDeposits, depositGate, depositInputs, depositsDue, newDeposits } from '../src/onboarding/bank/microDeposits.js';
import type { Application } from '../src/onboarding/service.js';
import { memoryRepository, screeningApp } from './sanctionsHelpers.js';

const clock = Date.parse('2026-12-17T09:00:00Z');
function usApp(overrides: Partial<Application> = {}) {
    const app = screeningApp([{ name: 'John Sample' }], clock, overrides);
    app.profile.country = 'US';
    app.profile.bank = { ...app.profile.bank, holder: 'Zoiko Test Hardware Inc', account: '000123456789', aba: '110000000' };
    app.checks = [{ id: randomUUID(), slot: 'BANK:business', kind: 'BANK', state: 'UNAVAILABLE', source: 'NOT_CONNECTED', reason: 'fixture', binding: 'bound', attempts: 0 }, ...app.checks];
    return app;
}
const sequence = (...values: number[]) => () => values.shift() ?? 1;

describe('micro-deposit amounts and attempts', () => {
    it('sends two different simulated amounts in cents for the current submission', () => {
        const d = newDeposits(usApp(), clock, sequence(32, 32, 45));
        expect(d).toMatchObject({ amounts: [32, 45], accountLast4: '6789', binding: 'bound', attempts: 0, simulated: true });
    });

    it('confirms the right pair in any order', () => {
        const app = usApp(); app.microDeposits = newDeposits(app, clock, sequence(32, 45));
        expect(confirmDeposits(app, [45, 32], clock)).toBe('CONFIRMED');
        expect(app.microDeposits.confirmedAt).toBe(new Date(clock).toISOString());
        expect(confirmDeposits(app, [32, 45], clock)).toBe('INVALID');
    });

    it('counts wrong attempts and locks after three', () => {
        const app = usApp(); app.microDeposits = newDeposits(app, clock, sequence(32, 45));
        for (let i = 1; i < DEPOSIT_ATTEMPTS; i++) expect(confirmDeposits(app, [10, 20], clock)).toBe('WRONG');
        expect(confirmDeposits(app, [10, 20], clock)).toBe('LOCKED');
        expect(confirmDeposits(app, [32, 45], clock)).toBe('INVALID');
        expect(app.microDeposits.confirmedAt).toBeUndefined();
    });

    it('refuses malformed amounts without using an attempt, and deposits of an earlier submission', () => {
        const app = usApp(); app.microDeposits = newDeposits(app, clock, sequence(32, 45));
        for (const bad of [[32], [0, 45], [32, 100], [32.5, 45], '32,45', undefined]) expect(confirmDeposits(app, bad, clock)).toBe('INVALID');
        expect(app.microDeposits.attempts).toBe(0);
        app.binding = 'resubmitted';
        expect(confirmDeposits(app, [32, 45], clock)).toBe('INVALID');
    });

    it('feeds the worker only a confirmed pair for the business bank check of a US application', () => {
        const app = usApp(); const bank = app.checks[0]!;
        app.microDeposits = newDeposits(app, clock, sequence(32, 45));
        expect(depositInputs(app, bank)).toBeUndefined();
        confirmDeposits(app, [32, 45], clock);
        expect(depositInputs(app, bank)).toEqual({ confirmed: 'yes', deposits: app.microDeposits.id });
        expect(depositInputs(app, app.checks.find(c => c.kind === 'SANCTIONS')!)).toBeUndefined();
        const gate = depositGate();
        expect(gate(app, bank, 'ZOIKO_MICRODEPOSIT')).toEqual({ allowed: true });
        expect(gate({ ...app, profile: { ...app.profile, country: 'GB' } }, bank, 'ZOIKO_MICRODEPOSIT').allowed).toBe(true);
        expect(gate({ ...app, profile: { ...app.profile, country: 'CA' } }, bank, 'ZOIKO_MICRODEPOSIT').allowed).toBe(false);
    });
});

describe('ZOIKO_MICRODEPOSIT through the verification worker', () => {
    function setup(overrides: Partial<Application> = {}) {
        const app = usApp(overrides);
        const memory = memoryRepository([app]);
        const runtime = new MicroDepositRuntime(memory.repo, () => [app.tenant], undefined, undefined, () => clock, sequence(32, 45));
        return { app, memory, runtime, bank: () => memory.app(app.id)!.checks.find(c => c.kind === 'BANK')! };
    }

    it('sends deposits once, then passes the bank check as a simulation after the owner confirms them', async () => {
        const { app, memory, runtime, bank } = setup();
        expect(depositsDue(app)).toBe(true);
        expect(await runtime.sweep()).toEqual({ sent: 1, verified: 0, failed: 0 });
        const sent = memory.app(app.id)!.microDeposits!;
        expect(sent.amounts).toEqual([32, 45]);
        const audit = memory.audit.find(e => e.name === 'bank.microdeposits.sent')!;
        expect(JSON.stringify(audit.detail)).not.toMatch(/32|45/);
        expect(await runtime.sweep()).toEqual({ sent: 0, verified: 0, failed: 0 });
        expect(bank().state).not.toBe('PASSED');

        await memory.repo.command(app.tenant, 'owner-fictional', randomUUID(), 'confirm', app.id, 'confirm', async current => { const next = structuredClone(current!); confirmDeposits(next, [45, 32], clock); return { app: next, event: { name: 'application.deposits_confirm', detail: {} } }; });
        expect(await runtime.sweep()).toEqual({ sent: 0, verified: 1, failed: 0 });
        expect(bank()).toMatchObject({ state: 'PASSED', source: 'PROVIDER_SANDBOX', reason: 'microdeposits_confirmed', simulated: true, mode: 'MOCK_SIMULATION', reference: 'md_' + sent.id });
        expect(await runtime.sweep()).toEqual({ sent: 0, verified: 0, failed: 0 });
    });

    it('does nothing for drafts, other countries or expired consent', async () => {
        for (const overrides of [{ state: 'DRAFT' as const }, { consent: { actor: 'owner-fictional', version: 1, terms: 'test', at: '2026-12-15T09:00:00Z', external: true, expiresAt: '2026-12-16T09:00:00Z' } }]) {
            const { runtime, memory, app } = setup(overrides);
            expect(await runtime.sweep()).toEqual({ sent: 0, verified: 0, failed: 0 });
            expect(memory.app(app.id)!.microDeposits).toBeUndefined();
        }
        const { app, memory, runtime } = setup();
        await memory.repo.command(app.tenant, 'test', randomUUID(), 'ca', app.id, 'ca', async current => ({ app: { ...current!, profile: { ...current!.profile, country: 'CA' } }, event: { name: 'test', detail: {} } }));
        expect(await runtime.sweep()).toEqual({ sent: 0, verified: 0, failed: 0 });
    });

    it('sends simulated deposits to a UK business account too', async () => {
        const { app, memory, runtime } = setup();
        await memory.repo.command(app.tenant, 'test', randomUUID(), 'gb', app.id, 'gb', async current => ({ app: { ...current!, profile: { ...current!.profile, country: 'GB', bank: { ...current!.profile.bank, account: '12345678', sortCode: '123456' } } }, event: { name: 'test', detail: {} } }));
        expect(await runtime.sweep()).toEqual({ sent: 1, verified: 0, failed: 0 });
        expect(memory.app(app.id)!.microDeposits).toMatchObject({ amounts: [32, 45], accountLast4: '5678', simulated: true });
    });
});
