// Read-only role checks plus rolled-back synthetic RLS probes. Explicit local URLs required.
import assert from 'node:assert/strict';
import pg from 'pg';
for (const [kind,variable,schema,table,setting] of [
 ['onboarding','ONBOARDING_TEST_DATABASE_URL','onboarding','applications','app.tenant_id'],
 ['passkeys','PASSKEY_TEST_DATABASE_URL','zoiko_security','passkeys','zoiko.passkey_scope'],
]) {
 const url=process.env[variable];if(!url)throw Error(`Set ${variable} to an approved disposable local Compose database`);
 if(!['localhost','127.0.0.1'].includes(new URL(url).hostname))throw Error('Local test database required');
 const pool=new pg.Pool({connectionString:url});const client=await pool.connect();
 try{
  const role=(await client.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];assert.equal(role.rolsuper,false);assert.equal(role.rolbypassrls,false);
  const rows=(await client.query('SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner)=current_user AS owns FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind=$2',[schema,'r'])).rows;
  assert.ok(rows.length);for(const row of rows){assert.equal(row.owns,false);assert.equal(row.relrowsecurity,true);assert.equal(row.relforcerowsecurity,true);}
  await client.query('BEGIN');await client.query('SELECT set_config($1,$2,true)',[setting,'fixture-scope']);
  await assert.rejects(client.query('SET ROLE zp_sandbox_owner'));await client.query('ROLLBACK');
  await client.query('BEGIN');await client.query('SELECT set_config($1,$2,true)',[setting,'fixture-scope']);
  if(kind==='onboarding')await assert.rejects(client.query(`INSERT INTO onboarding.applications(tenant_id,id,legal_entity_id,owner_sub,version,state,cipher) VALUES('other-scope',gen_random_uuid(),'fixture','fixture',1,'DRAFT','fixture')`),{code:'42501'});
  else await assert.rejects(client.query(`INSERT INTO zoiko_security.passkeys(scope,credential_id,public_key,counter,name) VALUES('other-scope','fixture',decode('01','hex'),0,'fixture')`),{code:'42501'});
  await client.query('ROLLBACK');
  assert.equal((await client.query(`SELECT count(*)::int AS n FROM ${schema}.${table}`)).rows[0].n,0);
  if(kind==='passkeys')assert.ok((await client.query("SELECT to_regclass('zoiko_security.recovery_codes') AS table")).rows[0].table);
  console.log(`${kind}: restricted login, non-owner tables, forced RLS, isolated scope passed`);
 }finally{client.release();await pool.end();}
}
