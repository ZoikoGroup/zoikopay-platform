/**
 * Matching table for Q44 (threshold 85). Every name here is invented; the fixture lists hold invented
 * entries only. Adjust THRESHOLD or the scoring only together with this table.
 */
import { describe, expect, it } from 'vitest';
import { parseList } from '../src/onboarding/sanctions/parse.js';
import { fold, nameTokens, skeleton } from '../src/onboarding/sanctions/normalize.js';
import { ALGORITHM, THRESHOLD, ScreeningIndex, dobScore, jaroWinkler, screen, type Subject } from '../src/onboarding/sanctions/match.js';
import { LIST_SOURCES } from '../src/onboarding/sanctions/types.js';
import { fixture } from './sanctionsHelpers.js';

const index = new ScreeningIndex(LIST_SOURCES.flatMap((s) => parseList(s, fixture(s)).entries));

type Row = [label: string, subject: Subject, expected: 'CLEAR' | 'POSSIBLE_MATCH', top?: string];
const P = (name: string, dob?: string): Subject => ({ kind: 'PERSON', name, ...(dob ? { dob } : {}) });
const B = (name: string): Subject => ({ kind: 'BUSINESS', name });

const table: Row[] = [
    // Caught: the same person or business written differently.
    ['exact primary name', P('Torvald Quenbridge'), 'POSSIBLE_MATCH', '900001'],
    ['surname first, with a comma', P('QUENBRIDGE, Torvald'), 'POSSIBLE_MATCH', '900001'],
    ['listed alias spelling', P('Torvold Quenbrige'), 'POSSIBLE_MATCH', '900001'],
    ['one letter dropped', P('Torvald Quenbrdge'), 'POSSIBLE_MATCH', '900001'],
    ['transliteration of every given name', P('Muhammad Farooqi Zentara'), 'POSSIBLE_MATCH', '900002'],
    ['middle name left out', P('Mohammed Zentara'), 'POSSIBLE_MATCH', '900002'],
    ['accents and hyphen dropped', P('Zephirine Okonkwele Draasma'), 'POSSIBLE_MATCH', 'FIC0001'],
    ['upper case with accents', P('ZÉPHIRINE OKONKWELE-DRAASMA'), 'POSSIBLE_MATCH', 'FIC0001'],
    ['particles run together', P('Abdulrahman Vardanek'), 'POSSIBLE_MATCH', 'FIC0002'],
    ['particles spelt differently', P('Abdul Rahman Vardanek'), 'POSSIBLE_MATCH', 'FIC0002'],
    ['UN alias', P('Halvor Drevlin'), 'POSSIBLE_MATCH', 'FIi.001'],
    ['title in front', P('Dr. Wrenfield Ashgrove'), 'POSSIBLE_MATCH', 'FIi.002'],
    ['weak alias still reviewed', P('Uncle Tamsk'), 'POSSIBLE_MATCH', 'FIi.001'],
    ['date of birth inside the listed range', P('Ilyara Mendovica', '1980-05-01'), 'POSSIBLE_MATCH', '800001'],
    ['business with a different legal form', B('Brightwater Quillon Trading Ltd'), 'POSSIBLE_MATCH', '900003'],
    ['business alias, words reordered', B('Quillon Brightwater General Trading Company'), 'POSSIBLE_MATCH', '900003'],
    ['non-SDN entity', B('Corvanta Lumivex Holdings Limited'), 'POSSIBLE_MATCH', '800002'],
    ['UK entity without its legal form', B('Pellharrow Kestrelmoor Shipping'), 'POSSIBLE_MATCH', 'FIC0003'],
    ['UN entity acronym', B('OKRF'), 'POSSIBLE_MATCH', 'FIe.001'],
    ['vessel name used as a business name', B('Sea Lantern Ninety'), 'POSSIBLE_MATCH', '900004'],
    // Clear: shares something with a listed name, but is not that name.
    ['same given name, other surname', P('Torvald Jensen'), 'CLEAR'],
    ['same given name, other surname (2)', P('Ilyara Smith'), 'CLEAR'],
    ['two of three names shared, surname differs', P('Mohammed Farouqi Ahmadi'), 'CLEAR'],
    ['surname alone', P('Zentara'), 'CLEAR'],
    ['one word of a business name', B('Brightwater Consulting Ltd'), 'CLEAR'],
    ['two words of a vessel name', B('Sea Lantern Cafe'), 'CLEAR'],
    ['business named like a listed person', B('Wrenfield Ashgrove'), 'CLEAR'],
    ['person named like a listed business', P('Corvanta Lumivex'), 'CLEAR'],
    ['unrelated name', P('Amelia Thornbury'), 'CLEAR'],
];

describe('sanctions matching table (threshold 85)', () => {
    it.each(table)('%s', (_label, subject, expected, top) => {
        const r = screen(subject, index);
        const seen = `top ${r.topScore}: ${JSON.stringify(r.candidates.map((c) => [c.uid, c.score]))}`;
        expect(r.outcome, seen).toBe(expected);
        if (top) expect(r.candidates[0]?.uid, seen).toBe(top);
    });

    it('uses algorithm ZP_NAME_DOB_1 at threshold 85', () => {
        expect([ALGORITHM, THRESHOLD]).toEqual(['ZP_NAME_DOB_1', 85]);
    });
});

describe('dates of birth', () => {
    it('raises an agreeing date and lowers a clearly different one, but never decides alone', () => {
        const exact = screen(P('Torvald Quenbridge', '1971-03-14'), index).candidates[0]!;
        expect(exact).toMatchObject({ uid: '900001', nameScore: 100, dobEffect: 8, score: 100 });
        // The full listed name with a far-off date is still sent to a reviewer.
        const far = screen(P('Torvald Quenbridge', '1990-01-01'), index);
        expect(far.outcome).toBe('POSSIBLE_MATCH');
        expect(far.candidates[0]).toMatchObject({ dobEffect: -10, score: 90 });
        // A full name in another spelling with a far-off date stays at the threshold (95 - 10)...
        expect(screen(P('Muhammad Farooqi Zentara', '1990-02-02'), index).candidates[0]).toMatchObject({ nameScore: 95, score: 85 });
        // ...but a partial name with a far-off date falls below it (90 - 10).
        const partial = screen(P('Mohammed Zentara', '1990-02-02'), index);
        expect(partial).toMatchObject({ outcome: 'CLEAR', topScore: 80 });
        // Businesses ignore dates.
        expect(screen({ kind: 'BUSINESS', name: 'Corvanta Lumivex Holdings', dob: '1990-01-01' }, index).candidates[0]?.dobEffect).toBe(0);
    });

    it('scores every way a list can state a date', () => {
        const d = { year: 1970, month: 6, day: 15 };
        expect(dobScore(d, [])).toBe(0);
        expect(dobScore(d, [{ kind: 'DATE', year: 1970, month: 6, day: 15 }])).toBe(8);
        expect(dobScore(d, [{ kind: 'DATE', year: 1971, month: 1, day: 1 }])).toBe(0);
        expect(dobScore(d, [{ kind: 'DATE', year: 1980, month: 6, day: 15 }])).toBe(-25);
        expect(dobScore(d, [{ kind: 'MONTH', year: 1970, month: 6 }])).toBe(5);
        expect(dobScore(d, [{ kind: 'MONTH', year: 1975, month: 6 }])).toBe(-20);
        expect(dobScore(d, [{ kind: 'YEAR', year: 1970, approximate: false }])).toBe(4);
        expect(dobScore(d, [{ kind: 'YEAR', year: 1973, approximate: true }])).toBe(0);
        expect(dobScore(d, [{ kind: 'YEAR', year: 1973, approximate: false }])).toBe(-10);
        expect(dobScore(d, [{ kind: 'RANGE', from: 1968, to: 1972 }])).toBe(3);
        expect(dobScore(d, [{ kind: 'RANGE', from: 1980, to: 1985 }])).toBe(-10);
        // Any listed date may be the true one: the best agreement counts.
        expect(dobScore(d, [{ kind: 'DATE', year: 1980, month: 1, day: 1 }, { kind: 'YEAR', year: 1970, approximate: true }])).toBe(4);
    });
});

describe('screening edge cases', () => {
    it('has nothing to screen without a name, which is never a pass', () => {
        expect(screen(P(' -- '), index)).toEqual({ outcome: 'UNAVAILABLE', reason: 'no_name', topScore: 0, candidates: [] });
    });

    it('returns at most five candidates, best first', () => {
        const many = new ScreeningIndex(Array.from({ length: 8 }, (_, i) => ({
            source: 'UN' as const, uid: `X${i}`, kind: 'INDIVIDUAL' as const, programs: [], dobs: [],
            names: [{ full: i % 2 ? 'Torvald Quenbridge' : 'Torvald Quenbrige', type: 'PRIMARY' as const, weak: false }],
        })));
        const r = screen(P('Torvald Quenbridge'), many);
        expect(r.candidates).toHaveLength(5);
        expect(r.candidates.map((c) => c.score)).toEqual([...r.candidates.map((c) => c.score)].sort((a, b) => b - a));
        expect(r.candidates[0]!.score).toBe(100);
    });

    it('reports the best score even when it stays clear, for tuning', () => {
        const r = screen(P('Torvald Jensen'), index);
        expect(r.outcome).toBe('CLEAR');
        expect(r.topScore).toBeGreaterThan(0);
        expect(r.topScore).toBeLessThan(THRESHOLD);
    });

    it('honours a different threshold', () => {
        expect(screen(P('Torvald Jensen'), index, 50).outcome).toBe('POSSIBLE_MATCH');
    });
});

describe('normalising names', () => {
    it('folds accents, special letters, apostrophes and punctuation', () => {
        expect(fold('Zéphirine Weiß-Øster O’Brien, Łukasz')).toBe('zephirine weiss oster obrien lukasz');
    });

    it('drops titles from people and legal forms from businesses', () => {
        expect(nameTokens('Dr. Ilyara MENDOVICA', 'PERSON')).toEqual(['ilyara', 'mendovica']);
        expect(nameTokens('The Brightwater Quillon Trading Co., LLC', 'BUSINESS')).toEqual(['brightwater', 'quillon', 'trading']);
        expect(nameTokens('Holding Company', 'BUSINESS')).toEqual(['holding', 'company']);
    });

    it('gives common transliterations one phonetic key', () => {
        expect(new Set(['mohammed', 'muhammad', 'mohamad'].map(skeleton))).toEqual(new Set(['mhmd']));
        expect(new Set(['yusuf', 'yousef', 'youssef'].map(skeleton))).toEqual(new Set(['asf']));
        expect(skeleton('farouqi')).toBe(skeleton('farooqi'));
    });

    it('computes Jaro-Winkler like the reference examples', () => {
        expect(jaroWinkler('martha', 'marhta')).toBeCloseTo(0.961, 3);
        expect(jaroWinkler('dixon', 'dicksonx')).toBeCloseTo(0.813, 3);
        expect(jaroWinkler('abc', 'xyz')).toBe(0);
    });
});
