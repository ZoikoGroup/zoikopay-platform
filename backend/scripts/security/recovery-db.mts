import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PasskeyStore} from '../../src/security/passkeys.js';
import {issueRecovery,useRecovery,recoveryDigest} from '../../src/security/recovery.js';
const url=process.env.PASSKEY_TEST_DATABASE_URL;if(!url)throw Error('Set the explicitly approved sandbox database URL');
const store=new PasskeyStore(url);const scope='synthetic-recovery-test-'+randomUUID();
try{
 // SQL-only fictional credential; this is not evidence of a WebAuthn enrollment.
 await store.tx(scope,c=>c.query('INSERT INTO zoiko_security.passkeys(scope,credential_id,public_key,counter,name) VALUES($1,$2,$3,0,$4)',[scope,randomUUID(),Buffer.from([1]),'Synthetic database fixture']));
 const code=await issueRecovery(store,scope);assert.ok(code);
 assert.equal(await issueRecovery(store,scope),undefined);
 await assert.rejects(()=>useRecovery(store,scope+'-other',code));
 const rotation=await issueRecovery(store,scope,true);assert.ok(rotation);
 await assert.rejects(()=>useRecovery(store,scope,code));
 const results=await Promise.allSettled([useRecovery(store,scope,rotation),useRecovery(store,scope,rotation)]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await store.list(scope)).length,0);
 const rows=await store.tx(scope,c=>c.query('SELECT digest,state FROM zoiko_security.recovery_codes WHERE scope=$1',[scope]));
 assert.equal(rows.rowCount,2);assert.ok(rows.rows.every(r=>r.digest.length===32));assert.ok(rows.rows.some(r=>r.digest.equals(recoveryDigest(scope,rotation))&&r.state==='USED'));
 const events=await store.tx(scope,c=>c.query('SELECT * FROM zoiko_security.recovery_events WHERE scope=$1',[scope]));assert.equal(events.rowCount,4);
 await assert.rejects(()=>store.tx(scope,c=>c.query('UPDATE zoiko_security.recovery_events SET at=clock_timestamp() WHERE scope=$1',[scope])));
 await assert.rejects(()=>store.tx(scope,c=>c.query('DELETE FROM zoiko_security.recovery_events WHERE scope=$1',[scope])));
 await assert.rejects(()=>store.tx(scope,c=>c.query("UPDATE zoiko_security.recovery_codes SET state='ACTIVE',closed_at=NULL WHERE scope=$1",[scope])));
 assert.equal((await store.tx(scope+'-other',c=>c.query('SELECT * FROM zoiko_security.recovery_codes WHERE scope=$1',[scope]))).rowCount,0);
 await assert.rejects(()=>store.tx(scope+'-other',c=>c.query('INSERT INTO zoiko_security.recovery_codes(id,scope,digest) VALUES($1,$2,$3)',[randomUUID(),scope,Buffer.alloc(32)])));
 const sentinel=randomUUID();await assert.rejects(()=>store.tx(scope,async c=>{await c.query('INSERT INTO zoiko_security.recovery_codes(id,scope,digest) VALUES($1,$2,$3)',[sentinel,scope,Buffer.alloc(32)]);throw Error('Synthetic crash rollback');}));
 assert.equal((await store.tx(scope,c=>c.query('SELECT id FROM zoiko_security.recovery_codes WHERE id=$1',[sentinel]))).rowCount,0);
 process.stdout.write('PASS: issuance, no second reveal, rotation, wrong account, concurrent one-use, credential removal, digest storage, immutable history, terminal states, RLS read/write, transaction rollback\n');
}finally{await store.pool.end();}
