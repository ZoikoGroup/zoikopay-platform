import { it, expect } from 'vitest';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localOcrEngine } from '../src/onboarding/ocrEngine.js';
import { assessOcr } from '../src/onboarding/ocr.js';
import { fixture } from './verificationFixture.js';
it('fails closed for unsupported language/country without spawning the configured executable',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'zoiko-ocr-config-test-'));const path=join(dir,'config.json');
 try{
  await writeFile(path,JSON.stringify({engine:'PADDLE_LOCAL',python:'/missing/python',languages:{en:{detection:'/missing/det',recognition:'/missing/rec'}},countries:{GB:'en'}}),{mode:0o600});
  const profile={...fixture().get().profile,country:'AQ'};const d={slot:'BUSINESS:business',type:'CERTIFICATE',hash:'synthetic',mime:'image/png',content:'AA==',scan:'CLEAN'};
  expect(await assessOcr(localOcrEngine(path),profile,d)).toMatchObject({status:'UNAVAILABLE',reason:'unsupported_country_language'});
  await chmod(path,0o644);
  expect(await assessOcr(localOcrEngine(path),profile,d)).toMatchObject({status:'UNAVAILABLE',reason:'ocr_engine_unavailable'});
 }finally{await rm(dir,{recursive:true,force:true})}
});
it('does not accept a cloud endpoint or cloud engine through local OCR configuration',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'zoiko-ocr-cloud-test-'));const path=join(dir,'config.json');
 try{
  await writeFile(path,JSON.stringify({engine:'GOOGLE_DOCUMENT_AI',endpoint:'https://example.invalid',python:'/missing/python',languages:{},countries:{}}),{mode:0o600});
  expect(await localOcrEngine(path).extract('image/png',Buffer.from('AA==','base64'),'GB')).toBeUndefined();
 }finally{await rm(dir,{recursive:true,force:true})}
});
