import {it,expect} from 'vitest';
import {PostgreSqlContainer} from '@testcontainers/postgresql';
import {mkdtemp,readdir,copyFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {join,resolve} from 'node:path';
import {TenantDatabase} from '@zoiko/shared-kernel';import {migrate} from '../dist/migrate.js';
it('upgrades an existing 0014 database without rewriting journals or migration history',async()=>{
 const container=await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword('local-dev-only-admin').start();
 const directory=await mkdtemp(join(tmpdir(),'zoiko-kyc-upgrade-'));let admin:TenantDatabase|undefined;
 try{
  for(const name of await readdir('db/pilot-migrations'))if(name.endsWith('.sql')&&name<'0015')await copyFile(resolve('db/pilot-migrations',name),join(directory,name));
  await migrate(container.getConnectionUri(),directory);admin=new TenantDatabase('finance',container.getConnectionUri());
  const client=await admin.pool.connect();try{await client.query('BEGIN');await client.query("INSERT INTO finance.journals(id,tenant_id,effect_key,source_type,source_id,trace_id) VALUES('jn_upgrade','ten_demo','audit:upgrade','TEST','test','test')");await client.query("INSERT INTO finance.journal_entries(id,tenant_id,journal_id,account_code,direction,amount_minor,currency) VALUES('je_upgrade_1','ten_demo','jn_upgrade','1100','DEBIT',100,'USD'),('je_upgrade_2','ten_demo','jn_upgrade','2100','CREDIT',100,'USD')");await client.query('COMMIT');}finally{client.release();}
  const before=await admin.pool.query("SELECT row_to_json(j) AS row FROM finance.journals j WHERE id='jn_upgrade'");await migrate(container.getConnectionUri());
  expect((await admin.pool.query("SELECT row_to_json(j) AS row FROM finance.journals j WHERE id='jn_upgrade'")).rows).toEqual(before.rows);
  expect((await admin.pool.query("SELECT journal_id FROM finance.journal_seals WHERE journal_id='jn_upgrade'")).rows).toHaveLength(1);
  expect((await admin.pool.query('SELECT name FROM public.pilot_migrations')).rows).toHaveLength((await readdir('db/pilot-migrations')).filter(n=>n.endsWith('.sql')).length);
 }finally{await admin?.close();await container.stop();await rm(directory,{recursive:true,force:true});}
},120000);
