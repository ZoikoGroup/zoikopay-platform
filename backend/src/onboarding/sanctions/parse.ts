import { XMLParser } from 'fast-xml-parser';
import type { DobFact, EntryKind, ListEntry, ListName, ListSource, ParsedList } from './types.js';

/** Element names that can repeat in each official format; everything else is a single value. */
const repeated = new Set([
    // OFAC SDN.XML / CONSOLIDATED.XML
    'sdnEntry', 'aka', 'program', 'dateOfBirthItem',
    // UK Sanctions List XML
    'Designation', 'Name', 'DOB',
    // UN consolidated XML
    'INDIVIDUAL', 'ENTITY', 'INDIVIDUAL_ALIAS', 'ENTITY_ALIAS', 'INDIVIDUAL_DATE_OF_BIRTH', 'VALUE',
]);

type Node = Record<string, unknown>;
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

export class ListFormatError extends Error {}

/** Strict UTF-8, no DTDs or custom entities (they could expand or reach outside the file). */
function load(bytes: Buffer | string): Node {
    const xml = typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new ListFormatError('DTDs and entity declarations are not accepted');
    const parser = new XMLParser({
        ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false,
        trimValues: true, ignoreDeclaration: true, processEntities: true,
        // Decodes numeric character references (&#233;) as XML requires; DTD entities are refused above.
        htmlEntities: true,
        isArray: (name, _path, _leaf, isAttribute) => !isAttribute && repeated.has(name),
    });
    const doc = parser.parse(xml) as unknown;
    if (!doc || typeof doc !== 'object') throw new ListFormatError('Not an XML document');
    return doc as Node;
}

const node = (v: unknown): Node => (v && typeof v === 'object' && !Array.isArray(v) ? v as Node : {});
const list = (v: unknown): Node[] => (Array.isArray(v) ? v : v === undefined || v === '' ? [] : [v]).map(node);
const text = (v: unknown): string => {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number') return String(v);
    if (v && typeof v === 'object' && '#text' in v) return text((v as Node)['#text']);
    return '';
};
const texts = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map(text).filter(Boolean);
const join = (...parts: string[]) => parts.map(p => p.trim()).filter(Boolean).join(' ');

function year(value: number): number | undefined { return Number.isInteger(value) && value >= 1850 && value <= 2100 ? value : undefined; }
function date(y: number, m: number, d: number): DobFact | undefined {
    const yy = year(y);
    if (!yy || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
    return { kind: 'DATE', year: yy, month: m, day: d };
}

/** OFAC: "12 Jan 1970", "Jan 1970", "1970", "circa 1970", "1968 to 1970", "12 Jan 1968 to 12 Jan 1970". */
export function ofacDob(raw: string): DobFact | undefined {
    const value = raw.trim().replace(/\s+/g, ' ');
    const range = /^(.+?) to (.+)$/i.exec(value);
    if (range) {
        const a = ofacDob(range[1] ?? ''), b = ofacDob(range[2] ?? '');
        if (!a || !b) return undefined;
        const from = 'from' in a ? a.from : a.year, to = 'to' in b ? b.to : b.year;
        return from <= to ? { kind: 'RANGE', from, to } : undefined;
    }
    const circa = /^circa (.+)$/i.exec(value);
    if (circa) {
        const inner = ofacDob(circa[1] ?? '');
        return inner && 'year' in inner ? { kind: 'YEAR', year: inner.year, approximate: true } : undefined;
    }
    let m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(value);
    if (m) { const month = months.indexOf((m[2] ?? '').toLowerCase()) + 1; return month ? date(Number(m[3]), month, Number(m[1])) : undefined; }
    m = /^([A-Za-z]{3}) (\d{4})$/.exec(value);
    if (m) { const month = months.indexOf((m[1] ?? '').toLowerCase()) + 1, y = year(Number(m[2])); return month && y ? { kind: 'MONTH', year: y, month } : undefined; }
    m = /^(\d{4})$/.exec(value);
    if (m) { const y = year(Number(m[1])); return y ? { kind: 'YEAR', year: y, approximate: false } : undefined; }
    return undefined;
}

/** UK: "dd/mm/yyyy" with unknown parts written as dd or mm (format guide: "dd/mm/1970"), or a bare year. */
export function ukDob(raw: string): DobFact | undefined {
    const value = raw.trim();
    let m = /^(\d{4})$/.exec(value);
    if (m) { const y = year(Number(m[1])); return y ? { kind: 'YEAR', year: y, approximate: false } : undefined; }
    m = /^(\d{2}|dd)\/(\d{2}|mm)\/(\d{4})$/i.exec(value);
    if (!m) return undefined;
    const [, d, mo, y] = m;
    if (/^mm$/i.test(mo ?? '')) { const yy = year(Number(y)); return yy ? { kind: 'YEAR', year: yy, approximate: false } : undefined; }
    if (/^dd$/i.test(d ?? '')) { const yy = year(Number(y)), month = Number(mo); return yy && month >= 1 && month <= 12 ? { kind: 'MONTH', year: yy, month } : undefined; }
    return date(Number(y), Number(mo), Number(d));
}

/** UN: TYPE_OF_DATE EXACT (DATE or YEAR), APPROXIMATELY (YEAR), BETWEEN (FROM_YEAR..TO_YEAR). Notes alone are not dates. */
export function unDob(item: Node): DobFact | undefined {
    const type = text(item.TYPE_OF_DATE).toUpperCase();
    const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(item.DATE));
    if (full) return date(Number(full[1]), Number(full[2]), Number(full[3]));
    if (type === 'BETWEEN') {
        const from = year(Number(text(item.FROM_YEAR))), to = year(Number(text(item.TO_YEAR)));
        return from && to && from <= to ? { kind: 'RANGE', from, to } : undefined;
    }
    const y = year(Number(text(item.YEAR)));
    return y ? { kind: 'YEAR', year: y, approximate: type === 'APPROXIMATELY' } : undefined;
}

function entry(source: ListSource, uid: string, kind: EntryKind, names: ListName[], dobs: (DobFact | undefined)[], programs: string[]): ListEntry {
    const seen = new Set<string>();
    const unique = names.filter(n => n.full && !seen.has(n.type + '\u0000' + n.full) && Boolean(seen.add(n.type + '\u0000' + n.full)));
    if (!uid || !unique.length) throw new ListFormatError(source + ' entry without an identifier or a name');
    const facts = dobs.filter((d): d is DobFact => Boolean(d));
    const dedup = [...new Map(facts.map(d => [JSON.stringify(d), d])).values()];
    return { source, uid, kind, names: unique, dobs: dedup, programs: [...new Set(programs.filter(Boolean))] };
}

const ofacKinds: Record<string, EntryKind> = { individual: 'INDIVIDUAL', entity: 'ENTITY', vessel: 'VESSEL', aircraft: 'AIRCRAFT' };

/** OFAC SDN.XML and CONSOLIDATED.XML share one schema (sanctionslistservice.ofac.treas.gov .../exports/XML.xsd). */
export function parseOfac(bytes: Buffer | string, source: 'OFAC_SDN' | 'OFAC_CONS'): ParsedList {
    const root = node(load(bytes).sdnList);
    const info = node(root.publshInformation);
    const rows = list(root.sdnEntry);
    const declared = Number(text(info.Record_Count));
    if (!Number.isInteger(declared) || declared !== rows.length) throw new ListFormatError('OFAC record count does not match the file');
    const entries = rows.map(r => {
        const kind = ofacKinds[text(r.sdnType).toLowerCase()];
        if (!kind) throw new ListFormatError('Unknown OFAC entry type');
        const names: ListName[] = [{ full: join(text(r.firstName), text(r.lastName)), type: 'PRIMARY', weak: false }];
        for (const aka of list(node(r.akaList).aka)) names.push({ full: join(text(aka.firstName), text(aka.lastName)), type: 'ALIAS', weak: text(aka.category).toLowerCase() === 'weak' });
        const dobs = list(node(r.dateOfBirthList).dateOfBirthItem).map(d => ofacDob(text(d.dateOfBirth)));
        return entry(source, text(r.uid), kind, names, dobs, texts(node(r.programList).program));
    });
    return { source, entries, published: text(info.Publish_Date) || undefined };
}

const ukKinds: Record<string, EntryKind> = { individual: 'INDIVIDUAL', entity: 'ENTITY', ship: 'VESSEL' };
const ukNameTypes: Record<string, ListName['type']> = { 'primary name': 'PRIMARY', 'primary name variation': 'VARIATION', alias: 'ALIAS' };

/** UK Sanctions List XML: Name1-Name5 are given names, Name6 is the surname or the entity/ship name. */
export function parseUk(bytes: Buffer | string): ParsedList {
    const root = node(load(bytes).Designations);
    const rows = list(root.Designation);
    if (!rows.length) throw new ListFormatError('UK list has no designations');
    const entries = rows.map(r => {
        const kind = ukKinds[text(r.IndividualEntityShip).toLowerCase()];
        if (!kind) throw new ListFormatError('Unknown UK designation type');
        const names = list(node(r.Names).Name).map(n => ({
            full: join(text(n.Name1), text(n.Name2), text(n.Name3), text(n.Name4), text(n.Name5), text(n.Name6)),
            type: ukNameTypes[text(n.NameType).toLowerCase()] ?? 'ALIAS',
            weak: /low quality/i.test(text(n.AliasStrength)),
        }));
        const dobs = texts(node(node(node(r.IndividualDetails).Individual).DOBs).DOB).map(ukDob);
        return entry('UK', text(r.UniqueID), kind, names, dobs, [text(r.RegimeName)]);
    });
    return { source: 'UK', entries, published: text(root.DateGenerated) || undefined };
}

/** UN Security Council consolidated XML (scsanctions.un.org/sc-sanctions.xsd). */
export function parseUn(bytes: Buffer | string): ParsedList {
    const root = node(load(bytes).CONSOLIDATED_LIST);
    const people = list(node(root.INDIVIDUALS).INDIVIDUAL), bodies = list(node(root.ENTITIES).ENTITY);
    if (!people.length && !bodies.length) throw new ListFormatError('UN list has no entries');
    const uid = (r: Node) => text(r.REFERENCE_NUMBER) || text(r.DATAID);
    const entries = [
        ...people.map(r => entry('UN', uid(r), 'INDIVIDUAL', [
            { full: join(text(r.FIRST_NAME), text(r.SECOND_NAME), text(r.THIRD_NAME), text(r.FOURTH_NAME)), type: 'PRIMARY', weak: false },
            ...list(r.INDIVIDUAL_ALIAS).map(a => ({ full: text(a.ALIAS_NAME), type: 'ALIAS' as const, weak: text(a.QUALITY).toLowerCase() === 'low' })),
        ], list(r.INDIVIDUAL_DATE_OF_BIRTH).map(unDob), [text(r.UN_LIST_TYPE)])),
        ...bodies.map(r => entry('UN', uid(r), 'ENTITY', [
            { full: text(r.FIRST_NAME), type: 'PRIMARY', weak: false },
            ...list(r.ENTITY_ALIAS).map(a => ({ full: text(a.ALIAS_NAME), type: 'ALIAS' as const, weak: text(a.QUALITY).toLowerCase() === 'low' })),
        ], [], [text(r.UN_LIST_TYPE)])),
    ];
    return { source: 'UN', entries, published: text(root['@_dateGenerated']) || undefined };
}

export function parseList(source: ListSource, bytes: Buffer | string): ParsedList {
    if (source === 'UK') return parseUk(bytes);
    if (source === 'UN') return parseUn(bytes);
    return parseOfac(bytes, source);
}
