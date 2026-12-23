import { describe, it, expect } from 'vitest';
import { recommendedFraudTier } from '../src/onboarding/fraudRecommendation.js';

const base = { country: 'IN', category: '' as const, pep: false, complexOwnership: false, capabilities: [] as ('CARD_PAYMENTS' | 'WEB_CHECKOUT' | 'CROSS_BORDER')[] };

describe('recommended fraud-protection tier (display hint only)', () => {
    it('recommends Standard by default and for a single payment option', () => {
        expect(recommendedFraudTier(base)).toBe('STANDARD');
        expect(recommendedFraudTier({ ...base, pep: null, complexOwnership: null })).toBe('STANDARD');
        expect(recommendedFraudTier({ ...base, capabilities: ['CARD_PAYMENTS'] })).toBe('STANDARD');
        expect(recommendedFraudTier({ ...base, capabilities: ['WEB_CHECKOUT'] })).toBe('STANDARD');
    });
    it('recommends Plus for cross-border, or card payments with website checkout', () => {
        expect(recommendedFraudTier({ ...base, capabilities: ['CROSS_BORDER'] })).toBe('PLUS');
        expect(recommendedFraudTier({ ...base, capabilities: ['CARD_PAYMENTS', 'WEB_CHECKOUT'] })).toBe('PLUS');
    });
    it('recommends Pro for regulated, PEP, complex ownership or a restricted country, whatever the payment options', () => {
        for (const p of [{ category: 'REGULATED' as const }, { pep: true }, { complexOwnership: true }, { country: 'MM' }, { country: 'KP' }])
            expect(recommendedFraudTier({ ...base, capabilities: ['CROSS_BORDER'], ...p }), JSON.stringify(p)).toBe('PRO');
    });
});
