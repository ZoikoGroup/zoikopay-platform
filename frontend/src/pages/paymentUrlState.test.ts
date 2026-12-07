import{describe,it,expect}from'vitest';import{paymentUrlState}from'./paymentUrlState';
describe('payment URL state',()=>{
 it('initializes every supported filter and cursor without losing the query scope',()=>{const x=paymentUrlState('?q=INV%2049&merchant=mer_demo&currency=USD&status=SUCCEEDED&from=2026-11-01&to=2026-11-30&sort=amount_minor&direction=asc&limit=7&cursor=opaque_cursor&unknown=true&attention=true');expect(x.error).toBe('');expect(x.filters).toEqual({q:'INV 49',merchant:'mer_demo',currency:'USD',status:'SUCCEEDED',from:'2026-11-01',to:'2026-11-30',sort:'amount_minor',direction:'asc',limit:'7',unknown:'true',attention:'true'});expect(x.cursor).toBe('opaque_cursor');});
 it.each(['?from=0000-01-01','?limit=01','?cursor='+'x'.repeat(1025),'?from=2026-02-30','?from=2026-12-02&to=2026-12-01','?sort=payload','?limit=101','?direction=sideways','?currency=INR','?q=a&q=b','?attention=yes'])('fails closed on invalid URL %s',query=>expect(paymentUrlState(query).error).not.toBe(''));
 it('normalizes false switches without enabling attention filters',()=>expect(paymentUrlState('?unknown=false&attention=false').filters).toMatchObject({unknown:'',attention:''}));
});
