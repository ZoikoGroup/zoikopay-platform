import {render,screen,fireEvent} from '@testing-library/react';
import {it,expect,vi} from 'vitest';
import {KycVerificationCenter,type VerificationCenterData} from './KycVerificationCenter';
const seed=():VerificationCenterData=>({status:'DRAFT',version:1,profile:{legal_name:'Fictional Enterprise',entity_type:'COMPANY'},requirements:[{kind:'PAN',subject_id:'business'}],documents:[],jobs:[],risk:{policy_version:'IN_SANDBOX_4',score:65,level:'HIGH',method:'DETERMINISTIC_SANDBOX_RULES',confidence:null,confidence_reason:'Rule-based prioritization, not identity proof.',enhanced_due_diligence:true,duplicate_identity:true,requested_capabilities:['WEB_CHECKOUT'],flags:[{code:'DUPLICATE_IDENTITY',severity:'HIGH',reason:'A reference is shared; this is not proof of fraud.',remediation:'Correct the duplicate application.'}]},verification_adapters:[{kind:'PAN',adapter:'ZOIKO_MOCK',authorized_provider_connected:false}]});
it('shows risk reasons, required remediation and requested capabilities without granting live access',()=>{render(<KycVerificationCenter application={seed()} canViewInternalRisk onNavigate={()=>{}}/>);expect(screen.getByText('Rule score 65/100')).toBeInTheDocument();expect(screen.getByText('Correct the duplicate application.')).toBeInTheDocument();expect(screen.getByText('Web checkout · requested')).toBeInTheDocument();expect(screen.getByText('Live payments disabled')).toBeInTheDocument();});
it('navigates to the actual document checklist',()=>{const move=vi.fn();render(<KycVerificationCenter application={seed()} onNavigate={move}/>);fireEvent.click(screen.getByRole('button',{name:'Review document checklist'}));expect(move).toHaveBeenCalledWith('kyc-document-collection');});
it('excludes earlier submissions and identifies unconfigured checks without fake confidence',()=>{const a={...seed(),submitted_version:2,jobs:[{id:'old',kind:'PAN',status:'PASSED',attempts:1,submission_version:1},{id:'new',kind:'PAN',status:'INCONCLUSIVE',attempts:2,submission_version:2,result:{provider:'NOT_CONFIGURED',simulated:false,code:'verification_provider_not_configured'}}]};render(<KycVerificationCenter application={a} onNavigate={()=>{}}/>);expect(screen.getAllByText('0 / 1')).toHaveLength(2);expect(screen.getByText('Provider not connected')).toBeInTheDocument();expect(screen.getByText('Not established')).toBeInTheDocument();expect(screen.queryByText('Passed')).toBeNull();});
it('shows exact provider access blockers per subject and never labels configuration as real verification',()=>{
 const a={...seed(),verification_readiness:{environment:'sandbox',real_verified:false,live_enabled:false,checks:[{kind:'PAN',subject_id:'person_owner',provider:'CASHFREE_SANDBOX',status:'BLOCKED',configured:true,dispatch_preconditions_met:false,real_verified:false,evidence:null,blockers:[{code:'APPROVED_TEST_FIXTURE_REQUIRED',owner:'OPERATOR',action:'Authorize the exact fictional fixture.'}]}],ckycr:{status:'BLOCKED_NOT_AUTHORIZED',real_verified:false,blockers:[{code:'CKYCR_CURRENT_API_CONTRACT_REQUIRED',owner:'PROVIDER',action:'Obtain the authorized current API contract.'}]}}};
 render(<KycVerificationCenter application={a} canViewInternalRisk onNavigate={()=>{}}/>);
 expect(screen.getByText('Authorize the exact fictional fixture.')).toBeInTheDocument();
 expect(screen.getByText('Configured · not proof of connectivity')).toBeInTheDocument();
 expect(screen.getByText(/Obtain the authorized current API contract/)).toBeInTheDocument();
 expect(screen.getByText('Real verification: not established')).toBeInTheDocument();
});

it('excludes expired results from passed coverage and labels manual transcription separately',()=>{
 const a={...seed(),jobs:[{id:'expired',kind:'PAN',status:'PASSED',verification_state:'EXPIRED',attempts:1},{id:'manual',kind:'DOCUMENT',status:'PASSED',attempts:1,result:{provider:'HUMAN_FIELD_REVIEW',source:'MANUAL_TRANSCRIPTION',simulated:true}}]};
 render(<KycVerificationCenter application={a} onNavigate={()=>{}}/>);expect(screen.getByText('1 / 2')).toBeInTheDocument();expect(screen.getByText('Expired')).toBeInTheDocument();expect(screen.getByText('Manual field transcription · not authenticity')).toBeInTheDocument();
});

it('keeps payment activation restricted after KYC approval until an explicit capability is enabled',()=>{
 const app={...seed(),status:'APPROVED',approval_integrity:{status:'BOUND_SANDBOX_DECISION'},payment_capabilities:[{capability:'CARD_PAYMENTS',status:'REQUESTED',sandbox_enabled:false}]};const view=render(<KycVerificationCenter application={app} onNavigate={()=>{}}/>);expect(screen.getByText('Restricted')).toBeInTheDocument();expect(screen.queryByText('Sandbox only')).toBeNull();view.rerender(<KycVerificationCenter application={{...app,payment_capabilities:[{capability:'CARD_PAYMENTS',status:'APPROVED',sandbox_enabled:true}]}} onNavigate={()=>{}}/>);expect(screen.getByText('Sandbox only')).toBeInTheDocument();
});

it('hides internal assessments by default even when raw reviewer data reaches the component',()=>{
 const view=render(<KycVerificationCenter application={seed()} onNavigate={()=>{}}/>);
 expect(screen.queryByText(/Rule score|Risk priority|Risk & enhanced review/)).toBeNull();
 expect(screen.queryByText(/Correct the duplicate|reference is shared/)).toBeNull();
 expect(screen.getByText('Live payments disabled')).toBeInTheDocument();
 view.rerender(<KycVerificationCenter application={seed()} canViewInternalRisk onNavigate={()=>{}}/>);
 expect(screen.getByText('Rule score 65/100')).toBeInTheDocument();
 view.rerender(<KycVerificationCenter application={seed()} onNavigate={()=>{}}/>);
 expect(screen.queryByText('Rule score 65/100')).toBeNull();
});
