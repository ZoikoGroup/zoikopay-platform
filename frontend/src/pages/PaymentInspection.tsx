import {PaymentStatus} from './PaymentExperience';
import {useState,type ReactNode} from 'react';
import {useApi} from '../hooks/useApi';
import {engine} from '../services/engine';
import {ErrorState} from '../components/States';
import {formatMoney,formatDateTimeFull} from '../services/format';

type Row=Record<string,unknown>;
const list=(value:unknown):Row[]=>Array.isArray(value)?value.filter((v):v is Row=>!!v&&typeof v==='object'&&!Array.isArray(v)):[];
const record=(value:unknown):Row=>value&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};
const label=(value:unknown)=>typeof value==='string'&&value.trim()?value.replaceAll('_',' ').toLowerCase().replace(/^./,c=>c.toUpperCase()):'Not provided';
export const paymentStatusLabel=(value:unknown)=>({SUCCEEDED:'Succeeded',FAILED:'Failed',PROCESSING:'Processing',REQUIRES_CONFIRMATION:'Awaiting confirmation',REQUIRES_CUSTOMER_ACTION:'Authentication required',CANCELED:'Cancelled',REQUIRES_PAYMENT_METHOD:'Payment method required'}[String(value)]??label(value));
const reference=(value:unknown)=>typeof value==='string'&&value.trim()?value:'Not provided';
const minor=(value:unknown)=>typeof value==='string'&&/^\d+$/.test(value)?BigInt(value):undefined;
function money(value:unknown,currency:unknown){if(minor(value)===undefined)return 'Not available';try{return formatMoney(String(value),String(currency??'USD'),{withCode:true});}catch{return 'Not available';}}
function date(value:unknown){if(typeof value!=='string'||!Number.isFinite(Date.parse(value)))return 'Not recorded';return formatDateTimeFull(value);}
function Facts({items}:{items:[string,ReactNode][]}){return <dl className="inspection-facts">{items.map(([name,value])=><div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;}
function History({title,items,headers,render,empty}:{title:string;items:Row[];headers:string[];render:(row:Row)=>ReactNode[];empty:string}){return <details className="inspection-history"><summary>{title} <span className="subtle">({items.length})</span></summary>{!items.length?<p className="muted">{empty}</p>:<div className="table-scroll"><table className="table"><caption className="sr-only">{title}</caption><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{items.map((item,i)=><tr key={String(item.id??title)+':'+String(item.account_code??'')+':'+String(item.direction??'')+':'+i}>{render(item).map((cell,j)=><td key={headers[j]??j}>{cell}</td>)}</tr>)}</tbody></table></div>}</details>;}

/** Readable projection of the existing inspection API; never changes financial states. */
export function PaymentInspection({data,canViewTechnical=false}:{data:Row;canViewTechnical?:boolean}){
 const p=record(data.payment),captured=minor(p.amount_captured_minor),refunded=minor(p.amount_refunded_minor),balance=record(data.refund_balance),settlement=record(data.settlement);
 const refundRequests=list(data.refund_requests),refunds=list(data.refunds),attempts=list(data.attempts),evidence=list(data.evidence),callbacks=list(data.callbacks),deliveries=list(record(data.deliveries).items),routing=list(data.routing),timeline=list(data.timeline),ledger=list(record(data.ledger).items);
 const refundStatus=refunded!==undefined&&captured!==undefined&&refunded>0n?(refunded===captured?'Fully refunded':refunded<captured?'Partially refunded':'Refund totals need review'):undefined;
 const unreturned=captured!==undefined&&refunded!==undefined&&captured>=refunded?(captured-refunded).toString():undefined;
 const settlementText=settlement.status==='UNSETTLED'?'Not settled':settlement.status==='PSP_SETTLED'?'Provider settlement matched · sandbox':settlement.status==='BANK_RECEIVED'?'Bank evidence matched · sandbox':'Not available';
 return <div className="payment-inspection stack">
  <section aria-label="Payment summary">
   <div className="inspection-status"><PaymentStatus value={p.status}/>{refundStatus&&<span className="badge">{refundStatus}</span>}{p.under_review===true&&<span className="badge">Review required</span>}</div>
   <p className="muted">Zoiko simulator · test payment · no real money moved.</p>
   {p.under_review===true&&<p className="payment-error" role="status">Payment evidence requires operational review. The original payment status is retained; do not treat this record as cleared for fulfilment.</p>}
   <div className="inspection-amounts">{[['Original amount',p.amount_minor],['Captured',p.amount_captured_minor],['Refunded',p.amount_refunded_minor],['Captured amount not refunded',unreturned]].map(([name,value])=><div key={String(name)}><span>{String(name)}</span><strong>{money(value,p.currency)}</strong></div>)}</div>
   {refundStatus&&<p>{refundStatus==='Partially refunded'?'The original payment succeeded. Part of the captured amount has since been refunded.':refundStatus==='Fully refunded'?'The original payment succeeded and its full captured amount was later refunded.':'These figures require review.'} Refunds have their own records and do not rename the original charge.</p>}
   <p><strong>Financial hold:</strong> {record(data.financial_hold).active===true?'Active · independent review or contradictory evidence remains unresolved':record(data.financial_hold).active===false?'No active recovery hold on this payment':'Not reported'}. Capture, refunds and settlement have independent states.</p>
   <p><strong>Settlement:</strong> {settlementText}. A successful charge does not confirm a bank deposit.</p>
   {balance.available_minor!==undefined&&<p><strong>Unreserved refundable amount:</strong> {money(balance.available_minor,p.currency)}. {p.status==='SUCCEEDED'&&p.under_review!==true?'The backend rechecks eligibility before each refund.':'Refund eligibility is currently restricted by payment status or review controls.'}</p>}
  </section>
  <section aria-label="Financial state breakdown"><h3>Financial states</h3><Facts items={[
   ['Payment state',paymentStatusLabel(p.status)],
   ['Authorization state','Not separately recorded · automatic-capture simulator'],
   ['Capture state',captured===undefined?'Not reported':captured>0n?'Confirmed capture · '+money(p.amount_captured_minor,p.currency):'No confirmed capture'],
   ['Refund state',refundStatus??(refunded===undefined?'Not reported':'No completed refund')],
   ['Pending refund operations',money(balance.reserved_operation_minor,p.currency)],
   ['Awaiting refund approval',money(balance.reserved_approval_minor,p.currency)],
   ['Dispute state','Not loaded in this payment response · use the existing authorized dispute workspace'],
   ['Recovery hold',record(data.financial_hold).active===true?'Active':record(data.financial_hold).active===false?'No active recovery hold on this payment':'Not reported'],
   ['Settlement state',settlementText],
  ]}/><p className="muted">These states are independent. A capture does not prove settlement, and an approved refund request does not prove a completed refund. Dispute status is not inferred from a payment or refund.</p></section>
  <section aria-labelledby="inspection-payment-details"><h3 id="inspection-payment-details">Payment details</h3><Facts items={[
   ['Payment reference',reference(p.id)],['Merchant',reference(p.merchant_id)],['Invoice / external reference',reference(p.external_reference)],['Customer reference',reference(p.customer_reference)],['Purpose',reference(p.description)],['Method',label(p.payment_method??'card')],['Provider','Zoiko SIM · simulated'],['Channel',p.channel==='WEB_CHECKOUT'?'Website checkout':p.channel==='API'?'API':'Not provided'],['Created',date(p.created_at)],['Last updated',date(p.updated_at)],
  ]}/></section>
  <section aria-labelledby="inspection-refunds"><h3 id="inspection-refunds">Refund history</h3>{!refunds.length?<p className="muted">No refund records for this payment.</p>:<div className="inspection-refunds">{refunds.map((r,i)=><article key={String(r.id??i)}><h4>{money(r.amount_minor,p.currency)} · {label(r.outcome??r.status)}</h4><Facts items={[
   ['Refund reference',reference(r.id)],['Reason',reference(r.reason)],['Requested by',reference(r.requested_by)],['Created',date(r.created_at)],['Operation reference',reference(r.operation_id)],
  ]}/></article>)}</div>}</section>
  <section aria-label="Refund approval requests"><h3>Refund approval history</h3>{refundRequests.length?refundRequests.map(r=><article key={String(r.id)}><h4>{money(r.amount_minor,r.currency??p.currency)} · {label(r.approval_status)}</h4><Facts items={[
   ['Request',reference(r.id)],['Requested by',reference(r.requested_by)],['Request reason',reference(r.reason)],['Approval policy',reference(r.policy_version)],['Assigned approver',r.assigned_approver?reference(r.assigned_approver):'No individual assignment recorded · independent authorized approver required'],['Decision actor',r.approved_by?reference(r.approved_by):'Awaiting independent decision'],['Execution',r.execution_status?label(r.execution_status):'Not dispatched'],['Refund',reference(r.refund_id)],['Operation',reference(r.operation_id)],
  ]}/><History title="Request decisions" items={list(r.history)} headers={['Action','Actor','Reason','Time']} empty="No recorded approval decision." render={h=>[label(h.action),reference(h.actor),reference(h.reason),date(h.at)]}/></article>):<p>No approval-based refund requests recorded.</p>}</section>
  <History title="Payment attempts" items={attempts} headers={['Operation','Outcome','Amount','Provider reference','Time']} empty="No processing attempts yet. A draft intent has not charged a customer." render={r=>[<span key="kind">{r.kind==='REFUND'?'Refund':'Charge'}<br/><span className="mono">{reference(r.operation_id)}</span></span>,<span key="result">{label(r.outcome)}{typeof r.outcome_reason==='string'&&r.outcome_reason.length>0&&<small>{label(r.outcome_reason)}</small>}{r.conflicted===true&&<small>Conflicting evidence · review required</small>}{r.recovery_escalated===true&&<small>Recovery escalated</small>}</span>,money(r.amount_minor,r.currency??p.currency),reference(r.provider_attempt_ref),date(r.sent_at??r.created_at)]}/>
  <History title="Verification evidence" items={evidence} headers={['Source','Outcome','Received']} empty="No provider observations have been recorded." render={r=>[label(r.source),label(r.outcome),date(r.received_at)]}/>
  <History title="Provider callbacks" items={callbacks} headers={['Event','Signature','Processing','Received']} empty="No provider callbacks have been received for this payment." render={r=>[reference(r.provider_event_id),r.signature_valid===true?'Verified':r.signature_valid===false?'Rejected':'Not recorded',r.processed_at?'Processed':'Awaiting processing',date(r.received_at)]}/>
  <History title="Merchant notifications" items={deliveries} headers={['Delivery','Status','Attempts','Last result','Next / last scheduled']} empty="No merchant webhook deliveries are recorded. A registered endpoint is required for notifications." render={r=>[reference(r.id),label(r.status),String(r.attempts??0),r.failure_reason?label(r.failure_reason):r.last_status?String(r.last_status):'No HTTP outcome recorded',date(r.available_at)]}/>
  <History title="Routing decisions" items={routing} headers={['Policy','Decision','Provider','Reason']} empty="No routing decision is recorded for this payment yet." render={r=>[<span key="policy">{r.policy_id?reference(r.policy_id):'Default simulator route'} · version {String(r.policy_version??'Not recorded')}</span>,label(r.decision),r.provider==='SIM'?'Zoiko SIM':reference(r.provider),label(record(r.explanation).reason)]}/>
  <details className="inspection-history"><summary>Activity and recovery history <span className="subtle">({timeline.length})</span></summary>{timeline.length?<ol className="inspection-timeline">{timeline.map((r,i)=><li key={String(r.id??i)}><strong>{label(r.kind)}</strong><p>{date(r.at)} · {reference(r.actor)}</p>{typeof record(r.detail).reason==='string'&&<p>{String(record(r.detail).reason)}</p>}</li>)}</ol>:<p>No activity recorded.</p>}</details>
  <History title="Accounting entries" items={ledger} headers={['Journal','Entry','Amount','Posted']} empty="No posted accounting entries are available. A pending or failed payment is not a posted capture." render={r=>[reference(r.id),<span key="account">{label(r.direction)}<br/>{label(r.account_code)}</span>,money(r.amount_minor,r.currency??p.currency),date(r.posted_at)]}/>
  {canViewTechnical&&typeof p.id==='string'&&<TechnicalInspection key={p.id} payment={p.id}/>}
 </div>;
}

function TechnicalInspection({payment}:{payment:string}){
 const [open,setOpen]=useState(false),result=useApi(open?signal=>engine.get('/v1/payment_intents/'+payment+'/technical',signal):null,'technical:'+payment);
 return <details className="inspection-technical" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Technical data · API response</summary><p className="muted">Requires separate backend permission. Credentials and bearer secrets are never included.</p>{result.error?<ErrorState error={result.error} onRetry={result.refetch}/>:result.data?<pre className="payment-json">{JSON.stringify(result.data,null,2)}</pre>:open?<p>Loading authorized technical data…</p>:null}</details>;
}
