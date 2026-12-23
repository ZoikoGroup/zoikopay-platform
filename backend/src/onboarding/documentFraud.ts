/**
 * Document authenticity, tamper-indicator, duplicate-document, biometric/liveness, and OCR cross-consistency controls.
 *
 * Security rules:
 * - Local metadata/structural heuristics are advisory anomaly signals ONLY; they never mark a document
 *   authoritatively authentic or confirm fraud by themselves.
 * - An AI-image detector score alone MUST NEVER be treated as proof of fraud or authenticity.
 * - OCR mismatches, suspicious metadata, or cross-application duplicates block automatic approval and route
 *   the application to resubmission or human compliance review.
 */
import type { OcrAssessment } from './ocr.js';
import type { ProviderResult } from './providers.js';

export type FraudSignalStatus = 'CLEAN' | 'REVIEW_REQUIRED' | 'UNCERTAIN';

export interface DocumentFraudAssessment {
  status: FraudSignalStatus;
  signals: string[];
  aiScoreAdvisoryOnly: boolean;
}

const AI_GENERATION_MARKERS = [
  /stable\s*diffusion/i,
  /midjourney/i,
  /dall[·\- ]?e/i,
  /comfyui/i,
  /adobe\s*firefly/i,
  /\bc2pa\b/i,
  /content\s*credentials/i,
  /ai[\s_-]*generated/i,
];

const EDITOR_SOFTWARE_MARKERS = [
  /adobe\s*photoshop/i,
  /\bcanva\b/i,
  /\bgimp\b/i,
  /adobe\s*illustrator/i,
  /\bfigma\b/i,
];

/**
 * Inspect uploaded document bytes (PDF, PNG, JPEG) for tampering indicators, synthetic/editor metadata,
 * truncated structure, and cross-application SHA-256 duplicates. Never reads full PII into findings.
 */
export function inspectDocumentForensics(
  mime: string,
  bytes: Buffer,
  options: { duplicateAcrossApplications?: boolean; advisoryAiScore?: number } = {},
): DocumentFraudAssessment {
  const signals: string[] = [];

  if (options.duplicateAcrossApplications) {
    signals.push('duplicate_document_across_applications');
  }

  // Bounded ASCII/Latin1 scan for metadata headers only (never stored or echoed).
  const headAndTail = Buffer.concat([
    bytes.subarray(0, Math.min(bytes.length, 65536)),
    bytes.length > 65536 ? bytes.subarray(Math.max(65536, bytes.length - 32768)) : Buffer.alloc(0),
  ]).toString('latin1');

  if (AI_GENERATION_MARKERS.some(re => re.test(headAndTail))) {
    signals.push('ai_metadata_marker');
  }
  if (EDITOR_SOFTWARE_MARKERS.some(re => re.test(headAndTail))) {
    signals.push('software_editor_marker');
  }

  if (mime === 'application/pdf') {
    const eofs = headAndTail.match(/%%EOF/g)?.length ?? 0;
    if (/\/ByteRange\b/.test(headAndTail) && eofs >= 2) {
      signals.push('pdf_incremental_tamper_marker');
    }
  } else if (mime === 'image/png' && bytes.length > 128) {
    if (!bytes.includes(Buffer.from('IEND'))) {
      signals.push('truncated_image_structure');
    }
  } else if (mime === 'image/jpeg' && bytes.length > 128) {
    const hasEoi = bytes.length >= 2 && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
    if (!hasEoi) {
      signals.push('truncated_image_structure');
    }
  }

  const aiAdvisory = options.advisoryAiScore !== undefined;
  if (signals.length > 0) {
    return { status: 'REVIEW_REQUIRED', signals, aiScoreAdvisoryOnly: true };
  }
  if (aiAdvisory) {
    return {
      status: 'UNCERTAIN',
      signals: ['advisory_ai_score_present'],
      aiScoreAdvisoryOnly: true,
    };
  }
  return { status: 'CLEAN', signals: [], aiScoreAdvisoryOnly: true };
}

const BIOMETRIC_FAIL_LABELS = new Set([
  'FACE_MISMATCH',
  'SELFIE_MISMATCH',
  'LIVENESS_FAILED',
  'DEEPFAKE',
  'BIOMETRIC_FAILED',
  'LIVENESS_CHECK_FAILED',
]);

const TAMPER_LABELS = new Set([
  'FORGERY',
  'DOCUMENT_TAMPERING',
  'GRAPHIC_EDITOR',
  'SYNTHETIC_DOCUMENT',
  'FAKE_DOCUMENT',
  'SCREEN_PHOTO',
  'AI_GENERATED',
]);

const RESUBMISSION_LABELS = new Set([
  'PHOTOCOPY',
  'BLACK_AND_WHITE',
  'BLURRY',
  'INCOMPLETE_DOCUMENT',
  'UNREADABLE',
  'GLARE',
  'BAD_PROOF_OF_IDENTITY',
]);

export interface ClassifiedProviderFraud {
  tamperingDetected: boolean;
  biometricFailed: boolean;
  resubmissionRequested: boolean;
  reason: string;
}

/** Classify provider rejection labels (e.g., Sumsub FORGERY, AI_GENERATED, FACE_MISMATCH, PHOTOCOPY). */
export function classifyProviderFraudLabels(
  labels: readonly string[],
  rejectType?: 'RETRY' | 'FINAL',
): ClassifiedProviderFraud {
  const upper = labels.map(l => l.trim().toUpperCase());
  const tamperingDetected = upper.some(l => TAMPER_LABELS.has(l));
  const biometricFailed = upper.some(l => BIOMETRIC_FAIL_LABELS.has(l));
  const resubmissionRequested = rejectType === 'RETRY' || upper.some(l => RESUBMISSION_LABELS.has(l));

  if (tamperingDetected) {
    return { tamperingDetected, biometricFailed, resubmissionRequested: false, reason: 'sumsub_document_tampering' };
  }
  if (biometricFailed) {
    return {
      tamperingDetected,
      biometricFailed,
      resubmissionRequested: rejectType === 'RETRY',
      reason: rejectType === 'RETRY' ? 'resubmission_requested' : 'sumsub_biometric_failed',
    };
  }
  if (resubmissionRequested) {
    return { tamperingDetected, biometricFailed, resubmissionRequested: true, reason: 'resubmission_requested' };
  }
  return {
    tamperingDetected: false,
    biometricFailed: false,
    resubmissionRequested: false,
    reason: upper[0] ? `sumsub_rejected_${upper[0].toLowerCase()}` : 'sumsub_rejected_final',
  };
}

export interface AiScoreGuardDecision {
  decision: 'REVIEW_REQUIRED' | 'CORROBORATED_FRAUD';
  proofOfFraud: boolean;
  proofOfAuthenticity: false;
  reason: string;
}

/**
 * Mandatory safety invariant: an AI-image detector score alone is NEVER proof of fraud or authenticity.
 * Fraud rejection requires corroboration from an authoritative provider finding, OCR mismatch, or duplicate.
 */
export function evaluateAiScoreAdvisory(
  aiScore: number,
  corroboratedSignals: readonly string[],
): AiScoreGuardDecision {
  if (!Number.isFinite(aiScore) || aiScore < 0 || aiScore > 1) {
    return {
      decision: 'REVIEW_REQUIRED',
      proofOfFraud: false,
      proofOfAuthenticity: false,
      reason: 'invalid_ai_score_requires_review',
    };
  }
  if (corroboratedSignals.length === 0) {
    return {
      decision: 'REVIEW_REQUIRED',
      proofOfFraud: false,
      proofOfAuthenticity: false,
      reason: 'advisory_ai_score_requires_human_or_provider_corroboration',
    };
  }
  return {
    decision: 'CORROBORATED_FRAUD',
    proofOfFraud: true,
    proofOfAuthenticity: false,
    reason: `corroborated_fraud_${corroboratedSignals[0]}`,
  };
}

export type CombinedVerificationDecision =
  | 'VERIFIED'
  | 'RESUBMISSION_REQUIRED'
  | 'REVIEW_REQUIRED'
  | 'FAILED'
  | 'BLOCKED'
  | 'UNAVAILABLE';

/** Combine OCR consistency, authoritative provider result, document forensics, and biometric/liveness checks. */
export function combineOcrAndProvider(input: {
  ocr?: OcrAssessment;
  providerResult: ProviderResult;
  fraudSignals?: DocumentFraudAssessment;
  biometricAuthorized?: boolean;
  livenessOutcome?: 'PASSED' | 'FAILED' | 'PENDING';
}): { decision: CombinedVerificationDecision; reason: string } {
  if (input.ocr?.status === 'PRIVACY_BLOCK') {
    return { decision: 'BLOCKED', reason: input.ocr.reason };
  }
  if (input.biometricAuthorized === false && input.livenessOutcome !== undefined) {
    return { decision: 'UNAVAILABLE', reason: 'biometric_consent_required' };
  }
  if (input.livenessOutcome === 'FAILED') {
    return { decision: 'FAILED', reason: 'biometric_liveness_failed' };
  }
  if (input.providerResult.outcome === 'FAILED') {
    return { decision: 'FAILED', reason: input.providerResult.reason };
  }
  if (input.ocr?.status === 'MISMATCH') {
    return { decision: 'REVIEW_REQUIRED', reason: 'ocr_provider_inconsistency' };
  }
  if (input.fraudSignals && input.fraudSignals.status !== 'CLEAN') {
    return { decision: 'REVIEW_REQUIRED', reason: input.fraudSignals.signals[0] ?? 'document_fraud_review_required' };
  }
  if (input.ocr?.status === 'REVIEW_REQUIRED') {
    return { decision: 'RESUBMISSION_REQUIRED', reason: input.ocr.reason };
  }
  if (input.livenessOutcome === 'PENDING' || input.providerResult.outcome === 'PENDING') {
    return { decision: 'REVIEW_REQUIRED', reason: 'verification_pending' };
  }
  if (input.providerResult.outcome === 'PASSED' && (!input.ocr || input.ocr.status === 'MATCH')) {
    return { decision: 'VERIFIED', reason: 'verified_with_consistent_ocr' };
  }
  return { decision: 'UNAVAILABLE', reason: input.providerResult.reason };
}
