import {fireEvent,render,screen,within} from '@testing-library/react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {engine} from '../services/engine';
import {ApiError} from '../services/http';
import {withSession,me} from '../test/fixtures';
afterEach(()=>vi.restoreAllMocks());
import {PaymentInspection} from './PaymentInspection';
const payment={id:'pi_fictional',merchant_id:'mer_demo',amount_minor:'20000',amount_captured_minor:'20000',amount_refunded_minor:'15000',currency:'USD',status:'SUCCEEDED',under_review:false,payment_method:'card',channel:'API',external_reference:'TEST_ORDER'};
describe('readable payment inspection',()=>{
 it('separates a successful charge from its partial refund and does not call unsettled money a bank balance',()=>{render(<PaymentInspection data={{payment,refund_balance:{available_minor:'5000'},refunds:[{id:'re_test',amount_minor:'15000',outcome:'SUCCEEDED',reason:'Fictional return'}],settlement:{status:'UNSETTLED'},ledger:{items:[]}}}/>);const summary=screen.getByRole('region',{name:'Payment summary'});expect(within(summary).getByText('Succeeded')).toBeInTheDocument();expect(within(summary).getByText('Partially refunded')).toBeInTheDocument();expect(within(summary).getByText(/Part of the captured amount has since been refunded/)).toBeInTheDocument();expect(within(summary).getByText('Captured amount not refunded').parentElement).toHaveTextContent('USD 50.00');expect(within(summary).getByText(/Not settled/)).toBeInTheDocument();expect(screen.getByText('Fictional return')).toBeInTheDocument();expect(screen.queryByText('Technical data · API response')).toBeNull();});
 it('shows useful empty histories without fabricated attempts, notifications or accounting success',()=>{render(<PaymentInspection data={{payment:{id:'pi_draft',status:'REQUIRES_CONFIRMATION',currency:'USD',amount_minor:'4900'},attempts:[],callbacks:[],deliveries:{items:[]},ledger:{items:[]}}}/>);expect(screen.getByText('No refund records for this payment.')).toBeInTheDocument();expect(screen.getByText(/A draft intent has not charged a customer/)).toBeInTheDocument();expect(screen.getByText(/A registered endpoint is required for notifications/)).toBeInTheDocument();expect(screen.getByText(/A pending or failed payment is not a posted capture/)).toBeInTheDocument();expect(screen.queryByText('Partially refunded')).toBeNull();expect(screen.getByText('Captured').parentElement).toHaveTextContent('Not available');});
 it('keeps review restrictions visible even when the original charge succeeded',()=>{render(<PaymentInspection data={{payment:{...payment,under_review:true},refund_balance:{available_minor:'5000'},settlement:{status:'PSP_SETTLED'}}}/>);expect(screen.getByText('Review required')).toBeInTheDocument();expect(screen.getByText(/Refund eligibility is currently restricted/)).toBeInTheDocument();expect(screen.getByRole('status')).toHaveTextContent('do not treat this record as cleared for fulfilment');expect(within(screen.getByRole('region',{name:'Payment summary'})).getByText(/Provider settlement matched · sandbox/)).toBeInTheDocument();});
 it('distinguishes a full refund and presents callback processing without raw payloads',()=>{render(<PaymentInspection data={{payment:{...payment,amount_refunded_minor:'20000'},callbacks:[{id:'wh_test',provider_event_id:'evt_test',signature_valid:true,processed_at:'2026-12-03T07:30:08Z',received_at:'2026-12-03T07:30:07Z'}]}}/>);expect(within(screen.getByRole('region',{name:'Payment summary'})).getByText('Fully refunded')).toBeInTheDocument();fireEvent.click(screen.getByText('Provider callbacks',{selector:'summary'}));const table=screen.getByRole('table',{name:'Provider callbacks'});expect(within(table).getByText('Verified')).toBeInTheDocument();expect(within(table).getByText('Processed')).toBeInTheDocument();});
 it('loads technical data only through the separately authorized endpoint when opened',async()=>{
 const get=vi.spyOn(engine,'get').mockResolvedValue({data:{technical_permission:'payments.technical.read',trace_id:'safe_trace'},meta:{requestId:'r',environment:'TEST',source:'sandbox-service',asOf:'now'}});
 render(withSession(<PaymentInspection data={{payment}} canViewTechnical/>,me(['payments.technical.read'])));
 expect(get).not.toHaveBeenCalled();fireEvent.click(screen.getByText('Technical data · API response'));
 expect(await screen.findByText(/safe_trace/)).toBeInTheDocument();expect(get).toHaveBeenCalledWith('/v1/payment_intents/pi_fictional/technical',expect.any(AbortSignal));
 });

 it('does not disclose technical data when browser-side visibility is forced but the server denies access',async()=>{
 vi.spyOn(engine,'get').mockRejectedValue(new ApiError(403,'technical_data_forbidden','Separate technical permission required'));
 render(withSession(<PaymentInspection data={{payment}} canViewTechnical/>,me(['payments.read'])));fireEvent.click(screen.getByText('Technical data · API response'));
 expect(await screen.findByText('Not available for your role')).toBeInTheDocument();expect(document.querySelector('.payment-json')).toBeNull();
 });

});

it('shows refund approval and execution as independent persisted states without inventing an assignee',()=>{
 render(<PaymentInspection data={{payment,financial_hold:{active:true},refund_requests:[{id:'rr_fictional',amount_minor:'10000',currency:'USD',approval_status:'APPROVED',approved_by:'independent-reviewer',requested_by:'maker',policy_version:'SIM_REFUNDS_1',execution_status:'UNKNOWN',history:[{action:'REFUND_APPROVED',actor:'independent-reviewer',reason:'Fictional authorized return',at:'2026-12-07T09:00:00Z'}]}]}}/>);
 expect(screen.getByRole('region',{name:'Refund approval requests'})).toHaveTextContent('Unknown');expect(screen.getByText(/No individual assignment recorded/)).toBeInTheDocument();expect(screen.getByText(/Active · independent review/)).toBeInTheDocument();expect(screen.getByText('Fictional authorized return')).toBeInTheDocument();
});

it('separates all financial states without inventing authorization or dispute outcomes',()=>{
 render(<PaymentInspection data={{payment,financial_hold:{active:true},refund_balance:{reserved_operation_minor:'1000',reserved_approval_minor:'2000'},settlement:{status:'UNSETTLED'}}}/>);
 const states=within(screen.getByRole('region',{name:'Financial state breakdown'}));expect(states.getByText('Authorization state').nextElementSibling).toHaveTextContent('Not separately recorded');expect(states.getByText('Capture state').nextElementSibling).toHaveTextContent('Confirmed capture');expect(states.getByText('Refund state').nextElementSibling).toHaveTextContent('Partially refunded');expect(states.getByText('Dispute state').nextElementSibling).toHaveTextContent('Not loaded');expect(states.getByText('Pending refund operations').nextElementSibling).toHaveTextContent('USD 10.00');expect(states.getByText('Awaiting refund approval').nextElementSibling).toHaveTextContent('USD 20.00');expect(states.getByText('Recovery hold').nextElementSibling).toHaveTextContent('Active');expect(states.getByText('Settlement state').nextElementSibling).toHaveTextContent('Not settled');
});
it('does not infer capture or refund success from an unresolved payment',()=>{
 render(<PaymentInspection data={{payment:{...payment,status:'PROCESSING',amount_captured_minor:'0',amount_refunded_minor:'0'},refund_balance:{reserved_operation_minor:'0',reserved_approval_minor:'0'}}}/>);
 const states=within(screen.getByRole('region',{name:'Financial state breakdown'}));expect(states.getByText('Capture state').nextElementSibling).toHaveTextContent('No confirmed capture');expect(states.getByText('Refund state').nextElementSibling).toHaveTextContent('No completed refund');expect(states.getByText('Settlement state').nextElementSibling).toHaveTextContent('Not available');
});

it('keeps every accounting line when multiple entries share one journal ID',()=>{
 const error=vi.spyOn(console,'error').mockImplementation(()=>{}),rows=[{id:'jn_same',account_code:'PSP_CLEARING',direction:'DEBIT',amount_minor:'20000',currency:'USD'},{id:'jn_same',account_code:'MERCHANT_PAYABLE',direction:'CREDIT',amount_minor:'20000',currency:'USD'}];
 const view=render(<PaymentInspection data={{payment,ledger:{items:rows}}}/>);fireEvent.click(screen.getByText('Accounting entries',{selector:'summary'}));expect(screen.getByRole('table',{name:'Accounting entries'}).querySelectorAll('tbody tr')).toHaveLength(2);view.rerender(<PaymentInspection data={{payment,ledger:{items:[...rows,...rows.map(r=>({...r,id:'jn_refund',amount_minor:'10000'}))]}}}/>);expect(screen.getByRole('table',{name:'Accounting entries'}).querySelectorAll('tbody tr')).toHaveLength(4);expect(error.mock.calls.some(args=>args.some(a=>String(a).includes('same key')))).toBe(false);
});
