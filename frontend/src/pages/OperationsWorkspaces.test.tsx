import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { me, withSession } from '../test/fixtures';
import { OperationsWorkspace } from './OperationsWorkspaces';
import { api } from '../services/api';
import type { RecordView } from '../types/api';
const row=(id:string,currency:string,minor:string,status='SIMULATED'):RecordView=>({id,status,version:1,environment:'TEST',isOwnRequest:false,actions:[],updatedAt:'2026-11-20T00:00:00Z',fields:{currency,account:id,available:{minor,currency},pending:{minor:'100',currency},bankAccount:'••7421'}});
const meta={source:'fixture' as const,environment:'TEST' as const,requestId:'test',asOf:'2026-11-20T00:00:00Z'};
afterEach(()=>vi.restoreAllMocks());
describe('reference operations workspaces',()=>{
  it('shows separate-currency simulated balances and never enables payout scheduling',async()=>{
    vi.spyOn(api,'screen').mockResolvedValue({meta,data:{screen:{id:'ZP-BRW-015',title:'Accounts'},items:[row('balance_gbp','GBP','12345'),row('balance_usd','USD','999999')],statuses:['SIMULATED'],summary:[],total:2}});
    render(withSession(<OperationsWorkspace kind="balances"/>,me(['area.finance'])));
    await screen.findByRole('button',{name:'GBP · balance_gbp'});
    expect(screen.getByRole('heading',{name:'Available (simulated)'}).parentElement).toHaveTextContent('£123.45');
    expect(screen.getByRole('heading',{name:'Available (simulated)'}).parentElement).not.toHaveTextContent('9,999.99');
    expect(screen.getByRole('button',{name:'Schedule a payout'})).toBeDisabled();
    expect(screen.getByRole('button',{name:'Export CSV'})).toBeEnabled();
  });
  it('filters by real record status and refreshes the source',async()=>{
    const source=vi.spyOn(api,'screen').mockResolvedValue({meta,data:{screen:{id:'ZP-BRW-016',title:'Rules'},items:[row('draft_rule','GBP','100','DRAFT'),row('disabled_rule','GBP','100','DISABLED')],statuses:['DRAFT','DISABLED'],summary:[],total:2}});
    render(withSession(<OperationsWorkspace kind="fraud"/>,me(['area.risk_compliance'])));
    await screen.findByRole('button',{name:'draft_rule'});
    fireEvent.click(screen.getByRole('button',{name:'Disabled 1'}));
    expect(screen.queryByRole('button',{name:'draft_rule'})).toBeNull();
    expect(screen.getByRole('button',{name:'disabled_rule'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Refresh data'}));
    await vi.waitFor(()=>expect(source).toHaveBeenCalledTimes(2));
  });
  it('counts reconciliation exceptions using the canonical statement statuses',async()=>{
    const batch=row('statement','GBP','100','EXCEPTIONS');batch.fields.residual={minor:'345',currency:'GBP'};
    vi.spyOn(api,'screen').mockResolvedValue({meta,data:{screen:{id:'ZP-BRW-009',title:'Reconciliation'},items:[batch],statuses:['EXCEPTIONS'],summary:[],total:1}});
    render(withSession(<OperationsWorkspace kind="reconciliation"/>,me(['area.finance'])));
    await screen.findByRole('button',{name:'statement'});
    expect(screen.getByRole('heading',{name:'Exception batches'}).parentElement).toHaveTextContent('1');
    expect(screen.getByRole('heading',{name:'Residual'}).parentElement).toHaveTextContent('£3.45');
  });
});
