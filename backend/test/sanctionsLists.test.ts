import { describe, expect, it } from 'vitest';
import { fetchList, ListFetchError } from '../src/onboarding/sanctions/fetch.js';
import { ListFormatError, ofacDob, parseList, parseOfac, parseUk, parseUn, ukDob, unDob } from '../src/onboarding/sanctions/parse.js';
import { diff, SanctionsLists } from '../src/onboarding/sanctions/lists.js';
import { SOURCES } from '../src/onboarding/sanctions/sources.js';
import { fakePublisher, fixture, fixtureSources, MemorySnapshotStore } from './sanctionsHelpers.js';

/** Q44 commit 1: official list download, parsing and storage. Fixtures use invented names only. */
describe('parsing the official formats', () => {
    it('reads OFAC SDN entries, aliases (strong and weak) and partial dates of birth', () => {
        const list = parseOfac(fixture('OFAC_SDN'), 'OFAC_SDN');
        expect(list.published).toBe('12/16/2026');
        expect(list.entries.map(e => [e.uid, e.kind])).toEqual([['900001', 'INDIVIDUAL'], ['900002', 'INDIVIDUAL'], ['900003', 'ENTITY'], ['900004', 'VESSEL']]);
        const person = list.entries[0]!;
        expect(person.names).toEqual([
            { full: 'Torvald QUENBRIDGE', type: 'PRIMARY', weak: false },
            { full: 'Torvold QUENBRIGE', type: 'ALIAS', weak: false },
            { full: 'TORVO', type: 'ALIAS', weak: true },
        ]);
        expect(person.dobs).toEqual([{ kind: 'DATE', year: 1971, month: 3, day: 14 }, { kind: 'YEAR', year: 1972, approximate: true }]);
        expect(list.entries[1]!.dobs).toEqual([{ kind: 'RANGE', from: 1966, to: 1968 }, { kind: 'MONTH', year: 1967, month: 9 }]);
        expect(person.programs).toEqual(['FICTIONAL-A']);
    });
    it('reads the OFAC non-SDN file with the same schema', () => {
        const list = parseList('OFAC_CONS', fixture('OFAC_CONS'));
        expect(list.entries).toHaveLength(2);
        expect(list.entries[0]!.dobs).toEqual([{ kind: 'RANGE', from: 1980, to: 1981 }]);
    });
    it('reads the UK list: Name1-5 given names, Name6 surname or entity name, name types, partial dates', () => {
        const list = parseUk(fixture('UK'));
        expect(list.entries.map(e => e.kind)).toEqual(['INDIVIDUAL', 'INDIVIDUAL', 'ENTITY', 'VESSEL']);
        expect(list.entries[0]!.names).toEqual([
            { full: 'Zéphirine OKONKWELE-DRAASMA', type: 'PRIMARY', weak: false },
            { full: 'Zephirine OKONKWELE DRAASMA', type: 'VARIATION', weak: false },
            { full: 'Zéphi DRAASMA', type: 'ALIAS', weak: true },
        ]);
        expect(list.entries[0]!.dobs).toEqual([{ kind: 'YEAR', year: 1975, approximate: false }, { kind: 'MONTH', year: 1976, month: 4 }, { kind: 'DATE', year: 1976, month: 4, day: 22 }]);
        expect(list.entries[1]!.names[0]!.full).toBe('Abd al Rahman VARDANEK');
    });
    it('reads the UN list: individuals and entities, alias quality, exact/between/approximate dates; notes alone are not dates', () => {
        const list = parseUn(fixture('UN'));
        expect(list.published).toBe('2026-12-17T00:00:03.694Z');
        const [person, second, body] = list.entries;
        expect(person!.uid).toBe('FIi.001');
        expect(person!.names).toEqual([
            { full: 'HALVORSK DREVLIN TAMSK', type: 'PRIMARY', weak: false },
            { full: 'Halvor Drevlin', type: 'ALIAS', weak: false },
            { full: 'Uncle Tamsk', type: 'ALIAS', weak: true },
        ]);
        expect(person!.dobs).toEqual([{ kind: 'DATE', year: 1978, month: 4, day: 28 }, { kind: 'RANGE', from: 1973, to: 1974 }]);
        expect(second!.dobs).toEqual([{ kind: 'YEAR', year: 1962, approximate: true }]);
        expect(body).toMatchObject({ kind: 'ENTITY', uid: 'FIe.001', names: [{ full: 'OSTRAVA-KELL RELIEF FRONT' }, { full: 'OKRF' }] });
    });
    it('refuses DTDs, entity declarations, invalid UTF-8 and an OFAC count that does not match', () => {
        const xml = fixture('OFAC_SDN').toString('utf8');
        expect(() => parseOfac('<!DOCTYPE x [<!ENTITY a "b">]>' + xml, 'OFAC_SDN')).toThrow(ListFormatError);
        expect(() => parseOfac(xml.replace('<Record_Count>4<', '<Record_Count>5<'), 'OFAC_SDN')).toThrow('record count');
        expect(() => parseUk(Buffer.from([0x3c, 0xff, 0xfe, 0x3e]))).toThrow();
        expect(() => parseUk('<Designations></Designations>')).toThrow('no designations');
        expect(() => parseUn('<CONSOLIDATED_LIST/>')).toThrow('no entries');
    });
    it('parses each publisher’s date-of-birth wording', () => {
        expect(ofacDob('12 Jan 1970')).toEqual({ kind: 'DATE', year: 1970, month: 1, day: 12 });
        expect(ofacDob('circa 12 Jan 1970')).toEqual({ kind: 'YEAR', year: 1970, approximate: true });
        expect(ofacDob('Jan 1968 to Jan 1970')).toEqual({ kind: 'RANGE', from: 1968, to: 1970 });
        expect(ofacDob('1970 to 1968')).toBeUndefined();
        expect(ofacDob('unknown')).toBeUndefined();
        expect(ukDob('dd/mm/1970')).toEqual({ kind: 'YEAR', year: 1970, approximate: false });
        expect(ukDob('31/02/1970')).toEqual({ kind: 'DATE', year: 1970, month: 2, day: 31 });
        expect(ukDob('12/13/1970')).toBeUndefined();
        expect(ukDob('01/01/19yy')).toBeUndefined();
        expect(unDob({ TYPE_OF_DATE: 'EXACT', YEAR: '1801' })).toBeUndefined();
    });
});

describe('downloading from the publishers', () => {
    const def = fixtureSources().UK;
    const ok = (body = 'x', headers: Record<string, string> = {}) => new Response(body, { status: 200, headers });
    it('follows redirects only to the listed HTTPS hosts and sends conditional headers', async () => {
        const seen: string[] = [];
        const transport = (async (url: URL, init: RequestInit) => {
            seen.push(String(url) + ' ' + JSON.stringify(init.headers));
            return String(url).includes('/files/') ? ok('<x/>', { etag: '"e"' }) : new Response(null, { status: 302, headers: { location: 'https://lists.fixture.invalid/files/uk.xml?sig=secret' } });
        }) as unknown as typeof fetch;
        const out = await fetchList(def, { etag: '"old"' }, transport);
        expect(out).toMatchObject({ status: 'OK', etag: '"e"' });
        expect(seen[0]).toContain('if-none-match');
        expect(seen[0]).not.toMatch(/zoiko|@/i);
    });
    it('refuses a redirect to another host, plain HTTP, oversized files and redirect loops', async () => {
        const to = (location: string) => (async () => new Response(null, { status: 302, headers: { location } })) as unknown as typeof fetch;
        await expect(fetchList(def, {}, to('https://elsewhere.invalid/uk.xml'))).rejects.toThrow(ListFetchError);
        await expect(fetchList(def, {}, to('http://lists.fixture.invalid/uk.xml'))).rejects.toThrow('official hosts');
        await expect(fetchList(def, {}, to('https://lists.fixture.invalid/again'))).rejects.toThrow('too many redirects');
        const small = { ...def, maxBytes: 10 };
        await expect(fetchList(small, {}, (async () => ok('x'.repeat(11), { 'content-length': '11' })) as unknown as typeof fetch)).rejects.toThrow('larger');
        await expect(fetchList(small, {}, (async () => ok('x'.repeat(11))) as unknown as typeof fetch)).rejects.toThrow('larger');
        await expect(fetchList(def, {}, (async () => new Response('no', { status: 503 })) as unknown as typeof fetch)).rejects.toThrow('503');
    });
    it('reports not-modified', async () => {
        expect(await fetchList(def, {}, (async () => new Response(null, { status: 304 })) as unknown as typeof fetch)).toEqual({ status: 'NOT_MODIFIED' });
    });
    it('uses the confirmed official addresses', () => {
        expect(SOURCES.UK.url).toBe('https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml');
        expect(SOURCES.OFAC_SDN.url).toBe('https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML');
        expect(SOURCES.OFAC_CONS.url).toBe('https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/CONSOLIDATED.XML');
        expect(SOURCES.UN.url).toBe('https://scsanctions.un.org/resources/xml/en/consolidated.xml');
        for (const s of Object.values(SOURCES)) expect(s.hosts).toContain(new URL(s.url).hostname);
    });
});

describe('keeping the lists current', () => {
    function setup(overrides: Parameters<typeof fakePublisher>[0] = {}) {
        let clock = Date.parse('2026-12-17T10:00:00Z');
        const store = new MemorySnapshotStore(() => clock);
        const publisher = fakePublisher(overrides);
        const lists = new SanctionsLists(store, { sources: fixtureSources(), transport: publisher.transport, now: () => clock });
        return { store, publisher, lists, advance: (h: number) => { clock += h * 3_600_000; } };
    }
    it('activates all four lists, then confirms them unchanged on the next refresh', async () => {
        const s = setup();
        const changes: string[] = [];
        s.lists.onChange(c => { changes.push(...c.map(x => x.source)); });
        expect((await s.lists.refreshAll()).map(r => r.status)).toEqual(['ACTIVATED', 'ACTIVATED', 'ACTIVATED', 'ACTIVATED']);
        expect(changes).toEqual(['OFAC_SDN', 'OFAC_CONS', 'UK', 'UN']);
        expect(s.lists.fresh()).toBe(true);
        s.advance(30);
        expect((await s.lists.refreshAll()).map(r => r.status)).toEqual(['UNCHANGED', 'UNCHANGED', 'UNCHANGED', 'UNCHANGED']);
        expect(s.publisher.calls.at(-1)?.headers['if-none-match']).toBeDefined();
        s.advance(30);
        expect(s.lists.fresh()).toBe(true);
        expect(changes).toHaveLength(4);
    });
    it('goes stale after 36 hours without the publisher confirming every list', async () => {
        const s = setup();
        await s.lists.refreshAll();
        s.advance(36.01);
        expect(s.lists.fresh()).toBe(false);
        expect(s.lists.status().every(x => !x.fresh)).toBe(true);
    });
    it('is not fresh while any one list is missing', async () => {
        const s = setup({ UN: () => new Response('down', { status: 503 }) });
        const results = await s.lists.refreshAll();
        expect(results.find(r => r.source === 'UN')).toMatchObject({ status: 'FETCH_FAILED' });
        expect(s.lists.fresh()).toBe(false);
        expect(s.store.logs.some(l => l.event === 'FETCH_FAILED' && l.source === 'UN')).toBe(true);
    });
    it('keeps the active snapshot when a new file is unreadable or implausibly small', async () => {
        const s = setup();
        await s.lists.refreshAll();
        const before = s.lists.snapshot('OFAC_SDN')!.meta.id;
        const tiny = fixture('OFAC_SDN').toString('utf8').replace(/<sdnEntry>[\s\S]*<\/sdnEntry>/, '<sdnEntry><uid>1</uid><lastName>FICTIONAL ONLY</lastName><sdnType>Entity</sdnType></sdnEntry>').replace('<Record_Count>4<', '<Record_Count>1<');
        const s2 = new SanctionsLists(s.store, { sources: fixtureSources(), transport: fakePublisher({ OFAC_SDN: Buffer.from(tiny), UK: Buffer.from('<Designations/>') }).transport });
        await s2.load();
        const results = await s2.refreshAll();
        expect(results.find(r => r.source === 'OFAC_SDN')).toMatchObject({ status: 'REJECTED', reason: expect.stringContaining('only 1 entries') });
        expect(results.find(r => r.source === 'UK')).toMatchObject({ status: 'REJECTED' });
        expect(s2.snapshot('OFAC_SDN')!.meta.id).toBe(before);
        expect(s.store.rows.filter(r => r.status === 'ACTIVE')).toHaveLength(4);
    });
    it('refuses a list that shrinks below 80% of the active one, and tells no listener', async () => {
        const s = setup();
        await s.lists.refreshAll();
        const shrunk = fixture('UN').toString('utf8').replace(/<ENTITIES>[\s\S]*<\/ENTITIES>/, '<ENTITIES/>');
        const next = new SanctionsLists(s.store, { sources: fixtureSources(), transport: fakePublisher({ UN: Buffer.from(shrunk) }).transport });
        await next.load();
        const seen: unknown[] = [];
        next.onChange(c => { seen.push(...c); });
        expect((await next.refreshAll()).find(r => r.source === 'UN')).toMatchObject({ status: 'REJECTED', reason: 'only 2 entries (at least 3 expected)' });
        expect(seen).toEqual([]);
    });
    it('compares entries by publisher identifier and content', () => {
        const before = parseList('UN', fixture('UN')).entries;
        const after = parseList('UN', Buffer.from(fixture('UN').toString('utf8').replace('<YEAR>1962</YEAR>', '<YEAR>1963</YEAR>').replace(/<ENTITIES>[\s\S]*<\/ENTITIES>/, '<ENTITIES/>'))).entries;
        const d = diff(before, after);
        expect(d.changed.map(e => e.uid)).toEqual(['FIi.002']);
        expect(d.removed).toEqual(['FIe.001']);
        expect(diff([], before).changed).toHaveLength(3);
    });
    it('activates a changed list and hands the difference to listeners', async () => {
        const s = setup();
        await s.lists.refreshAll();
        const changed = fixture('UN').toString('utf8').replace('<YEAR>1962</YEAR>', '<YEAR>1963</YEAR>');
        const next = new SanctionsLists(s.store, { sources: fixtureSources(), transport: fakePublisher({ UN: Buffer.from(changed) }).transport });
        await next.load();
        const seen: { source: string; changed: string[]; removed: string[] }[] = [];
        next.onChange(c => { seen.push(...c.map(x => ({ source: x.source, changed: x.changed.map(e => e.uid), removed: x.removed }))); });
        await next.refreshAll();
        expect(seen).toEqual([{ source: 'UN', changed: ['FIi.002'], removed: [] }]);
        expect(s.store.rows.filter(r => r.source === 'UN').map(r => r.status)).toEqual(['SUPERSEDED', 'ACTIVE']);
    });
    it('imports an official file obtained by hand with the same checks', async () => {
        const s = setup();
        expect(await s.lists.importFile('UK', fixture('UK'))).toMatchObject({ status: 'ACTIVATED' });
        expect(await s.lists.importFile('UK', Buffer.from('<not-a-list/>'))).toMatchObject({ status: 'REJECTED' });
        expect(s.store.logs.find(l => l.event === 'ACTIVATED')?.detail).toMatchObject({ origin: 'local-file' });
    });
    it('never logs a publisher redirect address (they can carry signed tokens)', async () => {
        const s = setup({ OFAC_SDN: () => new Response(null, { status: 302, headers: { location: 'https://other.invalid/x?sig=SECRET' } }) });
        await s.lists.refreshAll();
        expect(JSON.stringify(s.store.logs)).not.toContain('SECRET');
    });
});
