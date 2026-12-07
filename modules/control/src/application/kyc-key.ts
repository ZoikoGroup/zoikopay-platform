import { readFile, lstat } from 'node:fs/promises';
/** Runtime secrets come from a private sandbox volume; explicit existing private keys retain priority. */
export async function loadSandboxKycKey(explicit?:string,file?:string):Promise<{dataKey:string;legacyDataKey?:string}>{
  if(explicit&&!/^[a-f0-9]{64}$/.test(explicit))throw new Error('Invalid private KYC key configuration');
  if(explicit&&!/^0+$/.test(explicit))return {dataKey:explicit};
  if(!file)return {dataKey:explicit??'0'.repeat(64)};
  const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||(info.mode&0o077)!==0)throw new Error('KYC key file must be a private regular file');
  const dataKey=(await readFile(file,'utf8')).trim();if(!/^[a-f0-9]{64}$/.test(dataKey)||/^0+$/.test(dataKey))throw new Error('Private KYC key file is invalid');
  return {dataKey,legacyDataKey:'0'.repeat(64)};
}
