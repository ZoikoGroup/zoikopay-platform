import { createHmac, timingSafeEqual } from 'node:crypto';
import { lstat, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { z } from 'zod';

/**
 * Local Windows development only (never production): Windows has no POSIX permission bits or owner ids,
 * its absolute paths start with a drive letter, and O_NOFOLLOW does not exist there. Mac, Linux and
 * production keep the strict rules unchanged.
 */
export const windowsDevelopment = (platform: string = process.platform, env: string | undefined = process.env.NODE_ENV) => platform === 'win32' && env !== 'production';
/** An absolute path: POSIX everywhere, a drive-letter path only in local Windows development. */
export const absolutePrivatePath = (path: string, windows = windowsDevelopment()) => path.startsWith('/') || (windows && /^[A-Za-z]:[\\/]/.test(path));
/** Owner-only permission bits; Windows development has none to check. */
const privateMode = (mode: number) => windowsDevelopment() || (mode & 0o077) === 0;
/** Windows ignores O_NOFOLLOW, so a link is refused before opening. */
async function refuseWindowsLink(path: string) { if (windowsDevelopment() && (await lstat(path)).isSymbolicLink()) throw new Error('Private file must not be a link'); }

/** Read only private service-owned credentials. Values must never enter API responses or logs. */
export async function privateCredential(path: string): Promise<string> {
    if (!absolutePrivatePath(path)) throw new Error('Absolute provider credential path required');
    await refuseWindowsLink(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || !privateMode(stat.mode) || (process.getuid && stat.uid !== process.getuid()) || stat.size > 8192)
            throw new Error('Provider credential must be a private service-owned regular file');
        const buffer = Buffer.alloc(8193);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > 8192) throw new Error('Provider credential exceeds limit');
        const value = buffer.subarray(0, bytesRead).toString('utf8').trim();
        if (value.length < 16 || /[\r\n]/.test(value)) throw new Error('Invalid provider credential');
        return value;
    } finally { await file.close(); }
}

/** Read a private, service-owned JSON configuration file (multi-line allowed). Same ownership and mode rules as credentials. */
export async function privateConfigFile(path: string, limit = 65536): Promise<unknown> {
    if (!absolutePrivatePath(path)) throw new Error('Absolute configuration path required');
    await refuseWindowsLink(path);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || !privateMode(stat.mode) || (process.getuid && stat.uid !== process.getuid()) || stat.size > limit)
            throw new Error('Configuration must be a private service-owned regular file');
        const buffer = Buffer.alloc(limit + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        if (bytesRead > limit) throw new Error('Configuration exceeds limit');
        return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8')) as unknown;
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

export const SUMSUB_EVENT_TYPES = [
    'applicantCreated',
    'applicantPending',
    'applicantReviewed',
    'applicantOnHold',
    'applicantActionPending',
    'applicantActionReviewed',
    'applicantActionOnHold',
    'applicantPersonalInfoChanged',
    'applicantDeleted',
    'applicantReset',
    'applicantWorkflowCompleted',
    'applicantLevelChanged',
] as const;
export type SumsubWebhookEventType = typeof SUMSUB_EVENT_TYPES[number];

const callbackSchema = z.object({
    applicantId: z.string().min(1).max(200),
    externalUserId: z.string().min(1).max(200),
    type: z.string().min(1).max(100),
    sandboxMode: z.boolean(),
    correlationId: z.string().max(200).optional(),
    reviewStatus: z.string().max(100).optional(),
    createdAtMs: z.string().max(64).optional(),
    createdAt: z.string().max(64).optional(),
    reviewResult: z.object({
        reviewAnswer: z.enum(['GREEN', 'RED']),
        reviewRejectType: z.enum(['RETRY', 'FINAL']).optional(),
        rejectLabels: z.array(z.string().max(100)).max(100).optional(),
        moderationComment: z.string().max(1000).optional(),
        clientComment: z.string().max(1000).optional(),
    }).passthrough().optional(),
}).passthrough();

/** Raised only after a valid signature, when the event is not from Sandbox mode. Callers must disable the integration. */
export class NonSandboxEventError extends Error { constructor(readonly externalUserId: string) { super('Non-sandbox provider event refused'); } }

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
    // A correctly signed event from a non-sandbox applicant means the configured credentials are not sandbox-only.
    if (parsed.sandboxMode !== true) throw new NonSandboxEventError(parsed.externalUserId);
    return { applicantId: parsed.applicantId, externalUserId: parsed.externalUserId, eventType: parsed.type,
        // A callback cannot satisfy all individual checks or establish document/evidence binding.
        outcome: 'PENDING' as const, requiresAuthoritativeRefresh: true as const,
        eventDigest: createHmac('sha256', secret).update(raw).digest('hex') };
}

export interface ParsedSumsubWebhook {
    applicantId: string;
    externalUserId: string;
    eventType: SumsubWebhookEventType;
    correlationId?: string;
    reviewStatus?: string;
    reviewAnswer?: 'GREEN' | 'RED';
    reviewRejectType?: 'RETRY' | 'FINAL';
    rejectLabels: string[];
    timestampMs: number;
    eventDigest: string;
}

/** Strict Sumsub webhook verification + documented event-type & timestamp validation for the centralized webhook endpoint. */
export function verifySumsubWebhook(raw: Buffer, headers: Record<string, string>, secret: string, now = Date.now()): ParsedSumsubWebhook {
    const base = authenticateSumsubCallback(raw, headers, secret);
    const parsed = callbackSchema.parse(JSON.parse(raw.toString('utf8')));
    if (!(SUMSUB_EVENT_TYPES as readonly string[]).includes(parsed.type)) {
        throw new Error('Unsupported Sumsub webhook event type');
    }
    const stamp = parsed.createdAtMs ?? parsed.createdAt ?? '';
    const utc = /Z$|[+-]\d\d:\d\d$/.test(stamp) ? stamp : stamp.replace(' ', 'T') + 'Z';
    const timestampMs = Date.parse(utc);
    if (!Number.isFinite(timestampMs) || timestampMs > now + 300000 || timestampMs < now - 86400000) {
        throw new Error('Sumsub webhook timestamp outside accepted window');
    }
    return {
        applicantId: base.applicantId,
        externalUserId: base.externalUserId,
        eventType: parsed.type as SumsubWebhookEventType,
        correlationId: parsed.correlationId,
        reviewStatus: parsed.reviewStatus,
        reviewAnswer: parsed.reviewResult?.reviewAnswer,
        reviewRejectType: parsed.reviewResult?.reviewRejectType,
        rejectLabels: parsed.reviewResult?.rejectLabels ?? [],
        timestampMs,
        eventDigest: base.eventDigest,
    };
}

/** Raised only after valid signature when a Trulioo callback carries Live mode against a sandbox runtime. */
export class NonSandboxTruliooEventError extends Error {
    constructor(readonly reference: string) { super('Non-sandbox Trulioo event refused'); }
}

const truliooCallbackSchema = z.object({
    TransactionID: z.string().min(1).max(128).optional(),
    TransactionRecordID: z.string().min(1).max(128).optional(),
    CustomerReferenceID: z.string().min(1).max(128).optional(),
    Status: z.string().max(64).optional(),
    VerificationType: z.string().max(32).optional(),
    UploadedDt: z.string().max(64).optional(),
    Errors: z.array(z.object({ Code: z.union([z.string(), z.number()]).optional() }).passthrough()).optional(),
    Record: z.object({
        TransactionRecordID: z.string().min(1).max(128).optional(),
        RecordStatus: z.string().max(64).optional(),
        Errors: z.array(z.object({ Code: z.union([z.string(), z.number()]).optional() }).passthrough()).optional(),
    }).passthrough().optional(),
}).passthrough();

export interface VerifiedTruliooCallback {
    transactionRecordId?: string;
    transactionId?: string;
    customerReferenceId?: string;
    status?: string;
    recordStatus?: string;
    verificationType?: string;
    timestampMs: number;
    eventDigest: string;
    rawObject: Record<string, unknown>;
}

/**
 * Trulioo Normalized API v3 webhook signature verification:
 * `x-trulioo-signature` = hex HMAC-SHA256 of the exact raw request body bytes using the shared webhook secret.
 */
export function authenticateTruliooCallback(raw: Buffer, headers: Record<string, string>, secret: string, now = Date.now()): VerifiedTruliooCallback {
    if (!raw.length || raw.length > 262144 || secret.length < 16) throw new Error('Invalid Trulioo callback');
    const supplied = (headers['x-trulioo-signature'] ?? '').trim();
    const expected = createHmac('sha256', secret).update(raw).digest();
    if (!/^[a-fA-F0-9]{64}$/.test(supplied) || !timingSafeEqual(Buffer.from(supplied, 'hex'), expected)) {
        throw new Error('Invalid Trulioo callback signature');
    }
    const rawObject = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
    const parsed = truliooCallbackSchema.parse(rawObject);
    const transactionRecordId = parsed.Record?.TransactionRecordID ?? parsed.TransactionRecordID;
    const transactionId = parsed.TransactionID;
    if (!transactionRecordId && !transactionId && !parsed.CustomerReferenceID) {
        throw new Error('Trulioo callback missing transaction reference');
    }
    if (parsed.VerificationType && parsed.VerificationType !== 'Demo') {
        throw new NonSandboxTruliooEventError(transactionRecordId ?? transactionId ?? parsed.CustomerReferenceID ?? 'unknown');
    }
    const tsHeader = headers['x-trulioo-timestamp'];
    let timestampMs = now;
    if (tsHeader) {
        const parsedTs = /^\d{10}$/.test(tsHeader) ? Number(tsHeader) * 1000 : /^\d{13}$/.test(tsHeader) ? Number(tsHeader) : Date.parse(tsHeader);
        if (!Number.isFinite(parsedTs) || Math.abs(parsedTs - now) > 300000) {
            throw new Error('Trulioo callback timestamp outside accepted window');
        }
        timestampMs = parsedTs;
    } else if (parsed.UploadedDt) {
        const parsedDt = Date.parse(parsed.UploadedDt);
        if (Number.isFinite(parsedDt)) {
            if (parsedDt > now + 300000 || parsedDt < now - 86400000) throw new Error('Trulioo callback timestamp outside accepted window');
            timestampMs = parsedDt;
        }
    }
    return {
        transactionRecordId,
        transactionId,
        customerReferenceId: parsed.CustomerReferenceID,
        status: parsed.Status,
        recordStatus: parsed.Record?.RecordStatus,
        verificationType: parsed.VerificationType,
        timestampMs,
        eventDigest: createHmac('sha256', secret).update(raw).digest('hex'),
        rawObject,
    };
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
