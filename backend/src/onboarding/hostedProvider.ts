import { z } from 'zod';
import { privateCredential, sumsubSandboxRequest } from './providerSecurity.js';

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
}).strict();
export type HostedConfiguration = z.infer<typeof hostedConfiguration>;
export interface HostedSession {
    id: string; provider: 'SUMSUB'; subject: string; externalUserId: string; binding: string; level: string;
    state: 'CREATING' | 'CAPTURE_REQUIRED' | 'PENDING' | 'COMPLETED' | 'FAILED' | 'UNKNOWN' | 'EXHAUSTED';
    createdAt: string; expiresAt: string; attempts: number; nextAttemptAt?: string; leaseUntil?: string; refreshLease?: string;
    captureUrl?: string; applicantId?: string; reviewId?: string; reviewAttempt?: string; reason?: string;
    events: { digest: string; receivedAt: string; providerAt: string }[];
}
export interface HostedGateway {
    config: HostedConfiguration;
    webhookSecret: string;
    create(externalUserId: string, level: string): Promise<string>;
    refresh(externalUserId: string, level: string): Promise<{ applicantId: string; reviewId?: string; attempt?: string; state: 'PENDING' | 'COMPLETED' | 'FAILED'; coverage: string[]; identity?: { name: string; dob?: string; documentNumber?: string; registration?: string; address?: string } }>;
}
const applicant = z.object({ info: z.record(z.string(), z.unknown()).optional(), id: z.string().regex(/^[a-f0-9]{24}$/), externalUserId: z.string(), type: z.enum(['individual', 'company']).optional() }).passthrough();
const status = z.object({ levelName: z.string(), reviewId: z.string().optional(), attemptId: z.string().optional(), reviewStatus: z.string(), reviewResult: z.object({ reviewAnswer: z.enum(['GREEN', 'RED']) }).passthrough().optional() }).passthrough();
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
            return { applicantId: person.id, reviewId: review.reviewId, attempt: review.attemptId, state, coverage: state === 'COMPLETED' ? config.coverage[level] ?? [] : [], identity };
        },
    };
}
