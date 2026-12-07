import {mkdtemp,writeFile,chmod,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {describe,it,expect} from 'vitest';
import {loadSandboxKycKey} from './kyc-key.js';
describe('private sandbox KYC key loading',()=>{
 it('loads the shared private key and preserves only the legacy test-key read path',async()=>{const dir=await mkdtemp(join(tmpdir(),'kyc-key-'));try{const file=join(dir,'data.key');await writeFile(file,'a'.repeat(64),{mode:0o600});expect(await loadSandboxKycKey('0'.repeat(64),file)).toEqual({dataKey:'a'.repeat(64),legacyDataKey:'0'.repeat(64)});expect(await loadSandboxKycKey('b'.repeat(64),file)).toEqual({dataKey:'b'.repeat(64)});}finally{await rm(dir,{recursive:true,force:true});}});
 it('refuses public, invalid and symlink key files',async()=>{const dir=await mkdtemp(join(tmpdir(),'kyc-key-'));try{const file=join(dir,'data.key');await writeFile(file,'a'.repeat(64),{mode:0o644});await expect(loadSandboxKycKey(undefined,file)).rejects.toThrow('private');await chmod(file,0o600);await symlink(file,join(dir,'link'));await expect(loadSandboxKycKey(undefined,join(dir,'link'))).rejects.toThrow('private');await writeFile(file,'0'.repeat(64));await expect(loadSandboxKycKey(undefined,file)).rejects.toThrow('invalid');}finally{await rm(dir,{recursive:true,force:true});}});
});
