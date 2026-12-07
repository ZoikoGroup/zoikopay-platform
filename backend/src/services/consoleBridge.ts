import {createHmac,randomBytes} from 'node:crypto';
import {mkdir,readFile,lstat,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
/** Local-only gateway delegation key; never a user password or provider key. */
export async function loadConsoleBridgeKey(path:string){
 await mkdir(dirname(path),{recursive:true,mode:0o700});
 try{await writeFile(path,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
 const stat=await lstat(path);if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0)throw Error('Console session key must be a private regular file');
 const key=(await readFile(path,'utf8')).trim();if(!/^[a-f0-9]{64}$/.test(key)||/^0+$/.test(key))throw Error('Invalid console session key');return key;
}
export function consoleAssertion(key:string,subject:string,nowMs:number,tenant:string){
 if(!/^[a-f0-9]{64}$/.test(key)||/^0+$/.test(key)||!/^ten_[a-z0-9_]{1,60}$/.test(tenant)||!/^\w{8}-\w{4}-\w{4}-\w{4}-\w{12}$/.test(subject))throw Error('Invalid console identity delegation');
 const iat=Math.floor(nowMs/1000),header=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url');
 const payload=Buffer.from(JSON.stringify({iss:'zoiko-local-console',aud:'zoikopay-pilot-api',sub:'console:'+subject,tenant,iat,exp:iat+60,jti:randomBytes(16).toString('hex')})).toString('base64url');
 const body=header+'.'+payload;return body+'.'+createHmac('sha256',Buffer.from(key,'hex')).update(body).digest('base64url');
}
