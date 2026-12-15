import { createConnection } from 'node:net';
export type ScanResult = 'CLEAN' | 'INFECTED' | 'UNAVAILABLE';
function exchange(host:string, port:number, command:Buffer, timeoutMs:number):Promise<string> {
 return new Promise((resolve,reject)=>{
  const socket=createConnection({host,port});let reply=Buffer.alloc(0);let finished=false;
  const finish=(error?:Error)=>{if(finished)return;finished=true;socket.destroy();if(error)reject(error);else resolve(reply.toString('utf8').replace(/\0.*$/s,''));};
  socket.setTimeout(timeoutMs,()=>finish(new Error('Scanner timeout')));
  socket.on('error',finish);socket.on('end',()=>finish(new Error('Incomplete scanner reply')));
  socket.on('data',chunk=>{reply=Buffer.concat([reply,typeof chunk==='string'?Buffer.from(chunk):chunk]);if(reply.length>65536)finish(new Error('Oversized scanner reply'));else if(reply.includes(0))finish();});
  socket.on('connect',()=>socket.write(command));
 });
}
/** Clamd INSTREAM: no host filesystem mounts and no clean fallback on connection errors. */
export async function clamdScan(host:string,port:number,bytes:Buffer,timeoutMs=30000):Promise<ScanResult> {
 try {
  if(!host||!Number.isInteger(port)||port<1||port>65535||bytes.length>2097152||!bytes.length)return 'UNAVAILABLE';
  const version=await exchange(host,port,Buffer.from('zVERSION\0'),timeoutMs);
  if(!version.startsWith('ClamAV '))return 'UNAVAILABLE';
  const stamp=version.slice(version.lastIndexOf('/')+1);
  const date=Date.parse(/(?:GMT|UTC|[+-]\d{4})/.test(stamp)?stamp:stamp+' UTC');const age=Date.now()-date;
  if(!Number.isFinite(date)||age < -60000 || age > 172800000)return 'UNAVAILABLE';
  const frames:Buffer[]=[Buffer.from('zINSTREAM\0')];
  for(let offset=0;offset<bytes.length;offset+=65536){const block=bytes.subarray(offset,offset+65536);const size=Buffer.alloc(4);size.writeUInt32BE(block.length);frames.push(size,block);}
  frames.push(Buffer.alloc(4));
  const reply=await exchange(host,port,Buffer.concat(frames),timeoutMs);
  if(reply==='stream: OK')return 'CLEAN';
  if(/^stream: .+ FOUND$/.test(reply))return 'INFECTED';
  return 'UNAVAILABLE';
 }catch{return 'UNAVAILABLE';}
}
