/**
 * Cashfree-independent India (IN) verification workflow (TEST / Sandbox).
 *
 * Rules & Guardrails:
 * - Preserves OCR, document forensics, duplicate detection, privacy safeguards, and two-reviewer approval.
 * - Supports manual official-source portal verification recording for PAN, GSTIN, and CIN using ONLY
 *   permitted government portals (no scraping, no CAPTCHA bypass, no automated OTPs, no unauthorized APIs).
 * - Supports consent-based, cryptographically signed identity evidence (RSA-SHA256 / ECDSA-SHA256)
 *   verified against explicitly registered trusted issuer public keys, with strict Aadhaar masking.
 * - Keeps bank account ownership verification PENDING (`BANK_VERIFIED: false`) until an authorized bank
 *   or API integration verifies it.
 * - Strictly separates FORMAT_VALID, DOCUMENT_AUTHENTICATED, REGISTRY_VERIFIED, BANK_VERIFIED, and
 *   NOT_VERIFIED statuses. OCR, uploads, and manually recorded results are NEVER proof of government verification.
 */
import { createHash, randomUUID, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { AppError } from '../types/errors.js';
import { containsFullAadhaar, identityNumberMatches } from './aadhaar.js';
import { gstinChecksumValid, PAN_FORMAT, panStatusMatches, BUSINESS_PAN_STATUS, PERSON_PAN_STATUS } from './indiaIdentifiers.js';
import { compareDate, compareName } from './matching.js';
import { currentOcrMatches } from './ocr.js';
import type { Profile } from './policy.js';
import type { Application } from './service.js';
import { sanitizeMatches, type FieldEvidence } from './verificationEvidence.js';

export const INDIA_STATUS_CODES = [
  'FORMAT_VALID',
  'DOCUMENT_AUTHENTICATED',
  'REGISTRY_VERIFIED',
  'BANK_VERIFIED',
  'NOT_VERIFIED',
] as const;
export type IndiaVerificationStatusCode = typeof INDIA_STATUS_CODES[number];

export const PERMITTED_INDIA_OFFICIAL_SOURCES = Object.freeze({
  PAN: {
    sourceId: 'INCOME_TAX_EPAN_PORTAL' as const,
    label: 'Income Tax Department e-Filing — Verify Your PAN',
    portalUrl: 'https://www.incometax.gov.in/iec/foportal/',
    method: 'MANUAL_PORTAL_LOOKUP' as const,
    automatedScrapingAllowed: false as const,
    captchaBypassAllowed: false as const,
    otpAutomationAllowed: false as const,
  },
  GST: {
    sourceId: 'GST_PORTAL' as const,
    label: 'GSTN Goods and Services Tax — Search Taxpayer',
    portalUrl: 'https://services.gst.gov.in/services/searchtp',
    method: 'MANUAL_PORTAL_LOOKUP' as const,
    automatedScrapingAllowed: false as const,
    captchaBypassAllowed: false as const,
    otpAutomationAllowed: false as const,
  },
  BUSINESS: {
    sourceId: 'MCA_PORTAL' as const,
    label: 'Ministry of Corporate Affairs — View Company/LLP Master Data',
    portalUrl: 'https://www.mca.gov.in/mcafoportal/viewCompanyMasterData.do',
    method: 'MANUAL_PORTAL_LOOKUP' as const,
    automatedScrapingAllowed: false as const,
    captchaBypassAllowed: false as const,
    otpAutomationAllowed: false as const,
  },
});

export type OfficialSourceKind = keyof typeof PERMITTED_INDIA_OFFICIAL_SOURCES;
export type OfficialSourceId = typeof PERMITTED_INDIA_OFFICIAL_SOURCES[OfficialSourceKind]['sourceId'];

export interface OfficialSourceCheckRecord {
  id: string;
  kind: OfficialSourceKind;
  slot: string;
  source: OfficialSourceId;
  portalUrl: string;
  outcome: 'MATCH' | 'MISMATCH' | 'INACTIVE' | 'NOT_FOUND';
  officialStatus: string;
  reviewer: string;
  checkedAt: string;
  binding: string;
  reference?: string;
  evidenceDigest: string;
  evidence: {
    identifierMatched: boolean;
    nameMatched: boolean;
    statusActive: boolean;
  };
  confirmedBy?: string;
  confirmedAt?: string;
  /** Manually recorded official-portal checks never substitute for automated government API verification. */
  proofOfGovernmentVerification: false;
}

export const SIGNED_IDENTITY_ISSUERS = [
  'DIGILOCKER_ISSUER',
  'NSDL_PROTEAN',
  'PASSPORT_SEVA',
  'PARIVAHAN',
  'UIDAI_OFFLINE_KYC',
] as const;
export type SignedIdentityIssuer = typeof SIGNED_IDENTITY_ISSUERS[number];

export const SIGNED_IDENTITY_DOC_TYPES = [
  'PASSPORT',
  'DRIVING_LICENSE',
  'VOTER_ID',
  'PAN_CARD',
  'AADHAAR_SIGNED_XML',
] as const;
export type SignedIdentityDocumentType = typeof SIGNED_IDENTITY_DOC_TYPES[number];

export interface TrustedSigningIssuer {
  keyId: string;
  issuer: SignedIdentityIssuer;
  publicKeyPem: string;
  allowedDocumentTypes: readonly SignedIdentityDocumentType[];
}

export interface SignedIdentityEvidenceRecord {
  id: string;
  subject: string;
  issuer: SignedIdentityIssuer;
  keyId: string;
  documentType: SignedIdentityDocumentType;
  algorithm: 'RSA-SHA256' | 'ECDSA-SHA256';
  verifiedAt: string;
  binding: string;
  payloadDigest: string;
  consentReference: string;
  consentGiven: true;
  status: 'DOCUMENT_AUTHENTICATED' | 'MISMATCH';
  matches: FieldEvidence[];
  proofOfGovernmentRegistryApi: false;
}

const trustedIssuerFileSchema = z.array(z.object({
  keyId: z.string().regex(/^[A-Za-z0-9_.-]{3,80}$/),
  issuer: z.enum(SIGNED_IDENTITY_ISSUERS),
  publicKeyPem: z.string().min(64).max(8192),
  allowedDocumentTypes: z.array(z.enum(SIGNED_IDENTITY_DOC_TYPES)).min(1),
}).strict()).max(100);

export function loadTrustedSigningIssuers(filePath?: string): ReadonlyMap<string, TrustedSigningIssuer> {
  if (!filePath) return new Map();
  const parsed = trustedIssuerFileSchema.parse(JSON.parse(readFileSync(filePath, 'utf8')));
  return new Map(parsed.map(item => [item.keyId, item]));
}

export const recordOfficialSourceSchema = z.object({
  version: z.number().int().positive(),
  kind: z.enum(['PAN', 'GST', 'BUSINESS']),
  slot: z.string().regex(/^(PAN|GST|BUSINESS):[\w-]{1,80}$/),
  source: z.enum(['INCOME_TAX_EPAN_PORTAL', 'GST_PORTAL', 'MCA_PORTAL']),
  outcome: z.enum(['MATCH', 'MISMATCH', 'INACTIVE', 'NOT_FOUND']),
  officialStatus: z.enum(['VALID', 'ACTIVE', 'CANCELLED', 'SUSPENDED', 'STRIKE_OFF', 'DISSOLVED', 'DEACTIVATED', 'NOT_FOUND', 'INACTIVE']),
  reference: z.string().regex(/^[A-Za-z0-9_.-]{3,80}$/).optional(),
  identifierMatched: z.boolean(),
  nameMatched: z.boolean(),
  statusActive: z.boolean(),
  manualPortalConfirmed: z.literal(true),
  notes: z.string().trim().min(10).max(500),
}).strict();

const SENSITIVE_TEXT_PATTERN = /[0-9]{8,}|[A-Z]{5}[0-9]{4}[A-Z]|<script|<html|<!DOCTYPE/i;

export function buildOfficialSourceRecord(
  app: Application,
  reviewerSub: string,
  rawBody: Record<string, unknown>,
  nowIso: string,
): OfficialSourceCheckRecord {
  if (app.profile.country !== 'IN') {
    throw new AppError(409, 'INVALID_STATE', 'India official-source verification applies only to Indian applications.');
  }
  if (!['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(app.state) || !app.binding) {
    throw new AppError(409, 'INVALID_STATE', 'Application must be submitted for review before recording official-source verification.');
  }
  if (reviewerSub === app.owner) {
    throw new AppError(403, 'FORBIDDEN', 'Application owner cannot record official-source verification.');
  }

  const parsed = recordOfficialSourceSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid manual official-source check details', undefined,
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
  }
  const input = parsed.data;
  const spec = PERMITTED_INDIA_OFFICIAL_SOURCES[input.kind];
  if (input.source !== spec.sourceId) {
    throw new AppError(400, 'VALIDATION_FAILED', `Use the permitted official portal ${spec.sourceId} for ${input.kind} verification.`);
  }
  if (containsFullAadhaar(input.notes) || SENSITIVE_TEXT_PATTERN.test(input.notes) || (input.reference && containsFullAadhaar(input.reference))) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Notes and references must not contain Aadhaar numbers, PANs, long digit sequences, or HTML.');
  }
  if (input.kind === 'GST' && !app.profile.gstApplies) {
    throw new AppError(409, 'INVALID_STATE', 'GST official-source check is only applicable when GST applies.');
  }
  if (input.kind === 'BUSINESS' && !['COMPANY', 'LLP'].includes(app.profile.entity)) {
    throw new AppError(409, 'INVALID_STATE', 'MCA portal CIN/LLPIN check applies only to Company or LLP applications.');
  }
  if (input.kind === 'PAN') {
    const subject = input.slot.split(':')[1];
    if (subject !== 'business' && !app.profile.people.some(p => p.id === subject)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Choose a valid PAN subject on this application.');
    }
  } else if (input.slot !== `${input.kind}:business`) {
    throw new AppError(400, 'VALIDATION_FAILED', `Slot must be ${input.kind}:business for ${input.kind} check.`);
  }

  if (input.outcome === 'MATCH' && (!input.identifierMatched || !input.nameMatched || !input.statusActive || !['VALID', 'ACTIVE'].includes(input.officialStatus))) {
    throw new AppError(400, 'VALIDATION_FAILED', 'A MATCH outcome requires matched identifier, matched legal name, and an active/valid official status.');
  }

  const evidence = {
    identifierMatched: input.identifierMatched,
    nameMatched: input.nameMatched,
    statusActive: input.statusActive,
  };
  const evidenceDigest = createHash('sha256')
    .update(JSON.stringify({
      binding: app.binding,
      kind: input.kind,
      slot: input.slot,
      source: input.source,
      outcome: input.outcome,
      officialStatus: input.officialStatus,
      evidence,
      reviewerSub,
      checkedAt: nowIso,
    }))
    .digest('hex');

  return {
    id: randomUUID(),
    kind: input.kind,
    slot: input.slot,
    source: input.source,
    portalUrl: spec.portalUrl,
    outcome: input.outcome,
    officialStatus: input.officialStatus,
    reviewer: reviewerSub,
    checkedAt: nowIso,
    binding: app.binding,
    ...(input.reference ? { reference: input.reference } : {}),
    evidenceDigest,
    evidence,
    proofOfGovernmentVerification: false,
  };
}

export const signedIdentityRequestSchema = z.object({
  version: z.number().int().positive(),
  subject: z.uuid(),
  issuer: z.enum(SIGNED_IDENTITY_ISSUERS),
  keyId: z.string().regex(/^[A-Za-z0-9_.-]{3,80}$/),
  documentType: z.enum(SIGNED_IDENTITY_DOC_TYPES),
  algorithm: z.enum(['RSA-SHA256', 'ECDSA-SHA256']),
  signedPayload: z.string().min(10).max(32768),
  signature: z.string().min(16).max(4096),
  consentGiven: z.literal(true),
  consentPurpose: z.string().trim().min(10).max(200),
  consentExpiresAt: z.string().min(10).max(64),
}).strict();

const signedClaimsSchema = z.object({
  issuer: z.enum(SIGNED_IDENTITY_ISSUERS).optional(),
  subjectName: z.string().min(1).max(200),
  dob: z.string().max(32).optional(),
  documentNumber: z.string().max(100).optional(),
  uid: z.string().max(32).optional(),
  issuedAt: z.string().max(64).optional(),
  expiresAt: z.string().max(64).optional(),
}).passthrough();

export function verifySignedIdentityEvidence(
  app: Application,
  rawBody: Record<string, unknown>,
  trustedIssuers: ReadonlyMap<string, TrustedSigningIssuer>,
  nowMs: number,
): SignedIdentityEvidenceRecord {
  if (app.profile.country !== 'IN') {
    throw new AppError(409, 'INVALID_STATE', 'India signed identity evidence applies only to Indian applications.');
  }
  if (!['VERIFICATION_PENDING', 'UNDER_REVIEW'].includes(app.state) || !app.binding || !app.consent?.external) {
    throw new AppError(409, 'INVALID_STATE', 'Submitted application with active external consent is required.');
  }

  const parsed = signedIdentityRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid consent-based signed identity request', undefined,
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })));
  }
  const req = parsed.data;
  const person = app.profile.people.find(p => p.id === req.subject);
  if (!person) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Choose a valid person on this application.');
  }
  const consentExpiry = Date.parse(req.consentExpiresAt);
  if (!Number.isFinite(consentExpiry) || consentExpiry <= nowMs) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Explicit identity consent has expired.');
  }
  if (containsFullAadhaar(req.signedPayload)) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Full unmasked Aadhaar numbers are refused. Provide masked last-4 Aadhaar evidence only.');
  }

  const trusted = trustedIssuers.get(req.keyId);
  if (!trusted || trusted.issuer !== req.issuer || !trusted.allowedDocumentTypes.includes(req.documentType)) {
    throw new AppError(403, 'FORBIDDEN', 'Signed identity issuer or signing key is not in the trusted issuer registry.');
  }

  const alg = req.algorithm === 'RSA-SHA256' ? 'RSA-SHA256' : 'SHA256';
  let signatureValid: boolean;
  try {
    signatureValid = cryptoVerify(
      alg,
      Buffer.from(req.signedPayload, 'utf8'),
      trusted.publicKeyPem,
      Buffer.from(req.signature, 'base64'),
    );
  } catch {
    signatureValid = false;
  }
  if (!signatureValid) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Digital signature verification failed.');
  }

  let claimsRaw: unknown;
  try {
    claimsRaw = JSON.parse(req.signedPayload) as unknown;
  } catch {
    throw new AppError(400, 'VALIDATION_FAILED', 'Signed identity payload must be valid canonical JSON.');
  }
  const claimsParsed = signedClaimsSchema.safeParse(claimsRaw);
  if (!claimsParsed.success) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Signed identity claims are incomplete or invalid.');
  }
  const claims = claimsParsed.data;
  if (claims.issuer && claims.issuer !== req.issuer) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Signed payload issuer does not match declared issuer.');
  }
  if (claims.expiresAt) {
    const docExp = Date.parse(claims.expiresAt);
    if (!Number.isFinite(docExp) || docExp <= nowMs) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Signed identity document has expired.');
    }
  }

  const rawNumber = claims.uid ?? claims.documentNumber;
  if (rawNumber && /^\d{12}$/.test(rawNumber.replace(/[\s-]/g, ''))) {
    throw new AppError(400, 'VALIDATION_FAILED', 'Unmasked 12-digit Aadhaar numbers are refused.');
  }

  const nameMatch = compareName(person.name, claims.subjectName, 'name');
  const dobMatch = person.dob ? compareDate(person.dob, claims.dob, 'dob') : { field: 'dob', status: 'MATCH' as const, reason: 'dob_not_required' };
  const idType = req.documentType === 'AADHAAR_SIGNED_XML' ? 'AADHAAR' : person.identityType;
  const numStatus = identityNumberMatches(idType, person.identityReference, rawNumber);
  const idMatch = {
    field: 'identityReference',
    status: numStatus === 'MATCH' ? ('MATCH' as const) : numStatus === 'MISSING' ? ('MISSING' as const) : ('MISMATCH' as const),
    reason: numStatus === 'MATCH' ? 'signed_identifier_matched' : numStatus === 'UNMASKED_AADHAAR' ? 'unmasked_aadhaar_refused' : 'signed_identifier_mismatch',
  };

  const matches = sanitizeMatches([nameMatch, dobMatch, idMatch]);
  const allMatched = nameMatch.status === 'MATCH' && dobMatch.status === 'MATCH' && numStatus === 'MATCH';
  const payloadDigest = createHash('sha256').update(req.signedPayload, 'utf8').digest('hex');
  const consentReference = createHash('sha256')
    .update(JSON.stringify({ appId: app.id, binding: app.binding, subject: req.subject, purpose: req.consentPurpose, expiresAt: req.consentExpiresAt }))
    .digest('hex')
    .slice(0, 24);

  return {
    id: randomUUID(),
    subject: req.subject,
    issuer: req.issuer,
    keyId: req.keyId,
    documentType: req.documentType,
    algorithm: req.algorithm,
    verifiedAt: new Date(nowMs).toISOString(),
    binding: app.binding,
    payloadDigest,
    consentReference,
    consentGiven: true,
    status: allMatched ? 'DOCUMENT_AUTHENTICATED' : 'MISMATCH',
    matches,
    proofOfGovernmentRegistryApi: false,
  };
}

export interface IndiaCategoryVerificationStatus {
  status: IndiaVerificationStatusCode;
  applicable: boolean;
  formatValid: boolean;
  documentAuthenticated: boolean;
  registryVerified: boolean;
  bankVerified: boolean;
  ocrMatched: boolean;
  manualOfficialSourceRecorded: boolean;
  manualOfficialSource?: {
    source: OfficialSourceId;
    portalUrl: string;
    outcome: OfficialSourceCheckRecord['outcome'];
    officialStatus: string;
    reviewer: string;
    checkedAt: string;
    confirmedBy?: string;
    confirmedAt?: string;
    proofOfGovernmentVerification: false;
  };
  requiresAuthorizedExternalAccess: boolean;
  note: string;
}

export interface IndiaVerificationBreakdown {
  country: 'IN';
  overallStatuses: IndiaVerificationStatusCode[];
  capabilities: {
    manualOfficialSourceCheckable: ('PAN' | 'GST' | 'BUSINESS')[];
    consentSignedIdentitySupported: boolean;
    requiresAuthorizedExternalAccess: string[];
  };
  categories: {
    pan: IndiaCategoryVerificationStatus;
    gstin: IndiaCategoryVerificationStatus;
    cin: IndiaCategoryVerificationStatus;
    identity: IndiaCategoryVerificationStatus;
    bank: IndiaCategoryVerificationStatus;
  };
}

function isGenuineApiPass(app: Application, kind: string, slotPrefix?: string): boolean {
  return app.checks.some(c =>
    c.kind === kind
    && (!slotPrefix || c.slot.startsWith(slotPrefix))
    && c.binding === app.binding
    && c.state === 'PASSED'
    && c.source === 'PROVIDER_SANDBOX'
    && Boolean(c.reference)
    && !c.simulated
    && c.mode !== 'MOCK_SIMULATION',
  );
}

function slotOcrMatched(app: Application, slotPrefix: string): boolean {
  const docs = app.documents.filter(d => d.active && d.slot.startsWith(slotPrefix));
  return docs.length > 0 && docs.every(d => d.scan === 'CLEAN' && currentOcrMatches(app.profile, d) && (!d.fraudSignals || d.fraudSignals.status === 'CLEAN'));
}

function latestManualSource(app: Application, kind: OfficialSourceKind): OfficialSourceCheckRecord | undefined {
  return (app.officialSourceChecks ?? [])
    .filter(r => r.kind === kind && r.binding === app.binding)
    .at(-1);
}

function toManualSummary(r: OfficialSourceCheckRecord | undefined) {
  if (!r) return undefined;
  return {
    source: r.source,
    portalUrl: r.portalUrl,
    outcome: r.outcome,
    officialStatus: r.officialStatus,
    reviewer: r.reviewer,
    checkedAt: r.checkedAt,
    ...(r.confirmedBy ? { confirmedBy: r.confirmedBy, confirmedAt: r.confirmedAt } : {}),
    proofOfGovernmentVerification: false as const,
  };
}

export function indiaVerificationBreakdown(app: Application): IndiaVerificationBreakdown | undefined {
  if (app.profile.country !== 'IN') return undefined;
  const p: Profile = app.profile;

  const panBizFormat = PAN_FORMAT.test(p.pan) && panStatusMatches(p.pan, BUSINESS_PAN_STATUS[p.entity] ?? ['P']);
  const panPeopleFormat = p.people.every(x => !x.pan || (PAN_FORMAT.test(x.pan) && panStatusMatches(x.pan, PERSON_PAN_STATUS)));
  const panFormatValid = Boolean(p.pan) && panBizFormat && panPeopleFormat;
  const panRegistryVerified = isGenuineApiPass(app, 'PAN');
  const panManual = latestManualSource(app, 'PAN');

  const gstApplicable = p.gstApplies;
  const gstFormatValid = gstApplicable && gstinChecksumValid(p.gstin) && p.gstin.slice(2, 12) === p.pan;
  const gstRegistryVerified = gstApplicable && isGenuineApiPass(app, 'GST');
  const gstManual = latestManualSource(app, 'GST');

  const cinApplicable = ['COMPANY', 'LLP'].includes(p.entity);
  const cinFormatValid = cinApplicable && (p.entity === 'COMPANY' ? /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/.test(p.registration) : /^[A-Z]{3}-\d{4}$/.test(p.registration));
  const cinRegistryVerified = cinApplicable && isGenuineApiPass(app, 'BUSINESS', 'BUSINESS:');
  const cinManual = latestManualSource(app, 'BUSINESS');

  const signedIdOk = (app.signedIdentityEvidence ?? []).some(
    s => s.binding === app.binding && s.status === 'DOCUMENT_AUTHENTICATED' && s.consentGiven,
  );
  const idRegistryVerified = isGenuineApiPass(app, 'IDENTITY');

  const bankFormatValid = /^\d{6,20}$/.test(p.bank.account.replace(/\s/g, '')) && /^[A-Z]{4}0[A-Z0-9]{6}$/.test(p.bank.ifsc.toUpperCase());
  const bankVerified = isGenuineApiPass(app, 'BANK');

  const panStatus: IndiaVerificationStatusCode = panRegistryVerified ? 'REGISTRY_VERIFIED' : panFormatValid ? 'FORMAT_VALID' : 'NOT_VERIFIED';
  const gstStatus: IndiaVerificationStatusCode = !gstApplicable ? 'NOT_VERIFIED' : gstRegistryVerified ? 'REGISTRY_VERIFIED' : gstFormatValid ? 'FORMAT_VALID' : 'NOT_VERIFIED';
  const cinStatus: IndiaVerificationStatusCode = !cinApplicable ? 'NOT_VERIFIED' : cinRegistryVerified ? 'REGISTRY_VERIFIED' : cinFormatValid ? 'FORMAT_VALID' : 'NOT_VERIFIED';
  const identityStatus: IndiaVerificationStatusCode = idRegistryVerified ? 'REGISTRY_VERIFIED' : signedIdOk ? 'DOCUMENT_AUTHENTICATED' : 'NOT_VERIFIED';
  const bankStatus: IndiaVerificationStatusCode = bankVerified ? 'BANK_VERIFIED' : bankFormatValid ? 'FORMAT_VALID' : 'NOT_VERIFIED';

  const overallStatuses = [...new Set<IndiaVerificationStatusCode>([
    panStatus,
    ...(gstApplicable ? [gstStatus] : []),
    ...(cinApplicable ? [cinStatus] : []),
    identityStatus,
    bankStatus,
  ])];

  return {
    country: 'IN',
    overallStatuses,
    capabilities: {
      manualOfficialSourceCheckable: ['PAN', ...(gstApplicable ? ['GST' as const] : []), ...(cinApplicable ? ['BUSINESS' as const] : [])],
      consentSignedIdentitySupported: true,
      requiresAuthorizedExternalAccess: [
        'Automated PAN government/Protean/UTIITSL API verification',
        'Automated GSTIN government/GSP API verification',
        'Automated MCA CIN/LLPIN API verification',
        'Authorized bank account ownership verification (NPCI / Penny-Drop / Account Aggregator)',
        'Authoritative Aadhaar DigiLocker API & India sanctions/PEP screening',
      ],
    },
    categories: {
      pan: {
        status: panStatus,
        applicable: true,
        formatValid: panFormatValid,
        documentAuthenticated: false,
        registryVerified: panRegistryVerified,
        bankVerified: false,
        ocrMatched: slotOcrMatched(app, 'PAN:'),
        manualOfficialSourceRecorded: Boolean(panManual),
        ...(panManual ? { manualOfficialSource: toManualSummary(panManual) } : {}),
        requiresAuthorizedExternalAccess: !panRegistryVerified,
        note: panRegistryVerified
          ? 'Verified via authorized provider API.'
          : panManual
            ? 'Manual official-source check recorded from Income Tax e-Filing portal; NOT automated government API verification.'
            : panFormatValid
              ? 'Format valid only; requires manual official-source check or authorized API.'
              : 'Not verified.',
      },
      gstin: {
        status: gstStatus,
        applicable: gstApplicable,
        formatValid: gstFormatValid,
        documentAuthenticated: false,
        registryVerified: gstRegistryVerified,
        bankVerified: false,
        ocrMatched: slotOcrMatched(app, 'GST:'),
        manualOfficialSourceRecorded: Boolean(gstManual),
        ...(gstManual ? { manualOfficialSource: toManualSummary(gstManual) } : {}),
        requiresAuthorizedExternalAccess: gstApplicable && !gstRegistryVerified,
        note: !gstApplicable
          ? 'GST not declared applicable.'
          : gstRegistryVerified
            ? 'Verified via authorized provider API.'
            : gstManual
              ? 'Manual official-source check recorded from GST portal; NOT automated government API verification.'
              : gstFormatValid
                ? 'Checksum and format valid only; requires manual GST portal check or authorized API.'
                : 'Not verified.',
      },
      cin: {
        status: cinStatus,
        applicable: cinApplicable,
        formatValid: cinFormatValid,
        documentAuthenticated: false,
        registryVerified: cinRegistryVerified,
        bankVerified: false,
        ocrMatched: slotOcrMatched(app, 'BUSINESS:'),
        manualOfficialSourceRecorded: Boolean(cinManual),
        ...(cinManual ? { manualOfficialSource: toManualSummary(cinManual) } : {}),
        requiresAuthorizedExternalAccess: cinApplicable && !cinRegistryVerified,
        note: !cinApplicable
          ? 'CIN/LLPIN check applies only to Company or LLP entities.'
          : cinRegistryVerified
            ? 'Verified via authorized provider API.'
            : cinManual
              ? 'Manual official-source check recorded from MCA portal; NOT automated government API verification.'
              : cinFormatValid
                ? 'Format valid only; requires manual MCA portal check or authorized API.'
                : 'Not verified.',
      },
      identity: {
        status: identityStatus,
        applicable: true,
        formatValid: p.people.every(x => Boolean(x.identityReference)),
        documentAuthenticated: signedIdOk,
        registryVerified: idRegistryVerified,
        bankVerified: false,
        ocrMatched: slotOcrMatched(app, 'IDENTITY:'),
        manualOfficialSourceRecorded: false,
        requiresAuthorizedExternalAccess: !idRegistryVerified,
        note: idRegistryVerified
          ? 'Identity verified via authorized DigiLocker/provider API.'
          : signedIdOk
            ? 'Consent-based digitally signed identity document authenticated cryptographically (distinct from automated government API registry check).'
            : 'Plain uploads and OCR do not authenticate identity; provide consent-based digitally signed evidence or authorized DigiLocker.',
      },
      bank: {
        status: bankStatus,
        applicable: true,
        formatValid: bankFormatValid,
        documentAuthenticated: false,
        registryVerified: false,
        bankVerified,
        ocrMatched: slotOcrMatched(app, 'BANK:'),
        manualOfficialSourceRecorded: false,
        requiresAuthorizedExternalAccess: !bankVerified,
        note: bankVerified
          ? 'Bank account ownership verified via authorized bank/API integration.'
          : 'Bank account ownership verification remains PENDING until an authorized bank, NPCI penny-drop, or Account Aggregator API integration is available.',
      },
    },
  };
}
