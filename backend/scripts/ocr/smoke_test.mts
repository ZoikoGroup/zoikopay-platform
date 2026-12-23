/** Real local inference, synthetic documents only. No provider response doubles or external calls. */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localOcrConfig, localOcrEngine } from '../../src/onboarding/ocrEngine.js';
import { assessOcr } from '../../src/onboarding/ocr.js';
import { privateConfigFile } from '../../src/onboarding/providerSecurity.js';
import { profileSchema } from '../../src/onboarding/policy.js';
const configFile=process.env.ONBOARDING_OCR_CONFIG_FILE;
if(!configFile) throw Error('BLOCKED: set a private local OCR config file; no engine result will be fabricated');
const config=localOcrConfig.parse(await privateConfigFile(configFile));
const engine=localOcrEngine(configFile),dir=await mkdtemp(join(tmpdir(),'zoiko-ocr-smoke-'));
try{
 await promisify(execFile)(config.python,[fileURLToPath(new URL('./generate_synthetic.py',import.meta.url)),dir],{timeout:10000,maxBuffer:65536,env:{PATH:process.env.PATH,HOME:dir},windowsHide:true});
 const profile=profileSchema.parse({country:'GB',entity:'COMPANY',legalName:'Fictional Shoes',registration:'12345678',gstApplies:false,address:{},operatingAddress:null,category:'',people:[],support:{showPhone:false,address:null},bank:{},capabilities:[],pep:false,complexOwnership:false,extras:{fraud:'BASELINE',tax:false,climate:false}});
 const rows=[];
 for(const [extension,mime] of [['png','image/png'],['jpg','image/jpeg'],['pdf','application/pdf']] as const){
  const bytes=await readFile(join(dir,'business.'+extension));const output=await engine.extract(mime,bytes,'GB');
  const document={slot:'BUSINESS:business',type:'INCORPORATION_CERTIFICATE',mime:mime,content:bytes.toString('base64'),hash:'synthetic-'+extension,scan:'CLEAN'};
  const ocr=await assessOcr({extract:async()=>output},profile,document);
  const changed=await assessOcr({extract:async()=>output},{...profile,registration:'12345679'},document);
  const passed=Boolean(output?.lines.length)&&['MATCH','REVIEW_REQUIRED'].includes(ocr.status)&&changed.status==='MISMATCH'&&ocr.fields.every(field=>field.status!=='MISSING'||field.reason==='low_confidence_resubmit');
  rows.push({extension,mode:'ACTUAL_LOCAL_PADDLE_SYNTHETIC_INPUT',ocr:ocr.status,changedIdentifier:changed.status,authenticity:ocr.authenticity,status:passed?'PASS':'FAIL'});
 }
 process.stdout.write(JSON.stringify(rows,null,2)+'\n');
 if(rows.some(row=>row.status==='FAIL'))process.exitCode=1;
}finally{await rm(dir,{recursive:true,force:true})}
