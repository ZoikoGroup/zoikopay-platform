import { createHmac, timingSafeEqual } from 'node:crypto';
import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { z } from 'zod';

/** Read only private service-owned credentials. Values must never enter API responses or logs. */
export async function privateCredential(path: string): Promise<string> {
    if (!path.startsWith('/')) throw new Error('Absolute provider credential path required');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid()) || stat.size > 8192)
            throw new Error('Provider credential must be a private service-owned regular file');
        const buffer = Buffer.alloc(8193);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > 8192) throw new Error('Provider credential exceeds limit');
        const value = buffer.subarray(0, bytesRead).toString('utf8').trim();
        if (value.length < 16 || /[\r\n]/.test(value)) throw new Error('Invalid provider credential');
        return value;
    } finally { await file.close(); }
}

/** Sumsub signs the exact timestamp + uppercase method + path/query + raw body. */
export function sumsubHeaders(token: string, secret: string, method: string, path: string, body = '', now = Date.now()) {
    if (!token.startsWith('sbx:') || secret.length < 16 || !path.startsWith('/resources/') || /[\r\n#]/.test(path))
        throw new Error('Sandbox token and valid resource path required');
    const timestamp = String(Math.floor(now / 1000));
    return {
        'Content-Type': 'application/json',
        'X-App-Token': token,
        'X-App-Access-Ts': timestamp,
        'X-App-Access-Sig': createHmac('sha256', secret).update(timestamp + method.toUpperCase() + path + body).digest('hex'),
    };
}

const callbackSchema = z.object({
    applicantId: z.string().min(1).max(200),
    externalUserId: z.string().min(1).max(200),
    type: z.string().min(1).max(100),
    sandboxMode: z.literal(true),
    reviewStatus: z.string().max(100).optional(),
    reviewResult: z.object({ reviewAnswer: z.enum(['GREEN', 'RED']) }).passthrough().optional(),
}).passthrough();

/** Authentication is not authorization: caller must bind applicantId to a persisted job and inquire current status. */
export function authenticateSumsubCallback(raw: Buffer, headers: Record<string, string>, secret: string) {
    if (!raw.length || raw.length > 262144 || secret.length < 16) throw new Error('Invalid callback');
    const algorithm = headers['x-payload-digest-alg'];
    const hash = algorithm === 'HMAC_SHA256_HEX' ? 'sha256' : algorithm === 'HMAC_SHA512_HEX' ? 'sha512' : undefined;
    if (!hash) throw new Error('Unsupported callback signature algorithm');
    const supplied = headers['x-payload-digest'] ?? '';
    const expected = createHmac(hash, secret).update(raw).digest();
    if (!/^[a-fA-F0-9]+$/.test(supplied) || supplied.length !== expected.length * 2 || !timingSafeEqual(Buffer.from(supplied, 'hex'), expected))
        throw new Error('Invalid callback signature');
    const parsed = callbackSchema.parse(JSON.parse(raw.toString('utf8')));
    return { applicantId: parsed.applicantId, externalUserId: parsed.externalUserId, eventType: parsed.type,
        // A callback cannot satisfy all individual checks or establish document/evidence binding.
        outcome: 'PENDING' as const, requiresAuthoritativeRefresh: true as const,
        eventDigest: createHmac('sha256', secret).update(raw).digest('hex') };
}

/** Strict transport: fixed host, no redirect credential disclosure, bounded response, timeout; no blind POST retries. */
export async function sumsubSandboxRequest(token: string, secret: string, method: 'GET' | 'POST', path: string, body = '', transport: typeof fetch = fetch) {
    const response = await transport('https://api.sumsub.com' + path, {
        method, headers: sumsubHeaders(token, secret, method, path, body),
        ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(response.status === 429 || response.status >= 500 ? 'Provider temporarily unavailable; reconcile before retry' : 'Provider request refused');
    if (!response.body) throw new Error('Provider response missing');
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let length = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > 262144) throw new Error('Provider response too large');
            chunks.push(Buffer.from(value));
        }
    } finally { await reader.cancel(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}
