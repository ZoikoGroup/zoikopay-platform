import { z } from 'zod';
import { countries } from './countries.js';
import { privateCredential, sumsubSandboxRequest } from './providerSecurity.js';

const iso = z.string().refine(c => countries.some(x => x.code === c), 'Unknown country');
const level = z.string().min(1).max(100);

export const hostedConfiguration = z.object({
    environment: z.literal('sandbox'),
    tokenFile: z.string().startsWith('/'), secretFile: z.string().startsWith('/'), webhookSecretFile: z.string().startsWith('/'),
    tenants: z.array(z.string().regex(/^[\w-]{1,100}$/)).min(1),
    approvedFictionalApplications: z.array(z.uuid()).min(1),
    individualLevel: z.string().min(1).max(100), businessLevel: z.string().min(1).max(100),
    // Provider contract/level coverage must be reviewed before a level can satisfy any check.
    // Empty coverage is permitted and deliberately cannot establish verification success.
    coverage: z.record(z.string(), z.array(z.enum(['IDENTITY', 'BUSINESS', 'ADDRESS', 'OWNERSHIP', 'AUTHORITY', 'SANCTIONS', 'DOCUMENT_AUTHENTICITY', 'EDD']))),
    policyApprovalReference: z.string().min(10).max(200),
    hostedOrigins: z.array(z.string().url()).min(1),
    biometricCapture: z.boolean(),
    /** Countries whose levels are approved for this account. Owner decision D2: never India. */
    countries: z.array(iso).min(1).max(249).refine(list => !list.includes('IN'), 'Sumsub is disabled for Indian merchants until legal and compliance approval'),
    /** Country-specific levels; countries without an entry use individualLevel/businessLevel. */
    countryLevels: z.record(iso, z.object({ individual: level, business: level }).strict()).optional(),
    /**
     * Sumsub does not publish a sandbox token prefix. The 'sbx:' prefix check is kept as a necessary condition, and an
     * operator must also record that the token was created with the dashboard Sandbox mode switch. A signed callback
     * whose sandboxMode is not true disables the runtime (see VerificationRuntime).
     */
    sandboxConfirmation: z.object({ method: z.literal('DASHBOARD_SANDBOX_MODE'), confirmedBy: z.string().min(3).max(100), confirmedAt: z.iso.date() }).strict(),
}).strict().refine(c => !c.countryLevels || Object.keys(c.countryLevels).every(k => c.countries.includes(k)), 'Country levels need an approved country');
export type HostedConfiguration = z.infer<typeof hostedConfiguration>;
export type ScreeningResult = 'CLEAR' | 'HIT' | 'UNKNOWN' | 'PENDING';
export interface Screening { sanctions: ScreeningResult; pep: ScreeningResult; adverseMedia: ScreeningResult }
/** Sumsub beneficiary types (documented link-beneficiary endpoint). */
export type BeneficiaryType = 'ubo' | 'shareholder' | 'representative' | 'director';
export function levelsFor(config: HostedConfiguration, country: string) {
    return config.countryLevels?.[country] ?? { individual: config.individualLevel, business: config.businessLevel };
}
/**
 * Separate screening results from documented rejectLabels. A GREEN answer clears screening only for a level whose
 * reviewed coverage includes SANCTIONS; otherwise the result is UNKNOWN (no screening was configured or proven).
 */
export function screeningFrom(state: 'PENDING' | 'COMPLETED' | 'FAILED', labels: readonly string[], screened: boolean): Screening {
    if (state === 'PENDING') return { sanctions: 'PENDING', pep: 'PENDING', adverseMedia: 'PENDING' };
    const one = (label: string): ScreeningResult => labels.includes(label) ? 'HIT' : state === 'COMPLETED' && screened ? 'CLEAR' : 'UNKNOWN';
    return { sanctions: one('SANCTIONS'), pep: one('PEP'), adverseMedia: one('ADVERSE_MEDIA') };
}
export interface HostedSession {
    id: string; provider: 'SUMSUB' | 'CASHFREE_DIGILOCKER' | 'VERIFF'; subject: string; externalUserId: string; binding: string; level: string;
    state: 'CREATING' | 'CAPTURE_REQUIRED' | 'PENDING' | 'COMPLETED' | 'FAILED' | 'UNKNOWN' | 'EXHAUSTED';
    createdAt: string; expiresAt: string; attempts: number; nextAttemptAt?: string; leaseUntil?: string; refreshLease?: string;
    captureUrl?: string; applicantId?: string; reviewId?: string; reviewAttempt?: string; reason?: string;
    country?: string; screening?: Screening; rejectType?: 'RETRY' | 'FINAL';
    simulated?: boolean; mode?: 'SANDBOX' | 'MOCK_SIMULATION';
    /** Person sessions linked to the business applicant as beneficiaries. */
    linked?: { applicantId: string; types: BeneficiaryType[]; shareSize?: number; at: string };
    events: { digest: string; receivedAt: string; providerAt: string }[];
}
export interface HostedGateway {
    config: HostedConfiguration;
    webhookSecret: string;
    mockSimulation?: boolean;
    create(externalUserId: string, level: string): Promise<string>;
    refresh(externalUserId: string, level: string): Promise<{ applicantId: string; reviewId?: string; attempt?: string; state: 'PENDING' | 'COMPLETED' | 'FAILED'; coverage: string[]; identity?: { name: string; dob?: string; documentNumber?: string; registration?: string; address?: string }; labels?: string[]; rejectType?: 'RETRY' | 'FINAL' }>;
    /** POST /resources/applicants/{companyApplicantId}/fixedInfo/companyInfo/beneficiaries */
    linkBeneficiary(companyApplicantId: string, applicantId: string, types: BeneficiaryType[], shareSize?: number): Promise<void>;
}
const applicant = z.object({ info: z.record(z.string(), z.unknown()).optional(), id: z.string().regex(/^[a-f0-9]{24}$/), externalUserId: z.string(), type: z.enum(['individual', 'company']).optional() }).passthrough();
const status = z.object({ levelName: z.string(), reviewId: z.string().optional(), attemptId: z.string().optional(), reviewStatus: z.string(), reviewResult: z.object({ reviewAnswer: z.enum(['GREEN', 'RED']), rejectLabels: z.array(z.string().max(100)).max(100).optional(), reviewRejectType: z.enum(['RETRY', 'FINAL']).optional() }).passthrough().optional() }).passthrough();
const applicantId = /^[a-f0-9]{24}$/;
export async function loadHostedGateway(path: string, transport: typeof fetch = fetch): Promise<HostedGateway> {
    const config = hostedConfiguration.parse(JSON.parse(await privateCredential(path)));
    for (const origin of config.hostedOrigins) {
        const u = new URL(origin);
        if (u.protocol !== 'https:' || u.origin !== origin || u.username || u.password || !(u.hostname === 'sumsub.com' || u.hostname.endsWith('.sumsub.com'))) throw new Error('Provider-owned HTTPS hosted origin required');
    }
    const [token, secret, webhookSecret] = await Promise.all([privateCredential(config.tokenFile), privateCredential(config.secretFile), privateCredential(config.webhookSecretFile)]);
    if (!token.startsWith('sbx:')) throw new Error('Sandbox provider token required');
    const call = (method: 'GET' | 'POST', resource: string, body = '') => sumsubSandboxRequest(token, secret, method, resource, body, transport);
    return {
        config, webhookSecret,
        async create(externalUserId, level) {
            const value = z.object({ url: z.string().url() }).parse(await call('POST', '/resources/sdkIntegrations/levels/-/websdkLink', JSON.stringify({ userId: externalUserId, levelName: level, ttlInSecs: 600 })));
            const url = new URL(value.url);
            if (!config.hostedOrigins.includes(url.origin) || url.username || url.password || url.protocol !== 'https:') throw new Error('Untrusted hosted redirect');
            return value.url;
        },
        async refresh(externalUserId, level) {
            const person = applicant.parse(await call('GET', '/resources/applicants/-;externalUserId=' + encodeURIComponent(externalUserId) + '/one'));
            if (person.externalUserId !== externalUserId) throw new Error('Provider applicant binding mismatch');
            const review = status.parse(await call('GET', '/resources/applicants/' + person.id + '/status'));
            if (review.levelName !== level) throw new Error('Provider level changed; reapproval required');
            const complete = review.reviewStatus === 'completed';
            const state = complete && review.reviewResult?.reviewAnswer === 'GREEN' ? 'COMPLETED' : complete && review.reviewResult?.reviewAnswer === 'RED' ? 'FAILED' : 'PENDING';
            const info = person.info ?? {}, company = z.object({ companyName: z.string(), registrationNumber: z.string().optional(), legalAddress: z.string().optional() }).passthrough().safeParse(info.companyInfo);
            const individual = z.object({ firstName: z.string(), lastName: z.string(), dob: z.string().optional(), idDocs: z.array(z.object({ number: z.string().optional() }).passthrough()).optional() }).passthrough().safeParse(info);
            const identity = company.success ? { name: company.data.companyName, registration: company.data.registrationNumber, address: company.data.legalAddress } : individual.success ? { name: individual.data.firstName + ' ' + individual.data.lastName, dob: individual.data.dob, documentNumber: individual.data.idDocs?.[0]?.number } : undefined;
            const labels = state === 'FAILED' ? review.reviewResult?.rejectLabels ?? [] : [];
            return { applicantId: person.id, reviewId: review.reviewId, attempt: review.attemptId, state, coverage: state === 'COMPLETED' ? config.coverage[level] ?? [] : [], identity, labels, rejectType: state === 'FAILED' ? review.reviewResult?.reviewRejectType : undefined };
        },
        async linkBeneficiary(companyApplicantId, personApplicantId, types, shareSize) {
            if (!applicantId.test(companyApplicantId) || !applicantId.test(personApplicantId) || !types.length) throw new Error('Invalid beneficiary link');
            if (shareSize !== undefined && !(shareSize > 0 && shareSize <= 100)) throw new Error('Invalid share size');
            await call('POST', '/resources/applicants/' + companyApplicantId + '/fixedInfo/companyInfo/beneficiaries', JSON.stringify({ applicantId: personApplicantId, types, ...(shareSize !== undefined ? { shareSize } : {}) }));
        },
    };
}
