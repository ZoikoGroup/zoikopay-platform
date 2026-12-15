import { it, expect } from 'vitest';
import { configuredScan } from '../src/onboarding/documents.js';
import { mkdtemp, writeFile, utimes, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('keeps evidence quarantined without configured scanner', async () => {
    expect(await configuredScan({ executable: '', signatureFile: '' }, 'application/pdf', Buffer.from('%PDF-'))).toBe('UNAVAILABLE');
});
it('rejects stale signatures without executing scanner', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kyc-scanner-test-'));
    try {
        const file = join(dir, 'daily.cvd'); await writeFile(file, 'fictional');
        await utimes(file, new Date(0), new Date(0));
        expect(await configuredScan({ executable: '/nonexistent/scanner', signatureFile: file }, 'application/pdf', Buffer.from('%PDF-'))).toBe('UNAVAILABLE');
    } finally { await rm(dir, { recursive: true }); }
});
it('does not treat executable failure as a clean result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kyc-scanner-test-'));
    try {
        const file = join(dir, 'daily.cvd'); await writeFile(file, 'fictional');
        expect(await configuredScan({ executable: '/nonexistent/scanner', signatureFile: file }, 'application/pdf', Buffer.from('%PDF-'))).toBe('UNAVAILABLE');
    } finally { await rm(dir, { recursive: true }); }
});
