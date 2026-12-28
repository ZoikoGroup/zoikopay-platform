/**
 * US driving licence barcode check (TEST). The PDF417 barcode on the back of a US licence holds AAMVA data
 * elements: DAQ licence number, DCS family name, DAC first name, DBB date of birth, DBA expiry.
 * They are read locally (zxing-cpp, scripts/ocr/barcode_worker.py) and compared with the application.
 *
 * Like OCR this is a transcription/consistency aid, never authenticity evidence: a barcode can be forged.
 * Only per-field outcomes are kept, never the barcode values. A licence uploaded without a readable barcode
 * (for example the front only) is NOT_FOUND and changes nothing; only a MISMATCH holds the evidence back.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { privateConfigFile } from './providerSecurity.js';
import { decode } from './documents.js';
import { localOcrConfig } from './ocrEngine.js';
import { compareDate, compareIdentifier, compareName, type MatchResult } from './matching.js';
import type { Profile } from './policy.js';

export const BARCODE_VERSION = 'ZOIKO_AAMVA_1';
export interface BarcodeEngine { read(mime: string, bytes: Buffer): Promise<string[] | undefined> }
export interface BarcodeDocument { slot: string; type: string; mime: string; content: string; scan: string; expiry?: string }
export interface BarcodeAssessment {
    version: typeof BARCODE_VERSION;
    status: 'MATCH' | 'MISMATCH' | 'NOT_FOUND' | 'UNAVAILABLE';
    reason: string;
    authenticity: 'NOT_ASSESSED';
    fields: MatchResult[];
}
export interface AamvaLicence { number?: string; first?: string; last?: string; dob?: string; expiry?: string; country?: string }

const output = z.object({ barcodes: z.array(z.string().max(4096)).max(5) }).strict();

/** AAMVA dates: MMDDCCYY in the US, CCYYMMDD in Canada. Returns YYYY-MM-DD, or undefined when not a real date. */
function aamvaDate(value: string | undefined, canada: boolean) {
    if (!value || !/^\d{8}$/.test(value)) return undefined;
    const [y, m, d] = canada ? [value.slice(0, 4), value.slice(4, 6), value.slice(6, 8)] : [value.slice(4, 8), value.slice(0, 2), value.slice(2, 4)];
    const iso = `${y}-${m}-${d}`;
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? undefined : iso;
}

/** Reads the licence data elements from AAMVA barcode text. Each element starts a line, the first one right after "DL". */
export function parseAamva(text: string): AamvaLicence | undefined {
    if (!/ANSI ?\d{6}/.test(text)) return undefined;
    const elements = new Map<string, string>();
    for (const line of text.split(/[\n\r]+/)) {
        const m = /(?:^|DL)(D[A-Z]{2})(.*)$/.exec(line);
        if (m?.[1] && !elements.has(m[1])) elements.set(m[1], (m[2] ?? '').trim());
    }
    const country = elements.get('DCG');
    const canada = country === 'CAN';
    // Version 1 licences give one name element: "FAMILY,FIRST,MIDDLE".
    const full = (elements.get('DAA') ?? '').split(/[,$]/).map(s => s.trim());
    const licence: AamvaLicence = {
        number: elements.get('DAQ') || undefined,
        last: elements.get('DCS') || full[0] || undefined,
        first: elements.get('DAC') || elements.get('DCT')?.split(/[ ,]/)[0] || full[1] || undefined,
        dob: aamvaDate(elements.get('DBB'), canada),
        expiry: aamvaDate(elements.get('DBA'), canada),
        country: country || undefined,
    };
    return licence.number || licence.last || licence.dob ? licence : undefined;
}

/** Only a US driving licence uploaded for a US resident's identity is checked; anything else is left alone. */
export function barcodeApplies(p: Profile, d: Pick<BarcodeDocument, 'slot' | 'type'>) {
    const [slot, subject] = d.slot.split(':');
    const person = p.people.find(x => x.id === subject);
    return slot === 'IDENTITY' && d.type === 'DRIVING_LICENSE' && Boolean(person) && (person?.residenceCountry ?? p.country) === 'US';
}

export async function assessLicenceBarcode(engine: BarcodeEngine | undefined, p: Profile, d: BarcodeDocument, today = new Date().toISOString().slice(0, 10)): Promise<BarcodeAssessment | undefined> {
    if (!barcodeApplies(p, d)) return undefined;
    const base = { version: BARCODE_VERSION as typeof BARCODE_VERSION, authenticity: 'NOT_ASSESSED' as const, fields: [] };
    if (d.scan !== 'CLEAN') return { ...base, status: 'UNAVAILABLE', reason: 'security_scan_required' };
    if (!engine) return { ...base, status: 'UNAVAILABLE', reason: 'barcode_reader_not_configured' };
    let texts: string[];
    try { texts = output.parse({ barcodes: await engine.read(d.mime, Buffer.from(d.content, 'base64')) }).barcodes; }
    catch { return { ...base, status: 'UNAVAILABLE', reason: 'barcode_reader_unavailable' }; }
    const licences = texts.map(parseAamva).filter((x): x is AamvaLicence => Boolean(x));
    if (licences.length === 0) return { ...base, status: 'NOT_FOUND', reason: 'licence_barcode_not_found' };
    // Two different licence barcodes in one upload are never resolved in the applicant's favour.
    if (new Set(licences.map(l => JSON.stringify(l))).size > 1) return { ...base, status: 'MISMATCH', reason: 'several_licence_barcodes' };
    const licence = licences[0];
    const person = p.people.find(x => x.id === d.slot.split(':')[1]);
    if (!licence || !person) return { ...base, status: 'NOT_FOUND', reason: 'licence_barcode_not_found' };
    const typed = person.nameParts ? `${person.nameParts.first} ${person.nameParts.last}` : person.name;
    const fields: MatchResult[] = [
        compareName(typed, [licence.first, licence.last].filter(Boolean).join(' '), 'name'),
        compareIdentifier('DOCUMENT_NUMBER', person.identityReference, licence.number, 'licence_number'),
        compareDate(person.dob, licence.dob, 'dob'),
    ];
    if (d.expiry) fields.push(compareDate(d.expiry, licence.expiry, 'expiry'));
    if (!licence.expiry) fields.push({ field: 'licence_valid', status: 'MISSING', reason: 'licence_expiry_not_returned' });
    else fields.push(licence.expiry >= today ? { field: 'licence_valid', status: 'MATCH', reason: 'licence_not_expired' } : { field: 'licence_valid', status: 'MISMATCH', reason: 'licence_expired' });
    const status = fields.some(f => f.status !== 'MATCH') ? 'MISMATCH' : 'MATCH';
    return { ...base, fields, status, reason: status === 'MATCH' ? 'barcode_matches_not_authenticity' : 'licence_barcode_mismatch' };
}

let running = 0;
/** Local subprocess with the OCR worker's Python (same private config); no network, no barcode text in logs. */
export function localBarcodeEngine(configFile = process.env.ONBOARDING_OCR_CONFIG_FILE): BarcodeEngine | undefined {
    if (!configFile) return undefined;
    return { async read(mime, bytes) {
        if (running >= 1) throw new Error('barcode_reader_busy');
        running++;
        let dir: string | undefined;
        try {
            const c = localOcrConfig.parse(await privateConfigFile(configFile));
            const python = await lstat(c.python); if (!python.isFile() && !python.isSymbolicLink()) return undefined;
            decode(mime, bytes.toString('base64'));
            dir = await mkdtemp(join(tmpdir(), 'zoiko-barcode-'));
            const input = join(dir, mime === 'application/pdf' ? 'input.pdf' : mime === 'image/png' ? 'input.png' : 'input.jpg');
            await writeFile(input, bytes, { mode: 0o600 });
            await writeFile(join(dir, 'request.json'), JSON.stringify({ input, output: join(dir, 'result.json') }), { mode: 0o600 });
            await promisify(execFile)(c.python, [fileURLToPath(new URL('../../scripts/ocr/barcode_worker.py', import.meta.url)), join(dir, 'request.json')], { timeout: 30000, killSignal: 'SIGKILL', maxBuffer: 65536, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, PYTHONUTF8: '1', ...(process.platform === 'win32' && process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}) } });
            const stat = await lstat(join(dir, 'result.json')); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) return undefined;
            return output.parse(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'))).barcodes;
        } catch { return undefined; } // never log subprocess output or barcode text
        finally { if (dir) await rm(dir, { recursive: true, force: true }); running--; }
    } };
}
