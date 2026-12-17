/**
 * Name and date-of-birth matching against the sanctions lists (Q44 44.4, 44.14). Pure, no I/O.
 *
 * A score from 0 to 100 compares one applicant name with one list name; a list entry scores its best
 * name. At or above the threshold the result is a POSSIBLE_MATCH for a person to review. Nothing here
 * decides that someone IS listed, and a low score is only "no candidate", never a verdict.
 */
import type { DobFact, EntryKind, ListEntry, ListSource } from './types.js';
import { nameTokens, skeleton, type NameKind } from './normalize.js';

export const ALGORITHM = 'ZP_NAME_DOB_1';
export const THRESHOLD = 85;
export const MAX_CANDIDATES = 5;
/** Names scoring below this before date-of-birth effects are dropped early. */
const NAME_FLOOR = 0.7;
const WEAK_ALIAS_PENALTY = 5;

export interface Subject {
    kind: NameKind;
    name: string;
    /** YYYY-MM-DD; persons only. */
    dob?: string;
}

export interface Candidate {
    source: ListSource;
    uid: string;
    kind: EntryKind;
    /** The list's own (public) name that scored best. */
    listName: string;
    score: number;
    nameScore: number;
    dobEffect: number;
    weakAlias: boolean;
}

export type ScreenOutcome = 'CLEAR' | 'POSSIBLE_MATCH' | 'UNAVAILABLE';
export interface ScreenResult {
    outcome: ScreenOutcome;
    reason?: 'no_name';
    /** Best score seen, including below the threshold (kept for tuning). */
    topScore: number;
    /** Up to MAX_CANDIDATES entries at or above the threshold, best first. */
    candidates: Candidate[];
}

interface Variant { tokens: string[]; skeletons: string[]; joined: string }
interface IndexedName { full: string; weak: boolean; variants: Variant[] }
interface IndexedEntry { entry: ListEntry; names: IndexedName[] }

/** Precomputed list names, so screening many applicants does the normalising once. */
export class ScreeningIndex {
    private readonly people: IndexedEntry[] = [];
    private readonly businesses: IndexedEntry[] = [];

    constructor(entries: Iterable<ListEntry>) {
        for (const entry of entries) {
            const kind: NameKind = entry.kind === 'INDIVIDUAL' ? 'PERSON' : 'BUSINESS';
            const names = entry.names
                .map((n) => ({ full: n.full, weak: n.weak, variants: variants(nameTokens(n.full, kind)) }))
                .filter((n) => n.variants.length > 0);
            if (names.length > 0) (kind === 'PERSON' ? this.people : this.businesses).push({ entry, names });
        }
    }

    get size(): number { return this.people.length + this.businesses.length; }

    /** People are compared with individuals; businesses with entities, vessels and aircraft. */
    entriesFor(kind: NameKind): readonly IndexedEntry[] { return kind === 'PERSON' ? this.people : this.businesses; }
}

export function screen(subject: Subject, index: ScreeningIndex, threshold = THRESHOLD): ScreenResult {
    const query = variants(nameTokens(subject.name, subject.kind));
    if (query.length === 0) return { outcome: 'UNAVAILABLE', reason: 'no_name', topScore: 0, candidates: [] };
    const dob = subject.kind === 'PERSON' ? parseDob(subject.dob) : undefined;
    let topScore = 0;
    const hits: Candidate[] = [];
    for (const { entry, names } of index.entriesFor(subject.kind)) {
        let best: Candidate | undefined;
        for (const name of names) {
            const ns = bestNameScore(query, name.variants);
            if (ns < NAME_FLOOR) continue;
            const dobEffect = dob ? dobScore(dob, entry.dobs) : 0;
            const nameScore = Math.round(ns * 100);
            const score = clamp(nameScore + dobEffect - (name.weak ? WEAK_ALIAS_PENALTY : 0));
            if (!best || score > best.score) {
                best = { source: entry.source, uid: entry.uid, kind: entry.kind, listName: name.full, score, nameScore, dobEffect, weakAlias: name.weak };
            }
        }
        if (!best) continue;
        topScore = Math.max(topScore, best.score);
        if (best.score >= threshold) hits.push(best);
    }
    hits.sort((a, b) => b.score - a.score || a.source.localeCompare(b.source) || a.uid.localeCompare(b.uid));
    return { outcome: hits.length > 0 ? 'POSSIBLE_MATCH' : 'CLEAR', topScore, candidates: hits.slice(0, MAX_CANDIDATES) };
}

/** Plain tokens, plus a variant with short particles (2–3 letters) glued to the next word ("abd al rahman" → "abdalrahman"). */
function variants(tokens: string[]): Variant[] {
    if (tokens.length === 0) return [];
    const out = [variant(tokens)];
    const glued: string[] = [];
    let carry = '';
    for (const [i, t] of tokens.entries()) {
        if (t.length >= 2 && t.length <= 3 && i < tokens.length - 1) { carry += t; continue; }
        glued.push(carry + t);
        carry = '';
    }
    if (carry) glued.push(carry);
    if (glued.length !== tokens.length) out.push(variant(glued));
    return out;
}

function variant(tokens: string[]): Variant {
    return { tokens, skeletons: tokens.map(skeleton), joined: tokens.join('') };
}

function bestNameScore(query: Variant[], list: Variant[]): number {
    let best = 0;
    for (const q of query) {
        for (const c of list) {
            best = Math.max(best, tokenScore(q, c), wholeNameScore(q, c));
            if (best === 1) return 1;
        }
    }
    return best;
}

/**
 * Pairs each word with its most similar counterpart (any order), averages the pair similarities
 * weighted by word length, then scales by how much of both names was paired: a missing middle name
 * costs a little, a missing surname a lot.
 */
function tokenScore(q: Variant, c: Variant): number {
    const pairs: { sim: number; i: number; j: number; w: number }[] = [];
    q.tokens.forEach((a, i) => c.tokens.forEach((b, j) => {
        pairs.push({ sim: wordSimilarity(a, q.skeletons[i] ?? '', b, c.skeletons[j] ?? ''), i, j, w: Math.max(a.length, b.length) });
    }));
    pairs.sort((x, y) => y.sim - x.sim);
    const usedQ = new Set<number>();
    const usedC = new Set<number>();
    let num = 0;
    let paired = 0;
    for (const { sim, i, j, w } of pairs) {
        if (usedQ.has(i) || usedC.has(j)) continue;
        usedQ.add(i);
        usedC.add(j);
        num += sim * w;
        paired += w;
    }
    let unpaired = 0;
    q.tokens.forEach((t, i) => { if (!usedQ.has(i)) unpaired += t.length; });
    c.tokens.forEach((t, j) => { if (!usedC.has(j)) unpaired += t.length; });
    if (paired === 0) return 0;
    const coverage = paired / (paired + unpaired);
    return (num / paired) * (0.7 + 0.3 * coverage);
}

/** Catches names split or run together differently. Plain Jaro (no prefix bonus), only for near-equal lengths, discounted. */
function wholeNameScore(q: Variant, c: Variant): number {
    const a = q.joined;
    const b = c.joined;
    if (Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.9) return 0;
    return jaro(a, b) * 0.95;
}

function wordSimilarity(a: string, sa: string, b: string, sb: string): number {
    if (a === b) return 1;
    if (a.length === 1 || b.length === 1) return a[0] === b[0] ? 0.8 : 0;
    let sim = jaroWinkler(a, b);
    if (sim >= 0.8 && sa.length >= 3 && sa === sb) sim = Math.max(sim, 0.92);
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    if (ratio < 0.67) sim *= ratio ** 0.25;
    return sim;
}

export function jaro(a: string, b: string): number {
    if (a === b) return 1;
    if (a.length === 0 || b.length === 0) return 0;
    const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
    const aHit = new Array<boolean>(a.length).fill(false);
    const bHit = new Array<boolean>(b.length).fill(false);
    let matches = 0;
    for (let i = 0; i < a.length; i++) {
        const lo = Math.max(0, i - window);
        const hi = Math.min(b.length - 1, i + window);
        for (let j = lo; j <= hi; j++) {
            if (bHit[j] || a[i] !== b[j]) continue;
            aHit[i] = true;
            bHit[j] = true;
            matches++;
            break;
        }
    }
    if (matches === 0) return 0;
    let k = 0;
    let half = 0;
    for (let i = 0; i < a.length; i++) {
        if (!aHit[i]) continue;
        while (!bHit[k]) k++;
        if (a[i] !== b[k]) half++;
        k++;
    }
    const m = matches;
    return (m / a.length + m / b.length + (m - half / 2) / m) / 3;
}

export function jaroWinkler(a: string, b: string): number {
    const j = jaro(a, b);
    if (j < 0.7) return j;
    let prefix = 0;
    while (prefix < 4 && prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
    return j + prefix * 0.1 * (1 - j);
}

interface Dob { year: number; month: number; day: number }

function parseDob(raw: string | undefined): Dob | undefined {
    const m = raw ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null;
    return m ? { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) } : undefined;
}

/**
 * Agreement adds a little; a clear disagreement takes a lot away. A one-year slip counts as neither,
 * because lists often hold a year that is off by one. Any one of the list's dates may be the true one.
 */
export function dobScore(dob: Dob, facts: readonly DobFact[]): number {
    if (facts.length === 0) return 0;
    return Math.max(...facts.map((f) => {
        switch (f.kind) {
            case 'DATE':
                if (f.year === dob.year && f.month === dob.month && f.day === dob.day) return 8;
                return Math.abs(f.year - dob.year) <= 1 ? 0 : -25;
            case 'MONTH':
                if (f.year === dob.year && f.month === dob.month) return 5;
                return Math.abs(f.year - dob.year) <= 1 ? 0 : -20;
            case 'YEAR':
                if (f.year === dob.year) return 4;
                return Math.abs(f.year - dob.year) <= (f.approximate ? 3 : 1) ? 0 : -10;
            case 'RANGE':
                if (dob.year >= f.from && dob.year <= f.to) return 3;
                return dob.year >= f.from - 1 && dob.year <= f.to + 1 ? 0 : -10;
        }
    }));
}

function clamp(n: number): number { return Math.max(0, Math.min(100, n)); }
