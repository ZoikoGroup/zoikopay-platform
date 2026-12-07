import { BookOpen, Box, FlaskConical, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Card, PageHead } from '../components/Card';
import { EmptyState, ErrorState, SourceBadge, StaleIndicator, TableSkeleton } from '../components/States';
import { useApi } from '../hooks/useApi';
import { useSession } from '../hooks/useSession';
import { api } from '../services/api';
import { formatDateTimeFull } from '../services/format';
import { Pagination } from '../components/payments';
import '../styles/commerce-workspaces.css';

type Tab = { id: string; label: string; description: string };
const catalogTabs: [Tab, ...Tab[]] = [
  { id: 'products', label: 'All products', description: 'Products describe what you sell; prices define the amount, currency and billing interval.' },
  { id: 'features', label: 'Features', description: 'Associate product features with customer entitlements once a catalog service is available.' },
  { id: 'coupons', label: 'Coupons', description: 'Discount amounts, validity and redemption limits require a dedicated discount service.' },
  { id: 'shipping', label: 'Shipping rates', description: 'Shipping charges and address rules are not configured for this workspace.' },
  { id: 'tax', label: 'Tax rates', description: 'Tax calculation needs approved jurisdiction rules and a connected tax service.' },
  { id: 'prices', label: 'Pricing tables', description: 'One-time and recurring prices will belong to the product catalog.' },
];
const billingTabs: [Tab, ...Tab[]] = [
  { id: 'overview', label: 'Overview', description: 'Customers, products and prices form the foundation for invoices and recurring billing.' },
  { id: 'invoices', label: 'Invoices', description: 'Invoice drafting, sending and payment tracking are not connected.' },
  { id: 'subscriptions', label: 'Subscriptions', description: 'Recurring billing needs schedules, customer consent, renewals and recovery policies.' },
  { id: 'simulations', label: 'Simulations', description: 'Billing test clocks and subscription simulations are not implemented. Payment simulation is available separately in the backend.' },
  { id: 'migrations', label: 'Migrations', description: 'Subscription import and migration tooling is not connected.' },
];
const extensionTabs: [Tab, ...Tab[]] = [
  { id: 'apps', label: 'Apps', description: 'Application registration, installation and scoped permissions are not implemented.' },
  { id: 'connect', label: 'Connected accounts', description: 'Merchant onboarding examples exist. Marketplace account creation, split payments and transfers are not connected.' },
  { id: 'treasury', label: 'Treasury', description: 'Bank accounts, top-ups, transfers and card issuing require authorized financial partners. These services are not connected.' },
  { id: 'tax', label: 'Tax', description: 'Tax registration, calculation, collection and reporting are not implemented.' },
  { id: 'profiles', label: 'Profiles', description: 'Customer payment profiles and saved payment methods are not connected.' },
];

/** Discovery views must not turn missing services into fictional operational tables. */
export function CommerceWorkspace({ kind }: { kind: 'catalog' | 'billing' | 'extensions' }) {
  const [params] = useSearchParams();
  const [filter, setFilter] = useState('all');
  const { can } = useSession();
  const tabs = kind === 'catalog' ? catalogTabs : kind === 'billing' ? billingTabs : extensionTabs;
  const active = tabs.find(t => t.id === params.get('view')) ?? tabs[0];
  const title = kind === 'catalog' ? 'Product Catalog' : kind === 'billing' ? 'Billing' : 'Apps & Extensions';
  return <div className="commerce-workspace">
    <PageHead title={title} screen={<span className="badge badge-dashed">Service not connected</span>} description={active.description} />
    <nav className="commerce-tabs" aria-label={`${title} views`}>{tabs.map(tab => <Link key={tab.id} to={`?view=${tab.id}`} aria-current={tab.id === active.id ? 'page' : undefined}>{tab.label}</Link>)}</nav>
    {kind === 'billing' && active.id === 'overview' ? <div className="commerce-cards">{billingTabs.slice(1,3).map(tab => <Card key={tab.id} title={tab.label} eyebrow="Not connected"><p>{tab.description}</p><Link className="btn" to={`?view=${tab.id}`}>Explore {tab.label.toLowerCase()}</Link></Card>)}</div> : <Card title={active.label}>
      {kind === 'catalog' && active.id === 'products' && <div className="commerce-filters" role="group" aria-label="Product status">{['all', 'active', 'archived'].map(value => <button type="button" className="btn btn-sm" aria-pressed={filter === value} onClick={() => setFilter(value)} key={value}>{value.charAt(0).toUpperCase() + value.slice(1)}</button>)}</div>}
      <EmptyState title={`${active.label === 'All products' ? 'Product catalog' : active.label} is not connected`}>No service records can be loaded here yet. Adding this page does not create products, issue invoices, start subscriptions or move money.</EmptyState>
    </Card>}
    <Card title="Related workspaces"><div className="commerce-related">
      {can('area.payment_operations') && <Link className="btn" to="/payments">Transactions</Link>}
      {can('area.merchants') && <Link className="btn" to="/merchants">Merchant onboarding</Link>}
      {can('area.finance') && <Link className="btn" to="/finance?view=balances">Balances & Accounts</Link>}
      {can('area.developers') && <Link className="btn" to="/developers?view=setup">Integration setup</Link>}
    </div></Card>
  </div>;
}

export function CustomersWorkspace() {
  const { selection } = useSession();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const query = { merchantId: selection.merchantId || undefined, legalEntityId: selection.legalEntityId || undefined, currency: selection.currency, page, pageSize: 25 };
  const res = useApi(signal => api.payments(query, signal), JSON.stringify(query));
  const rows = (res.data?.items ?? []).filter(p => `${p.customerEmailMasked} ${p.merchantName} ${p.id}`.toLowerCase().includes(q.toLowerCase()));
  return <div className="commerce-workspace"><PageHead title="Customers" description="Masked customer contacts from scoped console payment records. A dedicated customer directory is not connected." screen={<SourceBadge source={res.meta?.source} />} />
    <div className="banner"><BookOpen size={18} /><p>Each row represents a payment contact, not a unique customer. Saved payment methods, customer creation and lifetime balances are not available.</p></div>
    <Card title="Payment contacts" actions={<StaleIndicator stale={res.stale} loadedAt={res.loadedAt} onRefresh={res.refetch} />}>
      <label className="commerce-search"><Search size={17} /><input className="input" aria-label="Search payment contacts on this page" placeholder="Search masked email, merchant or payment on this page" value={q} onChange={e => setQ(e.target.value)} /></label>
      {res.error ? <ErrorState error={res.error} onRetry={res.refetch} /> : !res.data ? <TableSkeleton /> : rows.length === 0 ? <EmptyState title="No payment contacts on this page">Try another page, merchant scope or search.</EmptyState> : <div className="table-wrap"><table className="table"><caption className="sr-only">Masked contacts from payment records</caption><thead><tr><th>Masked email</th><th>Merchant</th><th>Payment</th><th>Created (UTC)</th></tr></thead><tbody>{rows.map(p => <tr key={p.id}><td>{p.customerEmailMasked}</td><td>{p.merchantName}</td><td><Link to={`/payments?payment=${encodeURIComponent(p.id)}`}>{p.id}</Link></td><td>{formatDateTimeFull(p.createdAt)}</td></tr>)}</tbody></table></div>}
      {res.data && <Pagination page={res.data.page} pageSize={res.data.pageSize} total={res.data.total} onPage={value => { setPage(value); setQ(''); }} />}
    </Card>
  </div>;
}

const developerTabs = [ ['workbench','Overview'], ['records','Example records'], ['keys','API Keys'], ['webhooks','Webhooks'], ['events','Events'], ['logs','Logs'], ['sandboxes','Sandbox Guide'], ['setup','Setup Guide'] ] as const;
export const developerViews = new Set<string>(developerTabs.map(([id]) => id));

export function DeveloperWorkbench({ view }: { view: string }) {
  const { can } = useSession();
  const active = developerTabs.find(([id]) => id === view) ?? developerTabs[0];
  return <div className="commerce-workspace"><PageHead title={view === 'workbench' ? 'Developer Workbench' : active[1]} description="Integration tools and their current connection status." />
    <nav className="commerce-tabs" aria-label="Developer tools">{developerTabs.map(([id,label]) => <Link to={`?view=${id}`} key={id} aria-current={active[0] === id ? 'page' : undefined}>{label}</Link>)}</nav>
    {view === 'keys' || view === 'webhooks' || view === 'records' ? <div className="banner"><FlaskConical size={18} /><p>This console shows development examples. Actual sandbox keys and webhook deliveries belong to the separate payment backend; this page cannot reveal or rotate those keys.</p></div> : view === 'events' || view === 'logs' ? <Card title={view === 'events' ? 'Payment event stream' : 'API request logs'}><EmptyState title="Backend feed not connected">The durable sandbox feed is not connected to this console. No sample event is presented as an actual API request or payment result.</EmptyState><div className="commerce-related">{can('area.audits') && <Link className="btn" to="/audits">View console audit trail</Link>}{can('overview.view') && <Link className="btn" to="/?view=activity">View console activity</Link>}</div></Card> : view === 'sandboxes' ? <Card title="Zoiko Pay local sandbox" eyebrow="Own simulator · No real money"><p>The payment backend supports test keys, deterministic payment scenarios, refunds, webhooks and synthetic reconciliation. This console uses a separate fixture data source.</p><dl className="kv"><dt>Test environments</dt><dd>One local pilot; additional sandbox provisioning is not connected.</dd><dt>Live processing</dt><dd>Disabled. A menu selection does not activate real payments.</dd><dt>Account switching</dt><dd>The merchant picker filters authorized console records; it does not create or switch tenants.</dd></dl><Link className="btn" to="?view=setup">Open setup guide</Link></Card> : view === 'setup' ? <Card title="Test integration checklist"><ol className="commerce-checklist"><li>Start the local sandbox using the repository runbook.</li><li>Generate private Zoiko test keys with <code>pnpm sandbox:keys</code>. Keep secret keys on the merchant server.</li><li>Create and confirm a payment intent with stable idempotency keys.</li><li>Verify the payment status or signed webhook before marking an invoice paid.</li><li>Run <code>pnpm sandbox:demo</code> to test refunds and synthetic reconciliation.</li></ol><p>Products, invoices, recurring billing and customer checkout need their own integrations. There is no hosted checkout, SDK package or multi-sandbox provisioning yet.</p></Card> : <div className="commerce-cards">{developerTabs.slice(1).map(([id,label]) => <Card key={id} title={label}><p>{['keys','webhooks','records'].includes(id) ? 'Console example records; payment backend connection pending.' : ['events','logs'].includes(id) ? 'Backend feed not connected.' : 'Read the current local testing workflow.'}</p><Link className="btn" to={`?view=${id}`}>Open {label.toLowerCase()}</Link></Card>)}</div>}
    <Card title="Documentation & tooling"><div className="commerce-related"><a className="btn" href="http://localhost:4100/openapi.json" target="_blank" rel="noreferrer"><Box size={16} />Local sandbox API contract</a></div><p>The contract link requires the local sandbox API on port 4100. Zoiko SDKs, browser payment components and an interactive CLI are not published; repository scripts provide the current test workflow.</p></Card>
  </div>;
}
