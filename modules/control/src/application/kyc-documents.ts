import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Problem } from '@zoiko/shared-kernel';
import { VerificationUnavailable } from '../domain/kyc.js';
const exec = promisify(execFile);
export const mockMime = 'application/vnd.zoiko.synthetic-document+json';
export interface Extraction { text: string; fields: Record<string, string>; engine: string; simulated: boolean; authenticity: 'NOT_ESTABLISHED' }
export interface DocumentInspection { scan: { engine: string; status: 'CLEAN' | 'INFECTED'; simulated: boolean }; extraction: Extraction; findings: string[] }
/** Missing OCR fields are unknown, not observed mismatches. Synthetic fixtures remain strict. */
export function documentFieldFindings(expected:Record<string,string>,extraction:Extraction){
 const entries=Object.entries(expected),missing=entries.some(([key])=>!Object.hasOwn(extraction.fields,key));
 return [...(!extraction.simulated&&missing?['manual_field_confirmation_required']:[]),...entries.filter(([key,value])=>(extraction.simulated||Object.hasOwn(extraction.fields,key))&&extraction.fields[key]?.trim().toLowerCase()!==value.trim().toLowerCase()).map(([key])=>'mismatch:'+key)];
}
function syntheticDocument(bytes:Buffer):{synthetic:true;fields:Record<string,string>;scenario:string}{
  let value:unknown;try{value=JSON.parse(bytes.toString());}catch{throw new Problem(400,'invalid_file','Invalid synthetic document JSON');}
  const v=value as {synthetic?:boolean;fields?:Record<string,string>;scenario?:string}|null;
  if(!v||typeof v!=='object'||v.synthetic!==true||!v.fields||typeof v.fields!=='object'||Array.isArray(v.fields)||Object.keys(v.fields).length>30||Object.entries(v.fields).some(([k,x])=>! /^[a-z_]{1,50}$/.test(k)||typeof x!=='string'||x.length>3000||/^\d{12,19}$/.test(x))||!['PASS','UNREADABLE','ALTERED','MALWARE'].includes(v.scenario??'PASS'))throw new Problem(400,'invalid_file','Use labelled synthetic document fields and a documented scenario');
  return {synthetic:true,fields:v.fields,scenario:v.scenario??'PASS'};
}
export function decodeDocument(mime: string, base64: string): Buffer {
  if (typeof base64 !== 'string' || base64.length > 2800000 || !base64 || !/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) throw new Problem(400, 'invalid_file', 'File must be valid base64, at most 2 MB');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length > 2 * 1024 * 1024 || bytes.length === 0) throw new Problem(400, 'invalid_file', 'File must contain 1 byte to 2 MB');
  const valid = mime === mockMime ? bytes[0] === 123 : mime === 'application/pdf' ? bytes.subarray(0, 5).toString() === '%PDF-' : mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) : mime === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : false;
  if (!valid) throw new Problem(400, 'invalid_file', 'Unsupported type or file signature mismatch');
  if(mime==='image/png'||mime==='image/jpeg'){const size=imageSize(mime,bytes);if(!size||size[0]<1||size[1]<1||size[0]>10000||size[1]>10000||size[0]*size[1]>25000000)throw new Problem(400,'invalid_file','Use a valid image with at most 25 megapixels and 10000 pixels per side');}
  if(mime===mockMime)syntheticDocument(bytes);
  return bytes;
}
function imageSize(mime:string,bytes:Buffer):[number,number]|undefined{
  if(mime==='image/png')return bytes.length>=24&&bytes.subarray(12,16).toString()==='IHDR'?[bytes.readUInt32BE(16),bytes.readUInt32BE(20)]:undefined;
  let offset=2;while(offset+4<=bytes.length){if(bytes[offset]!==255)return;while(bytes[offset]===255)offset++;const marker=bytes[offset++];if(marker===undefined||marker===0xda||marker===0xd9)return;if(marker>=0xd0&&marker<=0xd7)continue;if(offset+2>bytes.length)return;const length=bytes.readUInt16BE(offset);if(length<2||offset+length>bytes.length)return;if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker))return length>=7?[bytes.readUInt16BE(offset+5),bytes.readUInt16BE(offset+3)]:undefined;offset+=length;}
}
/** Originals never leave encrypted storage except in an isolated, bounded local processing directory. */
export async function inspectDocument(mime: string, bytes: Buffer): Promise<DocumentInspection> {
  if (mime === mockMime) {
    const value = syntheticDocument(bytes);
    return { scan: { engine: 'SYNTHETIC_ONLY', status: value.scenario === 'MALWARE' ? 'INFECTED' : 'CLEAN', simulated: true }, extraction: { text: value.scenario === 'UNREADABLE' ? '' : Object.values(value.fields).join('\n'), fields: value.scenario === 'UNREADABLE' ? {} : value.fields, engine: 'SYNTHETIC_FIELDS', simulated: true, authenticity: 'NOT_ESTABLISHED' }, findings: value.scenario === 'ALTERED' ? ['synthetic_alteration_signal'] : [] };
  }
  const directory = await mkdtemp(join(tmpdir(), 'zp-kyc-'));
  try {
    const file = join(directory, mime === 'application/pdf' ? 'input.pdf' : mime === 'image/png' ? 'input.png' : 'input.jpg');
    await writeFile(file, bytes, { mode: 0o600 });
    // No shell, no user-chosen executable/options; time and output bounded. Missing scanner fails closed.
    try { await exec('clamscan', ['--no-summary', file], { timeout: 30000, maxBuffer: 65536 }); }
    catch (error) { if ((error as { code?: unknown }).code === 1) return { scan: { engine: 'CLAMAV', status: 'INFECTED', simulated: false }, extraction: { text: '', fields: {}, engine: 'NONE', simulated: false, authenticity: 'NOT_ESTABLISHED' }, findings: ['malware_detected'] }; throw new VerificationUnavailable('document_scanner_unavailable'); }
    const riskSignals: string[] = [];
    if (mime === 'application/pdf') { const raw = bytes.toString('latin1'); if (/\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction)\b/.test(raw)) throw new Error('Active PDF content is not supported'); if ((raw.match(/%%EOF/g) ?? []).length > 1) riskSignals.push('pdf_incremental_update_review'); }
    let text: string, engine: string;
    if (mime === 'application/pdf') {
      const info = await exec('pdfinfo', [file], { timeout: 10000, maxBuffer: 65536 });
      const pages = Number(info.stdout.match(/^Pages:\s+(\d+)/m)?.[1]);
      if (!pages || pages > 20 || /Encrypted:\s+yes/i.test(info.stdout)) throw new Error('Unsupported or encrypted PDF');
      const out=await exec('pdftotext',['-f','1','-l','20',file,'-'],{timeout:20000,maxBuffer:262144});text=out.stdout;engine='PDFTOTEXT';
    } else { const out = await exec('tesseract', [file, 'stdout', '--psm', '3'], { timeout: 30000, maxBuffer: 262144 }); text = out.stdout; engine = 'TESSERACT'; }
    text = text.slice(0, 100000);
    return { scan: { engine: 'CLAMAV', status: 'CLEAN', simulated: false }, extraction: { text, fields: {}, engine, simulated: false, authenticity: 'NOT_ESTABLISHED' }, findings: [...riskSignals, 'manual_field_confirmation_required', ...(text.trim().length < 10 ? ['unreadable_document'] : [])] };
  } finally { await rm(directory, { recursive: true, force: true }); }
}
export const documentHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/** A selfie is malware scanned and image-decoded; OCR and authenticity are not inferred. */
export async function inspectCapture(mime:string,bytes:Buffer):Promise<DocumentInspection>{
 if(mime===mockMime)return inspectDocument(mime,bytes);
 if(!['image/jpeg','image/png'].includes(mime))throw new Problem(400,'invalid_capture','Use a JPEG or PNG test capture');
 decodeDocument(mime,bytes.toString('base64'));
 const directory=await mkdtemp(join(tmpdir(),'zp-capture-'));
 try{
  const file=join(directory,mime==='image/png'?'capture.png':'capture.jpg');await writeFile(file,bytes,{mode:0o600});
  let infected=false;try{await exec('clamscan',['--no-summary',file],{timeout:30000,maxBuffer:65536});}catch(error){if((error as {code?:unknown}).code===1)infected=true;else throw new VerificationUnavailable('document_scanner_unavailable');}
  if(!infected)try{await exec('tesseract',[file,'stdout','--psm','3'],{timeout:30000,maxBuffer:262144});}catch{throw new Problem(400,'capture_decode_failed','The capture could not be decoded');}
  return {scan:{engine:'CLAMAV',status:infected?'INFECTED':'CLEAN',simulated:false},extraction:{text:'',fields:{},engine:'CAPTURE_ONLY',simulated:false,authenticity:'NOT_ESTABLISHED'},findings:infected?['malware_detected']:[]};
 }finally{await rm(directory,{recursive:true,force:true});}
}
