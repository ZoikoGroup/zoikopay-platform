import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { profileSchema, draftStepComplete, supportsVerification, type Profile } from '../src/onboarding/policy.js';

/** Fictional values only. */
function gb(): Profile {
    return profileSchema.parse({ country: 'GB', entity: 'COMPANY', legalName: 'Fictional Test Ltd', registration: '01234567', gstApplies: false,
        address: { line1: 'Fictional street 1', city: 'London', region: 'Test', postal: 'SW1A 1AA' }, operatingAddress: null, phone: '+442071234567', category: 'RETAIL', description: 'Fictional goods',
        people: [{ id: randomUUID(), name: 'Fictional Person', email: 'person@example.com', address: {}, identityType: 'PASSPORT', identityReference: '123456789', roles: ['REPRESENTATIVE', 'DIRECTOR'], ownership: 0 }],
        support: { email: 'support@example.com', phone: '+442071234567', address: null, showPhone: false }, bank: { holder: 'Fictional Test Ltd', account: '12345678', sortCode: '123456' },
        descriptor: 'FICTIONAL TEST', capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, extras: { fraud: 'BASELINE', tax: false, climate: false } });
}
const steps = ['tax', 'business', 'representative', 'owners', 'products', 'bank', 'public', 'descriptor'];

describe('draft-only step progress (sidebar ticks)', () => {
    it('marks every filled step complete for a draft-only country, without making it submittable', () => {
        const p = gb();
        expect(supportsVerification(p)).toBe(false);
        for (const step of steps) expect(draftStepComplete(p, step), step).toBe(true);
    });
    it('keeps a step incomplete while a required field is empty', () => {
        const blank: [string, (p: Profile) => void][] = [
            ['tax', p => { p.legalName = ''; }], ['tax', p => { p.registration = ''; }], ['business', p => { p.phone = ''; }], ['business', p => { p.address.city = ''; }],
            ['representative', p => { p.people[0]!.email = ''; }], ['representative', p => { p.people[0]!.identityReference = ''; }], ['owners', p => { p.people[0]!.name = ''; }],
            ['products', p => { p.capabilities = []; }], ['products', p => { p.pep = null; }], ['products', p => { p.capabilities = ['CROSS_BORDER']; }],
            ['bank', p => { p.bank.sortCode = ''; }], ['public', p => { p.support.phone = ''; }], ['bank', p => { p.bank.account = ''; }], ['descriptor', p => { p.descriptor = ''; }]];
        for (const [step, clear] of blank) { const p = gb(); clear(p); expect(draftStepComplete(p, step), step).toBe(false); }
    });
    it('keeps a step incomplete when a filled value has a format error', () => {
        const p = gb(); p.bank.sortCode = '12-34'; expect(draftStepComplete(p, 'bank')).toBe(false);
        const q = gb(); q.phone = '02071234567'; expect(draftStepComplete(q, 'business')).toBe(false);
        const r = gb(); r.support.address = { line1: 'Fictional street 1', line2: '', city: '', region: '', postal: '' }; expect(draftStepComplete(r, 'public')).toBe(false);
        const e = gb(); e.support.email = ''; expect(draftStepComplete(e, 'public'), 'support email is asked on review').toBe(true);
    });
    it('does not tick steps it does not own', () => {
        for (const step of ['fraud', 'security', 'review', 'documents', 'unknown']) expect(draftStepComplete(gb(), step), step).toBe(false);
    });
});
