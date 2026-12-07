import type {FieldRule} from '../../../packages/contracts/src/onboarding-policy';
export function OnboardingFieldIndicator({rule}:{rule?:FieldRule}){
 if(!rule)return null;
 return <span className="kyc-field-indicator" aria-hidden="true" title={rule.reason}>{rule.required&&<span className="kyc-required"> *</span>}<small>{rule.classification==='CONDITIONAL'?'Required when applicable':rule.required?rule.stage==='DRAFT'?'Required to save draft':'Required before submission':'Optional'}</small></span>;
}
