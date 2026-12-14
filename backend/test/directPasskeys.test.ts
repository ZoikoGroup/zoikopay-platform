import request from 'supertest';
import {describe,it,expect} from 'vitest';
import {makeTestApp,ORIGIN} from './helpers.js';
describe('direct passkey boundary',()=>{
 it('requires a signed-in account and fails closed without credential storage',async()=>{const t=makeTestApp();expect((await request(t.app).post('/auth/passkeys/options').set('Origin',ORIGIN).send({})).status).toBe(401);expect((await request(t.app).post('/auth/passkeys/options').set('Origin',ORIGIN).set('Cookie',t.loginAs('ops.agent')).send({})).status).toBe(503);});
 it('rejects cross-origin enrollment',async()=>{const t=makeTestApp();expect((await request(t.app).post('/auth/passkeys/options').set('Origin','https://evil.test').set('Cookie',t.loginAs('ops.agent')).send({})).status).toBe(403);});
});
