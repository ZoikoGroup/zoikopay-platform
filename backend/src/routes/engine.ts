import {consoleAssertion} from '../services/consoleBridge.js';
import type {Request} from 'express';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config.js';
import { authenticate } from '../middleware/auth.js';
import { parse } from '../middleware/http.js';
import type { Services } from '../services/context.js';
import { auditActor } from '../services/context.js';
import { ctxOf, ok } from '../controllers/respond.js';
import { AppError, errors } from '../types/errors.js';
import type { Permission } from '../authorization/permissions.js';

export interface EngineConnection { token: string; refreshToken?: string; expiresAt: number; tenant: string; subject: string; role: string; authentication?:'console-session' }
const loginBody=z.object({username:z.string().min(1).max(150),password:z.string().min(1).max(200),tenant:z.string().regex(/^ten_[a-z0-9_]{1,60}$/)}).strict();
const publicConnection=(connection:EngineConnection|undefined,now:number)=>connection&&connection.expiresAt>now?{connected:true,tenant:connection.tenant,subject:connection.subject,role:connection.role,expiresAt:new Date(connection.expiresAt).toISOString(),authentication:connection.authentication??'separate-login'}:{connected:false};
/** Exact allowlist: no client-supplied URL, tenant, service credential or Authorization. */
const policies:{pattern:RegExp;methods:string[];permissions:Permission[]}[]=[
 {pattern:/^\/v1\/operations\/op_[a-f0-9]{32}\/recovery_resolution$/,methods:['GET','POST'],permissions:['payments.recovery.review']},
 {pattern:/^\/v1\/payment_links(?:\/pl_[a-f0-9]{32}(?:\/actions)?)?$/,methods:['GET','POST'],permissions:['area.payment_operations']},
 {pattern:/^\/v1\/refund_requests\/rr_[a-f0-9]{32}\/actions$/,methods:['POST'],permissions:['area.refunds_disputes','area.finance']},
 {pattern:/^\/v1\/(payment_summary|payment_intents)(?:\?[a-zA-Z0-9_=&%+.-]*)?$/,methods:['GET'],permissions:['payments.read']},
 {pattern:/^\/v1\/payment_merchants$/,methods:['GET'],permissions:['payments.read']},
 {pattern:/^\/v1\/payment_intents\/pi_[a-f0-9]{32}\/technical$/,methods:['GET'],permissions:['payments.technical.read']},
 {pattern:/^\/v1\/payment_intents\/pi_[a-f0-9]{32}\/inspection$/,methods:['GET'],permissions:['payments.read']},
 {pattern:/^\/v1\/routing_policies(?:\/rp_[a-f0-9]{32}\/actions|\/test)?$/,methods:['GET','POST'],permissions:['area.payment_operations']},

 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/investigations(?:\?cursor=[A-Za-z0-9_-]{1,1024})?$/,methods:['GET'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/investigations$/,methods:['POST'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/history(?:\?[a-zA-Z0-9_=&%+.-]*)?$/,methods:['GET'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications(?:\/ka_[a-f0-9]{32})?$/,methods:['GET','POST'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/(update|documents|submit|review|retry|remediate|external_consent|provider_sessions|reuse_document|ckycr_consent|capabilities)$/,methods:['POST'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/provider_sessions\/ks_[a-f0-9]{32}\/launch$/,methods:['GET'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/documents\/kd_[a-f0-9]{32}\/preview$/,methods:['GET'],permissions:['area.merchants']},
 {pattern:/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/documents\/kd_[a-f0-9]{32}\/field_reviews$/,methods:['POST'],permissions:['area.merchants']},
 {pattern:/^\/v1\/payment_intents(?:\/pi_[a-f0-9]{32})?$/,methods:['GET'],permissions:['payments.read']},
 {pattern:/^\/v1\/payment_intents$/,methods:['POST'],permissions:['area.payment_operations']},
 {pattern:/^\/v1\/payment_intents\/pi_[a-f0-9]{32}\/(confirm|cancel|complete_authentication)$/,methods:['POST'],permissions:['area.payment_operations']},
 {pattern:/^\/v1\/payment_intents\/pi_[a-f0-9]{32}\/(timeline|settlement)$/,methods:['GET'],permissions:['payments.read']},
 {pattern:/^\/v1\/disputes(?:\/dp_[a-f0-9]{32})?$/,methods:['GET','POST'],permissions:['area.refunds_disputes']},
 {pattern:/^\/v1\/disputes\/dp_[a-f0-9]{32}\/actions$/,methods:['POST'],permissions:['area.refunds_disputes']},
 {pattern:/^\/v1\/refunds$/,methods:['GET'],permissions:['area.refunds_disputes','area.finance']},
 {pattern:/^\/v1\/refunds(?:\/re_[a-f0-9]{32})?$/,methods:['GET','POST'],permissions:['area.refunds_disputes']},
 {pattern:/^\/v1\/operations\/op_[a-f0-9]{32}\/recover$/,methods:['POST'],permissions:['payments.read']},
 {pattern:/^\/v1\/operations\/op_[a-f0-9]{32}$/,methods:['GET'],permissions:['payments.read']},
 {pattern:/^\/v1\/api_keys(?:\/key_[a-f0-9]{32})?$/,methods:['GET','POST','DELETE'],permissions:['area.developers']},
 {pattern:/^\/v1\/events$/,methods:['GET'],permissions:['payments.read','area.developers']},
 {pattern:/^\/v1\/(webhook_deliveries|webhook_endpoints)$/,methods:['GET','POST'],permissions:['area.developers']},
 {pattern:/^\/v1\/finance\/(journals|balances|exceptions|sandbox_files|corrections)$/,methods:['GET'],permissions:['area.finance']},
 {pattern:/^\/v1\/finance\/(imports|reconcile|corrections|corex_batches)$/,methods:['POST'],permissions:['area.finance']},
 {pattern:/^\/v1\/finance\/(exceptions|corrections|corex_batches)\/[a-z]+_[a-f0-9]{32}\/(claim|resolve|approve|send)$/,methods:['POST'],permissions:['area.finance']},
 {pattern:/^\/v1\/cases$/,methods:['GET'],permissions:['area.finance','area.risk_compliance']},
 {pattern:/^\/v1\/cases\/case_[a-f0-9]{32}\/resolve$/,methods:['POST'],permissions:['area.finance','area.risk_compliance']},
 {pattern:/^\/v1\/(sandbox|readiness|providers\/health)$/,methods:['GET'],permissions:['overview.view','area.developers','health.view','area.qa_release','area.partners']},
 {pattern:/^\/internal\/v1\/metrics$/,methods:['GET'],permissions:['area.finance','health.view']},
 {pattern:/^\/internal\/audit$/,methods:['GET'],permissions:['area.audits']},
 {pattern:/^\/v1\/sandbox\/execution_control$/,methods:['GET','POST'],permissions:['area.payment_operations']},
];
export function engineRoutes(s:Services,config:Config,transport:typeof fetch=fetch) {
 const router=Router();router.use(rateLimit({windowMs:60000,limit:600,standardHeaders:"draft-8",legacyHeaders:false}));router.use(authenticate(s));
 router.use((req,_res,next)=>{if(req.principal?.environment!=='TEST'||!req.principal.scope.environments.includes('TEST'))return next(errors.forbidden('The payment engine connection is sandbox only.'));next();});
 const settings=config.engine??{url:'http://localhost:4100',issuer:'http://localhost:8181/realms/zoikopay-pilot'};
 for(const address of [settings.url,settings.issuer]){const u=new URL(address);if(u.username||u.password||u.search||u.hash||!['http:','https:'].includes(u.protocol)||(u.protocol==='http:'&&!['localhost','127.0.0.1','::1','[::1]'].includes(u.hostname)))throw new Error('Engine URLs require HTTPS or explicit loopback HTTP');}
 async function upstream(path:string,init:RequestInit){try{return await transport(settings.url+path,{...init,redirect:'error',signal:AbortSignal.timeout(8000)});}catch{throw new AppError(503,'INTERNAL','Sandbox backend unavailable','No fixture fallback is used. Check the sandbox services.');}}
 const bridgeKey=config.production?undefined:settings.consoleBridgeKey;
 const authorization=(connection:EngineConnection)=>(connection.authentication==='console-session'?'ConsoleSession ':'Bearer ')+connection.token;
 async function assertSandbox(token:string,tenant:string,scheme='Bearer'){
  const response=await upstream('/v1/readiness',{headers:{Authorization:scheme+' '+token,'X-Tenant-Id':tenant}});
  const state=await response.json().catch(()=>null) as {environment?:string;simulated?:boolean;live?:{enabled?:boolean};provider?:{id?:string;environment?:string;simulated?:boolean}}|null;
  if(!response.ok||state?.environment!=='sandbox'||state.simulated!==true||state.live?.enabled!==false||state.provider?.id!=='SIM'||state.provider.environment!=='sandbox'||state.provider.simulated!==true)throw errors.forbidden('Only the verified own-simulator sandbox can be connected. Live or unverified backends are refused.');
 }
 async function consoleConnection(req:Request,chosenTenant?:string):Promise<EngineConnection>{
  const p=req.principal;if(!bridgeKey||!p||p.personas.length===0)throw errors.forbidden('This account has no approved payment workspace access.');
  const previous=req.session.engine?.authentication==='console-session'&&req.session.engine.subject==='console:'+p.sub?req.session.engine.tenant:undefined;
  const tenant=chosenTenant??previous??(p.scope.tenantIds==='*'?'ten_demo':p.scope.tenantIds[0]);
  if(!tenant||!/^ten_[a-z0-9_]{1,60}$/.test(tenant)||(p.scope.tenantIds!=='*'&&!p.scope.tenantIds.includes(tenant)))throw errors.forbidden('This account is not assigned to the selected workspace.');
  const token=consoleAssertion(bridgeKey,p.sub,s.now(),tenant),identity=await upstream('/v1/me',{headers:{Authorization:'ConsoleSession '+token,'X-Tenant-Id':tenant}});
  if(!identity.ok)throw new AppError(identity.status>=500?503:403,'FORBIDDEN','Payment workspace access unavailable',identity.status>=500?'The payment engine is temporarily unavailable. Retry shortly.':'Your console account has no approved engine membership for this workspace. Contact your administrator.');
  const actor=await identity.json() as {tenant_id?:string;subject?:string;role?:string;credential?:string};
  if(actor.tenant_id!==tenant||actor.subject!=='console:'+p.sub||actor.credential!=='oidc'||typeof actor.role!=='string')throw errors.forbidden('Console identity binding could not be verified.');
  await assertSandbox(token,tenant,'ConsoleSession');
  const connection:EngineConnection={token,expiresAt:s.now()+60000,tenant,subject:actor.subject,role:actor.role,authentication:'console-session'};req.session.engine=connection;return connection;
 }
 // Share renewal across simultaneous requests using the same server-side credential.
 const renewals=new Map<string,Promise<EngineConnection>>();
 async function renew(connection:EngineConnection):Promise<EngineConnection>{
  if(connection.expiresAt>s.now()+30000)return connection;
  if(!connection.refreshToken)throw new AppError(401,'INVALID_CREDENTIALS','Reconnect your sandbox identity');
  const refreshToken=connection.refreshToken;
  const pending=renewals.get(refreshToken);if(pending)return pending;
  const renewal=(async()=>{
   let response:Response;
   try{response=await transport(settings.issuer+'/protocol/openid-connect/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),body:new URLSearchParams({grant_type:'refresh_token',client_id:'zoikopay-pilot-cli',refresh_token:refreshToken})});}catch{throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Sandbox identity server unavailable');}
   if(!response.ok)throw new AppError(response.status>=500||response.status===429?503:401,'INVALID_CREDENTIALS','Sandbox session renewal refused');
   const token=await response.json() as {access_token?:string;refresh_token?:string;expires_in?:number};
   if(typeof token.access_token!=='string'||typeof token.expires_in!=='number'||!Number.isFinite(token.expires_in)||token.expires_in<=30)throw new AppError(502,'INTERNAL','Invalid sandbox identity response');
   // Preserve rotated refresh credentials even if the authorization service is temporarily down.
   // They never authorize an API call until identity and sandbox checks succeed.
   if(typeof token.refresh_token==='string')connection.refreshToken=token.refresh_token;
   const identity=await upstream('/v1/me',{headers:{Authorization:'Bearer '+token.access_token,'X-Tenant-Id':connection.tenant}});
   if(!identity.ok){if(identity.status>=500||identity.status===429)throw new AppError(503,'INTERNAL','Sandbox authorization service temporarily unavailable');throw new AppError(401,'INVALID_CREDENTIALS','Sandbox identity is no longer authorized');}
   const actor=await identity.json() as {tenant_id?:string;subject?:string;credential?:string;role?:string};
   if(actor.tenant_id!==connection.tenant||actor.subject!==connection.subject||actor.credential!=='oidc'||typeof actor.role!=='string')throw new AppError(401,'INVALID_CREDENTIALS','Sandbox identity binding changed');
   await assertSandbox(token.access_token,connection.tenant);
   return {...connection,token:token.access_token,refreshToken:typeof token.refresh_token==='string'?token.refresh_token:connection.refreshToken,expiresAt:s.now()+Math.min(token.expires_in,3600)*1000,role:actor.role};
  })();
  renewals.set(refreshToken,renewal);
  try{return await renewal;}finally{renewals.delete(refreshToken);}
 }
 router.get('/capabilities',(req,res)=>ok(req,res,{environment:'sandbox',unavailable:{customers:'No customer-directory API exists in the sandbox.',catalog:'Product, price, coupon, shipping and tax APIs are not implemented.',billing:'Invoice and subscription APIs are not implemented.',extensions:'Apps, connected accounts, Treasury, Tax and saved profiles are not implemented.',partners:'Provider onboarding and contract APIs are not implemented.',payouts:'Payout scheduling and bank-transfer APIs are not implemented.',access:'Sandbox membership administration has no API.',exceptional:'Exceptional-access workflows have no sandbox API.'},source:'configured-sandbox-adapter',live_enabled:false},'console'));
 router.get('/session',async(req,res)=>{if(bridgeKey){const connection=await consoleConnection(req);return ok(req,res,publicConnection(connection,s.now()),'console');}if(req.session.engine){try{req.session.engine=await renew(req.session.engine);}catch(error){if(error instanceof AppError&&error.status===401)delete req.session.engine;else throw error;}}ok(req,res,publicConnection(req.session.engine,s.now()),'console');});
 router.post('/connect',rateLimit({windowMs:60000,limit:10,standardHeaders:'draft-8',legacyHeaders:false}),async(req,res)=>{
  if(bridgeKey){const body=parse(z.object({tenant:z.string().regex(/^ten_[a-z0-9_]{1,60}$/)}).strict(),req.body);return ok(req,res,publicConnection(await consoleConnection(req,body.tenant),s.now()),'console');}
  const body=parse(loginBody,req.body);delete req.session.engine;
  let response:Response;
  try{response=await transport(settings.issuer+'/protocol/openid-connect/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),body:new URLSearchParams({grant_type:'password',client_id:'zoikopay-pilot-cli',username:body.username,password:body.password})});}catch{throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Sandbox identity server unavailable');}
  if(!response.ok)throw new AppError(401,'INVALID_CREDENTIALS','Sandbox sign-in refused');
  const token=await response.json() as {access_token?:string;refresh_token?:string;expires_in?:number};if(typeof token.access_token!=='string'||typeof token.expires_in!=='number'||token.expires_in<=0)throw new AppError(502,'INTERNAL','Invalid sandbox identity response');
  const identity=await upstream('/v1/me',{headers:{Authorization:'Bearer '+token.access_token,'X-Tenant-Id':body.tenant}});
  if(!identity.ok)throw errors.forbidden('This sandbox identity has no approved access to the selected tenant.');
  const actor=await identity.json() as {tenant_id?:string;subject?:string;role?:string;credential?:string};
  if(actor.tenant_id!==body.tenant||actor.credential!=='oidc'||typeof actor.subject!=='string'||typeof actor.role!=='string')throw errors.forbidden('Unverified sandbox identity binding.');
  await assertSandbox(token.access_token,body.tenant);
  req.session.engine={token:token.access_token,refreshToken:typeof token.refresh_token==='string'?token.refresh_token:undefined,expiresAt:s.now()+Math.min(token.expires_in,3600)*1000,tenant:body.tenant,subject:actor.subject,role:actor.role};
  s.audit.append({...auditActor(ctxOf(req)),action:'engine.connect',outcome:'SUCCEEDED',detail:{tenant:body.tenant,sandboxRole:actor.role}});
  ok(req,res,publicConnection(req.session.engine,s.now()),'console');
 });
 router.post('/disconnect',(req,res)=>{delete req.session.engine;ok(req,res,{connected:false},'console');});
 router.all('/proxy',async(req,res)=>{
  const path=parse(z.string().max(1024),req.query.path);
  if(/^\/v1\/(payment_intents|payment_summary)\?/.test(path)){const query=new URLSearchParams(path.split('?')[1]),allowed=new Set(['q','merchant','currency','status','from','to','sort','direction','limit','cursor','attention','unknown']);if([...query.keys()].some(key=>!allowed.has(key)||query.getAll(key).length>1))throw errors.notFound('Sandbox operation');}
  const policy=policies.find(p=>p.pattern.test(path)&&p.methods.includes(req.method));
  if(!policy)throw errors.notFound('Sandbox operation');
  if(!policy.permissions.some(p=>req.principal?.permissions.has(p)))throw errors.forbidden();
  if(bridgeKey)await consoleConnection(req);
  if(!req.session.engine)throw new AppError(401,'INVALID_CREDENTIALS','Connect your sandbox identity');
  let connection:EngineConnection;
  try{connection=bridgeKey?req.session.engine:await renew(req.session.engine);req.session.engine=connection;}catch(error){if(error instanceof AppError&&error.status===401)delete req.session.engine;throw error;}
  const headers:Record<string,string>={Authorization:authorization(connection),'X-Tenant-Id':connection.tenant,'Content-Type':'application/json'};
  const key=req.get('Idempotency-Key');if(key)headers['Idempotency-Key']=parse(z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/),key);
  if(!['GET','HEAD'].includes(req.method))await assertSandbox(connection.token,connection.tenant,connection.authentication==='console-session'?'ConsoleSession':'Bearer');
  const response=await upstream(path,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:JSON.stringify(req.body??{})});
  const retry=response.headers.get('Retry-After');if(retry)res.setHeader('Retry-After',retry);
  const trace=response.headers.get('X-Trace-Id');if(trace)res.setHeader('X-Sandbox-Trace-Id',trace);
  const data=await response.json().catch(()=>null) as Record<string,unknown>|null;
  s.audit.append({...auditActor(ctxOf(req)),action:'engine.'+req.method,outcome:response.ok?'SUCCEEDED':'DENIED',resource:{type:'sandbox',id:path},detail:{status:response.status,tenant:connection.tenant}});
  if(!response.ok){if(response.status===401)delete req.session.engine;throw new AppError(response.status,response.status===403?'FORBIDDEN':response.status===404?'NOT_FOUND':response.status>=500?'INTERNAL':'VALIDATION_FAILED','Sandbox request refused',typeof data?.title==='string'?data.title:'The sandbox backend refused this operation.');}
  if(data===null)throw new AppError(502,'INTERNAL','Invalid sandbox backend response');
  ok(req,res,data,'sandbox-service',undefined,response.status);
 });
 return router;
}
