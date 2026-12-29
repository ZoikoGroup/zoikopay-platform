import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { profileSchema, issues } from '../src/onboarding/policy.js';
import { ageOn, usState, validEin, validUsPhone, validUsZip, zipMatchesState, usAddressIssues } from '../src/onboarding/usRules.js';

function usProfile() {
    return profileSchema.parse({
        country: 'US', entity: 'COMPANY', gstApplies: false, taxIdentifiers: { US: '12-3456789' },
        address: { line1: '4600 Silver Hill Rd', city: 'Suitland', region: 'Maryland', postal: '20746' }, operatingAddress: null, phone: '+12025550143',
        people: [{ id: randomUUID(), name: 'John Sample', residenceCountry: 'US', dob: '1990-01-15', phone: '+15125550100', identityMethod: 'SSN_LAST4', ssnLast4: '1234',
            address: { line1: '100 Congress Ave', city: 'Austin', region: 'Texas', postal: '78701' }, roles: ['REPRESENTATIVE', 'OWNER'], ownership: 100 }],
        support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, category: '',
        extras: { fraud: 'BASELINE', tax: false, climate: false },
    });
}
const paths = (p: ReturnType<typeof usProfile>) => issues(p).map(i => i.path);

describe('US free form checks', () => {
    it('accepts the sample US application', () => {
        expect(issues(usProfile())).toEqual([]);
    });

    it('rejects EIN prefixes the IRS never assigns and accepts used ones', () => {
        expect(validEin('12-3456789')).toBe(true);
        expect(validEin('123456789')).toBe(true);
        for (const prefix of ['00', '07', '08', '09', '17', '18', '19', '28', '29', '49', '69', '70', '78', '79', '89', '96', '97'])
            expect(validEin(prefix + '-3456789')).toBe(false);
        const p = usProfile(); p.taxIdentifiers = { US: '07-3456789' };
        expect(paths(p)).toContain('taxIdentifiers.US');
    });

    it('reads states as codes or names', () => {
        expect(usState('MD')).toBe('MD');
        expect(usState('maryland')).toBe('MD');
        expect(usState(' Texas ')).toBe('TX');
        expect(usState('Ontario')).toBeUndefined();
    });

    it('checks ZIP format and that the ZIP belongs to the state', () => {
        expect(validUsZip('20746')).toBe(true);
        expect(validUsZip('20746-1234')).toBe(true);
        expect(validUsZip('2074')).toBe(false);
        expect(zipMatchesState('20746', 'MD')).toBe(true);
        expect(zipMatchesState('78701', 'TX')).toBe(true);
        expect(zipMatchesState('10001', 'NY')).toBe(true);
        expect(zipMatchesState('02108', 'MA')).toBe(true);
        expect(zipMatchesState('20001', 'DC')).toBe(true);
        expect(zipMatchesState('73301', 'TX')).toBe(true);
        expect(zipMatchesState('78701', 'MD')).toBe(false);
        expect(usAddressIssues({ region: 'Maryland', postal: '78701' }, 'address')[0]?.message).toMatch(/not in Maryland/);
        expect(usAddressIssues({ region: 'Narnia', postal: '20746' }, 'address')[0]?.path).toBe('address.region');
        expect(usAddressIssues({ region: '', postal: '' }, 'address')).toEqual([]);
    });

    it('flags a wrong business state or ZIP, and a wrong home address of a US resident', () => {
        const p = usProfile();
        p.address.postal = '78701';
        p.people[0]!.address.region = 'Narnia';
        expect(paths(p)).toEqual(expect.arrayContaining(['address.postal', 'people.0.address.region']));
    });

    it('checks US phone numbers but leaves other countries alone', () => {
        expect(validUsPhone('+12025550143')).toBe(true);
        expect(validUsPhone('+11025550143')).toBe(false);
        expect(validUsPhone('+12021550143')).toBe(false);
        const p = usProfile(); p.phone = '+10005550143'; p.people[0]!.phone = '+447700900123';
        expect(paths(p)).toEqual(['phone']);
    });

    it('rejects SSN last four 0000', () => {
        const p = usProfile(); p.people[0]!.ssnLast4 = '0000';
        expect(paths(p)).toEqual(['people.0.ssnLast4']);
    });

    it('requires people to be at least 18', () => {
        expect(ageOn('2000-06-15', '2018-06-14')).toBe(17);
        expect(ageOn('2000-06-15', '2018-06-15')).toBe(18);
        const p = usProfile();
        const y = new Date().getUTCFullYear() - 10;
        p.people[0]!.dob = `${y}-01-01`;
        expect(issues(p).find(i => i.path === 'people.0.dob')?.message).toMatch(/at least 18/);
    });

    it('does not apply US rules to other countries', () => {
        const p = usProfile(); p.country = 'CA'; p.taxIdentifiers = {}; p.address.postal = '78701';
        expect(paths(p)).not.toContain('address.postal');
    });
});
