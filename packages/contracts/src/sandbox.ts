/** Deterministic SIM scenarios; these never describe a live provider. */
export const testScenarios = [
 {id:'success',token:'tok_sim_success',outcome:'SUCCEEDED',transport:'response',callback:'normal'},
 {id:'decline',token:'tok_sim_decline',outcome:'FAILED',transport:'response',callback:'normal'},
 {id:'insufficient_funds',token:'tok_sim_insufficient_funds',outcome:'FAILED',transport:'response',callback:'normal'},
 {id:'timeout_success',token:'tok_sim_timeout_success',outcome:'SUCCEEDED',transport:'timeout',callback:'none'},
 {id:'timeout_declined',token:'tok_sim_timeout_declined',outcome:'FAILED',transport:'timeout',callback:'none'},
 {id:'requires_action',token:'tok_sim_requires_action',outcome:'REQUIRES_CUSTOMER_ACTION',transport:'response',callback:'normal'},
 {id:'conflict',token:'tok_sim_conflict',outcome:'SUCCEEDED',transport:'response',callback:'conflict'},
 {id:'pending',token:'tok_sim_pending',outcome:'UNKNOWN',transport:'response',callback:'none'},
 {id:'provider_unavailable',token:'tok_sim_provider_unavailable',outcome:'FAILED',transport:'unavailable',callback:'none'},
 {id:'network_interruption',token:'tok_sim_network_interruption',outcome:'SUCCEEDED',transport:'disconnect',callback:'none'},
 {id:'duplicate_webhook',token:'tok_sim_duplicate_webhook',outcome:'SUCCEEDED',transport:'response',callback:'duplicate'},
 {id:'delayed_webhook',token:'tok_sim_delayed_webhook',outcome:'SUCCEEDED',transport:'response',callback:'delayed'},
 {id:'out_of_order_webhook',token:'tok_sim_out_of_order_webhook',outcome:'SUCCEEDED',transport:'response',callback:'stale'},
 {id:'invalid_signature',token:'tok_sim_invalid_signature',outcome:'SUCCEEDED',transport:'response',callback:'invalid_signature'},
] as const;
export type TestToken=typeof testScenarios[number]['token'];
export const testTokens:readonly TestToken[]=testScenarios.map(s=>s.token);
export const refundScenarios=['success','decline','timeout_success','timeout_declined','pending','provider_unavailable','network_interruption'] as const;
export type RefundScenario=typeof refundScenarios[number];
export type OperatingEnvironment='sandbox'|'live';
export type ProviderCapability='automatic_capture'|'refund'|'inquire'|'authentication'|'manual_capture'|'void'|'settlements'|'disputes'|'payouts';
export interface ProviderDescriptor {id:string;version:string;environment:OperatingEnvironment;capabilities:readonly ProviderCapability[];simulated:boolean}
export const simulatorDescriptor:ProviderDescriptor=Object.freeze({id:'SIM',version:'2.0.0',environment:'sandbox',capabilities:Object.freeze(['automatic_capture','refund','inquire','authentication'] as const),simulated:true});
export function providerDescriptor(id:string,environment:OperatingEnvironment):ProviderDescriptor|undefined {return id===simulatorDescriptor.id&&environment==='sandbox'?simulatorDescriptor:undefined;}
export interface ProviderRequest {attempt_ref:string;kind:'CHARGE'|'REFUND';amount_minor:string;currency:string;token:TestToken}
export interface ProviderObservation {attempt_ref:string;outcome:'SUCCEEDED'|'FAILED'|'UNKNOWN'|'REQUIRES_CUSTOMER_ACTION';amount_minor:string;currency:string}
export interface ProviderEvent extends ProviderObservation {event_id:string;tenant_id:string}
export interface ProviderHealth {provider_id:string;version:string;environment:OperatingEnvironment;status:'HEALTHY'|'UNAVAILABLE';latency_ms:number}
export interface ProviderAdapter {
 readonly descriptor:ProviderDescriptor;
 lookup?(tenantId:string,attemptRef:string):Promise<{state:"FOUND";observation:ProviderObservation}|{state:"NOT_FOUND"}|{state:"UNAVAILABLE"}>;
 readonly safeIdempotentReplay?:boolean;
 execute(tenantId:string,input:ProviderRequest):Promise<ProviderObservation>;
 inquire(tenantId:string,attemptRef:string):Promise<ProviderObservation|null>;
 authenticate(tenantId:string,attemptRef:string):Promise<ProviderObservation>;
 health():Promise<ProviderHealth>;
}
