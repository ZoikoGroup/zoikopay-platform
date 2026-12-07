/** Legal/provider boundaries are deliberately fail-closed; configuration alone is not approval. */
export function kycGovernance(){return {version:'KYC_GOVERNANCE_1',jurisdiction:'IN',operating_model:'UNCONFIRMED',operating_model_authority:null,effective_policy:'IN_EVIDENCE_2',live_enabled:false,
 evidence_routes:[
  {id:'STANDARD',enabled:true,status:'SANDBOX_ONLY',basis:'Existing India evidence policy; proprietor two-distinct-business-proof route.',merchant_selectable:false},
  {id:'DISCRETIONARY_ONE_PROOF',enabled:false,status:'REQUIRES_POLICY_OR_LEGAL_APPROVAL',basis:'RBI KYC paragraph 32 applicability and institution satisfaction require approved policy.',required_controls:['REVIEWER_REASON_SECOND_PROOF_UNAVAILABLE','PHYSICAL_CONTACT_POINT_VERIFICATION','BUSINESS_ACTIVITY_VERIFICATION','INDEPENDENT_APPROVAL'],merchant_selectable:false},
  {id:'PA_SPECIFIC_ALTERNATIVE',enabled:false,status:'REQUIRES_POLICY_OR_LEGAL_APPROVAL',basis:'PA Directions applicability and exact merchant eligibility must be approved under the confirmed funds-flow model.',required_controls:['PG_PA_MODEL_APPROVAL','DOMESTIC_AND_EXPORT_TURNOVER','CKYCR_OR_AUTHORIZED_FALLBACK','PAN_OR_APPROVED_FORM60_ROUTE','PHYSICAL_CONTACT_POINT_VERIFICATION','CERTIFIED_OVD','INDEPENDENT_APPROVAL'],merchant_selectable:false}],
 identity_routes:[
  {id:'OVD_PROVIDER',enabled:false,status:'BLOCKED_EXTERNAL_DEPENDENCY',dependencies:['AUTHORIZED_PROVIDER_SANDBOX','SCOPED_CONSENT','APPROVED_FICTIONAL_FIXTURES']},
  {id:'AADHAAR_OFFLINE',enabled:false,status:'REQUIRES_POLICY_OR_LEGAL_APPROVAL',dependencies:['LAWFUL_OVSE_PURPOSE_AND_CONSENT','ISSUED_XML_OR_QR_SPECIFICATION','PINNED_UIDAI_TRUST_MATERIAL_AND_ROTATION','APPROVED_FICTIONAL_SIGNED_FIXTURE','HARDENED_SIGNATURE_VALIDATOR'],unmasked_number_collection:false},
  {id:'AADHAAR_ONLINE',enabled:false,status:'BLOCKED_EXTERNAL_DEPENDENCY',dependencies:['LEGAL_AUTHENTICATION_AUTHORIZATION','AUTHORIZED_INTEGRATION_CONTRACT_AND_CREDENTIALS'],unmasked_number_collection:false},
  {id:'CKYCR',enabled:false,status:'BLOCKED_EXTERNAL_DEPENDENCY',dependencies:['REPORTING_ENTITY_OR_AUTHORIZED_PARTNER','ISSUED_API_CONTRACT','SCOPED_CONSENT_AND_AUTHENTICATION','AUTHORIZED_SANDBOX_FIXTURES']}],
 retention:{status:'REQUIRES_POLICY_OR_LEGAL_APPROVAL',automatic_deletion_enabled:false,reason:'Retention period, legal holds and deletion authorization require approved policy; historical evidence is preserved.'},
 cross_border:{status:'RESTRICTED',classification:'FUNDS_FLOW_AND_AUTHORIZATION_REQUIRED',foreign_card_alone_establishes_pa_cb:false,live_enabled:false}};}
