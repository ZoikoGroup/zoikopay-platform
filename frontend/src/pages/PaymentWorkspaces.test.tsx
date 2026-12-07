import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {it,expect,vi,afterEach} from 'vitest';
import {PaymentsOverview,ProviderConnections,DisputesWorkspace} from './PaymentWorkspaces';
import {engine} from '../services/engine';
import {withSession,me} from '../test/fixtures';
const meta={requestId:'test',environment:'TEST' as const,source:'sandbox-service' as const,asOf:'2026-11-30T00:00:00Z'};
const wrap=(node:React.ReactNode)=>withSession(node,me(['overview.view','area.refunds_disputes','area.partners']));
afterEach(()=>vi.restoreAllMocks());
it('keeps payment overview separate from transaction actions and excludes reference fixtures',()=>{
 render(wrap(<PaymentsOverview data={{items:[{id:'pi_demo_stage1',status:'SUCCEEDED'},{id:'pi_actual',status:'REQUIRES_CONFIRMATION',amount_minor:'4900',currency:'USD'}]}}/>));
 expect(screen.getByText('pi_actual')).toBeInTheDocument();expect(screen.queryByText('pi_demo_stage1')).toBeNull();expect(screen.getByRole('link',{name:'Browse transactions'})).toHaveAttribute('href','/payments?view=transactions');expect(screen.queryByRole('button',{name:'Confirm'})).toBeNull();
});
it('renders configured provider health and live blockers without a credentials form',async()=>{
 vi.spyOn(engine,'get').mockImplementation(async path=>({data:path==='/v1/sandbox'?{provider_descriptor:{id:'SIM',version:'2.0.0',environment:'sandbox',simulated:true,capabilities:['refund']}}:path==='/v1/providers/health'?{status:'UNAVAILABLE',latency_ms:5}:{live:{enabled:false,status:'NO_GO',blockers:['no_verified_live_adapter']}},meta}));
 render(wrap(<ProviderConnections/>));expect(await screen.findByText('UNAVAILABLE')).toBeInTheDocument();expect(screen.getByText('No verified live adapter')).toBeInTheDocument();expect(screen.queryByLabelText(/Secret/)).toBeNull();
});
it('loads real dispute records and sends a versioned simulated response',async()=>{
 const id='dp_'+'a'.repeat(32);const row={id,payment_id:'pi_'+'b'.repeat(32),status:'NEEDS_RESPONSE',amount_minor:'4900',currency:'USD',version:1,reason:'PRODUCT_NOT_RECEIVED',response_due_at:'2030-01-01T00:00:00Z',history:[]};
 vi.spyOn(engine,'get').mockImplementation(async path=>({data:path==='/v1/disputes'?{items:[row]}:row,meta}));const command=vi.spyOn(engine,'command').mockResolvedValue({data:{id,status:'UNDER_REVIEW',version:2},meta});
 render(wrap(<DisputesWorkspace role="merchant_admin"/>));fireEvent.click(await screen.findByRole('button',{name:id}));
 fireEvent.change(await screen.findByLabelText('Fictional evidence reference'),{target:{value:'TESTEVIDENCE_DELIVERY_001'}});fireEvent.click(screen.getByRole('button',{name:'Submit simulated response'}));
 await waitFor(()=>expect(command).toHaveBeenCalledWith('POST','/v1/disputes/'+id+'/actions',{version:1,action:'respond',response_reference:'TESTEVIDENCE_DELIVERY_001',simulated:true},expect.any(String)));
 expect(screen.queryByRole('button',{name:'Record simulated win'})).toBeNull();
});
it('does not invent dispute records or expose writes to a viewer',async()=>{
 vi.spyOn(engine,'get').mockResolvedValue({data:{items:[]},meta});render(wrap(<DisputesWorkspace role="merchant_viewer"/>));expect(await screen.findByText('No matching dispute exercises')).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Create simulated dispute'})).toBeNull();
});
