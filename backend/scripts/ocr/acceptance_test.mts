/** Actual local inference + synthetic ground truth. This does not measure genuine verification success. */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { localOcrConfig, localOcrEngine } from '../../src/onboarding/ocrEngine.js';
import { assessOcr, type OcrOutput } from '../../src/onboarding/ocr.js';
import { privateConfigFile } from '../../src/onboarding/providerSecurity.js';
import { profileSchema } from '../../src/onboarding/policy.js';
const configFile=process.env.ONBOARDING_OCR_CONFIG_FILE;
if(!configFile||!process.argv[2])throw Error('Private OCR config and private results directory required');
const config=localOcrConfig.parse(await privateConfigFile(configFile));
const directory=resolve(process.argv[2]);await mkdir(directory,{recursive:true,mode:0o700});
await promisify(execFile)(config.python,[fileURLToPath(new URL('./acceptance_generate.py',import.meta.url)),join(directory,'synthetic')],{timeout:20000,maxBuffer:65536});
type Item={id:string;file:string;country:string;kind:string;condition:string;extension:string;lines:string[];expiry?:string};
const items=JSON.parse(await readFile(join(directory,'synthetic/manifest.json'),'utf8')) as Item[];
function distance(a:string,b:string){const x=[...a],y=[...b];let previous=Array.from({length:y.length+1},(_,i)=>i);for(let i=0;i<x.length;i++){const current=[i+1];for(let j=0;j<y.length;j++)current[j+1]=Math.min((current[j]??0)+1,(previous[j+1]??0)+1,(previous[j]??0)+(x[i]===y[j]?0:1));previous=current;}return previous[y.length]??0;}
const normalize=(text:string)=>text.normalize('NFKC').trim().replace(/\s+/g,' ');
const engine=localOcrEngine(configFile),results=[];
await mkdir(join(directory,'raw-synthetic-ocr'),{recursive:true,mode:0o700});
for(const item of items){
 const bytes=await readFile(item.file),mime=item.extension==='pdf'?'application/pdf':item.extension==='jpg'?'image/jpeg':'image/png';
 const start=performance.now();let output:OcrOutput|undefined,error:string|undefined;
 try{output=await engine.extract(mime,bytes,item.country);}catch{error='engine_refused';}
 const elapsedMs=performance.now()-start;
 if(output)await writeFile(join(directory,'raw-synthetic-ocr',item.id+'.json'),JSON.stringify(output,null,2),{mode:0o600});
 const personId='11111111-1111-4111-8111-111111111111';
 const profile=profileSchema.parse({country:item.country,entity:item.country==='IN'?'SOLE_PROPRIETOR':'COMPANY',legalName:({FR:'Entreprise Fictive',DE:'Fiktive Firma',ES:'Empresa Ficticia'} as Record<string,string>)[item.country]??'Fictional Shoes',registration:'12345678',pan:'ABCPV1234D',gstApplies:['gst','gst_proof'].includes(item.kind),gstin:'27ABCCV1234D1Z5',address:{line1:'1 Fictional Road',city:'Test City',region:'TS',postal:'500001'},operatingAddress:null,category:'RETAIL',people:[{id:personId,name:'Fictional Person',pan:'ABCPV1234D',dob:'1990-01-01',identityType:'PASSPORT',identityReference:'A1234567',address:{line1:'1 Fictional Road',city:'Test City',region:'TS',postal:'500001'},ownership:100,roles:['REPRESENTATIVE','OWNER']}],support:{address:null,showPhone:false},bank:{holder:'Fictional Person',account:'0000000000',ifsc:item.country==='IN'?'ABCD0123456':''},capabilities:[],pep:false,complexOwnership:false,extras:{fraud:'BASELINE',tax:false,climate:false}});
 const slots:Record<string,string>={business:'BUSINESS:business',pan:'PAN:business',bank:'BANK:business',identity:'IDENTITY:'+personId,gst:'GST:business',gst_proof:'BUSINESS_SECOND:business',address:'ADDRESS:'+personId};
 const document={slot:slots[item.kind]??'BUSINESS:business',type:item.kind==='identity'?'PASSPORT':['gst','gst_proof'].includes(item.kind)?'GST_CERTIFICATE':'SYNTHETIC',hash:'synthetic-'+item.id,mime,content:bytes.toString('base64'),scan:'CLEAN',expiry:item.expiry};
 const cached={extract:async()=>output};const assessment=await assessOcr(cached,profile,document);
 const perturbations=[];
 const identifiers:Record<string,{key:string;value:string}[]>={business:[{key:'registration',value:profile.registration}],pan:[{key:'pan',value:profile.pan}],gst:[{key:'gstin',value:profile.gstin}],gst_proof:[{key:'gstin',value:profile.gstin}],identity:[{key:'identity',value:profile.people[0]?.identityReference??''}],bank:[{key:'account',value:profile.bank.account},{key:'ifsc',value:profile.bank.ifsc}]};
 if(item.condition==='clean')for(const field of identifiers[item.kind]??[]){
  for(let index=0;index<field.value.length;index++){
   const changed=structuredClone(profile),v=field.value.slice(0,index)+(field.value[index]==='9'?'8':'9')+field.value.slice(index+1);
   if(field.key==='registration')changed.registration=v;else if(field.key==='pan')changed.pan=v;else if(field.key==='gstin')changed.gstin=v;else if(field.key==='account')changed.bank.account=v;else if(field.key==='ifsc')changed.bank.ifsc=v;else if(field.key==='identity'&&changed.people[0])changed.people[0].identityReference=v;else continue;
   const altered=await assessOcr(cached,changed,document);perturbations.push({field:field.key,index:index+1,status:altered.status,blocked:altered.status!=='MATCH'});
  }
 }
 const truth=normalize(item.lines.join('\n')),actual=normalize(output?.lines.map(line=>line.text).join('\n')??'');
 const clean=item.condition==='clean';
 const acceptance=clean?Boolean(output?.lines.length)&&['MATCH','REVIEW_REQUIRED'].includes(assessment.status)&&perturbations.every(p=>p.blocked):assessment.status!=='MATCH';
 results.push({id:item.id,country:item.country,kind:item.kind,condition:item.condition,extension:item.extension,mode:'ACTUAL_LOCAL_PADDLE_SYNTHETIC_ONLY',elapsedMs:Math.round(elapsedMs),engineReturned:Boolean(output),lineCount:output?.lines.length??0,error,assessment,perturbations,groundTruthCharacters:[...truth].length,characterEdits:distance(truth,actual),status:acceptance?'PASS':'FAIL'});
 await writeFile(join(directory,'actual-ocr-results.json'),JSON.stringify(results,null,2));process.stdout.write(item.id+' '+(acceptance?'PASS':'FAIL')+' '+assessment.status+' '+Math.round(elapsedMs)+'ms\n');
}
const clean=results.filter(r=>r.condition==='clean'),times=results.map(r=>r.elapsedMs).sort((a,b)=>a-b),characters=clean.reduce((n,r)=>n+r.groundTruthCharacters,0),edits=clean.reduce((n,r)=>n+r.characterEdits,0);
const cleanTimes=clean.map(row=>row.elapsedMs).sort((a,b)=>a-b);
const summary={scope:'SYNTHETIC_CORPUS_ONLY_NOT_POPULATION_VERIFICATION_ACCURACY',documents:results.length,cleanDocuments:clean.length,countries:[...new Set(items.map(i=>i.country))],formats:['PDF','JPG','PNG'],acceptancePassed:results.filter(r=>r.status==='PASS').length,acceptanceFailed:results.filter(r=>r.status==='FAIL').length,cleanAutomaticMatches:clean.filter(r=>r.assessment.status==='MATCH').length,cleanReviewRequired:clean.filter(r=>r.assessment.status==='REVIEW_REQUIRED').length,cleanExactDocumentTranscriptions:clean.filter(r=>r.characterEdits===0).length,cleanLatencyMs:{min:cleanTimes[0],median:cleanTimes[Math.floor(cleanTimes.length/2)],p95:cleanTimes[Math.ceil(cleanTimes.length*0.95)-1],max:cleanTimes.at(-1)},cleanMismatch:clean.filter(r=>r.assessment.status==='MISMATCH').length,cleanEngineFailureCount:clean.filter(r=>!r.engineReturned).length,cleanEngineFailureRate:clean.filter(r=>!r.engineReturned).length/clean.length,cleanNonAutomaticMatchRate:clean.filter(r=>r.assessment.status!=='MATCH').length/clean.length,groundTruthCharacters:characters,characterEdits:edits,characterErrorRate:edits/characters,observedNormalizedCharacterAccuracy:Math.max(0,1-edits/characters),latencyMs:{min:times[0],median:times[Math.floor(times.length/2)],p95:times[Math.ceil(times.length*0.95)-1],max:times.at(-1)},singleCharacterCases:clean.reduce((n,r)=>n+r.perturbations.length,0),singleCharacterCasesBlocked:clean.reduce((n,r)=>n+r.perturbations.filter(x=>x.blocked).length,0),externalProviderTests:'BLOCKED',note:'Latency includes separate-process startup/model loading. Confidence is not calibrated accuracy. Nonautomatic matches include deliberate conservative review; neither OCR nor corpus metrics establish authenticity.'};
await writeFile(join(directory,'ocr-metrics.json'),JSON.stringify(summary,null,2));process.stdout.write(JSON.stringify(summary,null,2)+'\n');if(summary.acceptanceFailed)process.exitCode=1;
