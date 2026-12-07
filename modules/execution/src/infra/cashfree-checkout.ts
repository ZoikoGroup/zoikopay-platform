import {createHmac,timingSafeEqual} from 'node:crypto';
import {Problem} from '@zoiko/shared-kernel';
export interface CashfreeCheckoutInput {order_id:string;amount_minor:string;currency:'INR';customer_id:string;customer_phone:string;return_url:string;idempotency_key:string}
/** Prepared provider boundary only. Not registered as SIM or wired into the ledger.
 * All calls are fixed to Cashfree PG sandbox. Authorized account validation is required before runtime registration. */
export class CashfreeCheckoutConnector {
 private readonly origins:Set<string>;
 constructor(private readonly config:{environment:'sandbox';clientId:string;clientSecret:string;returnOrigins:string[]},private readonly transport:typeof fetch=fetch){
  if(config.environment!=='sandbox'||!config.clientId||!config.clientSecret||/[\r\n]/.test(config.clientId+config.clientSecret))throw new Problem(400,'cashfree_pg_sandbox_credentials_required','Configure separate authorized Cashfree Payment Gateway sandbox credentials');
  this.origins=new Set(config.returnOrigins.map(value=>{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw new Problem(400,'invalid_return_origin','Use exact HTTPS checkout return origins');return u.origin;}));
  if(!this.origins.size)throw new Problem(400,'return_origins_required','Configure approved checkout return origins');
 }
 private orderId(value:string){if(!/^[A-Za-z0-9_-]{3,45}$/.test(value))throw new Problem(400,'invalid_cashfree_order','Use a stable bounded provider order reference');}
 private minor(value:unknown){const raw=String(value);if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(raw))throw new Problem(409,'cashfree_amount_conflict','Unexpected provider amount');const [whole,fraction='']=raw.split('.');return (BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'))).toString();}
 private async request(path:string,method:string,body?:unknown,key?:string){
  let response:Response;try{response=await this.transport('https://sandbox.cashfree.com/pg'+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json','x-api-version':'2026-01-01','x-client-id':this.config.clientId,'x-client-secret':this.config.clientSecret,...(key?{'x-idempotency-key':key}:{})},...(body?{body:JSON.stringify(body)}:{})});}catch{throw new Problem(503,'cashfree_result_unknown','Provider response unavailable; recover by the existing order reference and original command key');}
  if(!response.ok)throw new Problem(response.status>=500||[409,429].includes(response.status)?503:502,response.status>=500||[409,429].includes(response.status)?'cashfree_result_unknown':'cashfree_request_rejected','Provider request was not confirmed; no payment success or failure is inferred');
  try{const value:unknown=await response.json();if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value as Record<string,unknown>;}catch{throw new Problem(502,'cashfree_invalid_response','Provider returned an invalid object');}
 }
 private order(row:Record<string,unknown>,expected:Pick<CashfreeCheckoutInput,'order_id'|'amount_minor'|'currency'|'customer_id'>){
  const customer=row.customer_details as Record<string,unknown>|undefined;
  if(row.order_id!==expected.order_id||row.order_currency!==expected.currency||this.minor(row.order_amount)!==expected.amount_minor||customer?.customer_id!==expected.customer_id||typeof row.cf_order_id!=='string'||!/^\d+$/.test(row.cf_order_id)||!['ACTIVE','PAID','EXPIRED','TERMINATED','TERMINATION_REQUESTED'].includes(String(row.order_status)))throw new Problem(409,'cashfree_evidence_conflict','Provider order, customer, amount or currency differs from the persisted request');
  if(row.order_status==='ACTIVE'&&(typeof row.payment_session_id!=='string'||!/^session_[A-Za-z0-9_-]{10,500}$/.test(row.payment_session_id)))throw new Problem(502,'cashfree_session_missing','Provider checkout session is unavailable');
  return {provider:'CASHFREE_PG',environment:'sandbox',simulated:false,livemode:false,order_id:expected.order_id,provider_order_id:row.cf_order_id,amount_minor:expected.amount_minor,currency:expected.currency,provider_status:row.order_status,outcome:row.order_status==='PAID'?'SUCCEEDED':row.order_status==='ACTIVE'?'PENDING':'UNKNOWN',payment_session_id:row.order_status==='ACTIVE'?row.payment_session_id:undefined};
 }
 async create(input:CashfreeCheckoutInput){
  this.orderId(input.order_id);if(input.currency!=='INR'||!/^[1-9]\d{0,9}$/.test(input.amount_minor)||!/^[-A-Za-z0-9_]{1,50}$/.test(input.customer_id)||!/^\d{10}$/.test(input.customer_phone)||!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(input.idempotency_key))throw new Problem(400,'invalid_cashfree_checkout','Use a valid INR amount, fictional customer, approved test phone and stable UUID command key');
  let u:URL;try{u=new URL(input.return_url);}catch{throw new Problem(400,'invalid_return_url','Invalid return URL');}if(u.username||u.password||!this.origins.has(u.origin))throw new Problem(400,'invalid_return_url','Return URL is outside approved origins');
  const row=await this.request('/orders','POST',{order_id:input.order_id,order_amount:Number(input.amount_minor)/100,order_currency:'INR',customer_details:{customer_id:input.customer_id,customer_phone:input.customer_phone},order_meta:{return_url:u.href,payment_methods:'cc,dc'}},input.idempotency_key);return this.order(row,input);
 }
 async retrieve(expected:Pick<CashfreeCheckoutInput,'order_id'|'amount_minor'|'currency'|'customer_id'>){this.orderId(expected.order_id);return this.order(await this.request('/orders/'+expected.order_id,'GET'),expected);}
 /** Authentication only: runtime registration additionally requires a durable inbox,
  * payment-attempt deduplication, tenant binding and monotonic evidence handling. */
 verifyWebhook(raw:Buffer,timestamp:string|undefined,signature:string|undefined,now=Date.now()){
  if(!raw.length||raw.length>1024*1024||!timestamp||!/^\d{13}$/.test(timestamp)||!signature||!Number.isFinite(now)||Math.abs(now-Number(timestamp))>300000)throw new Problem(401,'invalid_cashfree_webhook','Invalid or stale provider webhook');
  const expected=createHmac('sha256',this.config.clientSecret).update(timestamp).update(raw).digest(),actual=Buffer.from(signature,'base64');
  if(signature.length!==44||actual.length!==expected.length||!timingSafeEqual(expected,actual))throw new Problem(401,'invalid_cashfree_signature','Webhook signature verification failed');
  let event:unknown;try{event=JSON.parse(raw.toString('utf8'));}catch{throw new Problem(400,'invalid_cashfree_event','Invalid provider event');}
  if(!event||typeof event!=='object'||Array.isArray(event))throw new Problem(400,'invalid_cashfree_event','Invalid provider event');return event as Record<string,unknown>;
 }
}
