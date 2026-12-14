import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { PasskeyStore } from './passkeys.js';
import { AppError } from '../types/errors.js';
export function newRecoveryCode() { return randomBytes(20).toString('hex').replace(/(.{8})(?=.)/g,'$1-'); }
export function recoveryDigest(scope:string, code:string) {
 const normalized=code.replace(/-/g,'').toLowerCase();
 if(!/^[a-f0-9]{40}$/.test(normalized)) throw new AppError(400,'VALIDATION_FAILED','Backup code is invalid or already used.');
 return createHash('sha256').update(scope+'\0'+normalized).digest();
}
async function ready(c:PoolClient) {
 if(!(await c.query("SELECT to_regclass('zoiko_security.recovery_codes') AS name")).rows[0].name) throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Backup code storage is not configured.');
}
export async function issueRecovery(store:PasskeyStore,scope:string,replace=false) {
 return store.tx(scope,async c=>{
  await ready(c);
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[scope]);
  if(!(await c.query('SELECT 1 FROM zoiko_security.passkeys WHERE scope=$1',[scope])).rowCount) throw new AppError(409,'INVALID_STATE','Create a passkey before setting up a backup code.');
  const active=await c.query("SELECT id FROM zoiko_security.recovery_codes WHERE scope=$1 AND state='ACTIVE' FOR UPDATE",[scope]);
  if(active.rowCount&&!replace)return undefined;
  if(active.rowCount)await c.query("UPDATE zoiko_security.recovery_codes SET state='REPLACED' WHERE scope=$1 AND state='ACTIVE'",[scope]);
  const code=newRecoveryCode();
  await c.query('INSERT INTO zoiko_security.recovery_codes(id,scope,digest) VALUES($1,$2,$3)',[randomUUID(),scope,recoveryDigest(scope,code)]);
  return code;
 });
}
export async function useRecovery(store:PasskeyStore,scope:string,code:string) {
 const digest=recoveryDigest(scope,code);
 await store.tx(scope,async c=>{
  await ready(c);await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[scope]);
  const used=await c.query("UPDATE zoiko_security.recovery_codes SET state='USED' WHERE scope=$1 AND digest=$2 AND state='ACTIVE' RETURNING id",[scope,digest]);
  if(!used.rowCount)throw new AppError(400,'VALIDATION_FAILED','Backup code is invalid or already used.');
  await c.query('DELETE FROM zoiko_security.passkeys WHERE scope=$1',[scope]);
  await c.query('DELETE FROM zoiko_security.ceremonies WHERE scope=$1',[scope]);
 });
}
