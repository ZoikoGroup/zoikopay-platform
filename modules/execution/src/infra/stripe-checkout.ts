import {createHmac,timingSafeEqual} from 'node:crypto';
import {Problem} from '@zoiko/shared-kernel';
/** Staging connector, deliberately not registered as a SIM adapter or exposed as a payment API. */
export interface StripeCheckoutInput {payment_id:string;tenant_id:string;amount_minor:string;currency:'USD'|'GBP'|'EUR';success_url:string;cancel_url:string;idempotency_key:string}
export class StripeCheckoutConnector {
 private readonly origins:Set<string>;
 constructor(private readonly config:{secretKey:string;webhookSecret:string;returnOrigins:string[]},private readonly transport:typeof fetch=fetch){
  if(!/^(?:sk|rk)_test_[A-Za-z0-9]+$/.test(config.secretKey))throw new Problem(403,'stripe_live_disabled','Only Stripe test credentials are accepted by this staging connector');
  if(!/^whsec_[A-Za-z0-9]+$/.test(config.webhookSecret))throw new Problem(400,'stripe_webhook_secret_required','Configure a separate Stripe webhook signing secret');
  this.origins=new Set(config.returnOrigins.map(value=>{const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Problem(400,'invalid_return_origin','Use exact HTTPS return origins');return url.origin;}));
  if(!this.origins.size)throw new Problem(400,'return_origins_required','Configure approved checkout return origins');
 }
 private returnUrl(value:string){let url:URL;try{url=new URL(value);}catch{throw new Problem(400,'invalid_return_url','Invalid checkout return URL');}if(url.protocol!=='https:'||url.username||url.password||!this.origins.has(url.origin))throw new Problem(400,'invalid_return_url','Checkout return URL is outside approved origins');return value;}
 private binding(input:Pick<StripeCheckoutInput,'payment_id'|'tenant_id'|'amount_minor'|'currency'>){if(!/^pi_[a-f0-9]{32}$/.test(input.payment_id)||!/^ten_[a-z0-9_]{1,60}$/.test(input.tenant_id)||!/^[1-9][0-9]{0,7}$/.test(input.amount_minor)||!['USD','GBP','EUR'].includes(input.currency))throw new Problem(400,'invalid_stripe_checkout','Provide a server-validated payment reference and supported money');}
 private async request(path:string,init:RequestInit){
  let response:Response;try{response=await this.transport('https://api.stripe.com'+path,{...init,redirect:'error',signal:AbortSignal.timeout(10000),headers:{Authorization:'Bearer '+this.config.secretKey,'Stripe-Version':'2026-11-18.endive',...init.headers}});}catch{throw new Problem(503,'stripe_result_unknown','Stripe response unavailable. Reuse the same command key and recover by inquiry; never assume failure or create a replacement charge');}
  if(!response.ok){const uncertain=response.status>=500||response.status===429||response.status===409;throw new Problem(uncertain?503:502,uncertain?'stripe_result_unknown':'stripe_request_rejected',uncertain?'Stripe result is uncertain; retain the original command key':'Stripe refused the request. Review server-side configuration; no success is inferred');}
  let body:unknown;try{body=await response.json();}catch{throw new Problem(502,'stripe_invalid_response','Stripe returned an invalid response');}
  if(!body||typeof body!=='object'||Array.isArray(body))throw new Problem(502,'stripe_invalid_response','Stripe returned an invalid object');return body as Record<string,unknown>;
 }
 private session(row:Record<string,unknown>,input:Pick<StripeCheckoutInput,'payment_id'|'tenant_id'|'amount_minor'|'currency'>){
  const metadata=row.metadata as Record<string,unknown>|undefined;
  if(row.object!=='checkout.session'||typeof row.id!=='string'||!/^cs_test_[A-Za-z0-9]+$/.test(row.id)||row.livemode!==false||row.mode!=='payment'||row.client_reference_id!==input.payment_id||metadata?.zoiko_tenant_id!==input.tenant_id||metadata?.zoiko_payment_id!==input.payment_id||row.amount_total!==Number(input.amount_minor)||row.currency!==input.currency.toLowerCase()||!['paid','unpaid','no_payment_required'].includes(String(row.payment_status)))throw new Problem(409,'stripe_evidence_conflict','Stripe checkout mode, tenant, payment or amount does not match the expected persisted request');
  let checkoutUrl:string|undefined;
  if(row.url!==null&&row.url!==undefined){let u:URL;try{u=new URL(String(row.url));}catch{throw new Problem(502,'stripe_invalid_checkout_url','Invalid Stripe checkout URL');}if(u.origin!=='https://checkout.stripe.com'||u.username||u.password)throw new Problem(502,'stripe_invalid_checkout_url','Unexpected checkout host');checkoutUrl=u.href;}
  return {id:row.id,url:checkoutUrl,payment_id:input.payment_id,tenant_id:input.tenant_id,amount_minor:input.amount_minor,currency:input.currency,payment_status:row.payment_status,status:row.status,livemode:false as const,provider:'STRIPE' as const,simulated:false as const};
 }
 async create(input:StripeCheckoutInput){
  this.binding(input);if(!/^[A-Za-z0-9_:-]{16,200}$/.test(input.idempotency_key))throw new Problem(400,'invalid_idempotency_key','Use a persisted stable checkout command key');
  const body=new URLSearchParams({mode:'payment','payment_method_types[0]':'card','line_items[0][price_data][currency]':input.currency.toLowerCase(),'line_items[0][price_data][unit_amount]':input.amount_minor,'line_items[0][price_data][product_data][name]':'Zoiko Pay checkout','line_items[0][quantity]':'1',client_reference_id:input.payment_id,'metadata[zoiko_tenant_id]':input.tenant_id,'metadata[zoiko_payment_id]':input.payment_id,'payment_intent_data[metadata][zoiko_tenant_id]':input.tenant_id,'payment_intent_data[metadata][zoiko_payment_id]':input.payment_id,success_url:this.returnUrl(input.success_url),cancel_url:this.returnUrl(input.cancel_url)});
  return this.session(await this.request('/v1/checkout/sessions',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':input.idempotency_key},body:body.toString()}),input);
 }
 async retrieve(sessionId:string,expected:Pick<StripeCheckoutInput,'payment_id'|'tenant_id'|'amount_minor'|'currency'>){this.binding(expected);if(!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))throw new Problem(400,'invalid_checkout_id','Use a Stripe test checkout session ID');const row=await this.request('/v1/checkout/sessions/'+sessionId,{method:'GET'});if(row.id!==sessionId)throw new Problem(409,'stripe_evidence_conflict','Stripe returned a different checkout session');return this.session(row,expected);}
 /** Authentication only. Durable event-ID deduplication, payment binding and financial updates belong to the caller. */
 verifyWebhook(raw:Buffer,signature:string|undefined,nowMs=Date.now()){
  if(!Buffer.isBuffer(raw)||raw.length===0||raw.length>1024*1024||!signature||signature.length>4096)throw new Problem(400,'invalid_stripe_webhook','Provide bounded raw event bytes and Stripe-Signature');
  const parts=signature.split(',').map(p=>p.split('=')),timestamps=parts.filter(([k])=>k==='t').map(([,v])=>v),signatures=parts.filter(([k])=>k==='v1').map(([,v])=>v);
  if(timestamps.length!==1||!/^\d{1,12}$/.test(timestamps[0]??''))throw new Problem(401,'invalid_stripe_signature','Invalid Stripe signature timestamp');
  const timestamp=Number(timestamps[0]);if(!Number.isFinite(nowMs)||Math.abs(Math.floor(nowMs/1000)-timestamp)>300)throw new Problem(401,'expired_stripe_signature','Stripe signature timestamp is outside tolerance');
  const digest=createHmac('sha256',this.config.webhookSecret).update(timestamps[0]+'.').update(raw).digest();
  if(!signatures.some(value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)&&timingSafeEqual(digest,Buffer.from(value,'hex'))))throw new Problem(401,'invalid_stripe_signature','Stripe signature verification failed');
  let event:unknown;try{event=JSON.parse(raw.toString('utf8'));}catch{throw new Problem(400,'invalid_stripe_event','Invalid signed Stripe JSON');}
  const e=event as Record<string,unknown>|null;if(!e||Array.isArray(e)||typeof e.id!=='string'||!/^evt_[A-Za-z0-9]+$/.test(e.id)||e.livemode!==false||typeof e.type!=='string'||!e.data||typeof e.data!=='object')throw new Problem(400,'stripe_event_environment_mismatch','Only valid Stripe test events are accepted');
  return {event_id:e.id,type:e.type,data:e.data as Record<string,unknown>,livemode:false as const,provider:'STRIPE' as const};
 }
}
