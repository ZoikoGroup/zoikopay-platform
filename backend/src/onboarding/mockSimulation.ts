/**
 * Isolated local MOCK / SIMULATION verification providers (TEST / DEMO only).
 *
 * Security & Compliance Guardrails:
 * - Opt-in ONLY via ONBOARDING_MOCK_VERIFICATION_MODE=true in non-production environments when
 *   ONBOARDING_LIVE_VERIFICATION_AUTHORIZED is false.
 * - Makes ZERO external network calls, requires NO provider registration or external API credentials,
 *   and accepts ONLY fictional test identities, businesses, and documents.
 * - Every result carries `simulated: true` and `mode: 'MOCK_SIMULATION'` so UI and API consumers
 *   clearly display `DEMO / NOT GOVERNMENT VERIFIED`.
 * - Never activates merchant accounts or payments (`liveEnabled` remains `false`); OCR, document fraud
 *   signals, duplicate detection, country restrictions, and two-reviewer approval stay strictly enforced.
 */
import { createHmac, randomUUID } from 'node:crypto';
import {
  CashfreeError,
  CashfreeRuntime,
  cashfreeConfiguration,
  type CashfreeGateway,
} from './cashfree.js';
import {
  hostedConfiguration,
  type HostedGateway,
} from './hostedProvider.js';
import type { Repository } from './repository.js';
import type { Application } from './service.js';
import {
  TruliooError,
  TruliooRuntime,
  truliooConfiguration,
  type TruliooGateway,
} from './trulioo.js';
import { VerificationRuntime } from './verificationRuntime.js';
import { type WebhookRuntimeConfig } from './webhookConfig.js';
import type { Governance } from './verificationGate.js';
import { DEFAULT_GOVERNANCE } from './verificationGate.js';

export const MOCK_VERIFICATION_MODE = 'MOCK_SIMULATION' as const;
export const DEMO_VERIFICATION_BANNER = 'DEMO / NOT GOVERNMENT VERIFIED' as const;
export const MOCK_WEBHOOK_SECRETS = Object.freeze({
  CASHFREE_SECUREID: 'mock-sim-only-cashfree-webhook-secret-0123456789',
  SUMSUB: 'mock-sim-only-sumsub-webhook-secret-0123456789',
  TRULIOO: 'mock-sim-only-trulioo-webhook-secret-0123456789',
});

export type MockScenario =
  | 'PASSED'
  | 'FAILED'
  | 'PENDING'
  | 'REJECTED'
  | 'TIMEOUT'
  | 'MISMATCH'
  | 'RETRY_THEN_PASS'
  | 'LIVENESS_FAILED'
  | 'DOCUMENT_TAMPERED'
  | 'RESUBMISSION'
  | 'PEP_HIT'
  | 'SANCTIONS_HIT'
  | 'UNMASKED_AADHAAR'
  | 'INACTIVE'
  | 'OWNERSHIP_INCOMPLETE';

export function isMockVerificationEnabled(
  env: NodeJS.ProcessEnv = process.env,
  production = env.NODE_ENV === 'production',
): boolean {
  if (production) return false;
  if (env.ONBOARDING_LIVE_VERIFICATION_AUTHORIZED === 'true') return false;
  return env.ONBOARDING_MOCK_VERIFICATION_MODE === 'true';
}

function alterOneChar(value: string): string {
  const s = value.trim();
  if (!s) return 'X';
  const last = s.at(-1) ?? 'X';
  const replacement = last === 'X' ? 'Y' : 'X';
  return s.slice(0, -1) + replacement;
}

function toCashfreeDob(isoDob: string | undefined): string {
  if (isoDob && /^\d{4}-\d{2}-\d{2}$/.test(isoDob)) {
    return `${isoDob.slice(8, 10)}-${isoDob.slice(5, 7)}-${isoDob.slice(0, 4)}`;
  }
  return '01-01-1990';
}

function inferScenarioFromText(text: string): MockScenario | undefined {
  const upper = text.toUpperCase();
  if (upper.includes('UNMASKED')) return 'UNMASKED_AADHAAR';
  if (upper.includes('RETRY')) return 'RETRY_THEN_PASS';
  if (upper.includes('TIMEOUT')) return 'TIMEOUT';
  if (upper.includes('LIVENESS')) return 'LIVENESS_FAILED';
  if (upper.includes('TAMPER') || upper.includes('FORGERY')) return 'DOCUMENT_TAMPERED';
  if (upper.includes('RESUBMIT')) return 'RESUBMISSION';
  if (upper.includes('SANCTION')) return 'SANCTIONS_HIT';
  if (upper.includes('PEP')) return 'PEP_HIT';
  if (upper.includes('MISMATCH')) return 'MISMATCH';
  if (upper.includes('INACTIVE') || upper.includes('STRIKE') || upper.includes('CANCELLED')) return 'INACTIVE';
  if (upper.includes('REJECT')) return 'REJECTED';
  if (upper.includes('PENDING')) return 'PENDING';
  if (upper.includes('FAIL')) return 'FAILED';
  return undefined;
}

export class MockSimulationController {
  private readonly sequences = new Map<string, MockScenario[]>();
  private readonly attempts = new Map<string, number>();
  private readonly truliooRecords = new Map<string, { raw: unknown; country: string; name: string; registration: string }>();
  private defaultScenario: MockScenario = 'PASSED';

  setDefaultScenario(scenario: MockScenario) {
    this.defaultScenario = scenario;
  }

  setScenario(key: string, ...scenarios: MockScenario[]) {
    this.sequences.set(key, [...scenarios]);
    this.attempts.delete(key);
  }

  clearScenarios() {
    this.sequences.clear();
    this.attempts.clear();
  }

  nextScenario(keys: string[], hintText = ''): MockScenario {
    for (const k of keys) {
      const seq = this.sequences.get(k);
      if (seq && seq.length > 0) {
        const idx = this.attempts.get(k) ?? 0;
        this.attempts.set(k, idx + 1);
        return seq[Math.min(idx, seq.length - 1)] ?? this.defaultScenario;
      }
    }
    const inferred = inferScenarioFromText(hintText);
    if (inferred === 'RETRY_THEN_PASS') {
      const retryKey = `auto:${keys[0] ?? hintText}`;
      const idx = this.attempts.get(retryKey) ?? 0;
      this.attempts.set(retryKey, idx + 1);
      return idx === 0 ? 'TIMEOUT' : 'PASSED';
    }
    if (inferred) return inferred;
    return this.defaultScenario;
  }

  saveTruliooRecord(ref: string, record: { raw: unknown; country: string; name: string; registration: string }) {
    this.truliooRecords.set(ref, record);
  }

  getTruliooRecord(ref: string) {
    return this.truliooRecords.get(ref);
  }
}

export interface MockRepoLookup {
  tenants: () => Promise<string[]>;
  findByCheckOrSession: (id: string) => Promise<Application | undefined>;
  getApplication: (tenant: string, id: string) => Promise<Application | undefined>;
}

export function createRepoLookup(repo: Repository, knownTenants: readonly string[] = []): MockRepoLookup {
  const tenantsSet = new Set<string>(knownTenants);
  return {
    async tenants() {
      return [...tenantsSet];
    },
    async getApplication(tenant, id) {
      tenantsSet.add(tenant);
      return repo.get(tenant, id);
    },
    async findByCheckOrSession(id) {
      for (const tenant of tenantsSet) {
        const apps = await repo.list(tenant);
        const found = apps.find(
          a => a.checks.some(c => c.id === id || c.reference === id) || (a.hostedSessions ?? []).some(s => s.id === id),
        );
        if (found) return found;
      }
      return undefined;
    },
  };
}

const DEFAULT_TENANT = 'mock-sandbox-tenant';
const DEFAULT_APP_ID = '00000000-0000-4000-8000-000000000001';
const NON_IN_COUNTRIES = ['GB', 'US', 'CA', 'DE', 'FR', 'SG', 'AU', 'AE', 'MM'];

export function createMockCashfreeGateway(
  controller: MockSimulationController,
  lookup: MockRepoLookup,
  options: { tenants?: string[]; applications?: string[]; webhookSecret?: string } = {},
): CashfreeGateway {
  const config = cashfreeConfiguration.parse({
    environment: 'sandbox',
    apiVersion: '2024-12-01',
    clientIdFile: '/mock/cashfree.client-id',
    clientSecretFile: '/mock/cashfree.client-secret',
    tenants: options.tenants?.length ? options.tenants : [DEFAULT_TENANT],
    approvedFictionalApplications: options.applications?.length ? options.applications : [DEFAULT_APP_ID],
    checks: ['PAN', 'GST', 'BUSINESS', 'BANK', 'IDENTITY'],
    policyApprovalReference: 'MOCK-LOCAL-DEMO-POLICY-REF',
    ipAllowlistConfirmed: { confirmedBy: 'local-mock-simulation', confirmedAt: '2026-12-18' },
    digilocker: {
      redirectUrl: 'https://localhost.invalid/mock/digilocker/return',
      hostedOrigins: ['https://mock.cashfree.local'],
      purpose: 'Mock demo merchant identity check',
      userFlow: 'signin',
    },
  });

  return {
    config,
    webhookSecret: options.webhookSecret ?? MOCK_WEBHOOK_SECRETS.CASHFREE_SECUREID,
    mockSimulation: true,
    async request(method, path, body = {}) {
      if (method === 'POST' && path === '/pan') {
        const pan = String(body.pan ?? '');
        const name = String(body.name ?? '');
        const scenario = controller.nextScenario([`cashfree:PAN:${pan}`, 'cashfree:PAN'], `${pan} ${name}`);
        if (scenario === 'TIMEOUT') throw new CashfreeError('TRANSIENT');
        if (scenario === 'RETRY_THEN_PASS') throw new CashfreeError('TRANSIENT');
        if (scenario === 'PENDING') return { reference_id: `mock-cf-pan-${randomUUID().slice(0, 8)}`, pan, valid: true, registered_name: name };
        if (scenario === 'FAILED' || scenario === 'REJECTED') return { reference_id: `mock-cf-pan-${randomUUID().slice(0, 8)}`, pan, valid: false, pan_status: 'INVALID' };
        if (scenario === 'MISMATCH') return { reference_id: `mock-cf-pan-${randomUUID().slice(0, 8)}`, pan, valid: true, pan_status: 'VALID', registered_name: alterOneChar(name) };
        return { reference_id: `mock-cf-pan-${randomUUID().slice(0, 8)}`, pan, valid: true, pan_status: 'VALID', registered_name: name.toUpperCase() };
      }

      if (method === 'POST' && path === '/gstin') {
        const gstin = String(body.GSTIN ?? '');
        const name = String(body.business_name ?? '');
        const scenario = controller.nextScenario([`cashfree:GST:${gstin}`, 'cashfree:GST'], `${gstin} ${name}`);
        if (scenario === 'TIMEOUT' || scenario === 'RETRY_THEN_PASS') throw new CashfreeError('TRANSIENT');
        if (scenario === 'FAILED' || scenario === 'REJECTED' || scenario === 'INACTIVE') {
          return { reference_id: `mock-cf-gst-${randomUUID().slice(0, 8)}`, GSTIN: gstin, valid: true, gst_in_status: 'Cancelled', legal_name_of_business: name };
        }
        if (scenario === 'MISMATCH') {
          return { reference_id: `mock-cf-gst-${randomUUID().slice(0, 8)}`, GSTIN: gstin, valid: true, gst_in_status: 'Active', legal_name_of_business: alterOneChar(name) };
        }
        return { reference_id: `mock-cf-gst-${randomUUID().slice(0, 8)}`, GSTIN: gstin, valid: true, gst_in_status: 'Active', legal_name_of_business: name };
      }

      if (method === 'POST' && path === '/cin') {
        const cin = String(body.cin ?? '');
        const verificationId = String(body.verification_id ?? '');
        const app = await lookup.findByCheckOrSession(verificationId);
        const companyName = app?.profile.legalName ?? 'Fictional Demo Company Private Limited';
        const scenario = controller.nextScenario(
          [`cashfree:CIN:${cin}`, `cashfree:check:${verificationId}`, 'cashfree:BUSINESS'],
          `${cin} ${companyName}`,
        );
        if (scenario === 'TIMEOUT' || scenario === 'RETRY_THEN_PASS') throw new CashfreeError('TRANSIENT');
        if (scenario === 'FAILED' || scenario === 'REJECTED' || scenario === 'INACTIVE') {
          return { reference_id: `mock-cf-cin-${randomUUID().slice(0, 8)}`, cin, cin_status: 'STRIKE OFF', company_name: companyName };
        }
        if (scenario === 'MISMATCH') {
          return { reference_id: `mock-cf-cin-${randomUUID().slice(0, 8)}`, cin, cin_status: 'ACTIVE', company_name: alterOneChar(companyName) };
        }
        return { reference_id: `mock-cf-cin-${randomUUID().slice(0, 8)}`, cin, cin_status: 'ACTIVE', company_name: companyName };
      }

      if (method === 'POST' && path === '/bank-account/sync') {
        const account = String(body.bank_account ?? '');
        const name = String(body.name ?? '');
        const scenario = controller.nextScenario([`cashfree:BANK:${account}`, 'cashfree:BANK'], `${account} ${name}`);
        if (scenario === 'TIMEOUT' || scenario === 'RETRY_THEN_PASS') throw new CashfreeError('TRANSIENT');
        if (scenario === 'PENDING') return { reference_id: `mock-cf-bank-${randomUUID().slice(0, 8)}`, account_status: 'RECEIVED' };
        if (scenario === 'REJECTED' || scenario === 'FAILED') {
          return { reference_id: `mock-cf-bank-${randomUUID().slice(0, 8)}`, account_status: 'INVALID', account_status_code: 'FRAUD_ACCOUNT' };
        }
        if (scenario === 'MISMATCH') {
          return { reference_id: `mock-cf-bank-${randomUUID().slice(0, 8)}`, account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', name_at_bank: alterOneChar(name) };
        }
        return { reference_id: `mock-cf-bank-${randomUUID().slice(0, 8)}`, account_status: 'VALID', account_status_code: 'ACCOUNT_IS_VALID', name_at_bank: name };
      }

      if (method === 'POST' && path === '/digilocker') {
        const verificationId = String(body.verification_id ?? randomUUID());
        const app = await lookup.findByCheckOrSession(verificationId);
        const session = app?.hostedSessions?.find(s => s.id === verificationId);
        const person = app?.profile.people.find(p => p.id === session?.subject);
        const scenario = controller.nextScenario(
          [`cashfree:DIGILOCKER_CREATE:${verificationId}`, 'cashfree:DIGILOCKER_CREATE'],
          person?.name ?? '',
        );
        if (scenario === 'TIMEOUT') throw new CashfreeError('TRANSIENT');
        return {
          url: `https://mock.cashfree.local/digilocker/consent/${encodeURIComponent(verificationId)}`,
          status: 'PENDING',
          reference_id: `mock-cf-dl-${verificationId.slice(0, 8)}`,
        };
      }

      if (method === 'GET' && path.startsWith('/digilocker?')) {
        const verificationId = new URLSearchParams(path.split('?')[1] ?? '').get('verification_id') ?? '';
        const app = await lookup.findByCheckOrSession(verificationId);
        const session = app?.hostedSessions?.find(s => s.id === verificationId);
        const person = app?.profile.people.find(p => p.id === session?.subject);
        const scenario = controller.nextScenario(
          [`cashfree:DIGILOCKER:${verificationId}`, 'cashfree:DIGILOCKER'],
          person?.name ?? '',
        );
        if (scenario === 'TIMEOUT' || scenario === 'RETRY_THEN_PASS') throw new CashfreeError('TRANSIENT');
        if (scenario === 'PENDING') return { status: 'PENDING', reference_id: `mock-cf-dl-${verificationId.slice(0, 8)}` };
        if (scenario === 'REJECTED') return { status: 'CONSENT_DENIED', reference_id: `mock-cf-dl-${verificationId.slice(0, 8)}` };
        if (scenario === 'FAILED') return { status: 'FAILURE', reference_id: `mock-cf-dl-${verificationId.slice(0, 8)}` };
        if (scenario === 'RESUBMISSION') return { status: 'EXPIRED', reference_id: `mock-cf-dl-${verificationId.slice(0, 8)}` };
        return { status: 'AUTHENTICATED', reference_id: `mock-cf-dl-${verificationId.slice(0, 8)}` };
      }

      if (method === 'GET' && path.startsWith('/digilocker/document/AADHAAR')) {
        const verificationId = new URLSearchParams(path.split('?')[1] ?? '').get('verification_id') ?? '';
        const app = await lookup.findByCheckOrSession(verificationId);
        const session = app?.hostedSessions?.find(s => s.id === verificationId);
        const person = app?.profile.people.find(p => p.id === session?.subject);
        const name = person?.name ?? 'Fictional Person';
        const dob = toCashfreeDob(person?.dob);
        const last4 = (person?.identityReference ?? '2346').slice(-4).padStart(4, '0');
        const scenario = controller.nextScenario(
          [`cashfree:DIGILOCKER_DOC:${verificationId}`, `cashfree:DIGILOCKER:${verificationId}`, 'cashfree:DIGILOCKER'],
          `${name} ${person?.identityReference ?? ''}`,
        );
        if (scenario === 'UNMASKED_AADHAAR') {
          return { status: 'SUCCESS', uid: `12345678${last4}`, name, dob };
        }
        if (scenario === 'MISMATCH') {
          return { status: 'SUCCESS', uid: `xxxxxxxx${alterOneChar(last4)}`, name: alterOneChar(name), dob };
        }
        return { status: 'SUCCESS', uid: `xxxxxxxx${last4}`, name, dob };
      }

      throw new CashfreeError('REFUSED');
    },
  };
}

export function createMockSumsubGateway(
  controller: MockSimulationController,
  lookup: MockRepoLookup,
  options: { tenants?: string[]; applications?: string[]; webhookSecret?: string } = {},
): HostedGateway {
  const individualLevel = 'mock-individual-kyc-liveness';
  const businessLevel = 'mock-business-kyb-ubo';
  const config = hostedConfiguration.parse({
    environment: 'sandbox',
    tokenFile: '/mock/sumsub.token',
    secretFile: '/mock/sumsub.secret',
    webhookSecretFile: '/mock/sumsub.webhook-secret',
    tenants: options.tenants?.length ? options.tenants : [DEFAULT_TENANT],
    approvedFictionalApplications: options.applications?.length ? options.applications : [DEFAULT_APP_ID],
    individualLevel,
    businessLevel,
    coverage: {
      [individualLevel]: ['IDENTITY', 'DOCUMENT_AUTHENTICITY', 'ADDRESS', 'SANCTIONS'],
      [businessLevel]: ['BUSINESS', 'OWNERSHIP', 'SANCTIONS'],
    },
    policyApprovalReference: 'MOCK-LOCAL-DEMO-POLICY-REF',
    hostedOrigins: ['https://mock.sumsub.local'],
    biometricCapture: true,
    countries: NON_IN_COUNTRIES,
    sandboxConfirmation: {
      method: 'DASHBOARD_SANDBOX_MODE',
      confirmedBy: 'local-mock-simulation',
      confirmedAt: '2026-12-18',
    },
  });

  return {
    config,
    webhookSecret: options.webhookSecret ?? MOCK_WEBHOOK_SECRETS.SUMSUB,
    mockSimulation: true,
    async create(externalUserId) {
      const scenario = controller.nextScenario([`sumsub:CREATE:${externalUserId}`, 'sumsub:CREATE'], externalUserId);
      if (scenario === 'TIMEOUT') throw new Error('Mock Sumsub transient creation timeout');
      return `https://mock.sumsub.local/websdk/${encodeURIComponent(externalUserId)}`;
    },
    async refresh(externalUserId, level) {
      const [tenant, appId, sessionId] = externalUserId.split(':');
      const app = tenant && appId ? await lookup.getApplication(tenant, appId) : undefined;
      const session = app?.hostedSessions?.find(s => s.id === sessionId || s.externalUserId === externalUserId);
      const isBusiness = session?.subject === 'business' || level === businessLevel;
      const person = !isBusiness ? app?.profile.people.find(p => p.id === session?.subject) : undefined;
      const hintText = isBusiness ? app?.profile.legalName ?? '' : `${person?.name ?? ''} ${person?.identityReference ?? ''}`;
      const scenario = controller.nextScenario(
        [`sumsub:${externalUserId}`, `sumsub:${sessionId ?? ''}`, `sumsub:${session?.subject ?? ''}`, 'sumsub'],
        hintText,
      );
      if (scenario === 'TIMEOUT' || scenario === 'RETRY_THEN_PASS') {
        throw new Error('Mock Sumsub transient refresh timeout');
      }
      const applicantId = session?.applicantId ?? createHmac('sha256', 'mock-sumsub').update(externalUserId).digest('hex').slice(0, 24);
      const reviewId = `mock-rev-${applicantId.slice(0, 8)}`;
      const addr = person?.address ?? app?.profile.address;
      const addressStr = addr ? [addr.line1, addr.line2, addr.city, addr.region, addr.postal].filter(Boolean).join(' ') : '';
      const identity = isBusiness
        ? {
            name: scenario === 'MISMATCH' ? alterOneChar(app?.profile.legalName ?? 'Fictional Ltd') : (app?.profile.legalName ?? 'Fictional Ltd'),
            registration: app?.profile.registration ?? '01234567',
            address: addressStr,
          }
        : {
            name: scenario === 'MISMATCH' ? alterOneChar(person?.name ?? 'Fictional Person') : (person?.name ?? 'Fictional Person'),
            dob: person?.dob ?? '1990-01-01',
            documentNumber: person?.identityReference ?? 'MOCKDOC01',
            address: addressStr,
          };

      if (scenario === 'PENDING') {
        return { applicantId, reviewId, attempt: '1', state: 'PENDING', coverage: [], identity };
      }
      if (scenario === 'LIVENESS_FAILED') {
        return { applicantId, reviewId, attempt: '1', state: 'FAILED', coverage: [], identity, labels: ['LIVENESS_FAILED', 'FACE_MISMATCH'], rejectType: 'FINAL' };
      }
      if (scenario === 'DOCUMENT_TAMPERED') {
        return { applicantId, reviewId, attempt: '1', state: 'FAILED', coverage: [], identity, labels: ['FORGERY', 'AI_GENERATED'], rejectType: 'FINAL' };
      }
      if (scenario === 'RESUBMISSION') {
        return { applicantId, reviewId, attempt: '1', state: 'FAILED', coverage: [], identity, labels: ['PHOTOCOPY', 'BLURRY'], rejectType: 'RETRY' };
      }
      if (scenario === 'SANCTIONS_HIT') {
        return { applicantId, reviewId, attempt: '1', state: 'FAILED', coverage: config.coverage[level] ?? [], identity, labels: ['SANCTIONS'], rejectType: 'FINAL' };
      }
      if (scenario === 'PEP_HIT') {
        return { applicantId, reviewId, attempt: '1', state: 'COMPLETED', coverage: config.coverage[level] ?? [], identity, labels: ['PEP'] };
      }
      if (scenario === 'FAILED' || scenario === 'REJECTED') {
        return { applicantId, reviewId, attempt: '1', state: 'FAILED', coverage: [], identity, labels: ['DOCUMENT_EXPIRED'], rejectType: 'FINAL' };
      }
      return {
        applicantId,
        reviewId,
        attempt: '1',
        state: 'COMPLETED',
        coverage: config.coverage[level] ?? [],
        identity,
        labels: [],
      };
    },
    async linkBeneficiary() {
      // Simulated link completed in memory without external HTTP call.
    },
  };
}

export function createMockTruliooGateway(
  controller: MockSimulationController,
  lookup: MockRepoLookup,
  options: { tenants?: string[]; applications?: string[]; webhookSecret?: string } = {},
): TruliooGateway {
  const config = truliooConfiguration.parse({
    environment: 'sandbox',
    sandboxConfirmation: { confirmedBy: 'local-mock-simulation', confirmedAt: '2026-12-18' },
    region: 'eu',
    clientIdFile: '/mock/trulioo.client-id',
    clientSecretFile: '/mock/trulioo.client-secret',
    webhookSecretFile: '/mock/trulioo.webhook-secret',
    packageId: '11111111-1111-4111-8111-111111111111',
    verificationType: 'Demo',
    countries: NON_IN_COUNTRIES,
    tenants: options.tenants?.length ? options.tenants : [DEFAULT_TENANT],
    approvedFictionalApplications: options.applications?.length ? options.applications : [DEFAULT_APP_ID],
    policyApprovalReference: 'MOCK-LOCAL-DEMO-POLICY-REF',
    ownershipCountries: ['GB', 'US', 'CA', 'DE', 'SG'],
    fieldApprovals: [],
  });

  const buildPayload = async (
    txRecordId: string,
    country: string,
    name: string,
    registration: string,
    customerRef: string,
    includeUbo: boolean,
  ) => {
    const scenario = controller.nextScenario(
      [`trulioo:${txRecordId}`, `trulioo:${customerRef}`, `trulioo:${registration}`, 'trulioo'],
      `${name} ${registration}`,
    );
    if (scenario === 'TIMEOUT' || scenario === 'RETRY_THEN_PASS') {
      throw new TruliooError('TRANSIENT');
    }

    const app = customerRef ? await lookup.findByCheckOrSession(customerRef) : undefined;
    const isMismatch = scenario === 'MISMATCH';
    const isFail = scenario === 'FAILED' || scenario === 'REJECTED';
    const isInactive = scenario === 'INACTIVE' || scenario === 'PENDING';
    const returnedName = isMismatch ? alterOneChar(name) : name;
    const returnedReg = registration;
    const recordStatus = isFail ? 'nomatch' : 'match';
    const fieldStatus = isFail ? 'nomatch' : 'match';
    const businessStatus = isInactive ? 'inactive' : 'active';

    const owners = app && includeUbo && scenario !== 'OWNERSHIP_INCOMPLETE'
      ? app.profile.people
        .filter(p => p.ownership >= 25 || p.roles.includes('OWNER'))
        .map((p, idx) => ({
          UniqueId: `mock-owner-${idx + 1}`,
          FullName: p.name,
          BusinessEntityType: 'Individual',
          BeneficiaryType: 'Beneficial Owner',
          DirectOwnershipPercentage: p.ownership,
        }))
      : [];

    const datasourceResults: Record<string, unknown>[] = [
      {
        DatasourceName: 'Mock Registry Source',
        DatasourceFields: [
          { FieldName: 'BusinessName', Status: fieldStatus },
          { FieldName: 'BusinessRegistrationNumber', Status: fieldStatus },
        ],
        AppendedFields: [
          { FieldName: 'BusinessName', Data: returnedName },
          { FieldName: 'BusinessRegistrationNumber', Data: returnedReg },
          { FieldName: 'BusinessStatus', Data: businessStatus },
        ],
        Errors: [],
      },
    ];

    if (includeUbo && scenario !== 'OWNERSHIP_INCOMPLETE') {
      const totalPct = owners.reduce((sum, o) => sum + o.DirectOwnershipPercentage, 0);
      datasourceResults.push({
        DatasourceName: 'UBO Discovery',
        DatasourceFields: [
          { FieldName: 'BusinessName', Status: 'match' },
          { FieldName: 'BusinessRegistrationNumber', Status: 'match' },
        ],
        AppendedFields: [
          {
            FieldName: 'CompanyOwnershipHierarchy',
            Data: {
              Ownerships: [
                {
                  UniqueId: 'mock-root-business',
                  FullName: returnedName,
                  BusinessEntityType: 'Business',
                  BeneficiaryType: 'Root Business',
                },
                ...owners,
              ],
              OwnershipSummary: {
                UnknownsCount: 0,
                TotalAllocatedOwnershipPercentage: totalPct === 100 ? 100 : totalPct,
              },
            },
          },
        ],
        Errors: [],
      });
    }

    return {
      TransactionID: `mock-tr-tx-${txRecordId.slice(-8)}`,
      Record: {
        TransactionRecordID: txRecordId,
        RecordStatus: recordStatus,
        DatasourceResults: datasourceResults,
        Errors: [],
      },
      CountryCode: country,
      Errors: [],
    };
  };

  return {
    config,
    webhookSecret: options.webhookSecret ?? MOCK_WEBHOOK_SECRETS.TRULIOO,
    mockSimulation: true,
    async request(method, path, body = {}) {
      if (method === 'POST' && path === '/v3/business/verify') {
        const fields = (body.BusinessDataFields as Record<string, unknown> | undefined) ?? {};
        const name = String(fields.BusinessName ?? '');
        const registration = String(fields.BusinessRegistrationNumber ?? '');
        const country = String(body.CountryCode ?? 'GB');
        const customerRef = String(body.CustomerReferenceID ?? '');
        const includeUbo = Boolean(fields.UBODiscovery);
        const txRecordId = `mock-tr-${randomUUID().slice(0, 12)}`;
        const raw = await buildPayload(txRecordId, country, name, registration, customerRef, includeUbo);
        controller.saveTruliooRecord(txRecordId, { raw, country, name, registration });
        return raw;
      }

      if (method === 'GET' && path.startsWith('/v3/verifications/transactionrecord/')) {
        const txRecordId = decodeURIComponent(path.replace('/v3/verifications/transactionrecord/', ''));
        const existing = controller.getTruliooRecord(txRecordId);
        if (existing) {
          const refreshed = await buildPayload(txRecordId, existing.country, existing.name, existing.registration, '', true);
          controller.saveTruliooRecord(txRecordId, { ...existing, raw: refreshed });
          return refreshed;
        }
        const app = await lookup.findByCheckOrSession(txRecordId);
        if (!app) throw new TruliooError('REFUSED');
        return buildPayload(
          txRecordId,
          app.profile.country,
          app.profile.legalName,
          app.profile.registration,
          app.checks.find(c => c.reference === txRecordId)?.id ?? '',
          true,
        );
      }

      throw new TruliooError('REFUSED');
    },
  };
}

export interface MockVerificationSuite {
  controller: MockSimulationController;
  cashfree: CashfreeRuntime;
  sumsub: VerificationRuntime;
  trulioo: TruliooRuntime;
  webhookConfig: WebhookRuntimeConfig;
  mode: typeof MOCK_VERIFICATION_MODE;
  disclaimer: typeof DEMO_VERIFICATION_BANNER;
}

/**
 * Create a full, isolated, in-process mock verification runtime suite for Cashfree, Sumsub, and Trulioo.
 * Makes ZERO external network calls and never touches production or real credentials.
 */
export function createMockVerificationSuite(
  repo: Repository,
  options: {
    tenants?: string[];
    applications?: string[];
    now?: () => number;
    governance?: Governance;
    configured?: (p: 'SUMSUB' | 'CASHFREE_SECUREID' | 'TRULIOO' | 'VERIFF' | 'CKYCR') => boolean;
  } = {},
): MockVerificationSuite {
  const controller = new MockSimulationController();
  const lookup = createRepoLookup(repo, options.tenants);
  const now = options.now ?? (() => Date.now());
  const governance = options.governance ?? DEFAULT_GOVERNANCE;

  const cashfreeGw = createMockCashfreeGateway(controller, lookup, options);
  const sumsubGw = createMockSumsubGateway(controller, lookup, options);
  const truliooGw = createMockTruliooGateway(controller, lookup, options);

  const cashfree = new CashfreeRuntime(repo, undefined, cashfreeGw, now, governance);
  const sumsub = new VerificationRuntime(repo, undefined, sumsubGw, now, governance);
  const trulioo = new TruliooRuntime(repo, undefined, truliooGw, now, governance, options.configured);

  const webhookConfig: WebhookRuntimeConfig = {
    environment: 'sandbox',
    liveAuthorized: false,
    providers: {
      SUMSUB: {
        provider: 'SUMSUB',
        environment: 'sandbox',
        enabled: true,
        configured: true,
        webhookSecret: MOCK_WEBHOOK_SECRETS.SUMSUB,
        reason: 'Mock simulation webhook secret active (DEMO / NOT GOVERNMENT VERIFIED).',
      },
      TRULIOO: {
        provider: 'TRULIOO',
        environment: 'sandbox',
        enabled: true,
        configured: true,
        webhookSecret: MOCK_WEBHOOK_SECRETS.TRULIOO,
        reason: 'Mock simulation webhook secret active (DEMO / NOT GOVERNMENT VERIFIED).',
      },
      CASHFREE_SECUREID: {
        provider: 'CASHFREE_SECUREID',
        environment: 'sandbox',
        enabled: true,
        configured: true,
        webhookSecret: MOCK_WEBHOOK_SECRETS.CASHFREE_SECUREID,
        reason: 'Mock simulation webhook secret active (DEMO / NOT GOVERNMENT VERIFIED).',
      },
    },
  };

  return {
    controller,
    cashfree,
    sumsub,
    trulioo,
    webhookConfig,
    mode: MOCK_VERIFICATION_MODE,
    disclaimer: DEMO_VERIFICATION_BANNER,
  };
}

/** Helpers to sign simulated provider webhook payloads with local mock HMAC secrets (zero external calls). */
export function signMockCashfreeWebhook(payload: object, secret = MOCK_WEBHOOK_SECRETS.CASHFREE_SECUREID, tsMs = Date.now()) {
  const raw = Buffer.from(JSON.stringify(payload));
  const ts = String(tsMs);
  return {
    raw,
    headers: {
      'x-webhook-timestamp': ts,
      'x-webhook-signature': createHmac('sha256', secret).update(Buffer.concat([Buffer.from(ts), raw])).digest('base64'),
    },
  };
}

export function signMockSumsubWebhook(payload: object, secret = MOCK_WEBHOOK_SECRETS.SUMSUB) {
  const raw = Buffer.from(JSON.stringify(payload));
  return {
    raw,
    headers: {
      'x-payload-digest-alg': 'HMAC_SHA256_HEX',
      'x-payload-digest': createHmac('sha256', secret).update(raw).digest('hex'),
    },
  };
}

export function signMockTruliooWebhook(payload: object, secret = MOCK_WEBHOOK_SECRETS.TRULIOO, tsMs = Date.now()) {
  const raw = Buffer.from(JSON.stringify(payload));
  return {
    raw,
    headers: {
      'x-trulioo-timestamp': String(tsMs),
      'x-trulioo-signature': createHmac('sha256', secret).update(raw).digest('hex'),
    },
  };
}
