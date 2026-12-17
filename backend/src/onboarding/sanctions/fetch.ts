import { createHash } from 'node:crypto';
import type { SourceDefinition } from './sources.js';

export type FetchOutcome =
    | { status: 'NOT_MODIFIED' }
    | { status: 'OK'; body: Buffer; sha256: string; etag?: string; lastModified?: string };

export class ListFetchError extends Error {}

/** Generic client name: no person, project contact or account details go to publishers. */
const USER_AGENT = 'sanctions-list-refresh/1';

/**
 * Downloads one official list. HTTPS only, redirects only to the source's listed hosts,
 * a byte cap while streaming, and a timeout. Conditional headers avoid re-downloading unchanged files.
 */
export async function fetchList(def: SourceDefinition, previous: { etag?: string; lastModified?: string } = {}, transport: typeof fetch = fetch, timeoutMs = 180_000): Promise<FetchOutcome> {
    const signal = AbortSignal.timeout(timeoutMs);
    const headers: Record<string, string> = { 'user-agent': USER_AGENT, accept: 'application/xml, text/xml' };
    if (previous.etag) headers['if-none-match'] = previous.etag;
    if (previous.lastModified) headers['if-modified-since'] = previous.lastModified;
    let url = def.url;
    for (let hop = 0; hop < 4; hop++) {
        const target = new URL(url);
        if (target.protocol !== 'https:' || !def.hosts.includes(target.hostname) || target.username || target.password) throw new ListFetchError(def.source + ': download left the official hosts');
        const res = await transport(target, { headers, redirect: 'manual', signal });
        if ([301, 302, 303, 307, 308].includes(res.status)) {
            const location = res.headers.get('location');
            await res.body?.cancel();
            if (!location) throw new ListFetchError(def.source + ': redirect without a location');
            url = new URL(location, target).href;
            continue;
        }
        if (res.status === 304) { await res.body?.cancel(); return { status: 'NOT_MODIFIED' }; }
        if (res.status !== 200 || !res.body) { await res.body?.cancel(); throw new ListFetchError(def.source + ': publisher answered ' + res.status); }
        const declared = Number(res.headers.get('content-length') ?? '');
        if (Number.isFinite(declared) && declared > def.maxBytes) { await res.body.cancel(); throw new ListFetchError(def.source + ': file is larger than allowed'); }
        const chunks: Buffer[] = [];
        let size = 0;
        const reader = res.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > def.maxBytes) { await reader.cancel(); throw new ListFetchError(def.source + ': file is larger than allowed'); }
            chunks.push(Buffer.from(value));
        }
        const body = Buffer.concat(chunks);
        return { status: 'OK', body, sha256: createHash('sha256').update(body).digest('hex'), etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined };
    }
    throw new ListFetchError(def.source + ': too many redirects');
}
