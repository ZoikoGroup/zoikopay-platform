import { createServer } from 'node:net';
import { it, expect } from 'vitest';
import { clamdScan } from '../src/onboarding/clamd.js';
async function fixture(version:string, result:string, test:(port:number)=>Promise<void>){
 const server=createServer(socket=>{let data=Buffer.alloc(0);socket.on('data',chunk=>{data=Buffer.concat([data,Buffer.from(chunk)]);if(data.subarray(0,9).toString()==='zVERSION\0')socket.end(version+'\0');else if(data.length>=14&&data.subarray(-4).equals(Buffer.alloc(4)))socket.end(result+'\0');});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const addr=server.address();if(!addr||typeof addr==='string')throw Error('Fixture bind failed');
 try{await test(addr.port);}finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}
it('accepts clean and infected daemon replies only with fresh signatures',async()=>{
 const version='ClamAV 1.4.3/12345/'+new Date().toUTCString();
 await fixture(version,'stream: OK',async port=>expect(await clamdScan('127.0.0.1',port,Buffer.from('fixture'))).toBe('CLEAN'));
 await fixture(version,'stream: Eicar-Test-Signature FOUND',async port=>expect(await clamdScan('127.0.0.1',port,Buffer.from('fixture'))).toBe('INFECTED'));
});
it('fails closed for stale/malformed signatures, errors and stopped scanners',async()=>{
 for(const version of ['ClamAV 1.4.3/12345/Mon, 01 Jan 2001 00:00:00 GMT','not a scanner'])await fixture(version,'stream: OK',async port=>expect(await clamdScan('127.0.0.1',port,Buffer.from('fixture'))).toBe('UNAVAILABLE'));
 await fixture('ClamAV 1.4.3/12345/'+new Date().toUTCString(),'stream: size limit exceeded. ERROR',async port=>expect(await clamdScan('127.0.0.1',port,Buffer.from('fixture'))).toBe('UNAVAILABLE'));
 expect(await clamdScan('127.0.0.1',1,Buffer.from('fixture'),100)).toBe('UNAVAILABLE');
});
