import {describe,it,expect} from 'vitest';
import request from 'supertest';
import {newRecoveryCode,recoveryDigest} from '../src/security/recovery.js';
import {makeTestApp,ORIGIN} from './helpers.js';
describe('local backup code security',()=>{
 it('generates unpredictable account-bound 160-bit codes with no plaintext digest',()=>{const a=newRecoveryCode(),b=newRecoveryCode();expect(a).toMatch(/^(?:[a-f0-9]{8}-){4}[a-f0-9]{8}$/);expect(a).not.toBe(b);expect(recoveryDigest('account-a',a)).toHaveLength(32);expect(recoveryDigest('account-a',a)).not.toEqual(recoveryDigest('account-b',a));expect(recoveryDigest('account-a',a)).toEqual(recoveryDigest('account-a',a.toUpperCase()));});
 it('rejects malformed codes',()=>{for(const code of ['', '1234', 'g'.repeat(40),'a'.repeat(400)])expect(()=>recoveryDigest('a',code)).toThrow();});
 it('requires authentication, origin and configured storage for recovery',async()=>{const t=makeTestApp();for(const path of ['recovery-code','recover']){expect((await request(t.app).post('/auth/passkeys/'+path).set('Origin',ORIGIN).send({})).status).toBe(401);expect((await request(t.app).post('/auth/passkeys/'+path).set('Origin','https://evil.test').set('Cookie',t.loginAs('ops.agent')).send({})).status).toBe(403);const res=await request(t.app).post('/auth/passkeys/'+path).set('Origin',ORIGIN).set('Cookie',t.loginAs('ops.agent')).send({});expect(res.status).toBe(503);expect(res.headers['cache-control']).toBe('no-store');}});
});
