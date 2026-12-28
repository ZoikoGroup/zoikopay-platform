import { describe, expect, it } from 'vitest';
import { countries, countryConfig, countryRegistration, countryTax, BUSINESS_PAN_STATUS } from '../contracts/onboarding';
import { gstinChecksumValid } from '../../../backend/src/onboarding/indiaIdentifiers';
import { fieldExample, gstinExample, identityExample, panExample, phoneExample } from './fieldExamples';

const entities = ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'];

describe('field examples pass the form’s own format checks', () => {
    it.each(entities)('PAN and GSTIN for %s', entity => {
        const pan = panExample(entity);
        expect(pan).toMatch(/^[A-Z]{5}[0-9]{4}[A-Z]$/);
        expect(BUSINESS_PAN_STATUS[entity]).toContain(pan[3]);
        const gstin = gstinExample(pan, entity);
        expect(gstinChecksumValid(gstin)).toBe(true);
        expect(gstin.slice(2, 12)).toBe(pan);
    });

    it('builds the GSTIN example on the PAN already entered', () => {
        expect(fieldExample('gstin', { country: 'IN', entity: 'COMPANY', pan: 'ABCCS2346Y' })).toBe('36ABCCS2346Y1ZF');
    });

    it.each(countries.map(c => c.code))('%s tax, registration and bank examples', country => {
        const tax = fieldExample('taxIdentifiers.' + country, { country, entity: 'COMPANY' });
        if (tax) expect(tax).toMatch(countryTax(country).pattern);
        for (const entity of entities) {
            const registration = fieldExample('registration', { country, entity });
            if (registration) expect(registration).toMatch(countryRegistration(country, entity).pattern);
        }
        const config = countryConfig(country);
        for (const field of [...config.routing, ...config.optionalBank]) {
            const example = fieldExample('bank.' + field.key, { country, entity: 'COMPANY' });
            if (example) expect(example).toMatch(field.pattern);
        }
        const account = fieldExample('bank.account', { country, entity: 'COMPANY' });
        if (account && config.account) expect(account).toMatch(config.account.pattern);
        const phone = phoneExample(country);
        if (phone) expect(phone).toMatch(/^\+[1-9][0-9]{7,14}$/);
    });

    it('covers the main US, UK and India number fields', () => {
        expect(fieldExample('bank.aba', { country: 'US', entity: 'COMPANY' })).toBe('123456780');
        expect(fieldExample('bank.sortCode', { country: 'GB', entity: 'COMPANY' })).toBe('123456');
        expect(fieldExample('bank.ifsc', { country: 'IN', entity: 'COMPANY' })).toBe('ABCD0123456');
        expect(fieldExample('taxIdentifiers.US', { country: 'US', entity: 'COMPANY' })).toBe('12-3456789');
        expect(fieldExample('people.0.postal', { country: 'GB', entity: 'COMPANY' })).toBe('SW1A 1AA');
        expect(identityExample('AADHAAR', 'IN')).toBe('1234');
        expect(identityExample('PASSPORT', 'IN')).toMatch(countryConfig('IN').identityFormats!.PASSPORT!.pattern);
        expect(fieldExample('legalName', { country: 'US', entity: 'COMPANY' })).toBeUndefined();
    });

    it('uses a US routing number with a valid ABA check digit', () => {
        const d = fieldExample('bank.aba', { country: 'US', entity: 'COMPANY' })!.split('').map(Number);
        expect((3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!)) % 10).toBe(0);
    });
});
