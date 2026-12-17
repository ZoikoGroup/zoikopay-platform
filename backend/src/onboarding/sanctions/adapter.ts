/**
 * ZOIKO_SANCTIONS: the self-hosted TEST provider for the SANCTIONS check (Q44).
 *
 * "No adapter may infer PASS" (providers.ts): PASSED is returned only after the applicant's own name
 * was screened against all four official lists, each confirmed with its publisher within 36 hours,
 * and nothing scored at or above the threshold. A possible match is PENDING for a person to review;
 * stale lists or a missing name are UNAVAILABLE. This provider never returns FAILED: nothing is
 * rejected automatically.
 */
import type { ProviderResult, VerificationAdapter } from '../providers.js';
import type { Application } from '../service.js';
import { ALGORITHM, ScreeningIndex, THRESHOLD, screen, type Candidate, type ScreenOutcome } from './match.js';
import type { NameKind } from './normalize.js';
import type { SanctionsLists } from './lists.js';
import type { Purpose, RecordedRun, RunInput, ScreeningRecords } from './records.js';
import { LIST_SOURCES } from './types.js';

export const PROVIDER_ID = 'ZOIKO_SANCTIONS';

export interface ScreeningSubject {
    /** A person id from the profile, or "business". */
    ref: string;
    kind: NameKind;
    /** Every name the application gives for the subject; all are screened. */
    names: string[];
    dob?: string;
}

export interface Screening {
    run: RecordedRun;
    purpose: Purpose;
    outcome: ScreenOutcome;
    reason?: 'no_name' | 'lists_stale';
    topScore: number;
    candidates: Candidate[];
    snapshots: RunInput['snapshots'];
}

const distinct = (names: (string | undefined)[]) => [...new Set(names.map(n => (n ?? '').trim()).filter(Boolean))];

/** The subject a check slot refers to ("IDENTITY:<person id>"), taken from the application itself. */
export function subjectFor(app: Application, slot: string): ScreeningSubject {
    const ref = slot.split(':')[1] ?? '';
    if (ref === 'business') return businessSubject(app);
    const person = app.profile.people.find(p => p.id === ref);
    if (!person) return { ref, kind: 'PERSON', names: [] };
    const parts = person.nameParts ? `${person.nameParts.first} ${person.nameParts.last}` : undefined;
    return { ref, kind: 'PERSON', names: distinct([person.name, parts]), ...(person.dob ? { dob: person.dob } : {}) };
}

export function businessSubject(app: Application): ScreeningSubject {
    return { ref: 'business', kind: 'BUSINESS', names: distinct([app.profile.legalName, app.profile.publicName]) };
}

/** Screens one subject against the loaded lists and records the run (and any alert). */
export class SanctionsScreener {
    private cache?: { key: string; index: ScreeningIndex };

    constructor(private lists: SanctionsLists, private records: ScreeningRecords, readonly threshold = THRESHOLD) {}

    snapshots(): RunInput['snapshots'] {
        return LIST_SOURCES.flatMap(source => {
            const held = this.lists.snapshot(source);
            return held ? [{ source, id: held.meta.id, sha256: held.meta.sha256 }] : [];
        });
    }

    /** All loaded entries, rebuilt only when a snapshot changes. */
    index(): ScreeningIndex {
        const key = this.snapshots().map(s => s.id).join(',');
        if (this.cache?.key !== key) {
            this.cache = { key, index: new ScreeningIndex(LIST_SOURCES.flatMap(s => this.lists.snapshot(s)?.entries ?? [])) };
        }
        return this.cache.index;
    }

    async screen(input: { tenant: string; applicationId: string; subject: ScreeningSubject; purpose: Purpose; checkId?: string; binding?: string }, index?: ScreeningIndex): Promise<Screening> {
        const snapshots = this.snapshots();
        const result = !this.lists.fresh()
            ? { outcome: 'UNAVAILABLE' as const, reason: 'lists_stale' as const, topScore: 0, candidates: [] }
            : merge(input.subject.names.map(name => screen({ kind: input.subject.kind, name, ...(input.subject.dob ? { dob: input.subject.dob } : {}) }, index ?? this.index(), this.threshold)));
        const run = await this.records.recordRun({
            tenant: input.tenant, applicationId: input.applicationId, subject: input.subject.ref, subjectKind: input.subject.kind, purpose: input.purpose,
            ...(input.checkId ? { checkId: input.checkId } : {}), ...(input.binding ? { binding: input.binding } : {}),
            snapshots, algorithm: ALGORITHM, threshold: this.threshold, topScore: result.topScore, outcome: result.outcome,
            candidates: result.candidates.map(({ listName: _listName, ...c }) => c),
        });
        return { run, purpose: input.purpose, snapshots, ...result };
    }
}

/** Several names for one subject: the most serious outcome wins, candidates are pooled. */
function merge(results: ReturnType<typeof screen>[]): Omit<Screening, 'run' | 'purpose' | 'snapshots'> {
    const screened = results.filter(r => r.outcome !== 'UNAVAILABLE');
    if (screened.length === 0) return { outcome: 'UNAVAILABLE', reason: 'no_name', topScore: 0, candidates: [] };
    const best = new Map<string, Candidate>();
    for (const c of screened.flatMap(r => r.candidates)) {
        const key = c.source + ':' + c.uid;
        if ((best.get(key)?.score ?? -1) < c.score) best.set(key, c);
    }
    const candidates = [...best.values()].sort((a, b) => b.score - a.score).slice(0, 5);
    return { outcome: candidates.length > 0 ? 'POSSIBLE_MATCH' : 'CLEAR', topScore: Math.max(...screened.map(r => r.topScore)), candidates };
}

export interface PreparedCheck { tenant: string; applicationId: string; binding: string; subject: ScreeningSubject }

/**
 * The verification worker hands an adapter only the check id and slot. The dispatcher prepares the
 * subject from the decrypted application just before the worker runs, and releases it afterwards,
 * so names stay in memory for the length of one check and never reach the provider interface.
 */
export class ZoikoSanctionsAdapter implements VerificationAdapter {
    readonly id = PROVIDER_ID;
    readonly environment = 'sandbox' as const;
    readonly checks = ['SANCTIONS'];
    private prepared = new Map<string, PreparedCheck>();
    private last = new Map<string, Screening>();

    constructor(private screener: SanctionsScreener, private now: () => number = Date.now) {}

    prepare(checkId: string, check: PreparedCheck) { this.prepared.set(checkId, check); this.last.delete(checkId); }

    /** Forgets the subject; returns the screening made for this check, if any. */
    release(checkId: string): Screening | undefined {
        const screening = this.last.get(checkId);
        this.prepared.delete(checkId);
        this.last.delete(checkId);
        return screening;
    }

    verify(request: Parameters<VerificationAdapter['verify']>[0]) { return this.run(request.reference, request.binding); }

    /** After a lost attempt the earlier answer is never assumed: the subject is screened again. */
    inquire(reference: string) { return this.run(reference); }

    verifyCallback(): ProviderResult { throw new Error('ZOIKO_SANCTIONS has no callbacks'); }

    private async run(checkId: string, binding?: string): Promise<ProviderResult> {
        const checkedAt = new Date(this.now()).toISOString();
        const prepared = this.prepared.get(checkId);
        if (!prepared || (binding !== undefined && binding !== prepared.binding)) {
            // No reference: the worker records this as untrusted, never as a result.
            return { outcome: 'UNAVAILABLE', provider: PROVIDER_ID, reason: 'subject_not_prepared', source: 'PROVIDER_SANDBOX', binding: binding ?? '', checkedAt };
        }
        const screening = await this.screener.screen({ tenant: prepared.tenant, applicationId: prepared.applicationId, subject: prepared.subject, purpose: 'ONBOARDING', checkId, binding: prepared.binding });
        this.last.set(checkId, screening);
        const outcome = screening.outcome === 'CLEAR' ? 'PASSED' : screening.outcome === 'POSSIBLE_MATCH' ? 'PENDING' : 'UNAVAILABLE';
        return { outcome, provider: PROVIDER_ID, reference: 'zsr_' + screening.run.runId, reason: screening.reason ?? screening.outcome.toLowerCase(), source: 'PROVIDER_SANDBOX', binding: prepared.binding, checkedAt };
    }
}
