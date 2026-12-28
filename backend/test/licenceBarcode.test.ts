// US driving licence barcode check: AAMVA parsing and comparison with the application. The local reader is faked.
import { describe, expect, it } from 'vitest';
import { assessLicenceBarcode, barcodeApplies, parseAamva, type BarcodeEngine } from '../src/onboarding/licenceBarcode.js';
import { profileSchema } from '../src/onboarding/policy.js';

const pid = '00000000-0000-4000-8000-000000000001';
const aamva = (o: Partial<Record<string, string>> = {}) => {
    const e = { DAQ: 'D1234567', DCS: 'SAMPLE', DAC: 'JOHN', DBB: '01151990', DBA: '12312030', DCG: 'USA', ...o };
    const body = Object.entries(e).filter(([, v]) => v !== '').map(([k, v]) => k + v).join('\n');
    return '@\n\x1e\rANSI 636000100002DL00410102ZV01430010DL' + body + '\r\nZVZVA01\r';
};
const profile = (person: Record<string, unknown> = {}, country = 'US') => profileSchema.parse({
    country, entity: 'COMPANY', gstApplies: false, address: {}, operatingAddress: null, support: { address: null, showPhone: false }, bank: {}, capabilities: [], pep: null, complexOwnership: null, category: '', extras: { fraud: 'BASELINE', tax: false, climate: false },
    people: [{ id: pid, name: 'John Sample', nameParts: { first: 'John', last: 'Sample' }, dob: '1990-01-15', residenceCountry: 'US', identityType: 'DRIVING_LICENSE', identityReference: 'D1234567', address: {}, roles: ['REPRESENTATIVE', 'OWNER'], ownership: 100, ...person }],
});
const doc = (o: Record<string, string> = {}) => ({ slot: 'IDENTITY:' + pid, type: 'DRIVING_LICENSE', mime: 'application/pdf', content: Buffer.from('%PDF-1.4 fictional').toString('base64'), scan: 'CLEAN', ...o });
const engine = (barcodes: string[] | undefined): BarcodeEngine => ({ read: async () => barcodes });
const today = '2026-12-28';

describe('AAMVA parsing', () => {
    it('reads a US licence: number, names and MMDDCCYY dates', () => {
        expect(parseAamva(aamva())).toEqual({ number: 'D1234567', first: 'JOHN', last: 'SAMPLE', dob: '1990-01-15', expiry: '2030-12-31', country: 'USA' });
    });
    it('reads Canadian CCYYMMDD dates and the version 1 combined name', () => {
        expect(parseAamva(aamva({ DBB: '19900115', DBA: '20301231', DCG: 'CAN' }))).toMatchObject({ dob: '1990-01-15', expiry: '2030-12-31' });
        expect(parseAamva(aamva({ DCS: '', DAC: '', DAA: 'SAMPLE,JOHN,Q' }))).toMatchObject({ first: 'JOHN', last: 'SAMPLE' });
    });
    it('refuses impossible dates and text that is not an AAMVA licence', () => {
        expect(parseAamva(aamva({ DBB: '13451990' }))?.dob).toBeUndefined();
        expect(parseAamva('hello world')).toBeUndefined();
    });
});

describe('licence barcode comparison', () => {
    it('applies only to a driving licence for a US resident identity', () => {
        expect(barcodeApplies(profile(), doc())).toBe(true);
        expect(barcodeApplies(profile(), doc({ type: 'PASSPORT' }))).toBe(false);
        expect(barcodeApplies(profile(), doc({ slot: 'ADDRESS:' + pid }))).toBe(false);
        expect(barcodeApplies(profile({ residenceCountry: 'IN' }, 'IN'), doc())).toBe(false);
    });
    it('matches name, licence number, date of birth, expiry and validity, keeping no values', async () => {
        const r = await assessLicenceBarcode(engine([aamva()]), profile(), doc({ expiry: '2030-12-31' }), today);
        expect(r).toMatchObject({ status: 'MATCH', reason: 'barcode_matches_not_authenticity', authenticity: 'NOT_ASSESSED' });
        expect(r?.fields.map(f => f.field + ':' + f.status)).toEqual(['name:MATCH', 'licence_number:MATCH', 'dob:MATCH', 'expiry:MATCH', 'licence_valid:MATCH']);
        expect(JSON.stringify(r)).not.toMatch(/D1234567|1990-01-15|SAMPLE/i);
    });
    it('flags a different person, number or date of birth, and an expired licence', async () => {
        for (const [barcode, field] of [[aamva({ DAC: 'JANE' }), 'name'], [aamva({ DAQ: 'X9999999' }), 'licence_number'], [aamva({ DBB: '01161990' }), 'dob'], [aamva({ DBA: '01012020' }), 'licence_valid']] as const) {
            const r = await assessLicenceBarcode(engine([barcode]), profile(), doc(), today);
            expect(r?.status, field).toBe('MISMATCH');
            expect(r?.fields.find(f => f.field === field)?.status, field).toBe('MISMATCH');
        }
    });
    it('treats two different licence barcodes as a mismatch', async () => {
        expect((await assessLicenceBarcode(engine([aamva(), aamva({ DAQ: 'X9999999' })]), profile(), doc(), today))?.reason).toBe('several_licence_barcodes');
    });
    it('changes nothing when no barcode is found, and is unavailable without a clean scan or a reader', async () => {
        expect((await assessLicenceBarcode(engine([]), profile(), doc(), today))?.status).toBe('NOT_FOUND');
        expect((await assessLicenceBarcode(engine(['not a licence']), profile(), doc(), today))?.status).toBe('NOT_FOUND');
        expect((await assessLicenceBarcode(engine([aamva()]), profile(), doc({ scan: 'UNAVAILABLE' }), today))?.reason).toBe('security_scan_required');
        expect((await assessLicenceBarcode(undefined, profile(), doc(), today))?.reason).toBe('barcode_reader_not_configured');
        expect((await assessLicenceBarcode(engine(undefined), profile(), doc(), today))?.reason).toBe('barcode_reader_unavailable');
        expect(await assessLicenceBarcode(engine([aamva()]), profile(), doc({ type: 'PASSPORT' }), today)).toBeUndefined();
    });
});
