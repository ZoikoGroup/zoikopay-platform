import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { makeTestApp, ORIGIN } from './helpers.js';
describe('sandbox workspace projections', () => {
  it('restricts account lists and individual records to merchant scope', async () => {
    const t=makeTestApp();const cookie=t.loginAs('merchant.finance');
    const list=await request(t.app).get('/api/v1/screens/ZP-BRW-015').set('Cookie',cookie);
    expect(list.status).toBe(200);
    expect(list.body.data.items.length).toBeGreaterThan(0);
    expect(new Set(list.body.data.items.map((row:{merchantId:string})=>row.merchantId))).toEqual(new Set(['mer_northwind_uk','mer_northwind_eu']));
    const foreign=t.services.screens.rawRows('ZP-BRW-015').find(row=>row.merchantId==='mer_alder_books');
    expect(foreign).toBeDefined();
    expect((await request(t.app).get('/api/v1/screens/ZP-BRW-015/records/'+foreign?.id).set('Cookie',cookie)).status).toBe(404);
    expect((await request(t.app).get('/api/v1/screens/ZP-BRW-015').set('Cookie',t.loginAs('super.admin'))).status).toBe(403);
  });
  it('does not serve TEST account fixtures as LIVE funds', async () => {
    const t=makeTestApp();const res=await request(t.app).get('/api/v1/screens/ZP-BRW-015').set('Cookie',t.loginAs('fin.controller.a',{environment:'LIVE'}));
    expect(res.status).toBe(503);expect(res.body.code).toBe('LIVE_DATA_UNAVAILABLE');
  });
  it('applies the selected legal cell to transaction summary metrics', async () => {
    const t=makeTestApp();const cookie=t.loginAs('fin.controller.a');
    const uk=await request(t.app).get('/api/v1/overview/kpis?period=30d&currency=GBP&legalEntityId=cell_uk_01').set('Cookie',cookie);
    const eu=await request(t.app).get('/api/v1/overview/kpis?period=30d&currency=GBP&legalEntityId=cell_eu_01').set('Cookie',cookie);
    expect(uk.status).toBe(200);expect(eu.status).toBe(200);
    expect(BigInt(uk.body.data.kpis.find((item:{key:string})=>item.key==='volume').value)).toBeGreaterThan(0n);
    expect(eu.body.data.kpis.find((item:{key:string})=>item.key==='volume').value).toBe('0');
  });
  it('serves risk and policy examples only to approved roles and provides no execution actions', async () => {
    const t=makeTestApp();
    for(const screen of ['ZP-BRW-016','ZP-BRW-017']) {
      expect((await request(t.app).get('/api/v1/screens/'+screen).set('Cookie',t.loginAs('merchant.ops'))).status).toBe(403);
      const res=await request(t.app).get('/api/v1/screens/'+screen).set('Cookie',t.loginAs('risk.analyst'));
      expect(res.status).toBe(200);expect(res.body.data.items.length).toBeGreaterThan(0);
      expect(res.body.data.items.every((row:{actions:unknown[]})=>row.actions.length===0)).toBe(true);
      expect((await request(t.app).post('/api/v1/screens/'+screen+'/records/'+res.body.data.items[0].id+'/actions/activate').set('Cookie',t.loginAs('risk.analyst')).set('Origin',ORIGIN).send({version:1})).status).toBe(404);
    }
  });
});
