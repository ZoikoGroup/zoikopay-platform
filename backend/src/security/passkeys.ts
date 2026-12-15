import {issueRecovery,useRecovery} from './recovery.js';
import type { IdentityProvider } from '../integrations/oidc.js';
import { createHash, randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse, type RegistrationResponseJSON, type AuthenticationResponseJSON } from '@simplewebauthn/server';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Config } from '../config.js';
import type { Services } from '../services/context.js';
import { AppError } from '../types/errors.js';
export class PasskeyStore {
 readonly pool:Pool;
 constructor(url:string){this.pool=new Pool({connectionString:url,max:5,connectionTimeoutMillis:5000,statement_timeout:10000});}
 async tx<T>(scope:string,fn:(c:PoolClient)=>Promise<T>){const c=await this.pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('zoiko.passkey_scope',$1,true)",[scope]);const value=await fn(c);await c.query('COMMIT');return value;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
 async list(scope:string){return this.tx(scope,async c=>(await c.query('SELECT credential_id,public_key,counter,transports,name FROM zoiko_security.passkeys WHERE scope=$1',[scope])).rows);}
 async challenge(scope:string,challenge:string,kind:string){const id=randomUUID();await this.tx(scope,c=>c.query('INSERT INTO zoiko_security.ceremonies(id,scope,challenge,kind) VALUES($1,$2,$3,$4)',[id,scope,challenge,kind]));return id;}
 async consume(scope:string,id:string,kind:string){return this.tx(scope,async c=>(await c.query('DELETE FROM zoiko_security.ceremonies WHERE id=$1 AND scope=$2 AND kind=$3 AND expires_at>clock_timestamp() RETURNING challenge',[id,scope,kind])).rows[0]?.challenge as string|undefined);}
}
export function passkeyScope(config:Config,sub:string,environment:string){return createHash('sha256').update(JSON.stringify([config.oidc.issuer,environment,sub])).digest('hex');}
export function passkeyRoutes(config:Config,s:Services,store?:PasskeyStore,idp?:IdentityProvider){
 const r=Router();const origin=new URL(config.publicOrigin);const rpID=origin.hostname;
 r.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 r.use(rateLimit({windowMs:60000,limit:20}));
 r.use((req,_res,next)=>{if(!req.session.user)return next(new AppError(401,'UNAUTHENTICATED','Sign in required'));if(!store)return next(new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Passkey storage is not configured'));if(config.production || (origin.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(rpID)))return next(new AppError(403,'FORBIDDEN','Direct passkey enrollment is available in the local sandbox only'));next();});
 r.post('/options',async(req,res)=>{const u=req.session.user;if(!u||!store)throw new AppError(401,'UNAUTHENTICATED','Sign in required');const scope=passkeyScope(config,u.sub,u.environment);const keys=await store.list(scope);const kind=req.body?.kind==='authenticate'?'authenticate':'register';
 const options=kind==='register'?await generateRegistrationOptions({rpName:'Zoiko Pay',rpID,userName:u.username,userID:new Uint8Array(createHash('sha256').update(scope).digest()),attestationType:'none',excludeCredentials:keys.map(k=>({id:k.credential_id})),authenticatorSelection:{residentKey:'required',userVerification:'required'}}):await generateAuthenticationOptions({rpID,userVerification:'required',allowCredentials:keys.map(k=>({id:k.credential_id}))});
 const id=await store.challenge(scope,options.challenge,kind);req.session.passkeyCeremony={id,kind};await new Promise<void>((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));res.json({data:{options},meta:{source:'webauthn'}});
 });
 r.post('/verify',async(req,res)=>{const u=req.session.user;if(!u||!store)throw new AppError(401,'UNAUTHENTICATED','Sign in required');const ceremony=req.session.passkeyCeremony;delete req.session.passkeyCeremony;await new Promise<void>((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));if(!ceremony)throw new AppError(400,'VALIDATION_FAILED','Passkey request expired. Try again.');const scope=passkeyScope(config,u.sub,u.environment);const challenge=await store.consume(scope,ceremony.id,ceremony.kind);if(!challenge)throw new AppError(400,'VALIDATION_FAILED','Passkey request expired. Try again.');
 try{
 if(ceremony.kind==='register'){
 const name=typeof req.body?.name==='string'?req.body.name.trim():'';if(!name||name.length>80)throw Error('Invalid name');
 const result=await verifyRegistrationResponse({response:req.body.response as RegistrationResponseJSON,expectedChallenge:challenge,expectedOrigin:origin.origin,expectedRPID:rpID,requireUserVerification:true});if(!result.verified||!result.registrationInfo)throw Error('Not verified');const credential=result.registrationInfo.credential;
 await store.tx(scope,c=>c.query('INSERT INTO zoiko_security.passkeys(scope,credential_id,public_key,counter,transports,name) VALUES($1,$2,$3,$4,$5,$6)',[scope,credential.id,Buffer.from(credential.publicKey),credential.counter,JSON.stringify(credential.transports??[]),name]));
 }else{
 await store.tx(scope,async c=>{const response=req.body.response as AuthenticationResponseJSON;const key=(await c.query('SELECT * FROM zoiko_security.passkeys WHERE scope=$1 AND credential_id=$2 FOR UPDATE',[scope,response.id])).rows[0];if(!key)throw Error('Unknown credential');const result=await verifyAuthenticationResponse({response,expectedChallenge:challenge,expectedOrigin:origin.origin,expectedRPID:rpID,requireUserVerification:true,credential:{id:key.credential_id,publicKey:new Uint8Array(key.public_key),counter:Number(key.counter),transports:key.transports}});if(!result.verified)throw Error('Not verified');await c.query('UPDATE zoiko_security.passkeys SET counter=$3,last_used_at=clock_timestamp() WHERE scope=$1 AND credential_id=$2',[scope,key.credential_id,result.authenticationInfo.newCounter]);});
 u.stepUpAt=Math.floor(s.now()/1000);
 }
 req.session.passkeyVerifiedAt=s.now();
 s.audit.append({actorSub:u.sub,actorUsername:u.username,action:'auth.passkey.'+ceremony.kind,outcome:'SUCCEEDED',requestId:req.requestId});res.json({data:{verified:true},meta:{source:'webauthn'}});
 }catch{ s.audit.append({actorSub:u.sub,actorUsername:u.username,action:'auth.passkey.'+ceremony.kind,outcome:'FAILED',requestId:req.requestId});throw new AppError(400,'VALIDATION_FAILED','Passkey could not be verified. Try again.');}
 });
 r.post('/recovery-code',async(req,res)=>{
 const u=req.session.user;if(!u)throw new AppError(401,'UNAUTHENTICATED','Sign in required');
 if(u.environment!=='TEST')throw new AppError(403,'FORBIDDEN','Backup codes are available in the local sandbox only');
 if(!store || !req.session.passkeyVerifiedAt || s.now()-req.session.passkeyVerifiedAt>300000)throw new AppError(403,'FORBIDDEN','Confirm your passkey before creating a backup code.');
 const code=await issueRecovery(store,passkeyScope(config,u.sub,u.environment),req.body?.replace===true);
 s.audit.append({actorSub:u.sub,actorUsername:u.username,action:'auth.recovery.issue',outcome:'SUCCEEDED',requestId:req.requestId});
 res.json({data:{code,alreadyConfigured:!code},meta:{source:'local-sandbox'}});
 });
 r.post('/recover',rateLimit({windowMs:900000,limit:5}),async(req,res)=>{
 const u=req.session.user;if(!u)throw new AppError(401,'UNAUTHENTICATED','Sign in required');
 try{
 if(u.environment!=='TEST')throw new AppError(403,'FORBIDDEN','Backup codes are available in the local sandbox only');
 if(!store||!idp)throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Account recovery is unavailable.');
 if(typeof req.body?.code!=='string')throw new AppError(400,'VALIDATION_FAILED','Enter your backup code.');
 if(!u.stepUpAt || s.now()/1000-u.stepUpAt>300 || u.stepUpAt>s.now()/1000)throw new AppError(403,'FORBIDDEN','Confirm your identity through hosted sign-in before recovery.');
 await useRecovery(store,passkeyScope(config,u.sub,u.environment),req.body.code);
 delete req.session.passkeyVerifiedAt;delete req.session.passkeyCeremony;delete u.stepUpAt;
 await new Promise<void>((resolve,reject)=>req.session.save(e=>e?reject(e):resolve()));
 s.audit.append({actorSub:u.sub,actorUsername:u.username,action:'auth.recovery.use',outcome:'SUCCEEDED',requestId:req.requestId});
 res.json({data:{recovered:true},meta:{source:'local-sandbox'}});
 }catch(error){s.audit.append({actorSub:u.sub,actorUsername:u.username,action:'auth.recovery.use',outcome:'FAILED',requestId:req.requestId});throw error;}
 });return r;
}
