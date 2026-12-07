import {it,expect} from 'vitest';
import {verificationState} from './kyc-state.js';
it('never presents unavailable, unknown or expired provider evidence as passed',()=>{
 expect(verificationState('PASSED',{verified_until:'2026-01-01T00:00:00Z'},Date.parse('2026-12-02'))).toBe('EXPIRED');
 expect(verificationState('INCONCLUSIVE',{code:'verification_provider_not_configured'})).toBe('UNAVAILABLE');
 expect(verificationState('WAITING',{code:'provider_result_unknown'})).toBe('UNKNOWN');
 expect(verificationState('FAILED',{code:'document_rejected'})).toBe('FAILED');
 expect(verificationState('INCONCLUSIVE',{code:'manual_field_confirmation_required'})).toBe('MANUAL_REVIEW');
 expect(verificationState('RUNNING',{})).toBe('IN_PROGRESS');expect(verificationState('QUEUED',{})).toBe('QUEUED');
});

it('classifies missing hosted access as unavailable rather than a document-review task',()=>{expect(verificationState('INCONCLUSIVE',{code:'sumsub_sandbox_access_required'})).toBe('UNAVAILABLE');expect(verificationState('INCONCLUSIVE',{code:'provider_product_not_enabled'})).toBe('UNAVAILABLE');});
