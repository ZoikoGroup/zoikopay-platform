/**
 * Explicit frontend contract boundary for onboarding country catalogs, validation schemas,
 * and compliance constants. Isolates UI pages and tests from backend directory internals.
 */
export type { Profile, Requirement } from '../../../backend/src/onboarding/policy';
export {
  supportsVerification,
  forCountry,
  issuesForStep,
  draftStepComplete,
  profileSchema,
} from '../../../backend/src/onboarding/policy';
export { recommendedFraudTier } from '../../../backend/src/onboarding/fraudRecommendation';
export { countries } from '../../../backend/src/onboarding/countries';
export { countryConfig, ibanCountry } from '../../../backend/src/onboarding/countryConfig';
export { IBAN, VERIFIED } from '../../../backend/src/onboarding/countryRegistry';
export { BUSINESS_PAN_STATUS, PAN_FORMAT, gstinCheckCharacter } from '../../../backend/src/onboarding/indiaIdentifiers';
export { countryTax, countryRegistration } from '../../../backend/src/onboarding/countryTax';
export { callingCodes, subdivisions, usesSsn } from '../../../backend/src/onboarding/representative';
export {
  AADHAAR_UPLOAD_REFUSAL,
  NON_UPLOADABLE_TYPES,
  providerOnlyEvidence,
} from '../../../backend/src/onboarding/aadhaar';
