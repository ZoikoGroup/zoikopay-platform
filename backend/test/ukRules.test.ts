// Free, offline UK format checks used by the TEST onboarding form (ukRules.ts and policy.ts).
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issues, profileSchema } from '../src/onboarding/policy.js';
import { licenceDates, licenceSurname, ukLicenceIssues, validUkPassport, validUkPhone, validUkPostcode } from '../src/onboarding/ukRules.js';

describe('UK format rules', () => {
    it('accepts real postcode shapes only', () => {
        for (const ok of ['CB1 2JW', 'cb12jw', 'SW1A 1AA', 'M1 1AE', 'B33 8TH', 'EC1A 1BB']) expect(validUkPostcode(ok), ok).toBe(true);
        for (const bad of ['12345', 'CB1', 'CB1 2J', 'ABC 123']) expect(validUkPostcode(bad), bad).toBe(false);
    });

    it('accepts +44 numbers without the leading 0', () => {
        expect(validUkPhone('+441223555012')).toBe(true);
        expect(validUkPhone('+447700900123')).toBe(true);
        expect(validUkPhone('+4401223555012')).toBe(false);
        expect(validUkPhone('+44123')).toBe(false);
    });

    it('accepts 9-digit passport numbers', () => {
        expect(validUkPassport('123456789')).toBe(true);
        expect(validUkPassport('12345678')).toBe(false);
    });

    it('derives the DVLA surname and date parts', () => {
        expect(licenceSurname('Morgan')).toBe('MORGA');
        expect(licenceSurname('Sample')).toBe('SAMPL');
        expect(licenceSurname('Fox')).toBe('FOX99');
        expect(licenceSurname('MacDonald')).toBe('MCDON');
        expect(licenceSurname("O'Neil")).toBe('ONEIL');
        expect(licenceDates('1976-05-11')).toEqual(['705116', '755116']);
    });

    it('matches the DVLA sample licence and rejects a wrong surname, date or initial', () => {
        expect(ukLicenceIssues('MORGA753116SM9IJ', 'Sarah Morgan', '1976-03-11', 'p')).toEqual([]);
        expect(ukLicenceIssues('morga 753116 sm9ij', 'Sarah Morgan', '1976-03-11', 'p')).toEqual([]);
        expect(ukLicenceIssues('MORGA753116SM9IJ', 'Sarah Jones', '1976-03-11', 'p')[0]?.message).toMatch(/surname/);
        expect(ukLicenceIssues('MORGA753116SM9IJ', 'Sarah Morgan', '1976-03-12', 'p')[0]?.message).toMatch(/date of birth/);
        expect(ukLicenceIssues('MORGA753116SM9IJ', 'Tom Morgan', '1976-03-11', 'p')[0]?.message).toMatch(/initial/);
        expect(ukLicenceIssues('D1234567', 'Sarah Morgan', '1976-03-11', 'p')[0]?.message).toMatch(/16-character/);
    });
});

describe('UK checks on the application', () => {
    function ukProfile() {
        const person = { id: randomUUID(), name: 'Emma Taylor', roles: ['REPRESENTATIVE', 'OWNER'], ownership: 100, residenceCountry: 'GB', dob: '1990-01-15', identityType: 'DRIVING_LICENSE', identityMethod: 'GOVERNMENT_ID', identityReference: 'TAYLO901150E99AB', phone: '+447700900123', address: { line1: '2 Mill Road', line2: '', city: 'Cambridge', region: '', postal: 'CB1 2JW' } };
        return profileSchema.parse({ country: 'GB', gstApplies: false, operatingAddress: null, support: { address: null, showPhone: false }, capabilities: [], pep: null, complexOwnership: null, category: '', extras: { fraud: 'BASELINE', tax: false, climate: false }, entity: 'COMPANY', pan: '', legalName: 'Zoiko Test Trading Ltd', phone: '+441223555012', address: { line1: '1 Station Road', line2: '', city: 'Cambridge', region: '', postal: 'CB1 2JW' }, bank: { holder: 'Zoiko Test Trading Ltd', account: '12345678', sortCode: '123456', name: '' }, people: [person] });
    }

    it('raises no UK issue for consistent fictional details', () => {
        expect(issues(ukProfile(), true).filter(i => /postcode|UK phone|licence|passport|18 years/.test(i.message))).toEqual([]);
    });

    it('flags a bad postcode, phone, licence mismatch and a minor', () => {
        const p = ukProfile();
        p.address.postal = '12345';
        p.phone = '+4401223555012';
        p.people[0]!.identityReference = 'JONES901150E99AB';
        p.people[0]!.dob = new Date(Date.now() - 10 * 365 * 86400000).toISOString().slice(0, 10);
        expect(issues(p, true).map(i => i.path)).toEqual(expect.arrayContaining(['address.postal', 'phone', 'people.0.identityReference', 'people.0.dob']));
        // While saving a draft the ID number is not yet compared, so a draft that changed country stays saveable.
        expect(issues(p).map(i => i.path)).not.toContain('people.0.identityReference');
    });

    it('does not apply UK rules to other countries', () => {
        const p = { ...ukProfile(), country: 'US' };
        expect(issues(p).some(i => /UK postcode|16-character/.test(i.message))).toBe(false);
    });
});
