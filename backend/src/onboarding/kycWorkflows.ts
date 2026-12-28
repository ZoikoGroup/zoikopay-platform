/**
 * Granular Consent, Document Evidence, Beneficial Ownership, and Sanctions Screening Workflows (TEST / Sandbox).
 *
 * Security invariants:
 * - Preserves NEVER_MANUAL rules: reviewers cannot pass SANCTIONS or IDENTITY without an authorized provider/registry result.
 * - Unavailable or unconfigured live checks stay PENDING or NOT_VERIFIED, never VERIFIED.
 * - Documents + OCR never substitute for government/provider verification.
 * - Granular consent revocation and expiry block downstream live checks cleanly.
 */
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../types/errors.js';
import { currentOcrMatches } from './ocr.js';
import { beneficiaryTypes, ownershipPeople, ownershipSatisfied } from './ownership.js';
import { NON_UPLOADABLE_TYPES } from './aadhaar.js';
import type { ConfigurableVerificationEngine, SanctionsHit, SanctionsScreeningResult } from './verificationEngine.js';
import { sanitizeMatches, checkEvidence, type FieldEvidence } from './verificationEvidence.js';
import type { Application } from './service.js';

export const CONSENT_PURPOSES = [
  'IDENTITY_VERIFICATION',
  'SANCTIONS_SCREENING',
  'REGISTRY_AND_TAX_LOOKUP',
  'BENEFICIAL_OWNERSHIP_CHECK',
  'SIGNED_DOCUMENT_EVIDENCE',
] as const;
export type ConsentPurpose = typeof CONSENT_PURPOSES[number];

export interface ConsentGrantRecord {
  id: string;
  purpose: ConsentPurpose;
  status: 'GRANTED' | 'REVOKED';
  actor: string;
  grantedAt: string;
  expiresAt: string;
  revokedAt?: string;
  revokedBy?: string;
  terms: string;
  binding: string;
  digest: string;
}

export const grantConsentSchema = z.object({
  version: z.number().int().positive(),
  purposes: z.array(z.enum(CONSENT_PURPOSES)).min(1).max(CONSENT_PURPOSES.length),
  terms: z.string().min(5).max(100),
  expiresAt: z.string().min(10).max(64),
}).strict();

export const revokeConsentSchema = z.object({
  version: z.number().int().positive(),
  purposes: z.array(z.enum(CONSENT_PURPOSES)).min(1).max(CONSENT_PURPOSES.length),
  reason: z.string().trim().min(5).max(300),
}).strict();

export function createInitialConsentGrants(
  actor: string,
  terms: string,
  grantedAt: string,
  expiresAt: string,
  binding: string,
): ConsentGrantRecord[] {
  return CONSENT_PURPOSES.map(purpose => ({
    id: randomUUID(),
    purpose,
    status: 'GRANTED',
    actor,
    grantedAt,
    expiresAt,
    terms,
    binding,
    digest: createHash('sha256').update(JSON.stringify({ actor, purpose, terms, grantedAt, expiresAt, binding })).digest('hex'),
  }));
}

export function grantConsents(
  app: Application,
  actor: string,
  rawBody: Record<string, unknown>,
  nowMs: number,
): ConsentGrantRecord[] {
  const parsed = grantConsentSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid consent grant request', undefined,
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
  }
  const expMs = Date.parse(parsed.data.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Consent expiry must be in the future.');
  }
  const nowIso = new Date(nowMs).toISOString();
  const binding = app.binding ?? 'draft';
  const existing = (app.consentGrants ?? []).filter(g => !parsed.data.purposes.includes(g.purpose) || g.binding !== binding);
  const created: ConsentGrantRecord[] = parsed.data.purposes.map(purpose => ({
    id: randomUUID(),
    purpose,
    status: 'GRANTED',
    actor,
    grantedAt: nowIso,
    expiresAt: parsed.data.expiresAt,
    terms: parsed.data.terms,
    binding,
    digest: createHash('sha256').update(JSON.stringify({ actor, purpose, terms: parsed.data.terms, grantedAt: nowIso, expiresAt: parsed.data.expiresAt, binding })).digest('hex'),
  }));
  return [...existing, ...created];
}

export function revokeConsents(
  app: Application,
  actor: string,
  rawBody: Record<string, unknown>,
  nowMs: number,
): ConsentGrantRecord[] {
  const parsed = revokeConsentSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid consent revocation request', undefined,
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
  }
  const nowIso = new Date(nowMs).toISOString();
  const grants = structuredClone(app.consentGrants ?? []);
  for (const purpose of parsed.data.purposes) {
    const match = grants.filter(g => g.purpose === purpose && g.status === 'GRANTED');
    if (match.length === 0) {
      grants.push({
        id: randomUUID(),
        purpose,
        status: 'REVOKED',
        actor,
        grantedAt: nowIso,
        expiresAt: nowIso,
        revokedAt: nowIso,
        revokedBy: actor,
        terms: app.consent?.terms ?? 'REVOKED',
        binding: app.binding ?? 'draft',
        digest: createHash('sha256').update(JSON.stringify({ actor, purpose, revokedAt: nowIso })).digest('hex'),
      });
    } else {
      for (const g of match) {
        g.status = 'REVOKED';
        g.revokedAt = nowIso;
        g.revokedBy = actor;
      }
    }
  }
  return grants;
}

export function hasActiveConsentFor(app: Application, purpose: ConsentPurpose, nowMs = Date.now()): boolean {
  const grants = (app.consentGrants ?? []).filter(g => g.purpose === purpose && (!app.binding || g.binding === app.binding));
  const latest = grants.at(-1);
  if (latest) {
    if (latest.status !== 'GRANTED') return false;
    const exp = Date.parse(latest.expiresAt);
    return Number.isFinite(exp) && exp > nowMs;
  }
  const fallbackExp = Date.parse(app.consent?.expiresAt ?? '');
  return Boolean(app.consent?.external && Number.isFinite(fallbackExp) && fallbackExp > nowMs);
}

export function consentSummary(app: Application, nowMs = Date.now()) {
  const purposes = CONSENT_PURPOSES.map(purpose => {
    const grants = (app.consentGrants ?? []).filter(g => g.purpose === purpose && (!app.binding || g.binding === app.binding));
    const latest = grants.at(-1);
    const active = hasActiveConsentFor(app, purpose, nowMs);
    return {
      purpose,
      status: active ? ('ACTIVE' as const) : latest?.status === 'REVOKED' ? ('REVOKED' as const) : app.consent?.external ? ('EXPIRED' as const) : ('NOT_GRANTED' as const),
      expiresAt: latest?.expiresAt ?? app.consent?.expiresAt,
      ...(latest?.revokedAt ? { revokedAt: latest.revokedAt } : {}),
    };
  });
  return {
    allRequiredActive: purposes.every(p => p.status === 'ACTIVE'),
    purposes,
  };
}

export interface SanctionsScreeningRecord {
  id: string;
  subject: string;
  subjectType: 'INDIVIDUAL' | 'ORGANISATION';
  provider: string;
  reference?: string;
  binding: string;
  screenedAt: string;
  outcome: 'CLEAR' | 'POTENTIAL_MATCH' | 'CONFIRMED_HIT' | 'PENDING' | 'NOT_VERIFIED';
  reason: string;
  hits: SanctionsHit[];
  matches: FieldEvidence[];
  reviewDecision?: 'ESCALATE_EDD' | 'CONFIRM_HIT' | 'DISMISS_FALSE_POSITIVE';
  reviewedBy?: string;
  reviewedAt?: string;
  confirmedBy?: string;
  confirmedAt?: string;
}

export const reviewSanctionsSchema = z.object({
  version: z.number().int().positive(),
  decision: z.enum(['ESCALATE_EDD', 'CONFIRM_HIT', 'DISMISS_FALSE_POSITIVE']),
  reason: z.string().trim().min(10).max(500),
}).strict();

export function sanctionsBreakdown(app: Application) {
  const records = (app.sanctionsScreenings ?? []).filter(r => !app.binding || r.binding === app.binding);
  const checkFailures = app.checks.some(c => c.kind === 'SANCTIONS' && c.binding === app.binding && c.state === 'FAILED');
  const checkPasses = app.checks.filter(c => c.kind === 'SANCTIONS' && c.binding === app.binding && !c.simulated && c.mode !== 'MOCK_SIMULATION');
  const peopleSubjects = app.profile.people.map(p => `IDENTITY:${p.id}`);
  const allChecksPassed = peopleSubjects.length > 0 && peopleSubjects.every(slot =>
    checkPasses.some(c => c.slot === slot && c.state === 'PASSED' && c.source === 'PROVIDER_SANDBOX' && Boolean(c.reference)),
  );
  const hasConfirmedHit = checkFailures || records.some(r => r.outcome === 'CONFIRMED_HIT' || r.reviewDecision === 'CONFIRM_HIT');
  const hasPendingHit = records.some(r => r.outcome === 'POTENTIAL_MATCH' && !(r.reviewDecision === 'DISMISS_FALSE_POSITIVE' && r.confirmedBy))
    || checkPasses.some(c => c.state === 'PENDING');

  const status: 'VERIFIED' | 'PENDING' | 'FAILED' | 'NOT_VERIFIED' = hasConfirmedHit
    ? 'FAILED'
    : hasPendingHit
      ? 'PENDING'
      : allChecksPassed
        ? 'VERIFIED'
        : 'NOT_VERIFIED';

  return {
    status,
    consentActive: hasActiveConsentFor(app, 'SANCTIONS_SCREENING'),
    screenedSubjects: records.length,
    confirmedHits: records.filter(r => r.outcome === 'CONFIRMED_HIT' || r.reviewDecision === 'CONFIRM_HIT').length,
    pendingReviewHits: records.filter(r => r.outcome === 'POTENTIAL_MATCH' && !r.confirmedBy).length,
    records,
    neverManual: true as const,
  };
}

export async function runSanctionsScreeningForApplication(
  app: Application,
  engine: ConfigurableVerificationEngine,
  nowMs: number,
  adapterId?: string,
): Promise<{
  records: SanctionsScreeningRecord[];
  checks: Application['checks'];
}> {
  if (!['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(app.state) || !app.binding) {
    throw new AppError(409, 'INVALID_STATE', 'Submit the application before running sanctions screening.');
  }
  if (!hasActiveConsentFor(app, 'SANCTIONS_SCREENING', nowMs)) {
    throw new AppError(409, 'INVALID_STATE', 'Active sanctions screening consent is required.');
  }
  if (!engine.isSubmissionAllowed(app.profile)) {
    throw new AppError(409, 'INVALID_STATE', 'Sanctions screening is not available for draft-only or blocked jurisdictions.');
  }

  const binding = app.binding;
  const consent = {
    version: app.consent?.version ?? app.version,
    expiresAt: app.consent?.expiresAt ?? new Date(nowMs + 86400000).toISOString(),
  };
  const nowIso = new Date(nowMs).toISOString();
  const nextChecks = structuredClone(app.checks);
  const records: SanctionsScreeningRecord[] = [];

  const toRecordOutcome = (res: SanctionsScreeningResult): SanctionsScreeningRecord['outcome'] => {
    if (res.outcome === 'CLEAR') return res.reference ? 'CLEAR' : 'NOT_VERIFIED';
    if (res.outcome === 'POTENTIAL_MATCH') return 'POTENTIAL_MATCH';
    if (res.outcome === 'CONFIRMED_HIT') return 'CONFIRMED_HIT';
    if (res.outcome === 'UNKNOWN') return 'PENDING';
    return 'NOT_VERIFIED';
  };

  // Screen business entity
  const bizRes = await engine.screenSanctions({
    subject: 'business',
    subjectType: 'ORGANISATION',
    name: app.profile.legalName,
    country: app.profile.country,
    reference: `${app.id}:business`,
    binding,
    consent,
    testDataOnly: true,
  }, adapterId);
  records.push({
    id: randomUUID(),
    subject: 'business',
    subjectType: 'ORGANISATION',
    provider: bizRes.provider,
    ...(bizRes.reference ? { reference: bizRes.reference } : {}),
    binding,
    screenedAt: bizRes.checkedAt || nowIso,
    outcome: toRecordOutcome(bizRes),
    reason: bizRes.reason,
    hits: bizRes.hits ?? [],
    matches: sanitizeMatches(bizRes.matches),
  });

  // Screen every declared person & update matching SANCTIONS checks
  for (const person of app.profile.people) {
    const res = await engine.screenSanctions({
      subject: person.id,
      subjectType: 'INDIVIDUAL',
      name: person.name,
      country: person.residenceCountry ?? app.profile.country,
      dob: person.dob || undefined,
      reference: `${app.id}:${person.id}`,
      binding,
      consent,
      testDataOnly: true,
    }, adapterId);
    const outcome = toRecordOutcome(res);
    records.push({
      id: randomUUID(),
      subject: person.id,
      subjectType: 'INDIVIDUAL',
      provider: res.provider,
      ...(res.reference ? { reference: res.reference } : {}),
      binding,
      screenedAt: res.checkedAt || nowIso,
      outcome,
      reason: res.reason,
      hits: res.hits ?? [],
      matches: sanitizeMatches(res.matches),
    });

    const check = nextChecks.find(c => c.kind === 'SANCTIONS' && c.slot === `IDENTITY:${person.id}` && c.binding === binding);
    if (check) {
      check.attempts++;
      if (outcome === 'CLEAR' && res.reference) {
        check.state = 'PASSED';
        check.source = 'PROVIDER_SANDBOX';
        check.reference = res.reference;
        check.reason = res.reason || 'sanctions_clear';
        check.evidence = checkEvidence(res.provider, res.reference, res.checkedAt || nowIso, res.matches);
        delete check.simulated;
        check.mode = 'SANDBOX';
      } else if (outcome === 'POTENTIAL_MATCH') {
        check.state = 'PENDING';
        check.source = 'PROVIDER_SANDBOX';
        if (res.reference) check.reference = res.reference;
        check.reason = res.reason || 'pep_hit_requires_edd';
      } else if (outcome === 'CONFIRMED_HIT') {
        check.state = 'FAILED';
        check.source = 'PROVIDER_SANDBOX';
        if (res.reference) check.reference = res.reference;
        check.reason = res.reason || 'sanctions_confirmed_hit';
      } else {
        check.state = res.outcome === 'UNKNOWN' ? 'UNKNOWN' : 'UNAVAILABLE';
        check.source = 'NOT_CONNECTED';
        check.reason = res.reason || 'sanctions_provider_not_configured';
      }
    }
  }

  return { records, checks: nextChecks };
}

export function beneficialOwnershipBreakdown(app: Application) {
  const people = ownershipPeople(app);
  const totalDeclaredOwnership = Number(app.profile.people.reduce((sum, p) => sum + p.ownership, 0).toFixed(2));
  const checkMatches = (slotPrefix: string, kind: string) =>
    app.checks.find(c => c.slot === slotPrefix && c.kind === kind && c.binding === app.binding);

  const owners = people.map(person => {
    const idCheck = checkMatches(`IDENTITY:${person.id}`, 'IDENTITY');
    const sanCheck = checkMatches(`IDENTITY:${person.id}`, 'SANCTIONS');
    const signedId = (app.signedIdentityEvidence ?? []).some(
      s => s.subject === person.id && s.binding === app.binding && s.status === 'DOCUMENT_AUTHENTICATED' && s.consentGiven,
    );
    const idVerified = Boolean(idCheck && idCheck.state === 'PASSED' && idCheck.source === 'PROVIDER_SANDBOX' && idCheck.reference && !idCheck.simulated && idCheck.mode !== 'MOCK_SIMULATION');
    const sanVerified = Boolean(sanCheck && sanCheck.state === 'PASSED' && sanCheck.source === 'PROVIDER_SANDBOX' && sanCheck.reference && !sanCheck.simulated && sanCheck.mode !== 'MOCK_SIMULATION');

    return {
      personId: person.id,
      roles: person.roles,
      beneficiaryCategories: beneficiaryTypes(person),
      ownershipPercent: person.ownership,
      isUbo25OrControl: person.ownership >= 25 || person.owns25Percent === true || person.roles.includes('OWNER') || person.roles.includes('CONTROLLER'),
      identityStatus: idVerified ? ('VERIFIED' as const) : signedId ? ('DOCUMENT_AUTHENTICATED' as const) : idCheck?.state === 'FAILED' ? ('FAILED' as const) : idCheck?.state === 'PENDING' ? ('PENDING' as const) : ('NOT_VERIFIED' as const),
      sanctionsStatus: sanVerified ? ('VERIFIED' as const) : sanCheck?.state === 'FAILED' ? ('FAILED' as const) : sanCheck?.state === 'PENDING' ? ('PENDING' as const) : ('NOT_VERIFIED' as const),
    };
  });

  const satisfied = ownershipSatisfied(app)
    && !app.checks.some(c => c.binding === app.binding && (c.simulated || c.mode === 'MOCK_SIMULATION') && ['OWNERSHIP', 'IDENTITY', 'BUSINESS'].includes(c.kind));
  const ownershipCheck = checkMatches('OWNERSHIP:business', 'OWNERSHIP');
  const anyFailed = owners.some(o => o.identityStatus === 'FAILED' || o.sanctionsStatus === 'FAILED') || ownershipCheck?.state === 'FAILED';
  const anyPending = owners.some(o => o.identityStatus === 'PENDING' || o.sanctionsStatus === 'PENDING') || ownershipCheck?.state === 'PENDING';

  const status: 'VERIFIED' | 'PENDING' | 'FAILED' | 'NOT_VERIFIED' = anyFailed
    ? 'FAILED'
    : satisfied
      ? 'VERIFIED'
      : anyPending
        ? 'PENDING'
        : 'NOT_VERIFIED';

  return {
    status,
    satisfied,
    totalDeclaredOwnership,
    ownershipWithinLimit: totalDeclaredOwnership <= 100,
    complexOwnershipDeclared: app.profile.complexOwnership === true,
    consentActive: hasActiveConsentFor(app, 'BENEFICIAL_OWNERSHIP_CHECK'),
    registryStructureConfirmed: Boolean(ownershipCheck?.structure && ownershipCheck.structure.binding === app.binding),
    owners,
    attestation: app.ownershipAttestation && app.ownershipAttestation.binding === app.binding ? app.ownershipAttestation : undefined,
    note: satisfied
      ? 'Beneficial ownership structure and UBO identities verified by authorized sources.'
      : 'Beneficial ownership verification stays PENDING / NOT_VERIFIED until registry UBO structure and all owner identities & sanctions checks pass.',
  };
}

export function documentEvidenceSummary(app: Application) {
  const activeDocs = app.documents.filter(d => d.active && !NON_UPLOADABLE_TYPES.includes(d.type));
  const items = activeDocs.map(d => ({
    id: d.id,
    slot: d.slot,
    type: d.type,
    scan: d.scan,
    ocrStatus: d.ocr?.status ?? 'UNAVAILABLE',
    ocrMatched: currentOcrMatches(app.profile, d),
    /** US driving licence barcode comparison; null when not a US licence. */
    barcodeStatus: d.barcode?.status ?? null,
    fraudStatus: d.fraudSignals?.status ?? 'UNCERTAIN',
    fraudSignals: d.fraudSignals?.signals ?? [],
    digestPrefix: d.hash.slice(0, 12),
    proofOfVerification: false as const,
  }));
  return {
    totalActive: items.length,
    cleanCount: items.filter(i => i.scan === 'CLEAN' && i.ocrMatched && i.fraudStatus === 'CLEAN' && i.barcodeStatus !== 'MISMATCH').length,
    flaggedCount: items.filter(i => i.scan !== 'CLEAN' || !i.ocrMatched || i.fraudStatus !== 'CLEAN' || i.barcodeStatus === 'MISMATCH').length,
    licenceBarcodes: { checked: items.filter(i => i.barcodeStatus === 'MATCH' || i.barcodeStatus === 'MISMATCH').length, matched: items.filter(i => i.barcodeStatus === 'MATCH').length },
    items,
  };
}
