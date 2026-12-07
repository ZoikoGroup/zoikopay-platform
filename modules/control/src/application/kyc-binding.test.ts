import {describe,it,expect} from 'vitest';
import type {Database} from '@zoiko/shared-kernel';
import {approvalBindingFailure,decisionMaterial} from './kyc-binding.js';
const database=(rows:unknown[][])=>({execute:async()=>({rows:rows.shift()??[]})}) as unknown as Database;
const material=()=>[[{profile_cipher:'encrypted-only',policy_version:'IN_SANDBOX_4'}],[{id:'doc',application_version:2,content_hash:'digest',status:'READY'}],[{id:'job',status:'PASSED',result:{provider:'ZOIKO_MOCK',simulated:true}}]];
describe('immutable sandbox approval binding',()=>{
 it('denies historical approvals without inventing a decision snapshot',async()=>{expect(await approvalBindingFailure(database([[{detail:{submission_version:3}}]]),'app',3)).toBe('merchant_kyc_approval_binding_missing');});
 it('binds exact current results without storing decrypted identity data',async()=>{const m=await decisionMaterial(database(material()),'app',3);expect(m.snapshot.checks[0]).not.toHaveProperty('result');expect(await approvalBindingFailure(database([[{detail:{submission_version:3,decision_digest:m.digest}}],...material()]),'app',3)).toBeNull();});
 it('rejects changed submissions and result digests',async()=>{expect(await approvalBindingFailure(database([[{detail:{submission_version:2,decision_digest:'old'}}]]),'app',3)).toBe('merchant_kyc_approval_submission_changed');expect(await approvalBindingFailure(database([[{detail:{submission_version:3,decision_digest:'old'}}],...material()]),'app',3)).toBe('merchant_kyc_approval_evidence_changed');});
});
