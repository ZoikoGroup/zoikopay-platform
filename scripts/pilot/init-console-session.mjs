import {mkdir,writeFile,lstat,readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
const file=new URL('../../.sandbox/console-session.key',import.meta.url);
await mkdir(new URL('../../.sandbox/',import.meta.url),{recursive:true,mode:0o700});
try{await writeFile(file,randomBytes(32).toString('hex'),{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;}
const stat=await lstat(file),key=(await readFile(file,'utf8')).trim();if(!stat.isFile()||stat.isSymbolicLink()||(stat.mode&0o077)!==0||!/^[a-f0-9]{64}$/.test(key)||/^0+$/.test(key))throw Error('Invalid private console-session key');
console.log('Private local console-session key ready; no secret value is printed.');
