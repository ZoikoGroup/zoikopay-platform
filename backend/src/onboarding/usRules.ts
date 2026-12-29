/**
 * Free, offline US format checks (TEST onboarding). They catch typing mistakes early; none of them is verification.
 * Sources: IRS "How EINs are assigned and valid EIN prefixes", USPS ZIP code prefixes (first three digits by state),
 * the North American Numbering Plan (area code and exchange never start with 0 or 1).
 */

/** USPS state and territory codes with their names. Military (AA, AE, AP) addresses are not checked. */
export const US_STATES: Readonly<Record<string, string>> = Object.freeze({
    AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
    DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
    KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
    MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico',
    NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island',
    SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington',
    WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico', GU: 'Guam', VI: 'U.S. Virgin Islands', AS: 'American Samoa',
    MP: 'Northern Mariana Islands',
});

/** First three ZIP digits used by each state or territory (inclusive ranges). */
const ZIP_PREFIXES: Readonly<Record<string, readonly [number, number][]>> = Object.freeze({
    AL: [[350, 369]], AK: [[995, 999]], AZ: [[850, 865]], AR: [[716, 729]], CA: [[900, 961]], CO: [[800, 816]], CT: [[60, 69]], DE: [[197, 199]],
    DC: [[200, 205], [569, 569]], FL: [[320, 349]], GA: [[300, 319], [398, 399]], HI: [[967, 968]], ID: [[832, 838]], IL: [[600, 629]],
    IN: [[460, 479]], IA: [[500, 528]], KS: [[660, 679]], KY: [[400, 427]], LA: [[700, 714]], ME: [[39, 49]], MD: [[206, 219]],
    MA: [[10, 27], [55, 55]], MI: [[480, 499]], MN: [[550, 567]], MS: [[386, 397]], MO: [[630, 658]], MT: [[590, 599]], NE: [[680, 693]],
    NV: [[889, 898]], NH: [[30, 38]], NJ: [[70, 89]], NM: [[870, 884]], NY: [[5, 5], [63, 63], [100, 149]], NC: [[270, 289]], ND: [[580, 588]],
    OH: [[430, 459]], OK: [[730, 749]], OR: [[970, 979]], PA: [[150, 196]], RI: [[28, 29]], SC: [[290, 299]], SD: [[570, 577]], TN: [[370, 385]],
    TX: [[733, 733], [750, 799], [885, 885]], UT: [[840, 847]], VT: [[50, 59]], VA: [[201, 201], [220, 246]], WA: [[980, 994]], WV: [[247, 268]],
    WI: [[530, 549]], WY: [[820, 831], [834, 834]], PR: [[6, 7], [9, 9]], VI: [[8, 8]], GU: [[969, 969]], AS: [[967, 967]], MP: [[969, 969]],
});

/** EIN prefixes the IRS has never assigned. */
const UNUSED_EIN_PREFIXES = new Set(['00', '07', '08', '09', '17', '18', '19', '28', '29', '49', '69', '70', '78', '79', '89', '96', '97']);

/** The USPS code for a state written as a code ("MD") or a name ("Maryland"), any case; undefined when not a US state. */
export function usState(value: string | undefined): string | undefined {
    const v = (value ?? '').trim();
    if (!v) return undefined;
    const upper = v.toUpperCase();
    if (US_STATES[upper]) return upper;
    return Object.entries(US_STATES).find(([, name]) => name.toLowerCase() === v.toLowerCase())?.[0];
}

export const validUsZip = (zip: string) => /^\d{5}(-\d{4})?$/.test(zip.trim());

/** True when the ZIP code's first three digits belong to the state (code). */
export function zipMatchesState(zip: string, state: string): boolean {
    const prefix = Number(zip.trim().slice(0, 3));
    return (ZIP_PREFIXES[state] ?? []).some(([from, to]) => prefix >= from && prefix <= to);
}

/** Format plus prefix: 12-3456789 or 123456789 with a prefix the IRS uses. */
export function validEin(ein: string): boolean {
    const v = ein.trim();
    return /^\d{2}-?\d{7}$/.test(v) && !UNUSED_EIN_PREFIXES.has(v.slice(0, 2));
}

/** A US number in international form: +1, then an area code and exchange that do not start with 0 or 1. */
export const validUsPhone = (phone: string) => /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(phone.trim());

/** Whole years between a YYYY-MM-DD date of birth and today. */
export function ageOn(dob: string, today: string): number {
    const [y, m, d] = dob.split('-').map(Number), [ty, tm, td] = today.split('-').map(Number);
    if (![y, m, d, ty, tm, td].every(Number.isFinite)) return NaN;
    return (ty as number) - (y as number) - (((tm as number) < (m as number)) || (tm === m && (td as number) < (d as number)) ? 1 : 0);
}

export interface UsIssue { path: string; message: string }

/** Checks one address of a US business or US resident. Empty fields are left to the required-field rules. */
export function usAddressIssues(a: { region?: string; postal?: string } | null | undefined, prefix: string): UsIssue[] {
    if (!a) return [];
    const out: UsIssue[] = [];
    const region = (a.region ?? '').trim(), postal = (a.postal ?? '').trim();
    const state = usState(region);
    if (region && !state) out.push({ path: prefix + '.region', message: 'Enter a US state, for example Maryland or MD.' });
    if (postal && !validUsZip(postal)) out.push({ path: prefix + '.postal', message: 'Enter a 5-digit ZIP code, for example 20746 (or 20746-1234).' });
    else if (postal && state && !zipMatchesState(postal, state)) out.push({ path: prefix + '.postal', message: `This ZIP code is not in ${US_STATES[state]}. Check the ZIP code or the state.` });
    return out;
}
