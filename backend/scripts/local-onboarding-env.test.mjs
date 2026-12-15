import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localOnboardingEnv } from './local-onboarding-env.mjs';
test('fresh portable TEST setup generates a stable key and honours overrides',()=>{
 const root=mkdtempSync(join(tmpdir(),'zoiko-local-env-'));const backend=join(root,'backend');mkdirSync(backend);
 try{
  const first=localOnboardingEnv(backend,{});const key=readFileSync(first.ONBOARDING_DATA_KEY_FILE,'utf8');assert.match(key,/^[a-f0-9]{64}$/);
  assert.equal(readFileSync(localOnboardingEnv(backend,{}).ONBOARDING_DATA_KEY_FILE,'utf8'),key);
  assert.match(first.ONBOARDING_DATABASE_URL,/:55481\//);assert.match(first.PASSKEY_DATABASE_URL,/:55490\//);
  const custom=localOnboardingEnv(backend,{ONBOARDING_DATABASE_URL:'postgresql://custom',ONBOARDING_DATA_KEY:'f'.repeat(64),ZP_PASSKEYS_PORT:'55590'});
  assert.equal(custom.ONBOARDING_DATABASE_URL,'postgresql://custom');assert.equal(custom.ONBOARDING_DATA_KEY_FILE,undefined);assert.match(custom.PASSKEY_DATABASE_URL,/:55590\//);
  assert.throws(()=>localOnboardingEnv(backend,{NODE_ENV:'production'}));assert.throws(()=>localOnboardingEnv(backend,{ZP_ENVIRONMENT:'LIVE'}));
  assert.throws(()=>localOnboardingEnv(backend,{ONBOARDING_DATABASE_URL:'postgresql://remote.example/sandbox'}));
  writeFileSync(first.ONBOARDING_DATA_KEY_FILE,'invalid');assert.throws(()=>localOnboardingEnv(backend,{}));
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('refuses symlink key files', {skip:process.platform==='win32'},()=>{
 const root=mkdtempSync(join(tmpdir(),'zoiko-local-key-'));const backend=join(root,'backend');mkdirSync(join(backend,'.data/compose-onboarding'),{recursive:true});
 try{const target=join(root,'secret');writeFileSync(target,'f'.repeat(64),{mode:0o600});symlinkSync(target,join(backend,'.data/compose-onboarding/data.key'));assert.throws(()=>localOnboardingEnv(backend,{}));}finally{rmSync(root,{recursive:true,force:true});}
});
