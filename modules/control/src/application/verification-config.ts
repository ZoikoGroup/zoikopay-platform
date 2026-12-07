import {validateCashfreeTwoFactor,type CashfreeTwoFactor} from './cashfree-auth.js';
import {managedKinds,type SumsubConfig} from './sumsub-sandbox.js';
import {openSync,readFileSync,fstatSync,closeSync,constants} from 'node:fs';
export interface CashfreeRuntimeConfig {twoFactor?:CashfreeTwoFactor;credentials?:{clientId:string;clientSecret:string};authorizedTenants:string[];fixtureHashes:string[];sumsub?:SumsubConfig}
/** One private server-side file; default has neither credentials nor authorized egress. */
export function loadCashfreeSandboxConfig(path?:string):CashfreeRuntimeConfig{
 if(!path)return {authorizedTenants:[],fixtureHashes:[]};
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const st=fstatSync(fd);if(!st.isFile()||(st.mode&0o077)!==0||st.size>65536||st.uid!==process.getuid?.())throw new Error('cashfree_config_file_unsafe');
  let c:Record<string,unknown>;
  try{c=JSON.parse(readFileSync(fd,'utf8')) as Record<string,unknown>;}catch{throw new Error('cashfree_config_json_invalid');}
  if(!c||typeof c!=='object'||Array.isArray(c))throw new Error('cashfree_sandbox_config_invalid');
  if(c.environment!=='sandbox'||!Array.isArray(c.authorizedTenants)||c.authorizedTenants.length>100||c.authorizedTenants.some(x=>typeof x!=='string'||!/^ten_[a-z0-9_]{1,60}$/.test(x))||!Array.isArray(c.fixtureHashes)||c.fixtureHashes.length>500||c.fixtureHashes.some(x=>typeof x!=='string'||! /^[a-f0-9]{64}$/.test(x)))throw new Error('cashfree_sandbox_config_invalid');
  const clientId=c.clientId,clientSecret=c.clientSecret;
  if((clientId!==undefined||clientSecret!==undefined)&&(typeof clientId!=='string'||typeof clientSecret!=='string'||clientId.length<3||clientId.length>512||clientSecret.length<3||clientSecret.length>512||/[\r\n]/.test(clientId+clientSecret)))throw new Error('cashfree_credentials_invalid');
  const twoFactor=c.twoFactor===undefined?undefined:validateCashfreeTwoFactor(c.twoFactor);
  let sumsub:SumsubConfig|undefined;
  if(c.sumsub!==undefined){
    const v=c.sumsub as SumsubConfig,validList=(x:unknown,pattern:RegExp,max:number)=>Array.isArray(x)&&x.length<=max&&x.every(y=>typeof y==='string'&&pattern.test(y));
    if(!v||typeof v!=='object'||typeof v.appToken!=='string'||!/^sbx:[!-~]{4,500}$/.test(v.appToken)||typeof v.secret!=='string'||v.secret.length<32||v.secret.length>512||typeof v.webhookSecret!=='string'||v.webhookSecret.length<32||v.webhookSecret.length>512||/[\r\n]/.test(v.secret+v.webhookSecret)||!validList(v.authorizedTenants,/^ten_[a-z0-9_]{1,60}$/,100)||!validList(v.fixtureHashes,/^[a-f0-9]{64}$/,500))throw new Error('sumsub_sandbox_config_invalid');
    for(const level of [v.individualLevel,v.companyLevel])if(!level||typeof level.name!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(level.name)||!Array.isArray(level.features)||level.features.some(x=>!managedKinds.includes(x))||new Set(level.features).size!==level.features.length)throw new Error('sumsub_level_config_invalid');
    sumsub=v;
  }
  return { ...(typeof clientId==='string'&&typeof clientSecret==='string'?{credentials:{clientId,clientSecret}}:{}),...(twoFactor?{twoFactor}:{}),authorizedTenants:c.authorizedTenants as string[],fixtureHashes:c.fixtureHashes as string[],...(sumsub?{sumsub}:{})};
 }finally{closeSync(fd);}
}
