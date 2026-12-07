import { CalendarDays, Download, Plus, RefreshCw, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Card } from '../components/Card';
import { FieldDisplay, RecordDrawer, exportCsv } from '../components/ScreenView';
import { PaymentDrawer, Pagination } from '../components/payments';
import { EmptyState, ErrorState, SourceBadge, TableSkeleton } from '../components/States';
import { StatusBadge } from '../components/StatusBadge';
import { useApi, type ApiState } from '../hooks/useApi';
import { useDebounced } from '../hooks/ui';
import { useSession } from '../hooks/useSession';
import { LAYOUTS, type Column } from '../screens/config';
import { api } from '../services/api';
import { formatMoney, humanize } from '../services/format';
import type { FieldValue, RecordView } from '../types/api';
import '../styles/operations-workspaces.css';

type Metric = { label: string; value: ReactNode; hint: string; tone?: 'green' | 'red' };
export type OperationsKind = 'balances' | 'settlements' | 'payouts' | 'reconciliation' | 'exceptions' | 'fraud' | 'disputes' | 'onboarding' | 'policies' | 'refunds';
const C = (key: string, label: string, kind: Column['kind'] = 'text'): Column => ({ key, label, kind });
const CONFIG: Record<OperationsKind, { title: string; description: string; screen: string; columns?: Column[]; unavailableAction?: string; unavailableReason?: string }> = {
  balances: { title: 'Balances & Accounts', description: 'Sandbox account projections by currency. These examples are not bank-confirmed available funds.', screen: 'ZP-BRW-015', unavailableAction: 'Schedule a payout', unavailableReason: 'Payout scheduling needs an approved bank connector and verified funding. Review existing requests from Payouts.' },
  settlements: { title: 'Settlements', description: 'Provider statement batches, expected net amounts, and independent bank evidence.', screen: 'ZP-BRW-009', columns: [C('merchant','Merchant'), C('statementDate','Statement date'), C('expectedNet','Expected net','money'), C('settlementCurrency','Currency'), C('bankReceived','Bank received','money')] },
  payouts: { title: 'Payouts', description: 'Review sandbox payout requests. Approval remains separate from execution and bank settlement.', screen: 'ZP-BRW-010', columns: [C('approvalDeadline','Review deadline','date'), C('amount','Amount','money'), C('beneficiary','To account'), C('approvalStatus','Approval','status')], unavailableAction: 'Schedule a payout', unavailableReason: 'New payout scheduling is not connected. Existing request decisions remain available in each record.' },
  reconciliation: { title: 'Reconciliation', description: 'Compare provider statements and expected net positions with bank evidence. Open a batch to review differences.', screen: 'ZP-BRW-009', unavailableAction: 'Reconcile transactions', unavailableReason: 'The live reconciliation engine is not connected. Inspect sandbox statement evidence and use permitted batch review actions.' },
  exceptions: { title: 'Exceptions & Reviews', description: 'Scoped payment uncertainty and evidence conflicts that need a human investigation.', screen: 'ZP-BRW-011' },
  fraud: { title: 'Fraud & Risk', description: 'Review proposed sandbox rules. These drafts do not block, challenge, or approve live payments.', screen: 'ZP-BRW-016', unavailableAction: 'Add rule', unavailableReason: 'Rule authoring and publication are not connected. Existing examples are read-only drafts.' },
  disputes: { title: 'Disputes & Chargebacks', description: 'Review provider dispute evidence, linked payment references, and response deadlines.', screen: 'ZP-BRW-008', columns: [C('paymentId','Transaction','mono'), C('merchant','Merchant'), C('reasonCode','Reason'), C('amount','Amount','money'), C('deadline','Respond by')] },
  onboarding: { title: 'KYC / KYB & Onboarding', description: 'Review merchant applications and supporting business-verification evidence.', screen: 'ZP-BRW-002', columns: [C('merchant','Business'), C('country','Country'), C('documents','Documents'), C('missingProof','Missing proof'), C('riskFindings','Risk findings')], unavailableAction: 'Start onboarding', unavailableReason: 'New application intake is not connected. Review actions on existing sandbox applications are available in their details.' },
  policies: { title: 'Compliance & Policies', description: 'Inspect policy references and evidence gaps. Approval and acknowledgement require verified records.', screen: 'ZP-BRW-017' },
  refunds: { title: 'Refunds & Adjustments', description: 'Review sandbox refunds and pre-capture voids without changing the original payment history.', screen: 'ZP-BRW-008' },
};
function text(value: FieldValue | undefined) { return typeof value === 'string' || typeof value === 'number' ? String(value) : ''; }
function sum(rows: RecordView[], field: string, currency: string) {
  return rows.reduce((total, row) => { const v = row.fields[field];return v && typeof v === 'object' && !Array.isArray(v) && 'minor' in v && 'currency' in v && v.currency === currency && typeof v.minor === 'string' && /^-?\d+$/.test(v.minor) ? total + BigInt(v.minor) : total; }, 0n).toString();
}
export function WorkspaceMetrics({ items }: { items: Metric[] }) {
  return <div className="op-metrics">{items.map((item) => <article key={item.label} className="op-metric" data-tone={item.tone}><h2>{item.label}</h2><strong className="num">{item.value}</strong><p>{item.hint}</p></article>)}</div>;
}
function WorkspaceHeading({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  const { me } = useSession();
  return <header className="op-heading"><div><div className="op-title"><h1>{title}</h1><span className="op-env">{me?.environment === 'TEST' ? 'SANDBOX (TEST)' : 'LIVE'}</span></div><p>{description}</p></div>{children && <div className="op-heading-actions">{children}</div>}</header>;
}
function WorkspaceFooter({ source }: { source: Pick<ApiState<unknown>, 'loadedAt' | 'stale' | 'loading' | 'refetch'> }) {
  const { me } = useSession();
  return <footer className="op-footer"><p>Zoiko Pay · {me?.environment === 'TEST' ? 'Sandbox (Test) · Sample data only' : 'Live workspace'} · {source.loadedAt ? 'Loaded ' + new Date(source.loadedAt).toLocaleTimeString('en-GB',{timeZone:'UTC',hour12:false}) + ' UTC' : 'Waiting for data'}{source.stale && <strong> · Data is stale; refresh required</strong>}</p><button className="op-refresh" disabled={source.loading} onClick={source.refetch}><RefreshCw size={15} />{source.loading ? 'Refreshing…' : 'Refresh data'}</button></footer>;
}
function metricsFor(kind: OperationsKind, rows: RecordView[], currency: string): Metric[] {
  const n = (...states: string[]) => rows.filter((row) => states.includes(row.status)).length;
  const total = (field: string) => formatMoney(sum(rows,field,currency),currency);
  const scoped = 'Current scope · ' + currency;
  switch(kind) {
    case 'balances': return [{label:'Available (simulated)',value:total('available'),hint:scoped + ' · not bank-confirmed',tone:'green'},{label:'Pending (simulated)',value:total('pending'),hint:'Synthetic examples; not a funding guarantee'},{label:'Account records',value:rows.length,hint:new Set(rows.map(row=>row.fields.currency)).size+' currencies · no FX aggregation'}];
    case 'settlements': return [{label:'Bank received (test)',value:total('bankReceived'),hint:scoped,tone:'green'},{label:'Ready to close',value:n('READY_TO_CLOSE'),hint:'Independent period-close approval required'},{label:'Closed batches',value:n('CLOSED'),hint:'Current scoped statement records'}];
    case 'payouts': return [{label:'Ready for review',value:n('READY'),hint:'Readiness does not mean funds were sent'},{label:'Awaiting approval',value:n('REQUIRES_APPROVAL'),hint:'Independent reviewer and step-up may be required',tone:'red'},{label:'Payout records',value:rows.length,hint:'Current authorized scope'}];
    case 'reconciliation': return [{label:'Closed batches',value:n('CLOSED'),hint:'Current scoped records',tone:'green'},{label:'Exception batches',value:n('EXCEPTIONS'),hint:'Review supporting evidence',tone:'red'},{label:'Ready to close',value:n('READY_TO_CLOSE'),hint:'Review evidence before closing'},{label:'Residual',value:total('residual'),hint:scoped}];
    case 'exceptions': return [{label:'Open items',value:rows.filter(r=>r.status!=='RESOLVED').length,hint:'Scoped investigation cases',tone:'red'},{label:'High priority',value:rows.filter(r=>['P0','P1','HIGH'].includes(text(r.fields.priority))).length,hint:'Review the case controls'},{label:'Resolved',value:n('RESOLVED'),hint:'Evidence-backed disposition'}];
    case 'fraud': return [{label:'Fraud rate',value:'—',hint:'Fraud evaluation feed is not connected'},{label:'Blocked payments',value:'—',hint:'No live enforcement is asserted'},{label:'Rule drafts',value:n('DRAFT'),hint:'Read-only sandbox examples'},{label:'Enabled live rules',value:0,hint:'Rule publishing is not connected'}];
    case 'disputes': return [{label:'Dispute rate',value:'—',hint:'Aggregate dispute metrics are not connected'},{label:'Needs evidence',value:n('EVIDENCE_DUE'),hint:'Check the provider response deadline'},{label:'Open cases',value:n('OPEN'),hint:'Current scoped disputes',tone:'red'},{label:'Closed cases',value:n('WON','LOST','CLOSED'),hint:'Only evidenced outcomes count'}];
    case 'onboarding': return [{label:'Pending review',value:n('SUBMITTED','IN_REVIEW'),hint:'Awaiting an authorized decision',tone:'red'},{label:'Approved',value:n('APPROVED'),hint:'Application approval does not activate live payments',tone:'green'},{label:'Information requested',value:n('INFO_REQUESTED'),hint:'Additional evidence needed'}];
    case 'policies': return [];
    case 'refunds': return [{label:'Awaiting approval',value:n('REQUESTED'),hint:'Independent review may be required'},{label:'Approved requests',value:n('APPROVED'),hint:'Approval is not execution'},{label:'Completed (test)',value:n('SUCCEEDED'),hint:'Synthetic provider outcomes only'}];
  }
}

export function OperationsWorkspace({ kind }: { kind: OperationsKind }) {
  const config = CONFIG[kind];
  const { selection, can } = useSession();
  const [params,setParams] = useSearchParams();
  const [q,setQ] = useState('');const dq=useDebounced(q);
  const [status,setStatus] = useState('');
  const source=useApi((signal)=>api.screen(config.screen,{},signal),'operations-'+config.screen);
  const columns=config.columns ?? LAYOUTS[config.screen]?.columns ?? [];
  const rows=(source.data?.items ?? []).filter((row)=>
    (!selection.merchantId || !row.merchantId || row.merchantId===selection.merchantId) &&
    (!selection.legalEntityId || !row.legalEntityId || row.legalEntityId===selection.legalEntityId) &&
    (kind!=='disputes' || row.fields.caseType==='DISPUTE') && (kind!=='refunds' || row.fields.caseType!=='DISPUTE'));
  const filtered=rows.filter(row=>(!status || row.status===status) && (!dq || (row.id+' '+row.status+' '+JSON.stringify(row.fields)).toLowerCase().includes(dq.toLowerCase())));
  const statuses=[...new Set(rows.map(row=>row.status))].sort();
  const open=params.get('record') ?? undefined;
  const setOpen=(id?:string)=>setParams(previous=>{if(id)previous.set('record',id);else previous.delete('record');return previous;});
  const titleId=kind==='balances'?'Currency / account':kind==='fraud'?'Rule':kind==='policies'?'Policy':kind==='onboarding'?'Application':kind==='disputes'?'Dispute':kind==='payouts'?'Payout':kind==='exceptions'?'Item':'Statement';
  const notes: Partial<Record<OperationsKind,string>>={fraud:'No rules on this page are connected to the payment execution path.',policies:'Policy references and review dates are illustrative. No certification, signed approval, or personal acknowledgement is claimed.',balances:'Amounts are synthetic account examples. Different currencies are never added or converted into a single balance.'};
  return <div className="op-workspace"><WorkspaceHeading title={config.title} description={config.description}>
    {config.unavailableAction && <span className="op-unavailable-action"><button className="btn btn-primary" disabled title={config.unavailableReason}>{kind==='payouts'||kind==='balances'?<CalendarDays size={16}/>:<Plus size={16}/>} {config.unavailableAction}</button></span>}
    <button className="btn" disabled={!filtered.length} onClick={()=>exportCsv(config.screen,columns,filtered)}><Download size={16}/>{kind==='settlements'?'Download statement CSV':'Export CSV'}</button>
  </WorkspaceHeading>
  <div className="op-provenance"><SourceBadge source={source.meta?.source ?? 'fixture'}/><span>{notes[kind] ?? 'Sandbox decisions update development records only; no real money moves.'} {config.unavailableReason}</span></div>
  <WorkspaceMetrics items={source.data?metricsFor(kind,rows,selection.currency):[]} />
  <section className="op-list-card" aria-label={config.title+' records'}>
    <div className="op-toolbar"><div className="op-filters" role="group" aria-label="Filter by status"><button aria-pressed={status===''} onClick={()=>setStatus('')}>All <span>{rows.length}</span></button>{statuses.map(value=><button key={value} aria-pressed={status===value} onClick={()=>setStatus(value)}>{humanize(value)} <span>{rows.filter(row=>row.status===value).length}</span></button>)}</div><div className="search"><Search size={16} className="lead"/><input className="input" value={q} onChange={event=>setQ(event.target.value)} aria-label={'Filter '+config.title} placeholder="Filter by ID, name, currency…"/></div></div>
    {source.error?<ErrorState error={source.error} onRetry={source.refetch}/>:!source.data?<TableSkeleton rows={5}/>:!filtered.length?<EmptyState title="No matching records">Try another status, search, or workspace scope.</EmptyState>:<div className="table-wrap"><table className="table op-table"><caption className="sr-only">{config.title}. Select an identifier for evidence and permitted actions.</caption><thead><tr><th>{titleId}</th>{columns.map(column=><th key={column.key}>{column.label}</th>)}<th>Status</th></tr></thead><tbody>{filtered.map(row=><tr key={row.id}><td><button className="op-record-link" onClick={()=>setOpen(row.id)}>{kind==='balances'?text(row.fields.currency)+' · '+row.id:row.id}</button></td>{columns.map(column=><td key={column.key}><FieldDisplay value={row.fields[column.key]} kind={column.kind}/></td>)}<td><StatusBadge status={row.status}/></td></tr>)}</tbody></table></div>}
    <p className="op-table-note">Select an ID in the first column to inspect details and permitted actions. {filtered.length} visible records.</p>
  </section>
  {kind==='policies'&&<div className="op-bottom"><Card title="Compliance checks"><p>No independently verified sign-off feed is connected. Open a policy reference to inspect its evidence status.</p></Card><Card title="Release gates"><p>Production activation needs approved legal, provider, financial, security and operational evidence.</p>{can('area.qa_release')?<Link className="btn" to="/release">View gates</Link>:<p className="muted">Release-gate records are outside your current role.</p>}{can('area.risk_compliance')&&<Link className="op-secondary-link" to="/risk?screen=ZP-BRW-012">Review legal-cell eligibility</Link>}</Card></div>}
  <WorkspaceFooter source={source}/>
  {open&&<RecordDrawer key={config.screen+'/'+open} screenId={config.screen} id={open} onClose={()=>{setOpen();source.refetch();}}/>}
  </div>;
}

export function TransactionsWorkspace() {
  const {selection,can}=useSession();const [params,setParams]=useSearchParams();
  const [q,setQ]=useState('');const dq=useDebounced(q);const [status,setStatus]=useState('');const scopeKey=JSON.stringify(selection);const [pagination,setPagination]=useState({key:scopeKey,page:1});const page=pagination.key===scopeKey?pagination.page:1;const setPage=(next:number)=>setPagination({key:scopeKey,page:next});
  const query={q:dq||undefined,status:status?[status]:undefined,currency:selection.currency,merchantId:selection.merchantId||undefined,legalEntityId:selection.legalEntityId||undefined,page,pageSize:25};
  const data=useApi(can('payments.read')?(signal)=>api.payments(query,signal):null,'transactions-'+JSON.stringify(query));
  const kpis=useApi(can('overview.view')?(signal)=>api.kpis({period:'30d',currency:selection.currency,merchantId:selection.merchantId||undefined,legalEntityId:selection.legalEntityId||undefined},signal):null,'transactions-kpis-'+JSON.stringify(selection));
  const opened=params.get('payment');const open=(id?:string)=>setParams(previous=>{if(id)previous.set('payment',id);else previous.delete('payment');return previous;});
  const volume=kpis.data?.kpis.find(kpi=>kpi.key==='volume');const success=kpis.data?.kpis.find(kpi=>kpi.key==='success_rate');
  const records:RecordView[]=(data.data?.items??[]).map(payment=>({id:payment.id,status:payment.status,version:1,environment:payment.environment,isOwnRequest:false,updatedAt:payment.updatedAt,actions:[],fields:{merchant:payment.merchantName,method:payment.method?payment.method.brand+' ••'+payment.method.last4:'Restricted',amount:{minor:payment.amountMinor,currency:payment.currency},currency:payment.currency,createdAt:payment.createdAt}}));
  const columns=[C('merchant','Customer / Merchant'),C('method','Method'),C('amount','Amount','money'),C('currency','Currency'),C('createdAt','Date (UTC)','date')];
  return <div className="op-workspace"><WorkspaceHeading title="Transactions" description={'Search scoped payment intents in '+selection.currency+'. Select an ID for its lifecycle and evidence.'}>{can('area.payment_operations')&&<Link className="btn btn-primary" to="/payments?screen=ZP-BRW-004"><Plus size={16}/>Create payment</Link>}<button className="btn" disabled={!records.length} onClick={()=>exportCsv('transactions',columns,records)}><Download size={16}/>Export this page</button></WorkspaceHeading>
  <div className="op-provenance"><SourceBadge source={data.meta?.source??'fixture'}/><span>Transaction, capture, settlement, and bank receipt remain separate facts.</span></div>
  <WorkspaceMetrics items={[{label:'Payment volume (30 days)',value:volume?.restricted?'Restricted':volume?.value?formatMoney(volume.value,volume.currency??selection.currency):'—',hint:'Selected currency · current merchant scope',tone:'green'},{label:'Matching transactions',value:data.data?.total??'—',hint:'All records matching the current filters'},{label:'Success rate (30 days)',value:success?.value?success.value+'%':'—',hint:'Payment-intent outcomes; not bank settlement',tone:'green'},{label:'Reviews on this page',value:(data.data?.items??[]).filter(payment=>payment.risk?.outcome?.toLowerCase()==='review').length,hint:'Current page only'}]}/>
  <section className="op-list-card"><div className="op-toolbar"><div className="op-filters" role="group" aria-label="Filter transaction status">{['','SUCCEEDED','PROCESSING','REQUIRES_CAPTURE','FAILED','CANCELED'].map(value=><button key={value} aria-pressed={status===value} onClick={()=>{setStatus(value);setPage(1);}}>{value?humanize(value):'All'}</button>)}</div><div className="search"><Search size={16} className="lead"/><input className="input" aria-label="Filter Transactions" placeholder="Filter by ID or merchant…" value={q} onChange={event=>{setQ(event.target.value);setPage(1);}}/></div></div>
  {data.error?<ErrorState error={data.error} onRetry={data.refetch}/>:!can('payments.read')?<EmptyState title="Transactions are outside your role"/>:!data.data?<TableSkeleton rows={8}/>:!records.length?<EmptyState title="No matching transactions"/>:<div className="table-wrap"><table className="table op-table"><caption className="sr-only">Scoped transactions</caption><thead><tr><th>Transaction ID</th>{columns.map(column=><th key={column.key}>{column.label}</th>)}<th>Status</th></tr></thead><tbody>{records.map(row=><tr key={row.id}><td><button className="op-record-link" onClick={()=>open(row.id)}>{row.id}</button></td>{columns.map(column=><td key={column.key}><FieldDisplay value={row.fields[column.key]} kind={column.kind}/></td>)}<td><StatusBadge status={row.status}/></td></tr>)}</tbody></table></div>}
  {data.data&&<Pagination page={data.data.page} pageSize={data.data.pageSize} total={data.data.total} onPage={setPage}/>}</section><WorkspaceFooter source={{...data,refetch:()=>{data.refetch();kpis.refetch();}}}/>{opened&&<PaymentDrawer id={opened} onClose={()=>open()}/>}</div>;
}
