import {mkdtempSync,writeFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,it,expect} from 'vitest';
import {loadCashfreeSandboxConfig} from './verification-config.js';
describe('private Cashfree sandbox configuration',()=>{
 it('defaults to no authorized disclosure',()=>expect(loadCashfreeSandboxConfig()).toEqual({authorizedTenants:[],fixtureHashes:[]}));
 it('requires private files, rejects symlinks and production mode',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kyc-config-')),file=join(dir,'config.json');
  const value={environment:'sandbox',clientId:'offline',clientSecret:'offline-only',authorizedTenants:['ten_demo'],fixtureHashes:['a'.repeat(64)]};
  try{writeFileSync(file,JSON.stringify(value),{mode:0o600});expect(loadCashfreeSandboxConfig(file).credentials?.clientId).toBe('offline');chmodSync(file,0o644);expect(()=>loadCashfreeSandboxConfig(file)).toThrow();chmodSync(file,0o600);symlinkSync(file,join(dir,'link'));expect(()=>loadCashfreeSandboxConfig(join(dir,'link'))).toThrow();writeFileSync(file,'{"secret":"DO_NOT_PRINT_THIS_SECRET" invalid}');expect(()=>loadCashfreeSandboxConfig(file)).toThrow('cashfree_config_json_invalid');writeFileSync(file,JSON.stringify({...value,environment:'production'}));expect(()=>loadCashfreeSandboxConfig(file)).toThrow();}finally{rmSync(dir,{recursive:true,force:true});}
 });
 it('accepts only sandbox hosted-provider tokens and known entitled products',()=>{
  const dir=mkdtempSync(join(tmpdir(),'kyc-managed-config-')),file=join(dir,'config.json');
  const sumsub={appToken:'sbx:offline-only',secret:'s'.repeat(32),webhookSecret:'w'.repeat(32),authorizedTenants:['ten_demo'],fixtureHashes:[],individualLevel:{name:'individual-test',features:['IDENTITY']},companyLevel:{name:'company-test',features:['BUSINESS']}};
  const write=(v:unknown)=>writeFileSync(file,JSON.stringify({environment:'sandbox',authorizedTenants:[],fixtureHashes:[],sumsub:v}),{mode:0o600});
  try{write(sumsub);expect(loadCashfreeSandboxConfig(file).sumsub?.individualLevel.features).toEqual(['IDENTITY']);for(const appToken of ['prod:forbidden','sbx:with whitespace','sbx:bad\r\nheader']){write({...sumsub,appToken});expect(()=>loadCashfreeSandboxConfig(file)).toThrow('sumsub_sandbox_config_invalid');}write({...sumsub,companyLevel:{name:'test',features:['INVENTED_CHECK']}});expect(()=>loadCashfreeSandboxConfig(file)).toThrow('sumsub_level_config_invalid');}finally{rmSync(dir,{recursive:true,force:true});}
 });

});
