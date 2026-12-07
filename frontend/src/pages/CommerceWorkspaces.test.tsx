import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommerceWorkspace, CustomersWorkspace, DeveloperWorkbench } from './CommerceWorkspaces';
import { me, withSession } from '../test/fixtures';
import { api } from '../services/api';
import { Sidebar } from '../navigation/Sidebar';
import { SessionProvider } from '../hooks/useSession';
import { MemoryRouter } from 'react-router';

const meta = { requestId: 'test', environment: 'TEST' as const, source: 'fixture' as const, asOf: '2026-11-25T00:00:00Z' };
afterEach(() => vi.restoreAllMocks());

describe('Stripe-reference workspaces', () => {
  it('keeps unbuilt commerce services explicit and product filters accessible', () => {
    render(withSession(<CommerceWorkspace kind="catalog" />, me(['area.payment_operations'])));
    expect(screen.getByRole('heading', { name: 'Product Catalog', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Service not connected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    expect(screen.getByRole('button', { name: 'Archived' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: /Create product/ })).toBeNull();
    for (const label of ['Features','Coupons','Shipping rates','Tax rates','Pricing tables']) expect(screen.getByRole('link',{name:label})).toBeInTheDocument();
  });
  it('navigates billing tabs without claiming subscriptions are operational', () => {
    render(withSession(<CommerceWorkspace kind="billing" />, me(['area.payment_operations']), '/billing?view=subscriptions'));
    expect(screen.getByRole('link', { name: 'Subscriptions' })).toHaveAttribute('aria-current','page');
    expect(screen.getByRole('heading', { name: 'Subscriptions is not connected' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Simulations' })).toHaveAttribute('href','/billing?view=simulations');
  });
  it('keeps diagnostic feeds unavailable rather than inventing records', () => {
    render(withSession(<DeveloperWorkbench view="events" />, me(['area.developers'])));
    expect(screen.getByRole('heading', { name: 'Backend feed not connected' })).toBeInTheDocument();
    expect(screen.queryByRole('link', {name:'View console audit trail'})).toBeNull();
    expect(screen.getByRole('link', {name:'Local sandbox API contract'})).toHaveAttribute('href','http://localhost:4100/openapi.json');
  });
  it('uses scoped masked payment contacts and labels their source', async () => {
    const payments = vi.spyOn(api,'payments').mockResolvedValue({data:{items:[{id:'pi_contact',merchantId:'mer_a',merchantName:'Merchant A',legalEntityId:'le_a',environment:'TEST',amountMinor:'4900',currency:'GBP',status:'SUCCEEDED',attemptStatus:'SUCCEEDED',createdAt:'2026-11-25T00:00:00Z',updatedAt:'2026-11-25T00:00:00Z',method:null,customerEmailMasked:'a***@example.invalid',risk:null,connector:'SIM'}],page:1,pageSize:25,total:1},meta});
    render(withSession(<CustomersWorkspace />, me(['payments.read'])));
    expect(await screen.findByText('a***@example.invalid')).toBeInTheDocument();
    expect(payments).toHaveBeenCalledWith(expect.objectContaining({currency:'GBP',page:1,pageSize:25}),expect.any(AbortSignal));
    expect(screen.getByText('MOCK DATA · DEV')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox',{name:'Search payment contacts on this page'}),{target:{value:'absent'}});
    expect(screen.getByRole('heading',{name:'No payment contacts on this page'})).toBeInTheDocument();
  });
  it('highlights exactly one developer destination and hides restricted additions', () => {
    vi.spyOn(api,'notifications').mockResolvedValue({data:[],meta});
    render(withSession(<Sidebar collapsed={false} onToggle={()=>undefined} onNavigate={()=>undefined} />,me(['area.developers']),'/developers?view=keys'));
    expect(screen.getByRole('link',{name:'API Keys'})).toHaveAttribute('aria-current','page');
    expect(document.querySelectorAll('.rail-link[aria-current="page"]')).toHaveLength(1);
    expect(screen.queryByRole('link',{name:'Customers'})).toBeNull();
    expect(screen.queryByRole('link',{name:'Product Catalog'})).toBeNull();
  });
  it('filters the authorized merchant list without inventing tenant accounts', async () => {
    vi.spyOn(api,'notifications').mockResolvedValue({data:[],meta});
    render(<MemoryRouter><SessionProvider initial={{status:'ready',me:me(['overview.view']),selection:{merchantId:'',legalEntityId:'',currency:'GBP'},scope:{environment:'TEST',environments:['TEST'],legalEntities:[{id:'le_a',name:'Entity A',jurisdiction:'UK',baseCurrency:'GBP'}],merchants:[{id:'mer_a',displayName:'Authorized Merchant A',legalEntityId:'le_a',currencies:['GBP']},{id:'mer_b',displayName:'Authorized Merchant B',legalEntityId:'le_a',currencies:['GBP']}],currencies:['GBP'],liveUnavailable:true,canSeeMerchantList:true}}}><Sidebar collapsed={false} onToggle={()=>undefined} onNavigate={()=>undefined} /></SessionProvider></MemoryRouter>);
    fireEvent.click(screen.getByText('All authorized merchants',{selector:'strong'}));
    fireEvent.change(screen.getByRole('textbox',{name:'Search authorized merchants'}),{target:{value:'Merchant B'}});
    expect(screen.queryByRole('button',{name:'Authorized Merchant A'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Authorized Merchant B'}));
    await waitFor(()=>expect(screen.getByText('Authorized Merchant B',{selector:'strong'})).toBeInTheDocument());
    expect(screen.queryByRole('button',{name:'Create account'})).toBeNull();
  });
});
