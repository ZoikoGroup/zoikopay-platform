import { describe, it, expect } from 'vitest';
import { reduceEvidence } from './reducer.js';
const current = { status: 'PROCESSING' as const, outcome: 'PENDING' as const, kind: 'CHARGE' as const, amount_minor: '4900', currency: 'USD' };
describe('payment evidence safety', () => {
    it('keeps ambiguous outcomes processing, never failed', () => { expect(reduceEvidence(current, { attempt_ref: 'sim', outcome: 'UNKNOWN', amount_minor: '4900', currency: 'USD' })).toMatchObject({ status: 'PROCESSING', outcome: 'UNKNOWN' }); });
    it('keeps terminal capture evidence and flags contradictory late evidence', () => { expect(reduceEvidence({ ...current, status: 'SUCCEEDED', outcome: 'SUCCEEDED' }, { attempt_ref: 'sim', outcome: 'FAILED', amount_minor: '4900', currency: 'USD' })).toMatchObject({ status: 'SUCCEEDED', outcome: 'SUCCEEDED', conflict: true, changed: false }); });
    it('ignores stale authentication and unknown events after a terminal result',()=>{for(const outcome of ['SUCCEEDED','FAILED'] as const)for(const stale of ['REQUIRES_CUSTOMER_ACTION','UNKNOWN'] as const)expect(reduceEvidence({...current,status:outcome,outcome},{attempt_ref:'sim',outcome:stale,amount_minor:'4900',currency:'USD'})).toMatchObject({status:outcome,outcome,conflict:false,changed:false});});
    it('refuses wrong amount or currency as evidence of success', () => { for (const e of [{ amount_minor: '4899', currency: 'USD' }, { amount_minor: '4900', currency: 'EUR' }])
        expect(reduceEvidence(current, { attempt_ref: 'sim', outcome: 'SUCCEEDED', ...e })).toMatchObject({ status: 'PROCESSING', outcome: 'PENDING', conflict: true }); });
    it('never turns the original charge into a refund state', () => { expect(reduceEvidence({ ...current, status: 'SUCCEEDED', kind: 'REFUND' }, { attempt_ref: 'sim', outcome: 'SUCCEEDED', amount_minor: '4900', currency: 'USD' })).toMatchObject({ status: 'SUCCEEDED', outcome: 'SUCCEEDED' }); });
});
