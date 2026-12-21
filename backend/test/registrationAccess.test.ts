import { describe, it, expect } from 'vitest';
import { registrationPrincipal } from '../src/onboarding/customerAccess.js';
import { buildPrincipal } from '../src/authorization/principal.js';
const user = (sub: string) => buildPrincipal({sub,username:sub,displayName:sub,loginAt:1,authTime:1,environment:'TEST'}, undefined);
describe('registration-only sandbox access', () => {
 it('allows only isolated onboarding without changing global permissions', () => {
  const original=user('new.customer'), p=registrationPrincipal(original);
  expect([...p.permissions]).toEqual(['area.merchants']);
  expect(p.scope.merchantIds).toEqual([]);
  expect(p.scope.environments).toEqual(['TEST']);
  expect(original.personas).toEqual([]); expect(original.permissions.size).toBe(0);
 });
 it('is stable after login and different across customers', () => {
  expect(registrationPrincipal(user('a')).scope).toEqual(registrationPrincipal(user('a')).scope);
  expect(registrationPrincipal(user('a')).scope.tenantIds).not.toEqual(registrationPrincipal(user('b')).scope.tenantIds);
 });
 it('preserves assigned roles and refuses live projection', () => {
  const assigned={...user('a'),personas:['MVIEW'] as const};
  expect(registrationPrincipal({...assigned,personas:[...assigned.personas]}).personas).toEqual(['MVIEW']);
  const live={...user('a'),environment:'LIVE' as const}; expect(registrationPrincipal(live)).toBe(live);
 });
});

it('exposes only a server-derived tenant through the onboarding HTTP entry point', async () => {
 const {default:express}=await import('express');
 const {default:request}=await import('supertest');
 const {onboardingRoutes}=await import('../src/onboarding/routes.js');
 const app=express();
 const original=user('fictional-new-customer');
 app.use((req,_res,next)=>{req.principal=original;next();});
 app.use('/onboarding',onboardingRoutes(undefined));
 app.get('/financial-permissions',(_req,res)=>res.json([...original.permissions]));
 const result=await request(app).get('/onboarding/options?tenant=ten_northwind');
 expect(result.status).toBe(200);
 expect(result.body.data.tenantIds).toEqual(registrationPrincipal(original).scope.tenantIds);
 expect(result.body.data.tenantIds).not.toContain('ten_northwind');
 expect(result.body.data.reviewer).toBe(false);
 expect(result.body.data.databaseConfigured).toBe(false);
 expect((await request(app).get('/financial-permissions')).body).toEqual([]);
});


it('lists the complete country catalogue without granting unsupported verification policies', async () => {
 const {countryPolicies}=await import('../src/onboarding/policy.js');
 expect(countryPolicies).toHaveLength(249);
 expect(new Set(countryPolicies.map(c=>c.code)).size).toBe(249);
 expect(countryPolicies.filter(c=>c.available).map(c=>c.code)).toEqual(['IN','GB','US']);
 for(const code of ['IN','US','GB','CA','AU','DE','ZA','NZ','JP','BR']) expect(countryPolicies.some(c=>c.code===code)).toBe(true);
 expect(countryPolicies.filter(c=>!['IN','US','GB'].includes(c.code)).every(c=>c.policy===null)).toBe(true);
});
