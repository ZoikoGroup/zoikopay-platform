/**
 * Name normalisation for sanctions matching (Q44 44.14). Pure functions, no I/O.
 * Both the applicant's name and every list name go through the same steps, so the
 * comparison never depends on accents, punctuation, letter case, titles or legal forms.
 */

export type NameKind = 'PERSON' | 'BUSINESS';

/** Letters that Unicode decomposition (NFKD) does not split into a base letter. */
const FOLD: Record<string, string> = {
    ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', ł: 'l', þ: 'th', ı: 'i', ħ: 'h', ŧ: 't', ŋ: 'n',
};

/** Honorifics that say nothing about who someone is. Kept short on purpose: words such as "sheikh" can be names. */
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'sir', 'dame', 'lord', 'lady', 'rev']);

/** Legal forms and filler words in business names (English, European, Gulf and post-Soviet forms seen on the lists). */
const BUSINESS_NOISE = new Set([
    'the', 'and', 'of', 'ltd', 'limited', 'llc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'plc',
    'gmbh', 'ag', 'sa', 'sarl', 'srl', 'spa', 'bv', 'nv', 'oy', 'ab', 'as', 'llp', 'lp', 'pte', 'pty', 'jsc', 'ojsc',
    'pjsc', 'cjsc', 'ooo', 'zao', 'oao', 'fze', 'fzco', 'fzc', 'fzllc', 'wll', 'est', 'group', 'holding',
]);

/** Folds a name to lower-case ASCII letters and digits separated by single spaces. */
export function fold(raw: string): string {
    return raw
        .normalize('NFKD')
        .replace(/\p{M}+/gu, '')
        .toLowerCase()
        .replace(/[ßæœøđðłþıħŧŋ]/g, (c) => FOLD[c] ?? c)
        .replace(/['’`ʼ]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
}

/** The words of a name as compared by the matcher. An empty result means there is nothing to screen. */
export function nameTokens(raw: string, kind: NameKind): string[] {
    const words = fold(raw).split(' ').filter(Boolean);
    const noise = kind === 'PERSON' ? TITLES : BUSINESS_NOISE;
    const kept = words.filter((w) => !noise.has(w));
    // A business called only "Holding Company" keeps its words rather than vanishing.
    return kept.length > 0 ? kept : words;
}

/**
 * A rough phonetic key: the consonant skeleton of a word. "Mohammed", "Muhammad" and "Mohamad"
 * share "mhmd"; "Yusuf", "Yousef" and "Youssef" share "asf" (a leading vowel or y becomes "a"). Much simpler than Double Metaphone,
 * and only used to lift the similarity of two spellings that are already close, never to lower it.
 */
export function skeleton(word: string): string {
    const w = word
        .replace(/ph/g, 'f')
        .replace(/([kgtdsc])h/g, '$1')
        .replace(/[cq]/g, 'k')
        .replace(/z/g, 's')
        .replace(/x/g, 'ks')
        .replace(/w/g, 'v');
    const first = w.charAt(0);
    if (first === '') return '';
    const head = /[aeiouy]/.test(first) ? 'a' : first;
    const tail = w.slice(1).replace(/[aeiouy]/g, '');
    return (head + tail).replace(/(.)\1+/g, '$1');
}
