import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import {beforeEach,expect,it,vi} from 'vitest';
import {PublicPaymentCheckout} from './PublicPaymentCheckout';
const link={merchant_id:'mer_fictional',amount_minor:'4900',currency:'USD',description:'Fictional shoes',status:'ACTIVE',expires_at:'2027-01-01T00:00:00Z'};
const payment={id:'pi_'+'b'.repeat(32),status:'PROCESSING'};
function reply(data:unknown,status=200){return Promise.resolve({ok:status<400,status,json:async()=>data} as Response);}
beforeEach(()=>{localStorage.clear();sessionStorage.clear();window.history.replaceState({},'','/pay/pl_fictional#fictional-bearer');vi.restoreAllMocks();});
it('checks the original checkout before offering payment and reopens the same processing reference',async()=>{
 const fetch=vi.spyOn(window,'fetch').mockImplementation(async(_url,init)=>init?.method==='POST'?reply(payment):reply(link));
 const first=render(<PublicPaymentCheckout/>);await screen.findByText(payment.id);expect(screen.queryByRole('button',{name:'Pay test amount'})).toBeNull();const nonce=JSON.parse(String(fetch.mock.calls.find(c=>c[1]?.method==='POST')?.[1]?.body)).nonce;first.unmount();
 render(<PublicPaymentCheckout/>);await screen.findByText(payment.id);expect(JSON.parse(String(fetch.mock.calls.filter(c=>c[1]?.method==='POST').at(-1)?.[1]?.body)).nonce).toBe(nonce);expect(fetch.mock.calls.some(c=>String(c[0]).endsWith('/redeem'))).toBe(false);expect(localStorage.getItem('checkout:pl_fictional')).not.toContain('fictional-bearer');
});
it('does not offer a replacement payment when authoritative status is unavailable',async()=>{
 vi.spyOn(window,'fetch').mockImplementation(async(_url,init)=>init?.method==='POST'?reply({title:'Status unavailable'},503):reply(link));render(<PublicPaymentCheckout/>);await screen.findByRole('alert');expect(screen.getByRole('button',{name:'Checking original payment…'})).toBeDisabled();
});
it('deduplicates a double click and distinguishes declined from successful checkout',async()=>{
 const fetch=vi.spyOn(window,'fetch').mockImplementation(async(url)=>String(url).endsWith('/status')?reply({},404):String(url).endsWith('/redeem')?reply({...payment,status:'REQUIRES_CONFIRMATION'}):String(url).endsWith('/confirm')?reply({...payment,status:'FAILED'}):reply(link));render(<PublicPaymentCheckout/>);const pay=await screen.findByRole('button',{name:'Pay test amount'});await waitFor(()=>expect(pay).toBeEnabled());fireEvent.click(pay);fireEvent.click(pay);await screen.findByText('FAILED');expect(fetch.mock.calls.filter(c=>String(c[0]).endsWith('/redeem'))).toHaveLength(1);expect(screen.queryByText(/Simulator payment confirmed/)).toBeNull();
});
it('cancels only an undispatched original payment and never presents cancellation as success',async()=>{
 const fetch=vi.spyOn(window,'fetch').mockImplementation(async(url,init)=>String(url).endsWith('/cancel')?reply({...payment,status:'CANCELED'}):init?.method==='POST'?reply({...payment,status:'REQUIRES_CONFIRMATION'}):reply(link));render(<PublicPaymentCheckout/>);fireEvent.click(await screen.findByRole('button',{name:'Cancel undispatched payment'}));await screen.findByText('CANCELED');expect(fetch.mock.calls.some(c=>String(c[0]).endsWith('/redeem'))).toBe(false);expect(screen.queryByText(/Simulator payment confirmed/)).toBeNull();
});
