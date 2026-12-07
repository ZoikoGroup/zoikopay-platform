import request from 'supertest';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { FakeIdp, ORIGIN, PASSWORD, testConfig } from './helpers.js';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionData } from 'express-session';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalSessionStore } from '../src/services/localSessions.js';
const secret = 'test-only-0123456789abcdef-0123456789abcdef';
const directories: string[] = [];
async function directory() { const path = await mkdtemp(join(tmpdir(), 'zoiko-session-')); directories.push(path); return path; }
const set = (store: LocalSessionStore, sid: string, data: SessionData) => new Promise<void>((resolve, reject) => store.set(sid, data, error => error ? reject(error) : resolve()));
const get = (store: LocalSessionStore, sid: string) => new Promise<SessionData | null | undefined>((resolve, reject) => store.get(sid, (error, value) => error ? reject(error) : resolve(value)));
function session(expiresAt: number): SessionData { return { cookie: { expires: new Date(expiresAt), maxAge: 1800000 } as SessionData['cookie'], engine: { token: 'private-access-token', refreshToken: 'private-refresh-token', expiresAt, tenant: 'ten_demo', subject: 'merchant-test', role: 'merchant_admin' } }; }
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
describe('encrypted local sandbox sessions', () => {
 it('preserves a connection across store restarts without plaintext tokens or unsafe file permissions', async () => {
  const path = await directory(), first = new LocalSessionStore(path, secret);
  await set(first, 'browser-session', session(Date.now() + 60000));
  const restarted = new LocalSessionStore(path, secret);
  expect((await get(restarted, 'browser-session'))?.engine?.refreshToken).toBe('private-refresh-token');
  for (const name of await readdir(path)) { expect((await readFile(join(path, name))).includes(Buffer.from('private-refresh-token'))).toBe(false); expect((await stat(join(path, name))).mode & 0o777).toBe(0o600); }
  expect((await stat(path)).mode & 0o777).toBe(0o700);
 });
 it('restores authenticated console and sandbox HTTP sessions after restart, and logout removes both', async () => {
  const path = await directory();
  const transport:typeof fetch=async url=>new Response(JSON.stringify(String(url).includes('/token')?{access_token:'private-token',refresh_token:'private-refresh',expires_in:300}:String(url).endsWith('/v1/me')?{subject:'sandbox-person',tenant_id:'ten_demo',role:'merchant_admin',credential:'oidc'}:{environment:'sandbox',simulated:true,live:{enabled:false},provider:{id:'SIM',environment:'sandbox',simulated:true}}));
  const start=()=>createApp({config:{...testConfig,workspaceMode:'sandbox-engine'},log:pino({level:'silent'}),idp:new FakeIdp(),sessionStore:new LocalSessionStore(path,testConfig.sessionSecret),engineFetch:transport}).app;
  const first=start();
  const login=await request(first).post('/auth/login').set('Origin',ORIGIN).send({username:'merchant.owner',password:PASSWORD});
  expect(login.status).toBe(200);
  const headers=login.headers['set-cookie'];
  const cookie=(Array.isArray(headers)?headers[0]:headers)?.split(';')[0];
  if(!cookie)throw new Error('Expected signed login cookie');
  expect((await request(first).post('/api/v1/engine/connect').set('Cookie',cookie).set('Origin',ORIGIN).send({username:'pilot',password:'test-only',tenant:'ten_demo'})).status).toBe(200);
  const restarted=start();
  const result=await request(restarted).get('/api/v1/engine/session').set('Cookie',cookie);
  expect(result.status).toBe(200);expect(result.body.data).toMatchObject({connected:true,tenant:'ten_demo',subject:'sandbox-person'});expect(JSON.stringify(result.body)).not.toContain('private');
  expect((await request(restarted).post('/auth/logout').set('Cookie',cookie).set('Origin',ORIGIN).send({})).status).toBe(200);
  expect((await request(start()).get('/api/v1/engine/session').set('Cookie',cookie)).status).toBe(401);
 });
 it('expires idle sessions and preserves logout across a restart', async () => {
  const path = await directory(); let now = Date.now(); const store = new LocalSessionStore(path, secret, () => now);
  await set(store, 'expired', session(now + 1000)); now += 1001; expect(await get(store, 'expired')).toBeNull();
  await set(store, 'logout', session(now + 60000)); await new Promise<void>((resolve, reject) => store.destroy('logout', error => error ? reject(error) : resolve()));
  expect(await get(new LocalSessionStore(path, secret, () => now), 'logout')).toBeNull();
 });
 it('fails closed for changed secrets and corrupted encrypted records', async () => {
  const path = await directory(), store = new LocalSessionStore(path, secret);
  await set(store, 'changed', session(Date.now() + 60000)); expect(await get(new LocalSessionStore(path, secret + 'changed'), 'changed')).toBeNull();
  await set(store, 'corrupt', session(Date.now() + 60000));
  const file = (await readdir(path)).find(name => name.endsWith('.session'))!;
  await writeFile(join(path, file), 'invalid ciphertext'); expect(await get(store, 'corrupt')).toBeNull();
 });
 it('touches only the cookie and cannot resurrect a logged-out session', async () => {
  const path = await directory(), store = new LocalSessionStore(path, secret), expires = Date.now() + 60000;
  await set(store, 'active', session(expires)); const stale = session(expires + 10000); stale.engine!.token = 'stale-token';
  await new Promise<void>((resolve, reject) => store.touch('active', stale, error => error ? reject(error) : resolve()));
  expect((await get(store, 'active'))?.engine?.token).toBe('private-access-token');
  await new Promise<void>((resolve, reject) => store.destroy('active', error => error ? reject(error) : resolve()));
  await new Promise<void>((resolve, reject) => store.touch('active', stale, error => error ? reject(error) : resolve()));
  expect(await get(store, 'active')).toBeNull();
 });
});
