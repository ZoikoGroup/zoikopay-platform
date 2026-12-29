import type { MatchResult } from './matching.js';
import type { StructureResult } from './verificationEvidence.js';
import { PROVIDERS } from './verificationCoverage.js';
/** Trusted integration boundary. No adapter may infer PASS from format, upload or missing credentials. */
export type Outcome = 'PASSED' | 'FAILED' | 'PENDING' | 'UNAVAILABLE' | 'UNKNOWN';
export interface ProviderResult {
    outcome: Outcome;
    provider: string;
    reference?: string;
    reason: string;
    source: 'PROVIDER_SANDBOX';
    simulated?: boolean;
    mode?: 'SANDBOX' | 'MOCK_SIMULATION';
    binding: string;
    checkedAt: string;
    /** Per-field comparison results; sanitised before storage. */
    matches?: MatchResult[];
    /** Ownership structure from a registry beneficial-owner source returned with this result. */
    structure?: StructureResult;
}
export interface VerificationAdapter {
    id: string;
    environment: 'sandbox';
    checks: string[];
    /** True when a lookup is read-only and may be repeated after an uncertain response instead of inquiring. */
    repeatable?: boolean;
    verify(request: {
        /** Values the provider must check, built from the bound application. Never logged or stored by adapters. */
        input?: Readonly<Record<string, string>>;
        reference: string;
        binding: string;
        check: string;
        subject: string;
        testDataOnly: true;
        consent: {
            version: number;
            expiresAt: string;
        };
    }): Promise<ProviderResult>;
    inquire(reference: string): Promise<ProviderResult>;
    /** Signature validation must use raw bytes, constant-time comparison and the provider's actual contract. */
    verifyCallback(raw: Buffer, headers: Record<string, string>): ProviderResult;
}
/** Derived from the coverage registry. UNAVAILABLE until authorised sandbox credentials are configured; never PASS. */
export const providerDependencies = Object.values(PROVIDERS).map(p => ({
    id: p.id, checks: p.checks, status: 'UNAVAILABLE' as const, configuration: p.status,
    reason: p.status === 'DEFERRED' ? 'Deferred: ' + p.blockers[0] : 'Not configured: authorised sandbox credentials (' + p.credentials.join(', ') + '), entitlements and approved test data required.',
}));
/**
 * Screening ZoikoPay runs itself, so not a vendor in the coverage registry: the self-hosted TEST
 * sanctions check (OPEN_QUESTIONS Q44, sanctions screening). Opt-in, and a possible match goes to a person.
 */
export const selfHostedScreeners = [
    { id: 'ZOIKO_SANCTIONS', checks: ['SANCTIONS'], status: 'TEST_OPT_IN', reason: 'Self-hosted TEST screening against the official US OFAC, UK and UN sanctions lists. A possible match is reviewed by a person; nothing is rejected automatically.' },
    { id: 'ZOIKO_COMPANIES_HOUSE', checks: ['BUSINESS'], status: 'TEST_OPT_IN', reason: 'TEST business check for UK companies against the free Companies House register (company number, active, registered name). Anything else is reviewed by a person; nothing is rejected automatically.' },
    { id: 'ZOIKO_ADDRESS', checks: ['ADDRESS'], status: 'TEST_OPT_IN', reason: 'Self-hosted TEST address check for US (US Census Bureau geocoder) and UK (postcodes.io) applications. No match is reviewed by a person; nothing is rejected automatically.' },
];
