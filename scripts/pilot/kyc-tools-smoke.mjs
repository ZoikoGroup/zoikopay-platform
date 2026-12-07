// Runs inside the sandbox image. Uses fictional generated files and the harmless EICAR AV test marker.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const {inspectDocument,inspectCapture,decodeDocument}=await import(process.cwd()+'/modules/control/dist/application/kyc-documents.js');
const exec=promisify(execFile),directory=await mkdtemp(join(tmpdir(),'zoiko-fictional-kyc-'));
function pdf(){
 const text='BT /F1 18 Tf 50 750 Td (ABC Shoes Sandbox) Tj 0 -35 Td (Fictional document - TESTPAN_TOOLS) Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}\nendstream`];
 let output='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(output));output+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
 const xref=Buffer.byteLength(output);output+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;return Buffer.from(output);
}
try{
 const bytes=pdf(),file=join(directory,'fictional.pdf');await writeFile(file,bytes,{mode:0o600});
 const cases=[['PDF','application/pdf',bytes]];
 for(const [format,mime] of [['png','image/png'],['jpeg','image/jpeg']]){const prefix=join(directory,format);await exec('pdftoppm',['-f','1','-singlefile','-scale-to','1400','-'+format,file,prefix],{timeout:20000,maxBuffer:65536});cases.push([format.toUpperCase(),mime,await readFile(prefix+(format==='jpeg'?'.jpg':'.png'))]);}
 for(const [name,mime,content] of cases){const result=await inspectDocument(mime,decodeDocument(mime,content.toString('base64')));assert.equal(result.scan.engine,'CLAMAV');assert.equal(result.scan.status,'CLEAN');assert.equal(result.scan.simulated,false);assert.equal(result.extraction.authenticity,'NOT_ESTABLISHED');assert.match(result.extraction.text,/ABC Shoes Sandbox/i);assert.ok(result.findings.includes('manual_field_confirmation_required'));console.log(name+': real antivirus and extraction passed; authenticity NOT_ESTABLISHED; independent field review required');}
 for(const [,mime,content] of cases.filter(([,mime])=>mime.startsWith('image/'))){const capture=await inspectCapture(mime,content);assert.equal(capture.scan.status,'CLEAN');assert.equal(capture.extraction.engine,'CAPTURE_ONLY');assert.equal(capture.extraction.text,'');assert.equal(capture.extraction.authenticity,'NOT_ESTABLISHED');console.log(mime+': private capture scanned/decoded without inferring identity or authenticity');}
 await assert.rejects(()=>inspectCapture('application/pdf',bytes));await assert.rejects(()=>inspectCapture('image/png',Buffer.from('invalid image')));
 const marker=String.raw`X5O!P%@AP[4\PZX54(P^)7CC)7}$`+'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
 // The canonical marker is tested directly at the scanner boundary; public uploads separately enforce MIME signatures.
 const infected=await inspectDocument('application/pdf',Buffer.from(marker));assert.equal(infected.scan.status,'INFECTED');assert.ok(infected.findings.includes('malware_detected'));console.log('Harmless EICAR marker: detected and blocked by real antivirus');
}finally{await rm(directory,{recursive:true,force:true});}
