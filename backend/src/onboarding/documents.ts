import { clamdScan } from './clamd.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { AppError } from '../types/errors.js';
const exec = promisify(execFile);
export function decode(mime: string, base64: string) {
    if (!base64 || base64.length > 2796208 || !/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64))
        throw new AppError(400, 'VALIDATION_FAILED', 'Use a valid file up to 2 MB');
    const b = Buffer.from(base64, 'base64');
    if (!b.length || b.length > 2097152)
        throw new AppError(400, 'VALIDATION_FAILED', 'Use a nonempty file up to 2 MB');
    const ok = mime === 'application/pdf' ? b.subarray(0, 5).toString() === '%PDF-' : mime === 'image/png' ? b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : mime === 'image/jpeg' ? b.subarray(0, 3).equals(Buffer.from([255, 216, 255])) : false;
    if (!ok)
        throw new AppError(400, 'VALIDATION_FAILED', 'File signature does not match PDF, PNG or JPEG');
    if (mime === 'application/pdf' && /\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction)\b/.test(b.toString('latin1')))
        throw new AppError(400, 'VALIDATION_FAILED', 'Active PDF content is not accepted');
    return b;
}
export interface ScannerConfig { executable: string; signatureFile: string; maxSignatureAgeMs?: number }
/** Explicit signature freshness is mandatory; stale or missing engines never release quarantine. */
export async function configuredScan(config: ScannerConfig, mime: string, bytes: Buffer): Promise<'CLEAN' | 'INFECTED' | 'UNAVAILABLE'> {
    try {
        if (!config.executable.startsWith('/') || !config.signatureFile.startsWith('/')) return 'UNAVAILABLE';
        const signature = await stat(config.signatureFile);
        const age = Date.now() - signature.mtimeMs;
        const limit = config.maxSignatureAgeMs ?? 172800000;
        if (!signature.isFile() || age < -60000 || age > limit || limit <= 0 || limit > 172800000) return 'UNAVAILABLE';
    } catch { return 'UNAVAILABLE'; }
    const dir = await mkdtemp(join(tmpdir(), 'zoiko-kyc-'));
    try {
        const file = join(dir, mime === 'application/pdf' ? 'document.pdf' : mime === 'image/png' ? 'document.png' : 'document.jpg');
        await writeFile(file, bytes, { mode: 0o600 });
        try {
            await exec(config.executable, ['--no-summary', '--database=' + config.signatureFile, file], { timeout: 30000, maxBuffer: 65536 });
            return 'CLEAN';
        }
        catch (e) {
            return (e as {
                code?: unknown;
            }).code === 1 ? 'INFECTED' : 'UNAVAILABLE';
        }
    }
    finally {
        await rm(dir, { recursive: true, force: true });
    }
}
export const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export async function scan(mime: string, bytes: Buffer): Promise<'CLEAN' | 'INFECTED' | 'UNAVAILABLE'> {
    if (process.env.NODE_ENV !== 'production' && process.env.ONBOARDING_CLAMAV_HOST) return clamdScan(process.env.ONBOARDING_CLAMAV_HOST, Number(process.env.ONBOARDING_CLAMAV_PORT ?? 3310), bytes);
    return configuredScan({ executable: process.env.ONBOARDING_CLAMSCAN_PATH ?? '', signatureFile: process.env.ONBOARDING_CLAMAV_SIGNATURE_FILE ?? '' }, mime, bytes);
}
