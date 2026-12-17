/** Trusted integration boundary. No adapter may infer PASS from format, upload or missing credentials. */
export type Outcome = 'PASSED' | 'FAILED' | 'PENDING' | 'UNAVAILABLE' | 'UNKNOWN';
export interface ProviderResult {
    outcome: Outcome;
    provider: string;
    reference?: string;
    reason: string;
    source: 'PROVIDER_SANDBOX';
    binding: string;
    checkedAt: string;
}
export interface VerificationAdapter {
    id: string;
    environment: 'sandbox';
    checks: string[];
    verify(request: {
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
export const providerDependencies = [
    { id: 'CASHFREE_SECUREID', checks: ['PAN', 'GST', 'BUSINESS', 'BANK'], status: 'UNAVAILABLE', reason: 'Authorised sandbox account, product entitlements, approved fixtures and private credentials required.' },
    { id: 'SUMSUB', checks: ['IDENTITY', 'SANCTIONS', 'OWNERSHIP', 'AUTHORITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'EDD'], status: 'UNAVAILABLE', reason: 'Authorised sandbox token, signing key, webhook secret, entitled levels and approved fictional media required.' },
    { id: 'ZOIKO_SANCTIONS', checks: ['SANCTIONS'], status: 'TEST_OPT_IN', reason: 'Self-hosted TEST screening against the official US OFAC, UK and UN sanctions lists. A possible match is reviewed by a person; nothing is rejected automatically.' },
    { id: 'CKYCR', checks: ['IDENTITY'], status: 'UNAVAILABLE', reason: 'Reporting-entity or authorised-partner access, approved contract, certificates and subject consent required.' },
];
