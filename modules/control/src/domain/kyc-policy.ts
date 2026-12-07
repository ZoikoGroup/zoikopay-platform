import {onboardingOwnership,onboardingCddPeople} from '@zoiko/contracts';
import type {KycProfile} from './kyc.js';
export const indiaPolicy='IN_EVIDENCE_2';
const rbiPA='https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896';
const rbiKyc='https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13141';
/** Requirements are conservative sandbox policy, not a claim of PA/CKYCR authorization. */
export function requirementBasis(p:KycProfile,kind:string,subject:string){
 const corporate=!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type);
 const entityParagraph=p.entity_type==='COMPANY'?'33':p.entity_type==='SOLE_PROPRIETOR'?'30–32':p.entity_type==='TRUST'?'35':'34';
 const map:Record<string,{basis:string;method:string;classification:string}>={
 PAN:{basis:subject==='business'&&corporate?`RBI KYC paragraph ${entityParagraph}: entity PAN`:'RBI KYC paragraph 23 PAN/Form 60 routes; proprietor CDD paragraph 30. Zoiko currently supports the PAN route only',method:'Authorized PAN verification and identity/name comparison; upload is supporting evidence only',classification:'REGULATORY_BASELINE'},
 BUSINESS:{basis:`RBI KYC paragraphs ${entityParagraph}; PA paragraph 13 merchant due diligence`,method:'Authorized registry verification plus certified business evidence',classification:'REGULATORY_BASELINE'},
 BUSINESS_SECOND:{basis:'RBI KYC paragraph 31: two business/activity proofs; paragraph 32 exception requires satisfaction and contact-point verification',method:'Second distinct business/activity proof; no automatic one-document waiver',classification:'REGULATORY_BASELINE'},
 CONSTITUTION:{basis:p.entity_type==='COMPANY'?'RBI KYC paragraph 33: Memorandum and Articles of Association':p.entity_type==='TRUST'?'RBI KYC paragraph 35: trust deed':'RBI KYC paragraph 34; LLP agreement collected under Zoiko entity policy',method:'Independent constitution/deed/registration review against entity and registry',classification:p.entity_type==='LLP'?'ZOIKO_POLICY':'REGULATORY_BASELINE'},
 GST:{basis:'GST registration applies only where applicable; RBI KYC paragraph 31 lists GST as an alternative business proof',method:'Authorized GSTIN status and embedded PAN comparison',classification:'CONDITIONAL'},
 IDENTITY:{basis:'RBI KYC paragraph 23 and paragraph 5(1)(xiv): OVD; associated-person CDD paragraphs 33–38',method:'Authorized identity verification or authorized CKYCR retrieval, plus likeness/identity controls as applicable',classification:'REGULATORY_BASELINE'},
 ADDRESS:{basis:subject==='business'?'PA paragraph 13 business due diligence; RBI KYC entity address requirements':'RBI KYC paragraph 5(1)(xiv): current OVD; limited deemed-OVD address alternatives need follow-up',method:'Current address matching; OVD with current address preferred. Deemed OVD cannot waive follow-up verification',classification:subject==='business'?'ZOIKO_POLICY':'REGULATORY_BASELINE'},
 BANK:{basis:'RBI PA paragraph 13: merchant own-account validation',method:'Authorized bank-account ownership/name verification. Cheque or statement alone does not establish ownership',classification:'REGULATORY_BASELINE'},
 OWNERSHIP:{basis:'RBI KYC beneficial-owner definition and paragraph 38: ownership/control, with senior-management fallback',method:'Trace natural-person ownership and control; company/partnership interest above 10% or other control; independently verify relevant people',classification:'REGULATORY_BASELINE'},
 AUTHORITY:{basis:`RBI KYC paragraph ${entityParagraph}: authority to transact`,method:'Review authority and bind signatory to verified identity',classification:'REGULATORY_BASELINE'},
 EDD:{basis:'RBI risk-based CDD; Zoiko enhanced-review policy for PEP, complex ownership, regulated activity and requested capabilities',method:'Independent enhanced due diligence, source-of-funds and senior approval',classification:'RISK_BASED'},
 SELFIE:{basis:'Zoiko direct-provider capture policy; not a universal document requirement',method:'Authorized liveness and face matching; no inference from a static upload',classification:'ZOIKO_POLICY'}
 };
 map.SANCTIONS={basis:'RBI KYC sanctions-screening obligations; PA paragraph 13 background checks',method:'Authorized current sanctions/PEP screening, match resolution and independent review',classification:'REGULATORY_BASELINE'};
 map.WEBSITE={basis:'PA paragraph 13 background and business due diligence; Zoiko web-checkout capability policy',method:'Business legitimacy review; no inferred authenticity from a submitted URL',classification:'RISK_BASED'};
 map.DIRECTOR={basis:'RBI KYC paragraph 33: company and relevant management information',method:'Authorized registry comparison and independent discrepancy review',classification:'REGULATORY_BASELINE'};
 map.LIVENESS={basis:'Zoiko risk-based identity capture policy; not a universal statutory selfie requirement',method:'Authorized liveness provider evidence bound to this person and submission',classification:'ZOIKO_POLICY'};
 map.FACE_MATCH={basis:'Zoiko direct identity comparison policy',method:'Authorized comparison of current captured face against the verified identity evidence',classification:'ZOIKO_POLICY'};
 map.DOCUMENT_AUTHENTICITY={basis:'Zoiko evidence-integrity and provider-verification policy',method:'Authorized authenticity signals and independent review; OCR/antivirus alone are insufficient',classification:'ZOIKO_POLICY'};
 const item=map[kind]??{basis:'Zoiko sandbox policy',method:'Independent review',classification:'ZOIKO_POLICY'};
 return {requirement_id:kind+':'+subject,policy:indiaPolicy,...item,collection_basis:'ZOIKO_UPLOAD_FALLBACK: supporting files are collected while authorized retrieval is unavailable; an upload is not itself regulatory verification',sources:[{url:rbiPA,section:'13 (merchant CDD; applicability subject to authorization)'},{url:rbiKyc,section:item.basis}],approval_gate:'CURRENT_EVIDENCE_AND_AUTHORIZED_VERIFICATION_AND_INDEPENDENT_REVIEW',mock_evidence_acceptable_for_real_approval:false};
}
export function ckycrAvailability(){return {status:'BLOCKED_NOT_AUTHORIZED',retrieval_enabled:false,consent_required:true,authorization_required:true,reason:'Registered reporting-entity or authorized partner access, retrieval contract and subject-specific consent are required. No CKYCR account is configured. Uploads and consent alone do not authorize registry access.',source:'https://uat.ckycindia.in/ckyc/assets/doc/Download_Consent_Notification.pdf',satisfies_requirements:false};}

export function ownershipScope(p:KycProfile){return onboardingOwnership(p);}
export function cddPeople(p:KycProfile){return onboardingCddPeople(p) as KycProfile['persons'];}
