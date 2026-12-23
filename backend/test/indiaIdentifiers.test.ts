import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { profileSchema, issues, issuesForStep, type Profile } from '../src/onboarding/policy.js';
import { BUSINESS_PAN_STATUS, PAN_STATUS, gstinCheckCharacter, gstinChecksumValid, panStatusMatches } from '../src/onboarding/indiaIdentifiers.js';

/** Fictional values only. A valid format or check character never means the number exists or belongs to anyone. */
const withCheck = (first14: string) => first14 + gstinCheckCharacter(first14);
function profile(entity: Profile['entity'], pan: string, personPan = 'ABCPV1234D', gstin = ''): Profile {
    return profileSchema.parse({ country: 'IN', entity, legalName: 'Fictional Shoes', pan, gstApplies: Boolean(gstin), gstin, registration: '', address: {}, operatingAddress: null, category: '', people: [{ id: randomUUID(), name: 'Fictional Person', pan: personPan, address: {}, roles: ['REPRESENTATIVE'] }], support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, extras: { fraud: 'BASELINE', tax: false, climate: false } });
}
const at = (p: Profile, path: string) => issues(p).filter(x => x.path === path).map(x => x.message);

describe('PAN format and holder status (4th character)', () => {
    it('accepts exactly 10 characters: 5 letters, 4 digits, 1 letter', () => {
        for (const bad of ['ABCPV1234', 'ABCPV1234DD', 'abcpv1234d', 'ABCP11234D', 'ABCPV12345', 'ABC PV1234D', '1BCPV1234D'])
            expect(at(profile('INDIVIDUAL', bad), 'pan')[0], bad).toMatch(/format ABCPV1234D/);
        expect(at(profile('INDIVIDUAL', 'ABCPV1234D'), 'pan')).toEqual([]);
    });
    it.each([['INDIVIDUAL', 'P'], ['SOLE_PROPRIETOR', 'P'], ['COMPANY', 'C'], ['LLP', 'F'], ['PARTNERSHIP', 'F'], ['TRUST', 'T']] as const)('a %s business PAN must have %s', (entity, status) => {
        expect(at(profile(entity, 'ABC' + status + 'V1234D'), 'pan')).toEqual([]);
        for (const other of Object.keys(PAN_STATUS).filter(c => c !== status)) {
            const message = at(profile(entity, 'ABC' + other + 'V1234D'), 'pan')[0];
            expect(message, entity + ' with ' + other).toContain('The 4th character of the business PAN must be ' + status);
        }
    });
    it('a person’s PAN must be an individual PAN (P)', () => {
        expect(issues(profile('COMPANY', 'ABCCV1234D', 'ABCCV1234D')).find(x => x.path === 'people.0.pan')?.message).toContain('must be P (individual). This PAN shows company');
        expect(issues(profile('COMPANY', 'ABCCV1234D', 'ABCPV1234D')).some(x => x.path === 'people.0.pan')).toBe(false);
    });
    it('rejects an unknown holder status letter', () => {
        expect(at(profile('INDIVIDUAL', 'ABCXV1234D'), 'pan')[0]).toContain('unknown holder type');
        expect(panStatusMatches('ABCXV1234D', ['P'])).toBe(false);
        expect(Object.keys(BUSINESS_PAN_STATUS).sort()).toEqual(['COMPANY', 'INDIVIDUAL', 'LLP', 'PARTNERSHIP', 'SOLE_PROPRIETOR', 'TRUST']);
    });
    it('is the same rule the frontend shows (shared issuesForStep)', () => {
        const p = profile('COMPANY', 'ABCPV1234D');
        expect(issuesForStep(p, 'tax').some(x => x.path === 'pan' && x.message.includes('must be C'))).toBe(true);
    });
});

describe('GSTIN check character', () => {
    it('validates the published example GSTIN 27AAPFU0939F1ZV', () => {
        expect(gstinChecksumValid('27AAPFU0939F1ZV')).toBe(true);
        expect(gstinCheckCharacter('27AAPFU0939F1Z')).toBe('V');
    });
    it('rejects any single-character typing mistake in a valid GSTIN', () => {
        const valid = withCheck('27ABCCV1234D1Z');
        expect(gstinChecksumValid(valid)).toBe(true);
        let caught = 0, tried = 0;
        for (let i = 0; i < 15; i++) for (const c of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
            if (c === valid[i]) continue;
            const typo = valid.slice(0, i) + c + valid.slice(i + 1);
            if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(typo)) continue;
            tried++; if (!gstinChecksumValid(typo)) caught++;
        }
        expect(tried).toBeGreaterThan(100); expect(caught).toBe(tried);
    });
    it('reports format, check character and PAN mismatch separately', () => {
        const ok = withCheck('27ABCCV1234D1Z');
        expect(at(profile('COMPANY', 'ABCCV1234D', 'ABCPV1234D', ok), 'gstin')).toEqual([]);
        const bad = ok.slice(0, 14) + (ok[14] === 'A' ? 'B' : 'A');
        expect(at(profile('COMPANY', 'ABCCV1234D', 'ABCPV1234D', bad), 'gstin')).toContain('This GSTIN fails its check character. Check it for a typing mistake.');
        expect(at(profile('COMPANY', 'ABCCV1234D', 'ABCPV1234D', '27ABCCV1234D1X5'), 'gstin')).toContain('Enter a valid GSTIN format.');
        expect(at(profile('COMPANY', 'ABCCV1234D', 'ABCPV1234D', withCheck('27ABCCX9999D1Z')), 'gstin')).toContain('GSTIN must contain the business PAN.');
    });
});
