import { fireEvent,render,screen,waitFor } from '@testing-library/react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { EngineProvider,EngineWorkspace,viewFor } from './EngineWorkspace';
import { engine } from '../services/engine';
import { api } from '../services/api';
import { NAV } from '../navigation/navConfig';
import { Sidebar } from '../navigation/Sidebar';
import { me,withSession } from '../test/fixtures';
import { ApiError } from '../services/http';
const meta={requestId:'r',environment:'TEST' as const,source:'sandbox-service' as const,asOf:'2026-11-25T00:00:00Z'};
const actor=me(['overview.view','payments.read','area.payment_operations'],{workspaceMode:'sandbox-engine'});
function mount(key:string,path='/payments') {const item=NAV.find(n=>n.key===key);if(!item)throw new Error('Missing route');return render(withSession(<EngineProvider><EngineWorkspace item={item} /></EngineProvider>,actor,path));}
beforeEach(()=>vi.spyOn(engine,'capabilities').mockResolvedValue({data:{unavailable:{catalog:'Product API is not implemented.'}},meta}));
afterEach(()=>vi.restoreAllMocks());
describe('actual-record workspaces',()=>{
 it('keeps distinct sidebar workflows mapped to distinct views',()=>{
  const view=(key:string,search:string)=>viewFor(NAV.find(item=>item.key===key) as typeof NAV[number],search);
  expect(new Set(['','?view=invoices','?view=subscriptions'].map(search=>view('billing',search).title)).size).toBe(3);
  expect(new Set(['','?view=performance','?view=exports'].map(search=>view('reports',search).title)).size).toBe(3);
  expect(view('reports','?view=exports').path).toBeUndefined();
  expect(view('finance','?screen=ZP-BRW-009').path).toBe('/v1/finance/sandbox_files');
  expect(view('finance','?screen=ZP-BRW-011').path).toBe('/v1/finance/exceptions');
  expect(view('merchants','?screen=ZP-BRW-002').title).not.toBe(view('merchants','').title);
 });
 it('renders setup instructions instead of duplicating workbench records',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo'},meta});const get=vi.spyOn(engine,'get');mount('developers','/developers?view=setup');
  expect(await screen.findByRole('heading',{name:'Connect your application'})).toBeInTheDocument();expect(get).not.toHaveBeenCalled();expect(screen.queryByRole('heading',{name:'Backend records'})).toBeNull();
 });
 it('summarizes dashboard records instead of duplicating the transaction table',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo'},meta});vi.spyOn(engine,'get').mockResolvedValue({data:{items:[{id:'pi_real',status:'SUCCEEDED'}]},meta});mount('overview','/');
  expect(await screen.findByText('Summary of the 1 returned payment records, not full-history totals.')).toBeInTheDocument();expect(screen.queryByRole('table')).toBeNull();expect(screen.getByRole('link',{name:'Open Transactions'})).toHaveAttribute('href','/payments');
 });
 it('removes overlapping sandbox links while keeping canonical destinations',()=>{
  render(withSession(<Sidebar collapsed={false} onToggle={()=>undefined} onNavigate={()=>undefined} />,me(['area.payment_operations','area.developers','area.audits'],{workspaceMode:'sandbox-engine'})));
  expect(screen.queryByRole('link',{name:'Recurring Payments'})).toBeNull();expect(screen.queryByRole('link',{name:'Logs'})).toBeNull();expect(screen.getByRole('link',{name:'Subscriptions'})).toBeInTheDocument();expect(screen.getByRole('link',{name:'Audit Trail'})).toBeInTheDocument();
 });
 it('loads only sandbox records and never requests fixture payments',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo',role:'merchant_admin'},meta});
  const get=vi.spyOn(engine,'get').mockResolvedValue({data:{items:[{id:'pi_real_sandbox',status:'SUCCEEDED'}]},meta});const fixture=vi.spyOn(api,'payments');
  mount('payments');expect(await screen.findByText('pi_real_sandbox')).toBeInTheDocument();expect(get).toHaveBeenCalledWith(expect.stringContaining('/v1/payment_intents?'),expect.any(AbortSignal));expect(fixture).not.toHaveBeenCalled();expect(screen.getByText('ACTUAL SANDBOX DATA')).toBeInTheDocument();
 });
 it('creates from authorized merchants without loading the transaction list',async()=>{
 vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo',role:'merchant_admin'},meta});const get=vi.spyOn(engine,'get').mockResolvedValue({data:{items:[{id:'mer_demo',status:'ACTIVE'}]},meta});const command=vi.spyOn(engine,'command').mockResolvedValue({data:{id:'pi_new',status:'REQUIRES_CONFIRMATION'},meta});mount('payments','/payments?screen=ZP-BRW-004');
 fireEvent.change(await screen.findByLabelText('Merchant *'),{target:{value:'mer_demo'}});await screen.findByRole('option',{name:'mer_demo · ACTIVE'});fireEvent.change(screen.getByLabelText('Merchant *'),{target:{value:'mer_demo'}});fireEvent.change(screen.getByLabelText('Invoice / external reference *'),{target:{value:'INV-NEW'}});fireEvent.click(screen.getByRole('button',{name:'Create payment intent'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('POST','/v1/payment_intents',expect.objectContaining({merchant_id:'mer_demo',amount_minor:'4900',currency:'USD',external_reference:'INV-NEW',payment_method_token:'tok_sim_success',metadata:{}}),expect.any(String)));expect(await screen.findByText('pi_new')).toBeInTheDocument();expect(get).toHaveBeenCalledWith('/v1/payment_merchants',expect.any(AbortSignal));expect(get.mock.calls.some(c=>c[0].startsWith('/v1/payment_intents'))).toBe(false);expect(screen.getByRole('link',{name:'Open Transactions to confirm'})).toBeInTheDocument();
 });
 it('keeps Transactions focused on records with a separate creation link',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo',role:'merchant_admin'},meta});vi.spyOn(engine,'get').mockResolvedValue({data:{items:[]},meta});mount('payments');
  expect(await screen.findByRole('heading',{name:'Payment transactions'})).toBeInTheDocument();expect(screen.getByRole('link',{name:'Create Payment'})).toHaveAttribute('href','/payments?screen=ZP-BRW-004');expect(screen.queryByRole('combobox',{name:'Merchant *'})).toBeNull();expect(screen.queryByRole('option',{name:'create'})).toBeNull();
 });
 it('shows Merchant Finance transactions as read-only and hides create payment actions',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_northwind',role:'merchant_finance',authentication:'console-session'},meta});
  vi.spyOn(engine,'get').mockResolvedValue({data:{items:[{id:'pi_'+'a'.repeat(32),status:'REQUIRES_CONFIRMATION',amount_minor:'4900',currency:'USD'}]},meta});
  mount('payments');expect(await screen.findByRole('heading',{name:'Payment transactions'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Confirm payment'})).toBeNull();expect(screen.queryByRole('link',{name:'Create Payment'})).toBeNull();expect(screen.queryByRole('link',{name:'New payment'})).toBeNull();
 });
 it('waits for the existing sandbox session instead of flashing another credential prompt',async()=>{
  let finish!:(value:Awaited<ReturnType<typeof engine.session>>)=>void;
  vi.spyOn(engine,'session').mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
  vi.spyOn(engine,'get').mockResolvedValue({data:{items:[]},meta});mount('payments');
  expect(screen.getByText('Checking your sandbox connection…')).toBeInTheDocument();expect(screen.queryByLabelText('Sandbox password')).toBeNull();
  finish({data:{connected:true,tenant:'ten_demo'},meta});
  expect(await screen.findByRole('heading',{name:'Payment transactions'})).toBeInTheDocument();expect(screen.queryByLabelText('Sandbox password')).toBeNull();
 });
 it('offers connection retry rather than credentials when the status service is temporarily unavailable',async()=>{
  vi.spyOn(engine,'session').mockRejectedValue(new ApiError(503,'INTERNAL','Status unavailable'));mount('payments');
  expect(await screen.findByRole('heading',{name:'Sandbox service temporarily unavailable'})).toBeInTheDocument();expect(screen.getByText(/You are signed in, but the sandbox backend is unavailable/)).toBeInTheDocument();expect(screen.getByRole('button',{name:'Retry connection'})).toBeInTheDocument();expect(screen.queryByLabelText('Sandbox password')).toBeNull();
 });
 it('keeps membership denial distinct from service downtime',async()=>{
  vi.spyOn(engine,'session').mockRejectedValue(new ApiError(403,'FORBIDDEN','Access denied'));mount('payments');
  expect(await screen.findByRole('heading',{name:'Payment workspace access unavailable'})).toBeInTheDocument();expect(screen.queryByText(/Start the sandbox services/)).toBeNull();
 });
 it('never asks for a second username or password when workspace access is not connected',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:false},meta});const connect=vi.spyOn(engine,'connect');
  mount('payments');expect(await screen.findByRole('heading',{name:'Payment workspace access'})).toBeInTheDocument();expect(screen.queryByLabelText('Sandbox username')).toBeNull();expect(screen.queryByLabelText('Sandbox password')).toBeNull();expect(connect).not.toHaveBeenCalled();
 });
 it('reports backend failure without any fixture fallback',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo'},meta});vi.spyOn(engine,'get').mockRejectedValue(new ApiError(503,'INTERNAL','Backend offline'));const fixture=vi.spyOn(api,'payments');
  mount('payments');expect(await screen.findByText('Backend offline')).toBeInTheDocument();expect(fixture).not.toHaveBeenCalled();
 });
 it('keeps unimplemented services unavailable instead of inventing data',async()=>{
  vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo'},meta});const get=vi.spyOn(engine,'get');mount('catalog','/catalog');expect(await screen.findByRole('heading',{name:'Backend service unavailable'})).toBeInTheDocument();expect(get).not.toHaveBeenCalled();
 });
 it('retries inspection confirmation with the same key and never presents processing as success',async()=>{
 vi.spyOn(engine,'session').mockResolvedValue({data:{connected:true,tenant:'ten_demo',role:'merchant_admin'},meta});const id='pi_'+'a'.repeat(32),payment={id,status:'REQUIRES_CONFIRMATION',amount_minor:'4900',currency:'USD'};vi.spyOn(engine,'get').mockImplementation(async path=>({data:path.endsWith('/inspection')?{payment,timeline:[],attempts:[]}:{items:[payment]},meta}));const command=vi.spyOn(engine,'command').mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValue({data:{status:'PROCESSING',operation_id:'op_test'},meta});mount('payments');fireEvent.click(await screen.findByRole('button',{name:'View details'}));fireEvent.click(await screen.findByRole('button',{name:'Confirm payment'}));expect(command).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Submit confirmation'}));expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');fireEvent.click(screen.getByRole('button',{name:'Submit confirmation'}));await waitFor(()=>expect(command).toHaveBeenCalledTimes(2));expect(command.mock.calls[0]?.[3]).toBe(command.mock.calls[1]?.[3]);expect(command.mock.calls[0]?.[1]).toBe('/v1/payment_intents/'+id+'/confirm');expect(await screen.findByText(/Processing or pending is not success/)).toBeInTheDocument();
 });
 it('does not fetch fixture notifications in the actual-record sidebar',()=>{
  const notifications=vi.spyOn(api,'notifications');render(withSession(<Sidebar collapsed={false} onToggle={()=>undefined} onNavigate={()=>undefined} />,actor));expect(notifications).not.toHaveBeenCalled();
 });
});
