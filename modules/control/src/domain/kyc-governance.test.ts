import {it,expect} from 'vitest';import {kycGovernance} from './kyc-governance.js';
it('never enables legal exceptions, Aadhaar, CKYCR or cross-border processing from configuration or turnover alone',()=>{
 const p=kycGovernance();expect(p.operating_model).toBe('UNCONFIRMED');expect(p.evidence_routes.filter(x=>x.enabled).map(x=>x.id)).toEqual(['STANDARD']);expect(p.evidence_routes.every(x=>!x.merchant_selectable)).toBe(true);expect(p.identity_routes.every(x=>!x.enabled)).toBe(true);expect(p.cross_border.foreign_card_alone_establishes_pa_cb).toBe(false);expect(p.retention.automatic_deletion_enabled).toBe(false);expect(p.live_enabled).toBe(false);
});
