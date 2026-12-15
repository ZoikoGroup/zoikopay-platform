import { timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import type { Config } from '../config.js';
import type { IdentityProvider } from '../integrations/oidc.js';
import type { AccountAdmin } from '../integrations/accounts.js';
import type { Services } from '../services/context.js';
import { AppError } from '../types/errors.js';
const actions = { passkey: 'webauthn-register-passwordless', security_key: 'webauthn-register', authenticator: 'CONFIGURE_TOTP', recovery: 'generate-recovery-authn-codes' } as const;
const methods = { passkey: 'webauthn-passwordless', security_key: 'webauthn', authenticator: 'otp', recovery: 'recovery-authn-codes' } as const;
const save = (req:Request)=>new Promise<void>((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
export function securityEnrollmentController(config:Config,idp:IdentityProvider,accounts:AccountAdmin,s:Services){
 const productionReady=()=>Boolean(config.securityEnrollmentProductionEnabled&&new URL(config.publicOrigin).protocol==='https:'&&new URL(config.oidc.issuer).protocol==='https:');
 return {
 start:async(req:Request,res:Response)=>{
 const user=req.session.user;if(!user)throw new AppError(401,'UNAUTHENTICATED','Sign in required');
 if(config.production?!productionReady():user.environment!=='TEST')throw new AppError(403,'FORBIDDEN','Account security enrollment is not enabled for this environment');
 const method=req.body?.method;if(typeof method!=='string'||!Object.hasOwn(actions,method))throw new AppError(400,'VALIDATION_FAILED','Choose an account security method');
 if(!idp.authorizationRequest||!idp.authorizationCallback)throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Secure enrollment is unavailable');
 const applicationId=req.body?.applicationId;
 if(applicationId!==undefined&&(typeof applicationId!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(applicationId)))throw new AppError(400,'VALIDATION_FAILED','Invalid application reference');
 const redirectUri=new URL('/auth/security/callback',config.publicOrigin).href;
 const transaction=await idp.authorizationRequest(redirectUri,{kcAction:actions[method as keyof typeof actions]});
 req.session.securityEnrollment={...transaction,intent:'reauth',returnTo:'/merchants?screen=ZP-BRW-002',redirectUri,createdAt:s.now(),sub:user.sub,applicationId,method:method as keyof typeof actions};
 await save(req);
 s.audit.append({actorSub:user.sub,actorUsername:user.username,action:'auth.security_enrollment.started',outcome:'SUCCEEDED',requestId:req.requestId,detail:{method}});
 res.json({data:{url:transaction.url},meta:{source:'console'}});
 },
 callback:async(req:Request,res:Response)=>{
 const pending=req.session.securityEnrollment;delete req.session.securityEnrollment;await save(req);
 const user=req.session.user;let confirmed:boolean;
 try{
 const state=req.query.state;
 if((config.production?!productionReady():user?.environment!=='TEST')||!pending||!user||user.sub!==pending.sub||typeof state!=='string'||Buffer.byteLength(state)!==Buffer.byteLength(pending.state)||!timingSafeEqual(Buffer.from(state),Buffer.from(pending.state))||s.now()-pending.createdAt>300000||s.now()<pending.createdAt||req.query.error||!idp.authorizationCallback)throw new Error('Invalid enrollment callback');
 const url=new URL(pending.redirectUri);url.search=new URL(req.originalUrl,config.publicOrigin).search;
 const claims=await idp.authorizationCallback(url,pending);
 await idp.logout(claims.refreshToken);
 if(claims.sub!==pending.sub)throw new Error('Subject mismatch');
 confirmed=Boolean(accounts.securityMethods&&(await accounts.securityMethods(pending.sub)).includes(methods[pending.method]));
 }catch{confirmed=false;}
 if(user)s.audit.append({actorSub:user.sub,actorUsername:user.username,action:'auth.security_enrollment.completed',outcome:confirmed?'SUCCEEDED':'FAILED',requestId:req.requestId,detail:{method:pending?.method??'unknown',confirmed}});
 res.redirect(303,'/merchants?screen=ZP-BRW-002&security_enrollment='+(confirmed?'confirmed':'not_confirmed')+(pending?.applicationId?'&application='+encodeURIComponent(pending.applicationId):''));
 }
 };
}
