import { fireEvent,render,screen,within } from '@testing-library/react';
import { afterEach,describe,expect,it,vi } from 'vitest';
import { SandboxTransactions } from './SandboxTransactions';
import { engine } from '../services/engine';
const id='pi_'+'a'.repeat(32);
const payment={id,status:'REQUIRES_CONFIRMATION',amount_minor:'4900',amount_captured_minor:'0',amount_refunded_minor:'0',currency:'USD',merchant_id:'mer_demo',external_reference:'INV-ONE'};
afterEach(()=>vi.restoreAllMocks());
describe('readable sandbox transactions',()=>{
 it('formats amounts and statuses, excludes reference fixtures and shows readable details',()=>{
  render(<SandboxTransactions data={{items:[payment,{id:'pi_demo_stage1',status:'REQUIRES_PAYMENT_METHOD'}]}} onRefresh={()=>undefined} />);
  expect(screen.getByText(/USD.*49\.00/)).toBeInTheDocument();expect(screen.getByText('Awaiting confirmation',{selector:'.status-text'})).toBeInTheDocument();expect(screen.queryByText('pi_demo_stage1')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'View details'}));expect(screen.getByRole('heading',{name:'Payment details'})).toBeInTheDocument();expect(screen.getByText('Captured')).toBeInTheDocument();expect(document.querySelector('pre')).toBeNull();
  const drawer=screen.getByRole('dialog',{name:'Payment details'});expect(drawer).toHaveAttribute('aria-modal','true');expect(drawer.parentElement).toBe(document.body);
  fireEvent.click(within(drawer).getByRole('button',{name:'Close details'}));expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'View details'}));fireEvent.keyDown(document,{key:'Escape'});expect(screen.queryByRole('dialog')).toBeNull();
 });
 it('loads the current payment and persisted timeline when details open',async()=>{
  const get=vi.spyOn(engine,'get').mockImplementation(async path=>({data:path.endsWith('/timeline')?{items:[{kind:'CHARGE_SUCCEEDED',at:'2026-11-30T00:00:00Z',operation_id:'op_test'}]}:{...payment,status:'SUCCEEDED',amount_captured_minor:'4900'},meta:{requestId:'r',environment:'TEST',source:'sandbox-service',asOf:'now'}}));
  render(<SandboxTransactions data={{items:[payment]}} onRefresh={()=>undefined}/>);fireEvent.click(screen.getByRole('button',{name:'View details'}));
  expect(await screen.findByText('Charge succeeded')).toBeInTheDocument();expect(get).toHaveBeenCalledWith('/v1/payment_intents/'+id);expect(get).toHaveBeenCalledWith('/v1/payment_intents/'+id+'/timeline');
 });
 it('filters only the returned records by reference and status',()=>{
  render(<SandboxTransactions data={{items:[payment,{...payment,id:'pi_'+'b'.repeat(32),status:'SUCCEEDED',external_reference:'INV-TWO'}]}} onRefresh={()=>undefined} />);
  fireEvent.change(screen.getByLabelText('Search payments'),{target:{value:'INV-TWO'}});expect(screen.queryByText('INV-ONE')).toBeNull();expect(screen.getByText('INV-TWO')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Status'),{target:{value:'FAILED'}});expect(screen.getByRole('heading',{name:'No matching transactions'})).toBeInTheDocument();
 });
 it('never offers confirm on succeeded payments and disables reviewed or stale payments',()=>{
  render(<SandboxTransactions data={{items:[{...payment,status:'SUCCEEDED'},{...payment,id:'pi_'+'b'.repeat(32),under_review:true}]}} onRefresh={()=>undefined} />);
  const succeeded=screen.getByText(id).closest('tr');if(!succeeded)throw new Error('No payment row');expect(within(succeeded).queryByRole('button',{name:'Confirm'})).toBeNull();expect(screen.getByRole('button',{name:'Confirm'})).toBeDisabled();
 });
 it('keeps canceled results tied to the actual selected payment and backend reply',async()=>{
  const command=vi.spyOn(engine,'command').mockResolvedValue({data:{status:'CANCELED'},meta:{requestId:'r',environment:'TEST',source:'sandbox-service',asOf:'now'}});const refresh=vi.fn();
  render(<SandboxTransactions data={{items:[payment]}} onRefresh={refresh} />);fireEvent.click(screen.getByRole('button',{name:'Cancel'}));expect(command).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Submit cancellation'}));expect(await screen.findByText('The sandbox payment was canceled.')).toBeInTheDocument();expect(command).toHaveBeenCalledWith('POST','/v1/payment_intents/'+id+'/cancel',{},expect.any(String));expect(refresh).toHaveBeenCalledOnce();
 });
});
