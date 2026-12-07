// Local configuration inspection only. No provider calls, credential values or personal data.
import {loadCashfreeSandboxConfig} from '../../modules/control/dist/public/index.js';
try{
 const config=loadCashfreeSandboxConfig(process.env.PILOT_CASHFREE_SANDBOX_CONFIG_FILE);
 const cashfree=Boolean(config.credentials),sumsub=Boolean(config.sumsub);
 const result={environment:'sandbox',network_calls:0,configuration_is_not_connectivity:true,real_verification_established:false,live_payments_enabled:false,
 cashfree:{credentials_present:cashfree,two_factor:config.twoFactor?.mode??'ACCOUNT_METHOD_NOT_CONFIRMED',authorized_tenant_count:config.authorizedTenants.length,approved_fixture_count:config.fixtureHashes.length,remaining_external_validation:['Secure ID account/product entitlements','Account-active 2FA method and approved network/public key','Authorized sandbox contract tests']},
 sumsub:{credentials_present:sumsub,authorized_tenant_count:config.sumsub?.authorizedTenants.length??0,approved_fixture_count:config.sumsub?.fixtureHashes.length??0,individual_products:config.sumsub?.individualLevel.features??[],company_products:config.sumsub?.companyLevel.features??[],real_approval_logic_in_sandbox:false},
 ckycr:{retrieval_enabled:false,blockers:['REPORTING_ENTITY_OR_AUTHORIZED_PARTNER_ACCESS','CURRENT_AUTHORIZED_API_CONTRACT','CREDENTIALS_CERTIFICATES_AND_NETWORK_APPROVAL','SUBJECT_CONSENT_AND_PROVIDER_AUTHENTICATION','SANDBOX_CERTIFICATION']}};
 console.log(JSON.stringify(result,null,2));
 // Overall readiness remains blocked even if credentials exist: CKYCR access is not provisioned.
 process.exitCode=2;
}catch{console.log(JSON.stringify({environment:'sandbox',status:'CONFIGURATION_INVALID_OR_UNREADABLE',network_calls:0,real_verification_established:false,live_payments_enabled:false}));process.exitCode=2;}
