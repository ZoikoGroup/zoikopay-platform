import type { Application } from './service.js';
/**
 * Verification evidence and attempt records (TEST only).
 *
 * Evidence is what a reviewer or auditor needs to see that a provider result is real and why it passed or failed:
 * provider, provider reference, time, and per-field match outcomes with mismatch positions. It never contains a
 * submitted or returned value. Everything is sanitised here before it reaches the application record, the audit
 * event or the verification_attempts table.
 */
import type { MatchResult, MatchStatus } from './matching.js';

export interface FieldEvidence { field: string; status: MatchStatus; reason: string; position?: number; submittedLength?: number; returnedLength?: number }
export interface CheckEvidence { provider: string; reference?: string; at: string; matches: FieldEvidence[] }

/** Ownership structure confirmed by an ownership source (registry UBO data). Person ids are internal UUIDs only. */
export interface OwnershipStructure {
    provider: string; reference: string; binding: string; at: string;
    /** Declared people found by exact name in the source's beneficial-owner list. */
    confirmed: string[];
}
/** What an adapter returns about ownership structure, before it is bound to the application. */
export interface StructureResult {
    outcome: 'CONFIRMED' | 'FAILED' | 'REVIEW';
    reason: string;
    confirmed: string[];
}

/** One provider attempt, as stored in onboarding.verification_attempts. No values, names or documents. */
export interface VerificationRecord {
    checkId: string; kind: string; slot: string; provider: string;
    outcome: 'PASSED' | 'FAILED' | 'PENDING' | 'UNAVAILABLE' | 'UNKNOWN';
    reason: string; reference?: string; country: string; binding: string; fallback: boolean;
    matches: FieldEvidence[];
}

const FIELD = /^[A-Za-z][A-Za-z0-9_.]{0,59}$/, REASON = /^[a-z][a-z0-9_]{2,79}$/, REF = /^[\w-]{1,100}$/, PROVIDER = /^[A-Z][A-Z_]{1,39}$/;
const STATUSES: readonly string[] = ['MATCH', 'MISMATCH', 'MISSING'];
const OUTCOMES: readonly string[] = ['PASSED', 'FAILED', 'PENDING', 'UNAVAILABLE', 'UNKNOWN'];
const int = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 10000 ? n : undefined;

/** Keeps only field names, statuses, machine reasons and small integers. Anything else is dropped. */
export function sanitizeMatches(list: readonly (MatchResult | FieldEvidence)[] | undefined): FieldEvidence[] {
    return (list ?? []).slice(0, 20).filter(m => typeof m === 'object' && m !== null && FIELD.test(m.field) && STATUSES.includes(m.status) && REASON.test(m.reason)).map(m => {
        const out: FieldEvidence = { field: m.field, status: m.status, reason: m.reason };
        // Accepts a fresh comparison (nested `evidence`) or stored evidence (flat).
        const e = ('evidence' in m && m.evidence ? m.evidence : m) as Partial<FieldEvidence>;
        if (m.status === 'MISMATCH') {
            const position = int(e.position), submittedLength = int(e.submittedLength), returnedLength = int(e.returnedLength);
            if (position !== undefined && submittedLength !== undefined && returnedLength !== undefined) Object.assign(out, { position, submittedLength, returnedLength });
        }
        return out;
    });
}

export function checkEvidence(provider: string, reference: string | undefined, at: string, matches: readonly MatchResult[] | undefined): CheckEvidence {
    return { provider, ...(reference && REF.test(reference) ? { reference } : {}), at, matches: sanitizeMatches(matches) };
}

/** Validates a record before storage; returns undefined (never a partial record) when anything is out of shape. */
export function sanitizeRecord(r: VerificationRecord): VerificationRecord | undefined {
    if (!PROVIDER.test(r.provider) || !/^[A-Z_]{2,40}$/.test(r.kind) || !OUTCOMES.includes(r.outcome) || !REASON.test(r.reason) || !/^[A-Z]{2}$/.test(r.country)) return undefined;
    if (!/^[\w:-]{1,120}$/.test(r.slot) || !/^[\w-]{1,100}$/.test(r.checkId) || typeof r.binding !== 'string' || r.binding.length > 200) return undefined;
    return { checkId: r.checkId, kind: r.kind, slot: r.slot, provider: r.provider, outcome: r.outcome, reason: r.reason, ...(r.reference && REF.test(r.reference) ? { reference: r.reference } : {}), country: r.country, binding: r.binding, fallback: r.fallback === true, matches: sanitizeMatches(r.matches) };
}

/** A stored attempt as read back for metrics. */
export interface StoredAttempt { at: string; country: string; provider: string; kind: string; outcome: VerificationRecord['outcome']; reason: string; fallback: boolean; matches: FieldEvidence[] }

/** Fresh hosted refreshes are attempts too, including repeated pending decisions and transport uncertainty. */
export function hostedAttemptRecords(before: Application, after: Application, provider: string): VerificationRecord[] {
    return after.checks.filter(c => c.attempts > (before.checks.find(old => old.id === c.id)?.attempts ?? 0)).map(c => ({
        checkId: c.id, kind: c.kind, slot: c.slot, provider, outcome: c.state, reason: c.reason,
        reference: c.reference, country: after.profile.country, binding: c.binding,
        fallback: provider === 'VERIFF', matches: c.evidence?.matches ?? [],
    })).map(sanitizeRecord).filter((r): r is VerificationRecord => Boolean(r));
}
