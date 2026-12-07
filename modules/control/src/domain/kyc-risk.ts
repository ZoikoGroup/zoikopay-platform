import {onboardingEnhanced} from '@zoiko/contracts';
import {cddPeople,ownershipScope} from './kyc-policy.js';
import type { KycProfile } from './kyc.js';
export const riskPolicy='IN_SANDBOX_4';
export const capabilities=['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER'] as const;
export interface DueDiligence { capabilities:typeof capabilities[number][]; category:'RETAIL'|'SERVICES'|'DIGITAL'|'REGULATED'; annual_turnover_minor:string;annual_export_turnover_minor?:string; complex_ownership:boolean; politically_exposed:boolean; source_of_funds:string; business_model:string }
export function enhancedRequired(p:KycProfile){return onboardingEnhanced(p);}
export function verificationPlan(p:KycProfile){
 const plan=[{kind:'PAN',subject_id:'business'},{kind:'BANK',subject_id:'business'},{kind:'ADDRESS',subject_id:'business'},{kind:'SANCTIONS',subject_id:'business'}];
 if(p.gst_applicable)plan.push({kind:'GST',subject_id:'business'});
 if(p.entity_type!=='INDIVIDUAL')plan.push({kind:'BUSINESS',subject_id:'business'});
 if(!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type))plan.push({kind:'AUTHORITY',subject_id:'business'});
 if(p.contact?.website||p.due_diligence?.capabilities.includes('WEB_CHECKOUT'))plan.push({kind:'WEBSITE',subject_id:'business'});
 if(enhancedRequired(p))plan.push({kind:'EDD',subject_id:'business'});
 for(const person of cddPeople(p)){for(const kind of ['IDENTITY','PAN','ADDRESS',...(person.role==='OWNER'||person.control_person||person.senior_managing_official?['OWNERSHIP']:[])])plan.push({kind,subject_id:person.id});}
 for(const person of p.persons.filter(x=>x.role==='DIRECTOR'||x.relationship==='DIRECTOR'))plan.push({kind:'DIRECTOR',subject_id:person.id});
 return plan;
}
export function riskAssessment(p:KycProfile,duplicateCount=0,providerFlags:string[]=[]){
 const flags:{code:string;severity:string;points:number;reason:string;remediation:string}[]=[];
 const flag=(code:string,severity:string,points:number,reason:string,remediation:string)=>flags.push({code,severity,points,reason,remediation});
 const d=p.due_diligence;
 if(!d)flag('BUSINESS_CONTEXT_MISSING','MEDIUM',15,'Payment capabilities and business risk context have not been declared.','Complete the business risk profile.');
 if(d?.politically_exposed)flag('PEP_DECLARED','HIGH',40,'A politically exposed relationship was declared; this is not a screening result.','Provide enhanced due-diligence evidence and obtain independent review.');
 if(d?.complex_ownership)flag('COMPLEX_OWNERSHIP','HIGH',25,'Ownership includes indirect or complex control.','Provide an ownership chain and supporting evidence.');
 if(d?.category==='REGULATED')flag('REGULATED_ACTIVITY','HIGH',35,'The declared business category needs additional due diligence.','Provide the relevant licence and business rationale in enhanced evidence.');
 if(d?.capabilities.includes('CROSS_BORDER'))flag('CROSS_BORDER_REQUEST','HIGH',35,'Cross-border capability is requested but is not provisioned in this sandbox.','Complete enhanced due diligence; separate capability authorization is still required.');
 if(d&&BigInt(d.annual_turnover_minor)>=100000000n)flag('HIGH_DECLARED_VOLUME','MEDIUM',20,'Declared annual INR turnover meets the sandbox enhanced-review threshold.','Provide source-of-funds and business-model evidence.');
 if(!p.contact?.website)flag('WEBSITE_NOT_PROVIDED','LOW',5,'No business website is declared.','Provide a website for website checkout, or document the offline sales channel.');
 if(!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)&&!ownershipScope(p).complete)flag('OWNERSHIP_MISSING','HIGH',40,'No beneficial owner has been declared.','Declare beneficial ownership and controlling persons.');
 if(duplicateCount)flag('DUPLICATE_IDENTITY','HIGH',60,'An identity reference is also associated with another application in this tenant. This is a review signal, not proof of fraud.','Correct duplicate applications or request compliance investigation. No automatic identity merge is performed.');
 for(const code of [...new Set(providerFlags)].slice(0,20))flag('EXTERNAL_'+code,'HIGH',40,'An authorized sandbox provider reported a review finding: '+code+'. This is test evidence, not proof of fraud.','Inspect the provider evidence and resolve the discrepancy through independent compliance review.');
 const score=Math.min(100,flags.reduce((n,f)=>n+f.points,0));
 return {policy_version:riskPolicy,score,level:score>=60?'HIGH':score>=25?'MEDIUM':'LOW',method:'DETERMINISTIC_SANDBOX_RULES',confidence:null,confidence_reason:'Rule-based prioritization, not a probability of fraud or proof of identity.',enhanced_due_diligence:enhancedRequired(p)||providerFlags.some(x=>['PEP','SANCTIONS_MATCH','SCREENING_HIT'].includes(x)),flags,duplicate_identity:duplicateCount>0,country_supported:p.country==='IN',live_enabled:false,requested_capabilities:d?.capabilities??['CARD_PAYMENTS'],capability_grants:[]};
}
export const verificationAdapters=['PAN','GST','BUSINESS','IDENTITY','BANK','OWNERSHIP','ADDRESS','AUTHORITY','DIRECTOR','WEBSITE','SANCTIONS','EDD'].map(kind=>({kind,adapter:'ZOIKO_MOCK',mode:'sandbox',authorized_provider_connected:false,normal_identifier_outcome:'INCONCLUSIVE',confidence:null}));
