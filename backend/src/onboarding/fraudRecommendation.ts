/**
 * Which fraud-protection tier the onboarding form badges as "Recommended · preview".
 * Owner-approved rule (2026-12-15). It is a display hint only: it does not choose a tier for the
 * merchant, set a price or activate any service. Shared by the backend and the frontend.
 */
import { DEFAULT_RESTRICTIONS } from './verificationCoverage.js';
import type { Profile } from './policy.js';

export type FraudTier = 'STANDARD' | 'PLUS' | 'PRO';
type Inputs = Pick<Profile, 'country' | 'category' | 'pep' | 'complexOwnership' | 'capabilities'>;

export function recommendedFraudTier(p: Inputs): FraudTier {
    if (p.category === 'REGULATED' || p.pep === true || p.complexOwnership === true || DEFAULT_RESTRICTIONS[p.country] !== undefined)
        return 'PRO';
    if (p.capabilities.includes('CROSS_BORDER') || (p.capabilities.includes('CARD_PAYMENTS') && p.capabilities.includes('WEB_CHECKOUT')))
        return 'PLUS';
    return 'STANDARD';
}
