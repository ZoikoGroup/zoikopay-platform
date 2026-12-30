/**
 * Configurable country-by-country verification engine (TEST / Sandbox).
 *
 * Unifies:
 * - Country collection policies (`countryConfig.ts` / `countryRegistry.ts`)
 * - Provider routing & entitlement gates (`verificationCoverage3.ts` / `verificationGate.ts`)
 * - Official government/company registry adapters (`officialRegistries.ts`)
 * - Sanctions screening adapters
 *
 * Strict invariants:
 * - Unsupported countries remain draft-only (`submissionAllowed: false`).
 * - Blocked jurisdictions (`KP`, `IR`, or any `BLOCK_VERIFICATION` restriction) remain blocked.
 * - Unavailable or unconfigured live verification is ALWAYS reported as `PENDING` or `NOT_VERIFIED`, NEVER `VERIFIED`.
 * - Zero secrets, zero live external calls by default, and zero payment/production activation.
 */
import { countries } from './countries.js';
import { countryConfig } from './countryConfig.js';
import { VERIFIED } from './countryRegistry.js';
import { OFFICIAL_REGISTRIES, type RegistryAdapter, type RegistryLookupResult } from './officialRegistries.js';
import { requiredChecks, type CheckKind } from './verificationCoverage.js';
import { PROVIDERS_3, routePlan, type ProviderId3 } from './verificationCoverage3.js';
import { DEFAULT_GOVERNANCE, type Governance } from './verificationGate.js';
import { statusOf, providerOf } from './verificationStatus.js';
import type { MatchResult } from './matching.js';
import { manualResultValid, type Application } from './service.js';
import { supportsVerification } from './policy.js';

export const ENGINE_CHECK_STATUSES = [
  'VERIFIED',
  'PENDING',
  'NOT_VERIFIED',
  'MISMATCH',
  'FAILED',
  'MANUAL_REVIEW',
  'BLOCKED',
] as const;
export type EngineCheckStatus = typeof ENGINE_CHECK_STATUSES[number];

export interface SanctionsHit {
  id: string;
  list: 'OFAC_SDN' | 'UN_CONSOLIDATED' | 'EU_SANCTIONS' | 'IN_UAPA' | 'PEP' | 'ADVERSE_MEDIA';
  score: number;
  entityType: 'INDIVIDUAL' | 'ORGANISATION';
  reason: string;
}

export interface SanctionsScreeningResult {
  outcome: 'CLEAR' | 'POTENTIAL_MATCH' | 'CONFIRMED_HIT' | 'UNAVAILABLE' | 'UNKNOWN';
  provider: string;
  reference?: string;
  checkedAt: string;
  binding: string;
  reason: string;
  matches?: MatchResult[];
  hits?: SanctionsHit[];
}

export interface SanctionsScreeningAdapter {
  readonly id: string;
  readonly environment: 'sandbox';
  screen(input: {
    subject: string;
    subjectType: 'INDIVIDUAL' | 'ORGANISATION';
    name: string;
    country: string;
    dob?: string;
    reference: string;
    binding: string;
    consent: { version: number; expiresAt: string };
    testDataOnly: true;
  }): Promise<SanctionsScreeningResult>;
}

export interface CountryEngineOverride {
  submissionApproved?: boolean;
  authorizedProviders?: ProviderId3[];
  regulatoryApprovalReference?: string;
}

export interface VerificationEngineOptions {
  governance?: Governance;
  countryOverrides?: Readonly<Record<string, CountryEngineOverride>>;
  registryAdapters?: ReadonlyMap<string, RegistryAdapter>;
  sanctionsAdapters?: ReadonlyMap<string, SanctionsScreeningAdapter>;
}

export interface CountryReadinessEntry {
  country: string;
  label: string;
  basis: 'COUNTRY_POLICY' | 'VERIFIED_OVERLAY' | 'FATF_BASELINE';
  restrictionLevel: string | null;
  submissionAllowed: boolean;
  draftOnly: boolean;
  collectionSupported: boolean;
  requiredChecks: CheckKind[];
  implementedFeatures: string[];
  configuredProviders: ProviderId3[];
  plannedProviders: ProviderId3[];
  missingProviderCredentials: { provider: ProviderId3; credentials: string[] }[];
  officialRegistry: {
    register: string;
    operator: string;
    status: 'CONFIGURED' | 'NOT_CONFIGURED';
  } | null;
  sanctionsAdapterConfigured: boolean;
  requiredRegulatoryApprovals: string[];
  outstandingTests: string[];
}

export interface EngineCheckEvaluation {
  slot: string;
  kind: string;
  status: EngineCheckStatus;
  rawStatus: string;
  provider: string | null;
  reason: string;
  liveVerificationAvailable: boolean;
}

const INDIA_REGISTRIES = {
  register: 'Income Tax e-Filing / GSTN / MCA V3 Portal & APIs',
  operator: 'CBDT / GSTN / Ministry of Corporate Affairs (India)',
};

const REGULATORY_REQUIREMENTS: Record<string, string[]> = {
  IN: [
    'RBI Payment Aggregator (PA) & Master Direction — Know Your Customer (KYC) compliance sign-off',
    'Authorized Protean/NSDL or GSP/MCA V3 API & NPCI bank penny-drop / Account Aggregator entitlement',
    'Authorized India sanctions/PEP screening provider approval (OFAC/UN/UAPA)',
  ],
  US: [
    'FinCEN CDD Rule & CIP compliance policy approval',
    'Authorized Sumsub/Veriff/Trulioo US account entitlement and IRS TIN/EIN matching authorization',
    'US state MSB / sponsor-bank program sign-off',
  ],
  GB: [
    'UK FCA Money Laundering Regulations (MLRs) & Companies House PSC discrepancy reporting procedure',
    'Authorized Companies House API key + Sumsub/Veriff/Trulioo UK entitlement',
  ],
  CA: [
    'FINTRAC RPAA / PCMLTFA compliance policy approval',
    'Authorized Canadian business/credit-bureau & bank ownership provider entitlement',
  ],
};

function defaultRegulatoryApprovals(country: string, basis: CountryReadinessEntry['basis'], restricted?: string): string[] {
  if (restricted === 'BLOCK_VERIFICATION') {
    return ['Verification prohibited under FATF countermeasures / sanctions restriction (BLOCK_VERIFICATION).'];
  }
  const explicit = REGULATORY_REQUIREMENTS[country];
  if (explicit) return explicit;
  return [
    `Local AML/KYC legal & compliance policy approval (${basis} collection only)`,
    'Sponsor bank / acquirer & data-residency approval for this jurisdiction',
    'Approved provider coverage & entitlement configuration',
  ];
}

function defaultOutstandingTests(
  country: string,
  submissionAllowed: boolean,
  hasRegistry: boolean,
  hasProviders: boolean,
  hasSanctions: boolean,
): string[] {
  const out: string[] = [];
  if (!submissionAllowed) {
    out.push(`Country-specific submission & EDD policy tests once ${country} policy is approved`);
  }
  if (!hasProviders) {
    out.push(`Live provider sandbox credential validation, callback signature verification, and mismatch/retry tests for ${country}`);
  }
  if (!hasRegistry) {
    out.push(`Live authorized official company-registry API integration tests for ${country}`);
  }
  if (country === 'IN') {
    out.push('Live NPCI / authorized bank account ownership (penny-drop / Account Aggregator) integration test');
  } else {
    out.push(`Authorized domestic bank-account ownership verification tests for ${country}`);
  }
  if (!hasSanctions) {
    out.push(`Live authorized sanctions, PEP, and adverse-media screening integration tests for ${country}`);
  }
  return out;
}

export class ConfigurableVerificationEngine {
  private readonly governance: Governance;
  private readonly overrides: Readonly<Record<string, CountryEngineOverride>>;
  private readonly registryAdapters: ReadonlyMap<string, RegistryAdapter>;
  private readonly sanctionsAdapters: ReadonlyMap<string, SanctionsScreeningAdapter>;

  constructor(options: VerificationEngineOptions = {}) {
    this.governance = options.governance ?? DEFAULT_GOVERNANCE;
    this.overrides = options.countryOverrides ?? {};
    this.registryAdapters = options.registryAdapters ?? new Map();
    this.sanctionsAdapters = options.sanctionsAdapters ?? new Map();
  }

  hasRegistryAdapter(country: string): boolean {
    const adapter = this.registryAdapters.get(country);
    return Boolean(adapter && adapter.country === country && adapter.environment === 'sandbox');
  }

  hasSanctionsAdapter(): boolean {
    return this.sanctionsAdapters.size > 0;
  }

  listSanctionsAdapters(): string[] {
    return [...this.sanctionsAdapters.keys()];
  }

  isSubmissionAllowed(profileOrCountry: Application['profile'] | string): boolean {
    if (typeof profileOrCountry !== 'string') {
      const code = profileOrCountry.country;
      if (this.governance.restrictions[code]?.level === 'BLOCK_VERIFICATION') return false;
      if (supportsVerification(profileOrCountry)) return true;
      return Boolean(this.overrides[code]?.submissionApproved);
    }
    if (this.governance.restrictions[profileOrCountry]?.level === 'BLOCK_VERIFICATION') return false;
    return profileOrCountry === 'IN' || Boolean(this.overrides[profileOrCountry]?.submissionApproved);
  }

  /**
   * Normalizes any check status so unavailable, unconfigured, or unapproved live verification
   * is strictly `PENDING` or `NOT_VERIFIED` — NEVER `VERIFIED`.
   */
  normalizeEngineStatus(app: Application, check: Application['checks'][number], configured: (p: ProviderId3) => boolean): EngineCheckEvaluation {
    if (this.governance.restrictions[app.profile.country]?.level === 'BLOCK_VERIFICATION') {
      return {
        slot: check.slot,
        kind: check.kind,
        status: 'BLOCKED',
        rawStatus: 'BLOCKED',
        provider: providerOf(app, check) ?? null,
        reason: 'jurisdiction_blocked',
        liveVerificationAvailable: false,
      };
    }

    const authoritative =
      check.state === 'PASSED'
      && check.binding === app.binding
      && !check.simulated
      && check.mode !== 'MOCK_SIMULATION'
      && (check.source === 'PROVIDER_SANDBOX' ? Boolean(check.reference) : manualResultValid(app, check, this.governance));

    const raw = statusOf(app, check, authoritative, configured, this.governance);
    const provider = providerOf(app, check) ?? null;

    if (check.simulated || check.mode === 'MOCK_SIMULATION') {
      return {
        slot: check.slot,
        kind: check.kind,
        status: 'NOT_VERIFIED',
        rawStatus: raw,
        provider,
        reason: 'simulated_not_live_verified',
        liveVerificationAvailable: false,
      };
    }

    let status: EngineCheckStatus;
    switch (raw) {
      case 'VERIFIED':
        status = authoritative ? 'VERIFIED' : 'PENDING';
        break;
      case 'PENDING':
      case 'NEEDS_RESUBMISSION':
      case 'PROVIDER_UNAVAILABLE':
        status = 'PENDING';
        break;
      case 'MANUAL_REVIEW':
        status = 'MANUAL_REVIEW';
        break;
      case 'MISMATCH':
        status = 'MISMATCH';
        break;
      case 'FAILED':
        status = 'FAILED';
        break;
      case 'NOT_CONFIGURED':
      case 'NOT_SUPPORTED':
      default:
        status = 'NOT_VERIFIED';
        break;
    }

    return {
      slot: check.slot,
      kind: check.kind,
      status,
      rawStatus: raw,
      provider,
      reason: check.reason,
      liveVerificationAvailable: status === 'VERIFIED' || raw === 'PENDING',
    };
  }

  evaluateApplication(app: Application, configured: (p: ProviderId3) => boolean = () => false) {
    const blocked = this.governance.restrictions[app.profile.country]?.level === 'BLOCK_VERIFICATION';
    const evaluations = app.checks.map(c => this.normalizeEngineStatus(app, c, configured));
    const draftOnly = !this.isSubmissionAllowed(app.profile);
    // A free built-in screener (ZOIKO_SANCTIONS) or registry check (ZOIKO_COMPANIES_HOUSE) that ran for this version also counts.
    const ranWith = (kind: string, provider: string) => app.checks.some(c => c.binding === app.binding && c.kind === kind && providerOf(app, c) === provider);
    const registryConfigured = this.hasRegistryAdapter(app.profile.country) || ranWith('BUSINESS', 'ZOIKO_COMPANIES_HOUSE');
    const sanctionsConfigured = this.hasSanctionsAdapter() || ranWith('SANCTIONS', 'ZOIKO_SANCTIONS');
    const overallStatus: EngineCheckStatus = blocked
      ? 'BLOCKED'
      : evaluations.some(e => e.status === 'FAILED')
        ? 'FAILED'
        : evaluations.some(e => e.status === 'MISMATCH')
          ? 'MISMATCH'
          : evaluations.length > 0 && evaluations.every(e => e.status === 'VERIFIED')
            ? 'VERIFIED'
            : evaluations.some(e => e.status === 'PENDING')
              ? 'PENDING'
              : 'NOT_VERIFIED';

    return {
      country: app.profile.country,
      draftOnly,
      blocked,
      overallStatus,
      officialRegistryConfigured: registryConfigured,
      sanctionsScreeningConfigured: sanctionsConfigured,
      checks: evaluations,
    };
  }

  async lookupOfficialRegistry(app: Application, reference: string): Promise<RegistryLookupResult> {
    const country = app.profile.country;
    if (this.governance.restrictions[country]?.level === 'BLOCK_VERIFICATION') {
      return {
        outcome: 'FAILED',
        reason: 'jurisdiction_blocked',
        fields: {
          name: { field: 'name', status: 'MISSING', reason: 'jurisdiction_blocked' },
          registration: { field: 'registration', status: 'MISSING', reason: 'jurisdiction_blocked' },
        },
      };
    }
    const adapter = this.registryAdapters.get(country);
    if (!adapter || adapter.environment !== 'sandbox') {
      return {
        outcome: 'UNAVAILABLE',
        reason: 'official_registry_not_configured',
        fields: {
          name: { field: 'name', status: 'MISSING', reason: 'registry_not_configured' },
          registration: { field: 'registration', status: 'MISSING', reason: 'registry_not_configured' },
        },
      };
    }
    try {
      return await adapter.lookup({
        name: app.profile.legalName,
        registration: app.profile.registration,
        reference,
      });
    } catch {
      return {
        outcome: 'PENDING',
        reason: 'official_registry_transport_unavailable',
        fields: {
          name: { field: 'name', status: 'MISSING', reason: 'registry_transport_unavailable' },
          registration: { field: 'registration', status: 'MISSING', reason: 'registry_transport_unavailable' },
        },
      };
    }
  }

  async screenSanctions(
    input: Parameters<SanctionsScreeningAdapter['screen']>[0],
    adapterId?: string,
  ): Promise<SanctionsScreeningResult> {
    if (this.governance.restrictions[input.country]?.level === 'BLOCK_VERIFICATION') {
      return {
        outcome: 'CONFIRMED_HIT',
        provider: 'JURISDICTION_POLICY',
        checkedAt: new Date().toISOString(),
        binding: input.binding,
        reason: 'jurisdiction_blocked_fatf',
      };
    }
    const adapter = adapterId ? this.sanctionsAdapters.get(adapterId) : [...this.sanctionsAdapters.values()][0];
    if (!adapter || adapter.environment !== 'sandbox') {
      return {
        outcome: 'UNAVAILABLE',
        provider: 'NOT_CONFIGURED',
        checkedAt: new Date().toISOString(),
        binding: input.binding,
        reason: 'sanctions_provider_not_configured',
      };
    }
    try {
      return await adapter.screen(input);
    } catch {
      return {
        outcome: 'UNKNOWN',
        provider: adapter.id,
        checkedAt: new Date().toISOString(),
        binding: input.binding,
        reason: 'sanctions_provider_transport_unknown',
      };
    }
  }

  countryReadiness(code: string, configured: (p: ProviderId3) => boolean = () => false): CountryReadinessEntry {
    const c = countryConfig(code);
    const countryMeta = countries.find(x => x.code === code);
    const restriction = this.governance.restrictions[code]?.level ?? null;
    const reqs = requiredChecks(code);
    const plans = reqs.map(k => routePlan(code, k, undefined, this.governance.restrictions)).filter((p): p is NonNullable<typeof p> => Boolean(p));
    const plannedProviders = [...new Set(plans.flatMap(p => p.providers.map(x => x.provider)))];
    const overrideProviders = this.overrides[code]?.authorizedProviders ?? [];
    const configuredProviders = [...new Set([...plannedProviders, ...overrideProviders])].filter(configured);
    const missingProviderCredentials = plannedProviders
      .filter(p => !configured(p))
      .map(p => ({ provider: p, credentials: [...PROVIDERS_3[p].credentials] }));

    const officialEntry = OFFICIAL_REGISTRIES.find(r => r.country === code);
    const officialReg = code === 'IN'
      ? { register: INDIA_REGISTRIES.register, operator: INDIA_REGISTRIES.operator, status: this.hasRegistryAdapter(code) ? ('CONFIGURED' as const) : ('NOT_CONFIGURED' as const) }
      : officialEntry
        ? {
            register: officialEntry.register,
            operator: officialEntry.operator,
            status: this.hasRegistryAdapter(code) ? ('CONFIGURED' as const) : ('NOT_CONFIGURED' as const),
          }
        : null;

    const submissionAllowed = this.isSubmissionAllowed(code);
    const draftOnly = !submissionAllowed;

    const implementedFeatures: string[] = [
      `Profile schema, validation rules & ${c.basis} collection`,
      'Purpose-scoped consent capture & revocation audit trail',
      'Local ClamAV scan hook, AES-256-GCM repository encryption & immutable PostgreSQL audit log',
      'PDF/PNG/JPEG structural fraud & duplicate detection + OCR assessment',
      'Two-independent-reviewer approval & disabled-payments guard (liveEnabled=false)',
    ];
    if (code === 'IN') {
      implementedFeatures.push(
        'India PAN entity-type regex, GSTIN Mod-36 checksum + PAN match, CIN/LLPIN, IFSC format validation',
        'Manual official-source lookup workflow (e-Filing PAN / GST Portal / MCA Portal) with dual-reviewer confirmation',
        'Consent-based RSA/ECDSA signed identity evidence verification & strict Aadhaar masking',
      );
    } else if (c.routing.length > 0 || Boolean(VERIFIED[code])) {
      implementedFeatures.push(
        `Local bank routing & identifier format checks (${c.routing.map(r => r.label).concat(c.optionalBank.map(o => o.label)).join(', ') || 'IBAN/BIC'})`,
      );
    }

    return {
      country: code,
      label: countryMeta?.label ?? code,
      basis: c.basis,
      restrictionLevel: restriction,
      submissionAllowed,
      draftOnly,
      collectionSupported: c.collection,
      requiredChecks: reqs,
      implementedFeatures,
      configuredProviders,
      plannedProviders,
      missingProviderCredentials,
      officialRegistry: officialReg,
      sanctionsAdapterConfigured: this.hasSanctionsAdapter(),
      requiredRegulatoryApprovals: defaultRegulatoryApprovals(code, c.basis, restriction ?? undefined),
      outstandingTests: defaultOutstandingTests(
        code,
        submissionAllowed,
        this.hasRegistryAdapter(code),
        configuredProviders.length > 0,
        this.hasSanctionsAdapter(),
      ),
    };
  }

  readinessSummary(configured: (p: ProviderId3) => boolean = () => false, focusCountries?: readonly string[]) {
    const focus = focusCountries ?? ['IN', 'US', 'GB', 'CA', 'NO', 'FR', 'DK', 'AU', 'NZ', 'DE', 'SG', 'NL', 'AE', 'KP', 'IR'];
    const entries = focus.map(code => this.countryReadiness(code, configured));
    const allCountries = countries.map(c => countryConfig(c.code));
    return {
      generatedAt: new Date().toISOString(),
      totalIsoCountries: countries.length,
      submissionEnabledCountries: entries.filter(e => e.submissionAllowed).map(e => e.country),
      draftOnlyCountriesCount: allCountries.filter(c => !this.isSubmissionAllowed(c.code)).length,
      blockedJurisdictions: Object.entries(this.governance.restrictions)
        .filter(([, r]) => r.level === 'BLOCK_VERIFICATION')
        .map(([code]) => code),
      countries: entries,
    };
  }
}
