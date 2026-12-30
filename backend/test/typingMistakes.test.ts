import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issues, profileSchema } from '../src/onboarding/policy.js';

function usProfile(over: { line2?: string; personLine2?: string; ref?: string; supportCity?: string } = {}) {
    const person = { id: randomUUID(), name: 'John Sample', roles: ['REPRESENTATIVE', 'OWNER'], ownership: 100, residenceCountry: 'US', dob: '1990-01-15', identityType: 'DRIVING_LICENSE', identityMethod: 'GOVERNMENT_ID', identityReference: over.ref ?? 'D1234567', phone: '+15125550100', address: { line1: '100 Congress Ave', line2: over.personLine2 ?? '', city: 'Austin', region: 'Texas', postal: '78701' } };
    return profileSchema.parse({ country: 'US', gstApplies: false, operatingAddress: null, support: { address: { line1: '4600 Silver Hill Rd', line2: '', city: over.supportCity ?? 'Suitland', region: 'Maryland', postal: '20746' }, showPhone: false }, capabilities: [], pep: null, complexOwnership: null, category: '', extras: { fraud: 'BASELINE', tax: false, climate: false }, entity: 'COMPANY', pan: '', legalName: 'Zoiko Test Hardware Inc', registration: '7654321', taxIdentifiers: { US: '12-3456789' }, phone: '+12025550143', address: { line1: '4600 Silver Hill Rd', line2: over.line2 ?? '', city: 'Suitland', region: 'Maryland', postal: '20746' }, bank: { holder: 'Zoiko Test Hardware Inc', account: '000123456789', aba: '110000000', name: '' }, people: [person] });
}
const paths = (p: ReturnType<typeof usProfile>) => issues(p).map(i => i.path);

describe('typing mistakes caught before submission', () => {
    it('removes a stray dot or spaces typed at the ends of an ID number', () => {
        expect(usProfile({ ref: 'D1234567.' }).people[0]!.identityReference).toBe('D1234567');
        expect(usProfile({ ref: '  D1234567 ' }).people[0]!.identityReference).toBe('D1234567');
        expect(usProfile({ ref: '-TAYLO901150E99AB-' }).people[0]!.identityReference).toBe('TAYLO901150E99AB');
    });

    it('keeps characters inside an ID number', () => {
        expect(usProfile({ ref: 'AB-12 34' }).people[0]!.identityReference).toBe('AB-12 34');
    });

    it.each(['leave empty', 'Leave it blank', 'N/A', 'n/a', 'none', 'NA', '-', '...'])('flags "%s" typed into address line 2', word => {
        const found = issues(usProfile({ line2: word, personLine2: word }));
        expect(found.map(i => i.path)).toEqual(expect.arrayContaining(['address.line2', 'people.0.address.line2']));
        expect(found.find(i => i.path === 'address.line2')?.message).toBe(`Leave this box empty instead of typing "${word}".`);
    });

    it('flags a placeholder in other address boxes with a different message', () => {
        expect(issues(usProfile({ supportCity: 'none' })).find(i => i.path === 'support.address.city')?.message).toBe('Enter the real value instead of "none".');
    });

    it('accepts a real address line 2 and an empty one', () => {
        expect(paths(usProfile({ line2: 'Suite 200' }))).not.toContain('address.line2');
        expect(paths(usProfile())).not.toContain('address.line2');
        expect(paths(usProfile({ personLine2: 'Apt 4B' }))).not.toContain('people.0.address.line2');
    });
});
