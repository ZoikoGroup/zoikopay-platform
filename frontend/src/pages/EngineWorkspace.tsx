import {PaymentNavigation} from './PaymentExperience';
import {PaymentRecords,PaymentCreation,PaymentLinks,RefundOperations,RoutingOperations} from './PaymentOperations';
import {CardCheckout} from './CardCheckout';
import { lazy, Suspense, createContext, useContext, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { PaymentsOverview, ProviderConnections, DisputesWorkspace } from './PaymentWorkspaces';
import { SandboxTransactions } from './SandboxTransactions';
import { Card, PageHead } from '../components/Card';
import { EmptyState, ErrorState, SourceBadge, StaleIndicator, TableSkeleton } from '../components/States';
import { useApi } from '../hooks/useApi';
import { formatMoney } from '../services/format';
import { engine, type EngineSession } from '../services/engine';
import { ApiError } from '../services/http';
import { useSession } from '../hooks/useSession';
import type { NavItem } from '../navigation/navConfig';
import '../styles/commerce-workspaces.css';

const MerchantOnboarding=lazy(()=>import('./MerchantOnboarding').then(m=>({default:m.MerchantOnboarding})));
const MerchantDirectory=lazy(()=>import('./MerchantOnboarding').then(m=>({default:m.MerchantDirectory})));

const EngineContext=createContext<{capabilities?:Record<string,string>;session:EngineSession;refresh:()=>void;version:number;checking:boolean;connectionError?:Error}>({session:{connected:false},refresh:()=>undefined,version:0,checking:true});
export function EngineProvider({children}:{children:ReactNode}){
 const [version,setVersion]=useState(0);const res=useApi(signal=>engine.session(signal),'engine-session:'+version,{refreshMs:30000});
 const capabilities=useApi(signal=>engine.capabilities(signal),'engine-capabilities');
 return <EngineContext.Provider value={{capabilities:capabilities.data?.unavailable,session:res.data??{connected:false},refresh:()=>setVersion(v=>v+1),version,checking:res.loading&&!res.data,connectionError:res.error}}>{res.error?<div className="banner" role="alert">Payment workspace access is unavailable. No example data is shown.</div>:null}{children}</EngineContext.Provider>;
}
export function EngineScope(){
 const {session,refresh}=useContext(EngineContext);const [error,setError]=useState('');
 return <div className="scope-bar" aria-label="Actual sandbox scope"><span className="badge">ACTUAL SANDBOX RECORDS</span><span>{session.connected?`${session.tenant} · ${session.role} · ${session.subject}`:'Sandbox identity not connected'}</span>{session.connected&&session.authentication!=='console-session'&&<button className="btn btn-sm" onClick={()=>{void engine.disconnect().then(refresh).catch(()=>setError('Disconnect failed'));}}>Disconnect sandbox</button>}{error&&<span role="alert">{error}</span>}</div>;
}
function ConnectionForm(){
 const {refresh}=useContext(EngineContext);
 return <Card title="Payment workspace access"><p>Your console login is used automatically. No separate sandbox username or password is required.</p><p>If access is unavailable, your administrator must assign your account to the correct workspace. Retrying does not grant permissions.</p><button className="btn" onClick={refresh}>Retry workspace access</button></Card>;
}
const unavailable:Record<string,string>={
 customers:'The sandbox has no customer directory or customer profile API.',catalog:'Products, prices, coupons, shipping and tax services are not implemented.',billing:'Invoice and subscription services are not implemented.',extensions:'App installation, connected-account provisioning, Treasury, Tax and payment profiles are not implemented.',routing:'The sandbox supports only its own SIM adapter; routing policy management is not implemented.',partners:'External provider contracts and onboarding APIs are not implemented.',payouts:'Merchant payout scheduling and bank transfer execution are not implemented.',access:'Sandbox membership administration is not exposed by an API. No demo users are displayed.',exceptional:'Exceptional-access workflows are not implemented in the sandbox backend.',
};
interface View { title:string;path?:string;note?:string }
export function viewFor(item:NavItem,search:string):View{
 const params=new URLSearchParams(search),view=params.get('view'),screen=params.get('screen');
 if(item.key==='overview')return {title:view==='activity'?'Payment Events':'Dashboard',path:view==='activity'?'/v1/events':'/v1/payment_intents',note:'Payment records returned by the sandbox API (up to 100). This is not a full-history aggregate.'};
 if(item.key==='payments'&&view==='checkout')return {title:'Card Checkout',note:'Authenticated checkout testing with the Zoiko simulator. Provider-hosted card collection is not connected.'};
 if(item.key==='payments'&&screen==='ZP-BRW-004')return {title:'Create Payment',note:'Create a new sandbox payment intent. Confirm it from Transactions when you are ready to process it.'};
 if(item.key==='payments'&&view==='overview')return {title:'Payments',path:'/v1/payment_intents',note:'Monitor actual sandbox payments and open the separate transaction and creation workflows.'};
 if(item.key==='partners')return {title:'Provider Connections',note:'Inspect the registered sandbox adapter, health and live-readiness blockers.'};
 if(item.key==='payments')return {title:view==='links'?'Payment Links':view==='recurring'?'Recurring Payments':'Transactions',...(view==='recurring'?{note:'Recurring mandates, scheduling and provider support are not implemented.'}:view==='links'?{note:'Persistent fixed-amount sandbox payment links.'}:{path:'/v1/payment_intents'})};
 if(item.key==='billing')return {title:view==='invoices'?'Invoices':view==='subscriptions'?'Subscriptions':'Billing Overview',note:view==='invoices'?'Invoice creation, delivery and payment tracking are not implemented.':view==='subscriptions'?'Subscription schedules and recurring billing are not implemented.':'Billing services are not implemented. Invoices and Subscriptions have separate planned workflows.'};
 if(item.key==='merchants')return {title:screen==='ZP-BRW-002'?'KYC / KYB & Onboarding':'Entities & Accounts',note:'Onboarding applications, documents and compliance decisions are persisted. Verification results identify their source. Live payments remain disabled.'};
 if(item.key==='finance'&&screen==='ZP-BRW-009')return {title:'Reconciliation',path:'/v1/finance/sandbox_files',note:'Review synthetic settlement and bank files, import evidence and run reconciliation. Open items are listed separately in Exceptions & Reviews.'};
 if(item.key==='finance')return {title:view==='balances'?'Ledger Balances':screen==='ZP-BRW-011'?'Reconciliation Exceptions':screen==='ZP-BRW-009'?'Reconciliation':'Settlement & Accounting',path:view==='balances'?'/v1/finance/balances':screen==="ZP-BRW-011"||screen==='ZP-BRW-009'?'/v1/finance/exceptions':'/v1/finance/journals',note:'Actual draft sandbox accounting. Bank evidence is synthetic, not proof of real funds.'};
 if(item.key==='refunds')return screen==='ZP-BRW-008'?{title:'Disputes',note:'Persisted simulated dispute exercises. No bank-network or financial effects.'}:{title:'Refunds',path:'/v1/payment_intents',note:'Select an actual succeeded payment to issue or retrieve a refund.'};
 if(item.key==='risk')return view==='eligibility'?{title:'Compliance & Policies',note:'Policy administration is not implemented.'}:{title:'Fraud & Risk',path:'/v1/cases',note:'Actual evidence-conflict and unresolved-operation cases; no fraud rule engine is claimed.'};
 if(item.key==='developers'&&['setup','sandboxes'].includes(view??''))return {title:view==='setup'?'Setup Guide':'Sandbox Guide'};
 if(item.key==='developers')return view==='keys'?{title:'API Keys',path:'/v1/api_keys'}:view==='webhooks'?{title:'Webhook Deliveries',path:'/v1/webhook_deliveries'}:view==='events'?{title:'Events',path:'/v1/events'}:view==='logs'?{title:'Request Audit',path:'/internal/audit',note:'Actual persisted sandbox request audit, not raw application logs. Console audit permission is required.'}:view==='toks'?{title:'TOKs',note:'TOKs integration is not implemented.'}:{title:view==='setup'?'Setup Guide':view==='sandboxes'?'Sandbox':'Developer Workbench',path:'/v1/sandbox'};
 if(item.key==='audits')return {title:'Audit Trail',path:'/internal/audit'};
 if(item.key==='release')return {title:'Release Readiness',path:'/v1/readiness',note:'This is actual backend readiness, not manually approved release gates.'};
 if(item.key==='operations'||item.key==='platform')return {title:item.key==='platform'?'Platform Health':'Provider Health',path:'/v1/providers/health'};
 if(item.key==='reports'&&view==='performance')return {title:'Analytics & Insights',note:'Historical payment trends and performance analytics are not implemented. Reports provides the available tenant-scoped database counts.'};
 if(item.key==='reports'&&view==='exports')return {title:'Exports',note:'Report downloads and scheduled exports are not implemented. Finance accounting exports are a separate approval-controlled workflow.'};
 if(item.key==='reports')return {title:'Sandbox Metrics',path:'/internal/v1/metrics',note:'Actual tenant-scoped database counts. Reporting and export scheduling are not implemented.'};
 if(item.key==='settings')return {title:'Connection Settings'};
 return {title:item.label,note:unavailable[item.key]??'This backend capability is not implemented.'};
}
function ConnectionSettings(){
 const {session,refresh}=useContext(EngineContext);const [tenant,setTenant]=useState(session.tenant??''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 return <Card title="Payment workspace"><p>Authenticated through your console session. Testing follows the payment workflow without transferring real money.</p><dl className="kv"><dt>Workspace</dt><dd>{session.tenant}</dd><dt>Verified identity</dt><dd>{session.subject}</dd><dt>Engine role</dt><dd>{session.role}</dd></dl>{session.authentication==='console-session'&&<form onSubmit={e=>{e.preventDefault();setBusy(true);setError('');void engine.selectWorkspace(tenant).then(refresh).catch(e=>setError((e as Error).message)).finally(()=>setBusy(false));}}><label className="field">Workspace ID<input className="input" required pattern="ten_[a-z0-9_]+" value={tenant} onChange={e=>setTenant(e.target.value)} /></label><button className="btn" disabled={busy}>Switch approved workspace</button></form>}{error&&<p role="alert">{error}</p>}<p>Both the console and engine enforce workspace permissions. Signing out of the console ends this access.</p></Card>;
}
function SandboxGuide({setup}:{setup:boolean}){
 return setup?<Card title="Connect your application"><ol><li>Complete merchant KYC and obtain separate Card payments approval. Website checkout also needs its own capability decision. Then open API Keys and create a sandbox integration key.</li><li>Keep the secret key on your application server. Never put it in browser code.</li><li>From your server, create a payment intent at POST /v1/payment_intents with an Idempotency-Key.</li><li>Confirm the intent with a separate stable command key. Processing is not success.</li><li>Check the current payment state or verify the signed webhook before marking an order paid. For website testing, send channel WEB_CHECKOUT; the backend checks both capabilities.</li></ol><div className="commerce-related"><Link className="btn" to="/developers?view=keys">Open API Keys</Link><Link className="btn" to="/developers?view=webhooks">Open Webhooks</Link></div></Card>:<Card title="Test payment scenarios"><p>This environment uses Zoiko’s own payment simulator. No real money moves and these keys do not work against Stripe or Razorpay.</p><dl className="kv"><dt>tok_sim_success</dt><dd>Simulated successful payment</dd><dt>tok_sim_decline</dt><dd>Simulated failed payment</dd><dt>tok_sim_requires_action</dt><dd>Requires test authentication</dd><dt>tok_sim_timeout_success</dt><dd>Uncertain initially; inquiry recovers success</dd></dl><p>Use Create Payment, then confirm from Transactions. Check the backend result before treating a test invoice as paid.</p></Card>;
}
function PaymentOverview({data}:{data:Record<string,unknown>}){
 const rows=(Array.isArray(data.items)?data.items:[]).filter((row):row is Record<string,unknown>=>Boolean(row)&&typeof row==='object'&&!Array.isArray(row)&&!['pi_demo_stage1','pi_negative_stage1'].includes(String((row as Record<string,unknown>).id)));
 return <div><p>Summary of the {rows.length} returned payment records, not full-history totals.</p><dl className="kv"><dt>Succeeded</dt><dd>{rows.filter(row=>row.status==='SUCCEEDED').length}</dd><dt>Awaiting confirmation</dt><dd>{rows.filter(row=>row.status==='REQUIRES_CONFIRMATION').length}</dd><dt>Failed</dt><dd>{rows.filter(row=>row.status==='FAILED').length}</dd></dl><Link className="btn" to="/payments">Open Transactions</Link></div>;
}
function DeveloperWorkbench({data}:{data:Record<string,unknown>}){
 const descriptor=data.provider_descriptor&&typeof data.provider_descriptor==='object'?data.provider_descriptor as Record<string,unknown>:{};
 const scenarios=Array.isArray(data.scenarios)?data.scenarios.filter((x):x is Record<string,unknown>=>Boolean(x)&&typeof x==='object'&&!Array.isArray(x)):[];
 const capabilities=Array.isArray(descriptor.capabilities)?descriptor.capabilities.filter((x):x is string=>typeof x==='string'):[];
 const label=(value:unknown)=>typeof value==='string'?value.replaceAll('_',' '):'Not supplied';
 return <div className="stack">
  <p>Use these simulator tokens when creating a sandbox payment. They are payment-method test tokens, not API secret keys. The expected outcomes below describe test scenarios, not completed transactions.</p>
  <dl className="kv"><dt>Provider</dt><dd>{String(data.provider??'Not supplied')} · {descriptor.simulated===true?'Simulated provider':'Simulation not confirmed'}</dd><dt>Environment</dt><dd>{String(data.mode??'Not supplied')} · {data.livemode===false?'Real-money mode disabled':'Check backend configuration'}</dd><dt>Provider version</dt><dd>{String(descriptor.version??'Not supplied')}</dd><dt>Capabilities</dt><dd>{capabilities.length?capabilities.map(label).join(', '):'None returned'}</dd></dl>
  <div className="row" style={{flexWrap:'wrap'}}><Link className="btn btn-primary" to="/payments?screen=ZP-BRW-004">Create test payment</Link><Link className="btn" to="/payments">Transactions</Link><Link className="btn" to="/developers?view=keys">API Keys</Link><Link className="btn" to="/developers?view=webhooks">Webhook Deliveries</Link></div>
  <p><strong>Stripe sandbox is not connected.</strong> These simulator tokens and Zoiko test keys work only with the local Zoiko API. They cannot be used in Stripe Checkout.</p><h3>How to test</h3><ol><li>Copy a token from the table and open Create test payment.</li><li>Enter an approved merchant ID, amount and invoice reference.</li><li>Create the intent, then open Transactions and confirm it.</li><li>Inspect its current status and timeline. Processing or an unknown result does not mean success.</li></ol>
  <h3>Payment test scenarios ({scenarios.length})</h3>
  {scenarios.length?<div className="table-wrap"><table className="table"><caption className="sr-only">Simulator scenarios returned by the sandbox backend</caption><thead><tr><th>Scenario</th><th>Test token</th><th>Expected simulated outcome</th><th>Transport behavior</th><th>Webhook behavior</th></tr></thead><tbody>{scenarios.map((scenario,index)=><tr key={String(scenario.id??index)}><td>{label(scenario.id)}</td><td><code style={{overflowWrap:'anywhere',userSelect:'all'}}>{String(scenario.token??'Not supplied')}</code></td><td>{label(scenario.outcome)}</td><td>{label(scenario.transport)}</td><td>{label(scenario.callback)}</td></tr>)}</tbody></table></div>:<EmptyState title="No test scenarios returned">Refresh the page or check the sandbox API.</EmptyState>}
  <details><summary>Inspect API response</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(data,null,2)}</pre></details>
 </div>;
}
function Records({data}:{data:Record<string,unknown>}){
 const list=Array.isArray(data.items)?data.items:undefined;
 if(list?.length===0)return <EmptyState title="No sandbox records">No records were returned for this authorized sandbox tenant.</EmptyState>;
 if(list){
  const rows=list.filter((row):row is Record<string,unknown>=>Boolean(row)&&typeof row==='object'&&!Array.isArray(row));
  const candidates=['id','event_id','code','name','status','outcome','type','event_type','label','amount_minor','debit_balance_minor','currency','merchant_id','owner','posted_at','at'];
  const columns=candidates.filter(column=>rows.some(row=>column in row)).slice(0,8);
  return <div className="table-wrap"><table className="table"><caption className="sr-only">Actual sandbox records returned by the backend</caption><thead><tr>{columns.map(column=><th key={column}>{column.replaceAll('_',' ')}</th>)}<th>Details</th></tr></thead><tbody>{rows.map((row,index)=><tr key={String(row.id??row.event_id??row.code??index)}>{columns.map(column=><td key={column}>{row[column]===null||row[column]===undefined?'—':typeof row[column]==='object'?JSON.stringify(row[column]):String(row[column])}</td>)}<td><details><summary>Inspect record</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:14,maxWidth:600}}>{JSON.stringify(row,null,2)}</pre></details></td></tr>)}</tbody></table></div>;
 }
 return <pre style={{padding:16,whiteSpace:'pre-wrap',overflowWrap:'anywhere',fontSize:14}}>{JSON.stringify(data,null,2)}</pre>;
}
function CreatedPayment({payment}:{payment:Record<string,unknown>}) {
 const waiting=payment.status==='REQUIRES_CONFIRMATION';
 const amount=typeof payment.amount_minor==='string'&&/^\d+$/.test(payment.amount_minor)&&payment.currency==='USD'?formatMoney(payment.amount_minor,'USD',{withCode:true}):'—';
 return <section className="payment-created" aria-label="Created payment summary">
  <div role="status"><h2>Payment intent created</h2><p>{waiting?'Creating an intent does not process or charge the payment. Check its current status in Transactions.':'Check the payment status below before taking another action.'}</p></div>
  <dl className="kv"><dt>Payment ID</dt><dd className="mono">{String(payment.id??'—')}</dd><dt>Status in creation reply</dt><dd>{waiting?'Awaiting confirmation':String(payment.status??'Unknown')}</dd><dt>Amount</dt><dd>{amount}</dd><dt>Invoice / reference</dt><dd>{String(payment.external_reference??'—')}</dd><dt>Merchant</dt><dd>{String(payment.merchant_id??'—')}</dd><dt>Environment</dt><dd>Sandbox · test money</dd></dl>
  <p>Next: open Transactions and check this Payment ID. If it is still awaiting confirmation, select the confirm action to submit the sandbox payment for processing.</p>
 </section>;
}
/** Financial command replies are never converted into a client-side success state. */
function CommandForm({kind,onDone}:{kind:string;onDone:()=>void}){
 const [id,setId]=useState(''),[amount,setAmount]=useState('4900'),[merchant,setMerchant]=useState(''),[reason,setReason]=useState(''),[scenario,setScenario]=useState('tok_sim_success'),[url,setUrl]=useState(''),[label,setLabel]=useState(''),[result,setResult]=useState<Record<string,unknown>>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[key,setKey]=useState(()=>crypto.randomUUID()),[payload,setPayload]=useState('{}');
 async function submit(e:FormEvent){e.preventDefault();setBusy(true);setError('');setResult(undefined);try{
  let path='',body:unknown={};let method='POST';
  if(kind==='create'){path='/v1/payment_intents';body={merchant_id:merchant,amount_minor:amount,currency:'USD',external_reference:reason,payment_method_token:scenario};}
  else if(kind==='refund'){path='/v1/refunds';body={payment_intent:id,amount_minor:amount,reason};}
  else if(['get-payment','timeline','settlement','operation'].includes(kind)){path=kind==='operation'?'/v1/operations/'+id:'/v1/payment_intents/'+id+(kind==='get-payment'?'':'/'+kind);method='GET';}
  else if(kind==='get-refund'){path='/v1/refunds/'+id;method='GET';}
  else if(kind==='key'){path='/v1/api_keys';body={label};}
  else if(kind==='revoke-key'){path='/v1/api_keys/'+id;method='DELETE';}
  else if(kind==='webhook'){path='/v1/webhook_endpoints';body={url};}
  else if(kind==='import-file'){path='/v1/finance/imports';body=JSON.parse(payload);}
  else if(kind==='create-batch'){path='/v1/finance/corex_batches';body={business_date:reason};}
  else if(kind==='approve-batch'||kind==='send-batch'){path='/v1/finance/corex_batches/'+id+'/'+(kind==='approve-batch'?'approve':'send');}
  else if(kind==='correction'){path='/v1/finance/corrections';body={journal_id:id,reason};}
  else if(kind==='approve-correction'){path='/v1/finance/corrections/'+id+'/approve';}
  else if(kind==='pause'||kind==='resume'){path='/v1/sandbox/execution_control';body={enabled:kind==='resume',reason};}
  else if(kind==='reconcile'){path='/v1/finance/reconcile';}
  else if(kind==='case'){path='/v1/cases/'+id+'/resolve';body={resolution:reason};}
  else if(kind==='claim'||kind==='resolve'){path='/v1/finance/exceptions/'+id+'/'+kind;body=kind==='resolve'?{resolution:reason}:{};}
  else if(kind==='confirm'||kind==='cancel'||kind==='complete_authentication'){path='/v1/payment_intents/'+id+'/'+kind;}
  else throw new Error('Unsupported command');
  const response=method==='GET'?await engine.get(path):await engine.command(method,path,body,key);setResult(response.data);onDone();
 }catch(failure){setError((failure as Error).message);}finally{setBusy(false);}}
 return <Card title={kind==='create'?'Payment details':'Sandbox action'}><form className="stack" onSubmit={e=>void submit(e)}>
  {['refund','get-refund','get-payment','timeline','settlement','operation','approve-batch','send-batch','correction','approve-correction','revoke-key','case','claim','resolve','confirm','cancel','complete_authentication'].includes(kind)&&<label className="field">Record ID<input className="input" value={id} onChange={e=>setId(e.target.value)} required /></label>}
  {kind==='create'&&<><label className="field">Merchant ID<input className="input" value={merchant} onChange={e=>setMerchant(e.target.value)} required /></label><label className="field">Simulator token<input className="input" value={scenario} onChange={e=>setScenario(e.target.value)} required /></label></>}
  {(kind==='create'||kind==='refund')&&<label className="field">Amount in USD minor units<input className="input" value={amount} onChange={e=>setAmount(e.target.value)} pattern="[0-9]+" required /></label>}
  {['create','refund','case','resolve','create-batch','correction','pause','resume'].includes(kind)&&<label className="field">{kind==='create'?'Invoice / external reference':kind==='create-batch'?'UTC business date (YYYY-MM-DD)':'Reason / resolution'}<input className="input" value={reason} onChange={e=>setReason(e.target.value)} required /></label>}
  {kind==='key'&&<label className="field">Key label<input className="input" value={label} onChange={e=>setLabel(e.target.value)} required /></label>}
  {kind==='webhook'&&<label className="field">Allowed webhook URL<input className="input" type="url" value={url} onChange={e=>setUrl(e.target.value)} required /></label>}
  {kind==='import-file'&&<label className="field">Settlement or bank file JSON<textarea className="input" rows={10} value={payload} onChange={e=>setPayload(e.target.value)} required /></label>}
  <p>{kind==='create'?'Retrying the same request reuses its payment. Select Start new payment before entering a different invoice.':'Retries retain the same idempotency key. Start a new command before changing a financial request.'}</p><div className="row"><button className="btn btn-primary" disabled={busy}>{busy?'Submitting…':kind==='create'?'Create sandbox payment':'Submit sandbox action'}</button><button type="button" className="btn" disabled={busy} onClick={()=>{setKey(crypto.randomUUID());setResult(undefined);setError('');if(kind==='create')setReason('');}}>{kind==='create'?'Start new payment':'Start new command'}</button></div>{error&&<p role="alert">{error}</p>}
 </form>{result&&(kind==='create'?<CreatedPayment payment={result} />:<><p role="status">Backend reply received. A PROCESSING or PENDING result is not payment success.</p>{('secret_key' in result || 'signing_secret' in result) && <p>Save the newly created secret securely on your server. It is shown once here.</p>}<Records data={result} /></>)}</Card>;
}
export function EngineWorkspace({item}:{item:NavItem}){
 const {session,version,capabilities,checking,connectionError,refresh}=useContext(EngineContext);const {search}=useLocation();const [tick,setTick]=useState(0),[action,setAction]=useState('');const view=viewFor(item,search);
 const {can}=useSession();
 const paymentWriter=can('area.payment_operations')&&['merchant_admin','merchant_developer','payops_approver'].includes(session.role??'');
 const merchantFinanceReadOnly=session.role==='merchant_finance';
 const connectionUnavailable=connectionError instanceof ApiError&&(connectionError.status===0||connectionError.status>=500);
 const checkout=item.key==='payments'&&new URLSearchParams(search).get('view')==='checkout';
 const creating=item.key==='payments'&&new URLSearchParams(search).get('screen')==='ZP-BRW-004';
 const dedicated=item.key==='finance'&&search.includes('view=refund-approvals')||item.key==='payments'||item.key==='routing'||item.key==='refunds'&&!search.includes('ZP-BRW-008');
 const res=useApi(session.connected&&!dedicated&&view.path?signal=>engine.get(view.path??'',signal):null,JSON.stringify({path:view.path,version,tick,tenant:session.tenant}),{refreshMs:item.key==='payments'&&view.path?5000:0});
 const guide=item.key==='developers'&&['setup','sandboxes'].includes(new URLSearchParams(search).get('view')??'');
 const dashboard=item.key==='overview'&&new URLSearchParams(search).get('view')!=='activity';
 const paymentsOverview=item.key==='payments'&&search.includes('view=overview');
 const transactions=item.key==='payments'&&Boolean(view.path)&&!creating&&!paymentsOverview;
 const actions=merchantFinanceReadOnly?[]:item.key==='payments'&&!paymentsOverview?['get-payment','timeline','settlement','operation','pause','resume']:item.key==='refunds'&&!search.includes('ZP-BRW-008')?['refund','get-refund']:item.key==='developers'&&search.includes('view=keys')?['key','revoke-key']:item.key==='developers'&&search.includes('view=webhooks')?['webhook']:item.key==='finance'?['import-file','reconcile','claim','resolve','correction','approve-correction','create-batch','approve-batch','send-batch']:item.key==='risk'&&view.path?['case']:[];
 return <div className={item.key==='payments'||item.key==='routing'||item.key==='refunds'&&!search.includes('ZP-BRW-008')?'commerce-workspace payment-product':'commerce-workspace'}><PageHead title={view.title} description={view.note} screen={<span className="badge">ZOIKO SIMULATOR · NO REAL MONEY</span>} />
 {item.key==='finance'&&session.role==='finance_approver'&&<Link className="btn" to="/finance?view=refund-approvals">Review refund approvals & adjustments</Link>}
 {(item.key==='payments'||item.key==='routing'||item.key==='refunds'&&!search.includes('ZP-BRW-008'))&&<PaymentNavigation writable={paymentWriter}/>}
 {checking?<Card>Checking your sandbox connection…</Card>:connectionError?<Card title={connectionUnavailable?"Sandbox service temporarily unavailable":"Payment workspace access unavailable"}><p>{connectionUnavailable?"You are signed in, but the sandbox backend is unavailable. Start the sandbox services, then retry. You do not need another sandbox login.":"Your console session could not access the payment workspace. Retry or ask your administrator to check your membership."}</p><button className="btn" onClick={refresh}>Retry connection</button></Card>:!session.connected?<ConnectionForm />:item.key==='merchants'?<Suspense fallback={<Card>Loading merchant workspace…</Card>}>{search.includes('ZP-BRW-002')?<MerchantOnboarding key={session.tenant+':'+session.subject} role={session.role} tenant={session.tenant} />:<MerchantDirectory key={session.tenant+':'+session.subject} />}</Suspense>:item.key==='partners'?<ProviderConnections />:item.key==='refunds'&&search.includes('ZP-BRW-008')?<DisputesWorkspace role={session.role} />:item.key==='settings'?<ConnectionSettings />:guide?<SandboxGuide setup={search.includes('view=setup')} />:item.key==='finance'&&search.includes('view=refund-approvals')?<RefundOperations role={session.role}/>:item.key==='routing'?<RoutingOperations role={session.role}/>:item.key==='refunds'?<RefundOperations role={session.role}/>:item.key==='payments'&&new URLSearchParams(search).get('view')==='links'?<PaymentLinks writable={paymentWriter}/>:creating?<PaymentCreation writable={paymentWriter}/>:item.key==='payments'&&!checkout&&new URLSearchParams(search).get('view')!=='recurring'?<PaymentRecords key={search} overview={paymentsOverview} writable={paymentWriter} role={session.role}/>:checkout?<CardCheckout key={session.tenant+':'+session.subject} readOnly={!paymentWriter} continuityScope={session.tenant+':'+session.subject}/>:creating&&!paymentWriter?<Card title="Read-only payment access"><p>Your role can inspect transactions but cannot create payments.</p><Link className="btn" to="/payments?view=transactions">Open transactions</Link></Card>:creating?<><CommandForm key={'create:'+session.tenant} kind="create" onDone={()=>undefined} /><Link className="btn" to="/payments">View transactions</Link></>:!view.path?<Card><EmptyState title="Backend service unavailable">{view.note ?? capabilities?.[item.key]} No fixture or simulated preview is substituted.</EmptyState></Card>:<>
  <Card title={paymentsOverview?"Payment overview":transactions?"Payment transactions":view.path==='/v1/sandbox'?"Sandbox tools & test scenarios":"Backend records"} actions={<><SourceBadge source={res.meta?.source} /><StaleIndicator stale={res.stale} loadedAt={res.loadedAt} onRefresh={res.refetch} /></>}>{res.error?<ErrorState error={res.error} onRetry={res.refetch} />:!res.data?<TableSkeleton />:transactions?<SandboxTransactions data={res.data} onRefresh={res.refetch} readOnly={res.loading||res.stale||!paymentWriter} />:paymentsOverview?<PaymentsOverview data={res.data} readOnly={!paymentWriter} />:dashboard?<PaymentOverview data={res.data} />:view.path==='/v1/sandbox'?<DeveloperWorkbench data={res.data} />:<Records data={res.data} />}</Card>
  {transactions?<details className="card"><summary style={{padding:16,cursor:'pointer'}}>Advanced sandbox tools</summary><div className="card-body stack"><label className="field">Advanced action<select className="select" value={action} onChange={e=>setAction(e.target.value)}><option value="">Select a diagnostic or control</option>{actions.map(name=><option key={name} value={name}>{name.replaceAll('_',' ')}</option>)}</select></label>{action&&<CommandForm key={action+session.tenant} kind={action} onDone={()=>setTick(v=>v+1)} />}</div></details>:<>{actions.length>0&&<label className="field">Action<select className="select" value={action} onChange={e=>setAction(e.target.value)}><option value="">Select an action</option>{actions.map(name=><option key={name} value={name}>{name.replaceAll('_',' ')}</option>)}</select></label>}{action&&<CommandForm key={action+session.tenant} kind={action} onDone={()=>setTick(v=>v+1)} />}</>}

 </>}
 {session.connected&&can('area.developers')&&<Link className="btn" to="/developers?view=setup">Sandbox API & setup</Link>}
 </div>;
}
