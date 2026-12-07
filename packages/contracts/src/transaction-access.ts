/** Explicit permission derived only from the engine's stored role, never client claims.
 * Financial read/approval and KYC privileges do not imply technical-data access.
 */
export const transactionTechnicalPermission='payments.technical.read';
export const canReadTransactionTechnical=(role:string|undefined)=>role==='merchant_developer';
const privateFields=new Set(['metadata','trace_id','payload','payload_raw','detail','explanation','policy_snapshot','token','payment_method_token','dispatch_token','dispatch_lease_until','lease_token','lease_until','signing_secret','secret_key','token_cipher','token_hash','url','last_error','error','request','response','raw','raw_body','headers','internal_reference']);
/** Business transaction projection: retain financial facts and safe references,
 * remove operational internals on every alternative read surface as well.
 */
export function businessTransaction<T>(value:T):T{
 if(Array.isArray(value))return value.map(x=>businessTransaction(x)) as T;
 if(value instanceof Date)return value.toISOString() as T;
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.entries(value).filter(([key])=>!privateFields.has(key)).map(([key,item])=>[key,businessTransaction(item)])) as T;
}
/** Even authorised debugging never returns credentials or bearer secrets. */
const secrets=new Set(['token','payment_method_token','dispatch_token','signing_secret','secret_key','token_cipher','token_hash','headers','authorization','client_secret','refresh_token','access_token']);
export function technicalTransaction<T>(value:T):T{
 if(Array.isArray(value))return value.map(x=>technicalTransaction(x)) as T;
 if(value instanceof Date)return value.toISOString() as T;
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.entries(value).filter(([key])=>!secrets.has(key.toLowerCase())).map(([key,item])=>[key,technicalTransaction(item)])) as T;
}
export function transactionReadPath(path:string){return /^\/v1\/(payment_intents|payment_summary|operations|events|refunds|webhook_deliveries|routing_policies|payment_links|finance\/journals)(\/|$)/.test(path);}
