import { describe, it, expect } from 'vitest';
import { IDENTIFIER_FORMS, allMatched, canonical, compareDate, compareIdentifier, compareName, type IdentifierKind } from '../src/onboarding/matching.js';
import { mapBank, mapCin, mapGst, mapPan } from '../src/onboarding/cashfree.js';

/** Fictional values only. */
const samples: Record<IdentifierKind, string> = {
    PAN: 'ABCPV1234D', GSTIN: '27ABCCV1234D1ZP', CIN: 'U74999MH2020PTC123456', LLPIN: 'AAB-1234', IFSC: 'ABCD0123456', IBAN: 'GB82WEST12345698765432', BIC: 'ABCDGB2LXXX',
    BANK_ACCOUNT: '001234567890', ROUTING_NUMBER: '021000021', REGISTRATION: 'HRB 12345 B', TAX_ID: '12-3456789', DOCUMENT_NUMBER: 'A1234567',
};
const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-/';

describe('strict identifier matching', () => {
    it.each(Object.keys(IDENTIFIER_FORMS) as IdentifierKind[])('%s: every single-character change is a MISMATCH', kind => {
        const v = samples[kind];
        expect(compareIdentifier(kind, v, v).status).toBe('MATCH');
        let tried = 0;
        for (let i = 0; i < v.length; i++) for (const c of alphabet) {
            if (v[i] === c || v[i] === ' ') continue;
            const changed = v.slice(0, i) + c + v.slice(i + 1);
            if (canonical(kind, changed) === canonical(kind, v)) continue; // only a case change in a case-insensitive scheme
            tried++;
            expect(compareIdentifier(kind, v, changed).status, kind + ' ' + changed).toBe('MISMATCH');
        }
        expect(tried).toBeGreaterThan(v.length * 20);
    });
    it('matches the examples from the specification and rejects their one-character variants', () => {
        expect(compareIdentifier('PAN', 'ABCDE1234F', 'ABCDE1234G')).toEqual({ field: 'PAN', status: 'MISMATCH', reason: 'pan_mismatch', evidence: { position: 10, submittedLength: 10, returnedLength: 10 } });
        expect(compareIdentifier('BANK_ACCOUNT', '1234567890', '1234567891').status).toBe('MISMATCH');
        expect(compareIdentifier('REGISTRATION', 'ABC123456', 'ABC123457').status).toBe('MISMATCH');
    });
    it('never corrects a value: leading zeros, inserted, dropped or extra characters are mismatches', () => {
        expect(compareIdentifier('BANK_ACCOUNT', '001234567890', '1234567890').status).toBe('MISMATCH');
        expect(compareIdentifier('PAN', 'ABCPV1234D', 'ABCPV1234').status).toBe('MISMATCH');
        expect(compareIdentifier('PAN', 'ABCPV1234D', 'ABCPV1234DD').status).toBe('MISMATCH');
        expect(compareIdentifier('PAN', 'ABCPV1234D', 'ABCPV1234O').status).toBe('MISMATCH');
        expect(compareIdentifier('PAN', 'ABCPV1234D', 'ABCPVI234D').status).toBe('MISMATCH');
        expect(compareIdentifier('REGISTRATION', 'HRB-12345', 'HRB 12345').status).toBe('MISMATCH');
        expect(compareIdentifier('TAX_ID', '12-3456789', '123456789').status).toBe('MISMATCH');
        expect(compareIdentifier('DOCUMENT_NUMBER', 'a1234567', 'A1234567').status).toBe('MISMATCH');
    });
    it('removes only presentation the scheme ignores', () => {
        expect(compareIdentifier('IBAN', 'GB82 WEST 1234 5698 7654 32', 'gb82west12345698765432').status).toBe('MATCH');
        expect(compareIdentifier('PAN', ' abcpv1234d ', 'ABCPV1234D').status).toBe('MATCH');
        expect(compareIdentifier('BANK_ACCOUNT', '1234 5678 90', '1234567890').status).toBe('MATCH');
        expect(compareIdentifier('REGISTRATION', '  HRB 12345 B ', 'HRB 12345 B').status).toBe('MATCH');
        // Full-width characters are the same characters (NFKC), not a correction.
        expect(compareIdentifier('PAN', 'ＡＢＣＰＶ１２３４Ｄ', 'ABCPV1234D').status).toBe('MATCH');
    });
    it('a value the source did not return is MISSING, never a match', () => {
        for (const v of [undefined, null, '', '   ', 42]) expect(compareIdentifier('PAN', 'ABCPV1234D', v).status).toBe('MISSING');
        expect(compareIdentifier('PAN', '', 'ABCPV1234D').status).toBe('MISSING');
    });
    it('results carry the field and a machine reason, never the values', () => {
        const r = compareIdentifier('BANK_ACCOUNT', '1234567890', '1234567891', 'bank.account');
        expect(r).toEqual({ field: 'bank.account', status: 'MISMATCH', reason: 'bank_account_mismatch', evidence: { position: 10, submittedLength: 10, returnedLength: 10 } });
        expect(JSON.stringify(r)).not.toMatch(/123456789/);
    });
});

describe('names and dates', () => {
    it('ignores only case and whitespace runs in names', () => {
        expect(compareName('Fictional  Shoes Private Limited ', 'FICTIONAL SHOES PRIVATE LIMITED').status).toBe('MATCH');
        for (const other of ['Fictional Shoes Pvt Ltd', 'Fictional Shoe Private Limited', 'Fictional Shoes Private Limited.', 'Shoes Fictional Private Limited', 'Fictional Shoes Private Limitee'])
            expect(compareName('Fictional Shoes Private Limited', other).status, other).toBe('MISMATCH');
        expect(compareName('Fictional Shoes', undefined).status).toBe('MISSING');
    });
    it('compares ISO dates exactly and never coerces other formats', () => {
        expect(compareDate('1985-04-10', '1985-04-10').status).toBe('MATCH');
        expect(compareDate('1985-04-10', '1985-04-11').status).toBe('MISMATCH');
        expect(compareDate('1985-04-10', '10/04/1985').status).toBe('MISSING');
    });
    it('a check matches only when every required field matched', () => {
        const ok = compareIdentifier('PAN', 'ABCPV1234D', 'ABCPV1234D'), bad = compareName('A', 'B'), gone = compareDate('1985-04-10', '');
        expect(allMatched([ok]).status).toBe('MATCH');
        expect(allMatched([ok, gone, bad])).toMatchObject({ status: 'MISMATCH', reason: 'name_mismatch', mismatches: ['name'] });
        expect(allMatched([ok, gone]).status).toBe('MISSING');
        expect(allMatched([]).status).toBe('MISSING');
    });
});

describe('India provider results use the strict engine (contract doubles only)', () => {
    const pan = { pan: 'ABCCV1234D', name: 'Fictional Shoes Private Limited' };
    it('a one-character PAN difference in the provider answer blocks the pass', () => {
        expect(mapPan({ reference_id: 1, valid: true, pan_status: 'VALID', pan: 'ABCCV1234D', registered_name: 'FICTIONAL SHOES PRIVATE LIMITED' }, pan).outcome).toBe('PASSED');
        expect(mapPan({ reference_id: 1, valid: true, pan_status: 'VALID', pan: 'ABCCV1234E', registered_name: 'FICTIONAL SHOES PRIVATE LIMITED' }, pan)).toMatchObject({ outcome: 'FAILED', reason: 'pan_number_mismatch' });
        expect(mapPan({ reference_id: 1, valid: true, pan_status: 'VALID', pan: 'ABCCV1234D', registered_name: 'FICTIONAL SHOES PVT LTD' }, pan)).toMatchObject({ outcome: 'FAILED', reason: 'pan_name_mismatch' });
    });
    it('GSTIN, CIN and bank answers with one differing character or a different name fail', () => {
        expect(mapGst({ reference_id: 1, valid: true, GSTIN: '27ABCCV1234D1ZQ', gst_in_status: 'Active', legal_name_of_business: 'X' }, { gstin: '27ABCCV1234D1ZP', name: 'X' }).outcome).toBe('FAILED');
        expect(mapCin({ reference_id: 1, cin: 'U74999MH2020PTC123457', cin_status: 'ACTIVE', company_name: 'X' }, { cin: 'U74999MH2020PTC123456', name: 'X' })).toMatchObject({ outcome: 'FAILED', reason: 'cin_mismatch' });
        expect(mapBank({ reference_id: 1, account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', name_at_bank: 'FICTIONAL SHOES PRIVATE LIMITE' }, { account: '123456789012', ifsc: 'ABCD0123456', name: 'Fictional Shoes Private Limited' })).toMatchObject({ outcome: 'FAILED', reason: 'bank_name_mismatch' });
    });
});
