import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { MerchantOnboarding } from './MerchantOnboarding';
import { blankProfile, newPerson, type Profile } from './onboardingModel';
import { http, request } from '../services/http';
import {
  countries as countryCatalogueForTests,
  countryConfig as countryConfigForTests,
  countryRegistration as countryRegistrationForTests,
  countryTax as countryTaxForTests,
} from '../contracts/onboarding';
vi.mock('../services/http', async () => { const original = await vi.importActual<typeof import('../services/http')>('../services/http'); return { ...original, http: { get: vi.fn(), post: vi.fn() }, request: vi.fn() }; });
const id = '11111111-1111-4111-8111-111111111111';
let app: ReturnType<typeof fixture>;
function fixture() { return { id, version: 1, state: 'DRAFT', step: 'businessType', profile: blankProfile(), documents: [] as {
        id: string;
        slot: string;
        type: string;
        filename: string;
        scan: string;
        active: boolean;
    }[], requirements: [{ key: 'PAN:business', name: 'Business PAN', subject: 'business', types: ['PAN_CARD'], checks: ['PAN'], basis: 'IN_SANDBOX_ONBOARDING_1' }], issues: [{ path: 'pan', message: 'Enter PAN.' }], checks: [], decisions: [] }; }
function mount() { return render(<MemoryRouter><MerchantOnboarding /></MemoryRouter>); }
async function open(step = 'businessType') { app.step = step; mount(); fireEvent.click(await screen.findByRole('button', { name: 'Untitled draft · DRAFT' })); await screen.findByRole('main'); }
beforeEach(() => { vi.resetAllMocks(); app = fixture(); vi.spyOn(window, 'confirm').mockReturnValue(true); vi.mocked(http.get).mockImplementation(async (path) => ({ data: path.includes('/registration?') ? {openApplication:['DRAFT','INFORMATION_REQUIRED'].includes(app.state)?{id,legalName:app.profile.legalName,state:app.state,version:app.version}:null,businessName:''} : path.endsWith('/options') ? { terms: 'ZOIKO_SANDBOX_TERMS_1', policy: 'IN_SANDBOX_ONBOARDING_1', tenantIds: ['ten_fictional'], entityTypes: ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'], reviewer: false, databaseConfigured: true, extras: [{ id: 'fraud', status: 'UNAVAILABLE', reason: 'No approved fraud plans configured.' }] } : path.includes('/security') ? { confirmed: false, methods: [], accountUrl: 'https://idp.example.test/account/' } : path.includes('/applications/') ? structuredClone(app) : [{ id, legalName: app.profile.legalName, state: app.state, version: app.version }], meta: {} } as never)); vi.mocked(request).mockImplementation(async (_method, path, body) => { const b = body as {
    version: number;
    profile: Profile;
    step: string;
    slot: string;
    type: string;
    filename: string;
}; expect(b.version).toBe(app.version); if (path.includes('/save'))
    app = { ...app, version: app.version + 1, profile: b.profile, step: b.step };
else if (path.includes('/upload'))
    app = { ...app, version: app.version + 1, documents: [{ id: 'doc_fixture', slot: b.slot, type: b.type, filename: b.filename, scan: 'CLEAN', active: true }] }; return { data: structuredClone(app), meta: {} } as never; }); });
describe('actual merchant onboarding component with explicit fictional API fixtures', () => {
    it('shows business structure for the default unregistered business', async () => { await open(); const section = screen.getByRole('region', { name: 'Business structure' }); expect(within(section).getAllByRole('button')).toHaveLength(4); expect(within(section).getByRole('button', { name: 'Single-member LLC' })).toBeEnabled(); });
    it('shows structures below business types on the same page for registered businesses', async () => { app.profile.entity = 'COMPANY'; await open(); const section = screen.getByRole('region', { name: 'Business structure' }); expect(within(section).getByRole('button', { name: 'Partnership' })).toBeVisible(); expect(within(section).getByRole('button', { name: /^Single-member LLC/ })).toBeEnabled(); fireEvent.click(within(section).getByRole('button', { name: 'Partnership' })); expect(within(section).getByRole('button', { name: 'Partnership' })).toHaveAttribute('aria-pressed', 'true'); expect(screen.getByRole('heading', { name: 'Set up your business profile' })).toBeVisible(); });
    it('shows selectable LLC draft cards without changing existing entity values until selected', async () => { app.profile.entity = 'COMPANY'; await open('businessStructure'); expect(screen.getByRole('button', { name: /^Single-member LLC/ })).toBeEnabled(); expect(screen.getByRole('button', { name: /^Multi-member LLC/ })).toBeEnabled(); expect(screen.getByRole('button', { name: 'Private corporation' })).toHaveAttribute('aria-pressed', 'true'); expect(app.profile.entity).toBe('COMPANY'); });
    it.each(['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'] as const)('preserves existing %s drafts without marking verification passed', async entity => { app.profile.entity = entity; await open('businessStructure'); expect(app.profile.entity).toBe(entity); expect(screen.queryByText('Verified', { exact: true })).toBeNull(); expect(screen.getByRole('button', { name:'Single-member LLC' })).toBeEnabled(); });
    it('saves edits through the API and resumes the saved substep after remount', async () => { app.step = 'tax'; const view = mount(); fireEvent.click(await screen.findByRole('button', { name: 'Untitled draft · DRAFT' })); const name = await screen.findByLabelText('Legal business name *'); fireEvent.change(name, { target: { value: 'Fictional Shoes' } }); fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); await waitFor(() => expect(app.profile.legalName).toBe('Fictional Shoes')); expect(app.step).toBe('tax'); view.unmount(); mount(); fireEvent.click(await screen.findByRole('button', { name: 'Fictional Shoes · DRAFT' })); expect(await screen.findByLabelText('Legal business name *')).toHaveValue('Fictional Shoes'); });
    it('opens one document requirement and returns to its checklist after an upload', async () => { await open('documents'); fireEvent.click(await screen.findByRole('button', { name: /Business PAN.*Missing/ })); expect(screen.getByLabelText('Document type')).toHaveValue('PAN_CARD'); expect(within(screen.getByLabelText('Document type')).getAllByRole('option')).toHaveLength(1); fireEvent.click(screen.getByRole('checkbox', { name: /approved fictional sandbox evidence/ })); const bytes = new Uint8Array([137, 80, 78, 71]); const file = new File([bytes], 'fictional-pan.png', { type: 'image/png' }); Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer }); fireEvent.change(screen.getByLabelText('Upload Document'), { target: { files: [file] } }); expect(await screen.findByRole('button', { name: /Business PAN.*fictional-pan.png.*Uploaded/ })).toBeVisible(); expect(screen.queryByLabelText('Upload Document')).toBeNull(); expect(app.documents[0]?.type).toBe('PAN_CARD'); });
    it('retains entered fields after a failed save', async () => { await open('tax'); const input = await screen.findByLabelText('Legal business name *'); fireEvent.change(input, { target: { value: 'Fictional retained edit' } }); vi.mocked(request).mockRejectedValue(new Error('Offline — retry')); fireEvent.click(screen.getByRole('button', { name: 'Save draft' })); expect(await screen.findByRole('alert')).toHaveTextContent('Offline'); expect(input).toHaveValue('Fictional retained edit'); });
    it('leaves security continuation blocked until the server confirms a strong credential', async () => { await open(); fireEvent.click(screen.getByText('Secure your account', { selector: 'summary' })); fireEvent.click(screen.getByRole('button', { name: 'Secure your account' })); await screen.findByRole('heading', { name: 'Protect your Zoiko Pay account' }); expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(); fireEvent.click(screen.getByRole('button', { name: 'Check account security' })); expect(await screen.findByText('Set up a two-step authentication method to continue.')).toBeVisible(); expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(); });
    it('keeps unavailable paid extras outside required onboarding and blocks incomplete submission', async () => { await open(); expect(screen.getByRole('button', {name:'Fraud protection'})).toBeInTheDocument(); fireEvent.click(screen.getByText('Review and submit', { selector: 'summary' })); fireEvent.click(screen.getByRole('button', { name: 'Review and submit' })); expect(await screen.findByRole('button', { name: 'Agree and submit' })).toBeDisabled(); expect(screen.queryByLabelText('Upload Document')).toBeNull(); });
});

it('searches the existing category catalogue without inventing eligibility', async () => {
    await open(); fireEvent.click(screen.getByRole('button', { name: 'Products or services' }));
    const search = await screen.findByLabelText('Search business categories'); fireEvent.click(search.closest('details')!.querySelector('summary')!); fireEvent.change(search, { target: { value: 'software' } });
    expect(screen.getByRole('button', { name: 'Software' })).toBeVisible(); expect(screen.queryByRole('button', { name: 'Clothing and accessories' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Regulated activities' })).toBeNull();
});
it('lets the owner confirm simulated TEST micro-deposits on the status page', async () => {
    app.state = 'VERIFICATION_PENDING';
    Object.assign(app, { microDeposits: { id: 'd1', amounts: [32, 45], accountLast4: '6789', attempts: 0, simulated: true } });
    vi.mocked(request).mockResolvedValue({ data: structuredClone(app), meta: {} } as never);
    mount(); fireEvent.click(await screen.findByRole('button', { name: 'Untitled draft · VERIFICATION PENDING' }));
    expect(await screen.findByRole('heading', { name: 'Confirm your bank account' })).toBeVisible();
    expect(screen.getByTestId('simulated-statement')).toHaveTextContent('ZOIKOPAY VERIFY $0.32');
    fireEvent.change(screen.getByLabelText(/First deposit/), { target: { value: '0.45' } });
    fireEvent.change(screen.getByLabelText(/Second deposit/), { target: { value: '0.32' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deposits' }));
    await waitFor(() => expect(request).toHaveBeenCalledWith('POST', expect.stringContaining('/deposits_confirm'), { version: 1, amounts: [45, 32] }, undefined, expect.anything()));
});
it('keeps unavailable hosted verification disabled for submitted applications', async () => {
    app.state = 'VERIFICATION_PENDING'; const original = vi.mocked(http.get).getMockImplementation();
    vi.mocked(http.get).mockImplementation(async path => path.includes('/providers?') ? { data: { configured: false, biometricCapture: false, reason: 'Authorised provider access unavailable.' }, meta: {} } as never : original!(path));
    mount(); fireEvent.click(await screen.findByRole('button', { name: 'Untitled draft · VERIFICATION PENDING' }));
    expect(await screen.findByText('Authorised provider access unavailable.')).toBeVisible(); expect(screen.queryByRole('button', { name: 'Start secure verification' })).toBeNull();
});
it('requires separate hosted and biometric consent before capture', async () => {
    app.state = 'VERIFICATION_PENDING'; const original = vi.mocked(http.get).getMockImplementation();
    vi.mocked(http.get).mockImplementation(async path => path.includes('/providers?') ? { data: { configured: true, biometricCapture: true, reason: 'Fictional provider contract fixture only.' }, meta: {} } as never : original!(path));
    vi.mocked(request).mockResolvedValue({ data: { state: 'CAPTURE_REQUIRED', url: 'https://in.sumsub.com/websdk/p/fictional' }, meta: {} } as never);
    mount(); fireEvent.click(await screen.findByRole('button', { name: 'Untitled draft · VERIFICATION PENDING' }));
    const button = await screen.findByRole('button', { name: 'Start secure verification' }); expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I consent to this authorised hosted sandbox session/ })); expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I separately consent/ })); expect(button).toBeEnabled(); fireEvent.click(button);
    expect(await screen.findByRole('link', { name: 'Continue secure verification' })).toHaveAttribute('href', 'https://in.sumsub.com/websdk/p/fictional');
    expect(screen.getByText('Hosted completion is not merchant approval. Missing checks and independent review still apply.')).toBeVisible();
});
it('rejects multiple dropped files with an actionable message', async () => {
    await open('documents'); fireEvent.click(await screen.findByRole('button', { name: /Business PAN.*Missing/ }));
    fireEvent.drop(screen.getByRole('group', { name: 'Document upload area' }), { dataTransfer: { files: [new File(['fictional'], 'a.pdf', { type: 'application/pdf' }), new File(['fictional'], 'b.pdf', { type: 'application/pdf' })] } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose one document at a time.');
});

it('shows Public details as saved before the support email, which is asked on Review and submit', async () => {
  app.profile = { ...blankProfile(), country: 'IN', entity: 'COMPANY', support: { email: '', phone: '+919800000001', website: '', address: { line1: 'Fictional street 1', line2: '', city: 'Mumbai', region: 'Maharashtra', postal: '400001' }, showPhone: false } };
  await open('descriptor');
  expect(document.getElementById('onboarding-nav-public')).toHaveTextContent('Details saved');
});
it('takes the support email issue on Review and submit to the email field on the same page', async () => {
  app.issues = [{ path: 'support.email', message: 'Enter customer support email.' }];
  await open('review');
  fireEvent.click(await screen.findByRole('button', { name: 'Enter customer support email.' }));
  expect(document.activeElement).toBe(document.querySelector('input[name="support.email"]'));
  expect(app.step).toBe('review');
});
it('opens the owner details when Continue finds a missing PAN or role inside them', async () => {
  app.profile = { ...blankProfile(), country: 'IN', entity: 'COMPANY', people: [{ ...newPerson(), name: 'Fictional Person', roles: ['REPRESENTATIVE'] }] };
  await open('owners');
  const details = document.querySelector<HTMLDetailsElement>('.onboarding-owner-details');
  expect(details?.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(await screen.findByText('Add the directors.')).toBeVisible();
  expect(details?.open).toBe(true);
  expect(screen.getByRole('textbox', { name: /^Personal PAN/ })).toHaveAttribute('aria-invalid', 'true');
});
it('keeps owner validation expansion and its errors reachable with the keyboard', async () => {
    const user = userEvent.setup();
    app.profile = { ...blankProfile(), country: 'IN', entity: 'COMPANY', people: [{ ...newPerson(), name: 'Fictional Person', roles: ['REPRESENTATIVE'] }] };
    await open('owners');
    const next = screen.getByRole('button', { name: 'Continue' });
    next.focus();
    await user.keyboard('{Enter}');
    const details = document.querySelector<HTMLDetailsElement>('.onboarding-owner-details');
    expect(details?.open).toBe(true);
    const pan = screen.getByRole('textbox', { name: /^Personal PAN/ });
    expect(pan).toBeVisible();
    expect(pan).toHaveAttribute('aria-invalid', 'true');
    const errorId = pan.getAttribute('aria-describedby');
    expect(errorId).toBeTruthy();
    expect(document.getElementById((errorId ?? '').split(' ').find(id => id.endsWith('-error')) ?? '')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    pan.focus(); await user.keyboard('ABCPV1234D');
    expect(pan).toHaveValue('ABCPV1234D');
});
it('blocks Continue with field-level errors but allows saving an incomplete draft', async () => {
    await open('tax');
    await screen.findByRole('heading',{name:'Business tax records'});fireEvent.click(screen.getByRole('button',{name:'Continue'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter PAN');expect(screen.getByRole('textbox', {name:/^PAN\s*\*$/})).toHaveAttribute('aria-invalid','true');
    expect(screen.getByRole('heading',{name:'Business tax records'})).toBeVisible();fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(app.step).toBe('tax'));
});
it('separates bank details and retains requested payment choices on save',async()=>{
    await open('bank');expect(await screen.findByLabelText('Account holder *')).toBeVisible();expect(screen.queryByLabelText('Customer support email *')).toBeNull();
    fireEvent.change(screen.getByLabelText('Account holder *'),{target:{value:'Fictional Business'}});fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(app.profile.bank.holder).toBe('Fictional Business'));
    fireEvent.click(screen.getByRole('button',{name:'Products or services'}));fireEvent.click(await screen.findByRole('checkbox',{name:'Credit and debit cards'}));fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(app.profile.capabilities).toEqual(['CARD_PAYMENTS']));
});
it('persists the destination step before Continue completes',async()=>{
    await open();fireEvent.click(screen.getByRole('button',{name:'Continue'}));await screen.findByRole('heading',{name:'Business tax records'});expect(app.step).toBe('tax');
});

it('shows a simple registration entry for a new customer, without empty application controls', async () => {
    const previous=vi.mocked(http.get).getMockImplementation()!;
    vi.mocked(http.get).mockImplementation(async (path, ...args) => path.includes('/registration?') ? ({data:{openApplication:null,businessName:''},meta:{}} as never) : path.includes('application-queue') || path.includes('/applications?') ? ({data:[],meta:{}} as never) : previous(path,...args));
    mount(); await screen.findByRole('heading',{name:'Register your business'});
    await waitFor(()=>expect(screen.getByRole('button',{name:'Register your business'})).toBeEnabled());
    expect(screen.queryByLabelText('Search loaded applications')).toBeNull();
    expect(screen.queryByRole('button',{name:'Previous applications'})).toBeNull();
});
it('keeps registration unavailable without a database and does not fetch or fabricate applications', async () => {
    vi.mocked(http.get).mockResolvedValue({data:{tenantIds:['ten_fictional'],reviewer:false,databaseConfigured:false},meta:{}} as never);
    mount(); await screen.findByText(/Business registration is temporarily unavailable/);
    expect(screen.getByRole('button',{name:'Register your business'})).toBeDisabled();
    expect(vi.mocked(http.get).mock.calls.every(([p])=>p.endsWith('/options'))).toBe(true);
    expect(request).not.toHaveBeenCalled();
});

it('shows the six reference business labels and an unavailable extras stage', async () => {
 await open();
 const nav = screen.getByRole('navigation', { name: 'Registration progress' });
 for (const name of ['Business type','Business details','Account representative','Products or services','Public details','Statement descriptor']) expect(within(nav).getByRole('button',{name})).toBeVisible();
 const extras = within(nav).getByText('Add extras', {selector:'summary'}); expect(extras).toBeVisible(); fireEvent.click(extras); expect(within(nav).queryByText('Optional services are not connected.')).not.toBeInTheDocument();
 expect(within(nav).queryByRole('button',{name:'Tax details'})).toBeNull();
});

it.each([['US','Employer Identification Number (EIN)','12-3456789'],['GB','Unique Taxpayer Reference (UTR)','1234567890'],['CA','Business number (BN)','123456789'],['DE','Tax number (Steuernummer)','FICTIONAL-TAX'],['AQ','Business tax identification number','FICTIONAL-TAX']])('saves and resumes %s tax identifiers separately from PAN',async (country,label,value)=>{
 app.profile.country=country; await open('tax');
 expect(screen.queryByLabelText(/^PAN/)).toBeNull();
 fireEvent.change(screen.getByLabelText(label+' (Optional)'),{target:{value}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.taxIdentifiers?.[country]).toBe(value));
 expect(app.profile.pan).toBe('');
 cleanup(); await open('tax'); expect(screen.getByLabelText(label+' (Optional)')).toHaveValue(value);
 // US and GB accept TEST submissions, so the draft-only notice is only for countries that cannot submit yet.
 if (['US','GB'].includes(country)) expect(screen.queryByText(/Draft only/)).toBeNull(); else expect(screen.getByText(/Draft only/)).toBeVisible();
});

/** Types into the Business location box and clicks the named country in its list. */
function pickCountry(name: string|RegExp, typed = typeof name === 'string' ? name : '') {
 const location = screen.getByRole('combobox', { name: 'Business location' });
 fireEvent.focus(location); fireEvent.change(location, { target: { value: typed } });
 fireEvent.click(within(screen.getByRole('listbox', { name: 'Business location' })).getByRole('option', { name: typeof name === 'string' ? new RegExp(`\\s${name}$`) : name }));
 return location;
}

it('lets the business country be typed into the Business location box or picked from its list',async()=>{
 await open(); const location=screen.getByRole('combobox',{name:'Business location'});
 expect(location).toHaveValue('🇮🇳 India');
 fireEvent.focus(location); fireEvent.change(location,{target:{value:'usa'}});
 expect(within(screen.getByRole('listbox',{name:'Business location'})).getAllByRole('option')[0]).toHaveTextContent('United States');
 fireEvent.keyDown(location,{key:'Enter'});
 expect(location).toHaveValue('🇺🇸 United States'); expect(screen.queryByRole('listbox')).toBeNull();
 pickCountry(/United Kingdom/, 'uk');
 expect(location).toHaveValue('🇬🇧 United Kingdom');
 fireEvent.focus(location); fireEvent.change(location,{target:{value:'zzzz'}}); expect(screen.getByText(/No country matches/)).toBeVisible();
 fireEvent.keyDown(location,{key:'Escape'}); expect(location).toHaveValue('🇬🇧 United Kingdom');
});

it('offers all countries and continues to a country-specific tax draft',async()=>{
 await open(); fireEvent.focus(screen.getByRole('combobox',{name:'Business location'})); expect(within(screen.getByRole('listbox',{name:'Business location'})).getAllByRole('option')).toHaveLength(249);
 pickCountry('United States');fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 expect(await screen.findByRole('heading',{name:'Business tax records'})).toBeVisible();
 expect(screen.getByLabelText('Employer Identification Number (EIN) (Optional)')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 expect(await screen.findByRole('heading',{name:'Your business at a glance'})).toBeVisible();expect(app.step).toBe('business');expect(app.profile.country).toBe('US');
});

it.each([['Single-member LLC','SINGLE_MEMBER_LLC'],['Multi-member LLC','MULTI_MEMBER_LLC'],['Partnership','PARTNERSHIP'],['Private corporation','PRIVATE_CORPORATION']])('selects, saves and resumes %s',async(name,value)=>{
 await open();fireEvent.click(screen.getByRole('button',{name}));
 expect(screen.getByRole('button',{name})).toHaveAttribute('aria-pressed','true');
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));await waitFor(()=>expect(app.profile.businessStructure).toBe(value));
 cleanup();await open();expect(screen.getByRole('button',{name})).toHaveAttribute('aria-pressed','true');
});

it('does not mark empty global draft steps complete', async () => { app.profile.country = 'US'; await open(); for (const label of ['Business details','Account representative','Products or services','Public details','Statement descriptor']) { expect(screen.getByRole('button',{name:label}).closest('.onboarding-nav-item')).toHaveAttribute('data-complete','false'); } });
it('does not show default business type as completed on an empty draft', async () => { await open('business'); expect(screen.getByRole('button',{name:'Business type'}).closest('.onboarding-nav-item')).toHaveAttribute('data-complete','false'); expect(screen.getByRole('heading',{name:'Business address'})).toBeVisible(); expect(screen.getByText(/The physical location where you operate/)).toBeVisible(); });

it('renders compact representative details with reference guidance and preserves saved fields', async () => { app.profile.people[0]!.name='Fictional Representative'; await open('representative'); expect(screen.getByText(/This form must be filled out by someone/)).toBeVisible(); expect(screen.getByLabelText('Legal first name')).toHaveValue('Fictional Representative'); expect(screen.getByLabelText('Email address *')).toBeVisible(); expect(screen.getByRole('heading',{name:'Home address'})).toBeVisible(); expect(screen.getByRole('main')).toHaveClass('onboarding-representative'); });

it('keeps home address before phone and retains country-specific identity requirements', async () => {
 await open('representative');
 const home=screen.getByRole('heading',{name:'Home address'});
 const phone=screen.getByLabelText('Phone number');
 expect(home.compareDocumentPosition(phone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(screen.queryByLabelText('Personal PAN *')).toBeNull();
 expect(screen.queryByText('Last 4 digits of Social Security number or ITIN')).toBeNull();
});

it('blocks unsupported country submission even with no returned field issues',async()=>{
 app.profile.country='CA';app.issues=[];await open('review');
 expect(screen.getByRole('button',{name:'Agree and submit'})).toBeDisabled();
 expect(screen.getByText(/Your draft is saved. Submission is unavailable/)).toBeVisible();
});

it('saves and resumes separate representative name inputs without losing legacy names',async()=>{
 app.profile.people[0]!.name='Fictional Existing Full Name';await open('representative');
 expect(screen.getByLabelText('Legal first name')).toHaveValue('Fictional Existing Full Name');
 expect(screen.getByLabelText('Legal last name')).toHaveValue('');
 fireEvent.change(screen.getByLabelText('Legal first name'),{target:{value:'Fictional First'}});
 fireEvent.change(screen.getByLabelText('Legal last name'),{target:{value:'Test Family'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.people[0]!.name).toBe('Fictional First Test Family'));
 cleanup();await open('representative');
 expect(screen.getByLabelText('Legal first name')).toHaveValue('Fictional First');
 expect(screen.getByLabelText('Legal last name')).toHaveValue('Test Family');
});

it('keeps owner management and required identity fields in Business owners',async()=>{
 await open('representative');
 for(const name of ['Add owner or signatory','Remove person','Use business address if also home address'])expect(screen.queryByRole('button',{name})).toBeNull();
 expect(screen.queryByLabelText('Ownership %')).toBeNull();
 cleanup();await open('owners');
 expect(screen.getByRole('heading',{name:'People behind your business'})).toBeVisible();
 expect(screen.getByLabelText('Government-issued ID number *')).toHaveAttribute('type','password');
 expect(screen.getByRole('button',{name:'Upload an ID document instead'})).toBeVisible();
 fireEvent.click(screen.getByText('Required owner details'));
 expect(screen.getByLabelText('Personal PAN *')).toBeVisible();
 expect(screen.getByLabelText('Ownership %')).toBeVisible();
 expect(screen.getByRole('button',{name:'Add owner or signatory'})).toBeVisible();
});

it.each([['US','ABA routing number'],['GB','Sort Code'],['CA','Institution number']])('renders %s routing instead of IFSC and saves bank metadata',async(country,label)=>{
 app.profile.country=country;await open('bank');
 expect(screen.queryByLabelText('IFSC *')).toBeNull();
 expect(screen.getByLabelText(label+' *')).toBeVisible();
 fireEvent.change(screen.getByLabelText('Bank name (Optional)'),{target:{value:'Fictional global bank'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.bank.name).toBe('Fictional global bank'));
 expect(app.profile.bank.routingCountry).toBe(country);
});

it.each([['AU','BSB number','062-001','bsb'],['JP','Financial institution code (金融機関コード)','9900','bankCode']])('saves and resumes %s local routing from the country registry',async(country,label,value,key)=>{
 app.profile.country=country;await open('bank');
 expect(screen.queryByLabelText('IFSC *')).toBeNull();
 fireEvent.change(screen.getByLabelText(label+' *'),{target:{value}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.bank.local?.[key]).toBe(value));
 cleanup();await open('bank');expect(screen.getByLabelText(label+' *')).toHaveValue(value);
});

it('updates owner identity choices from their residence country without deleting saved identity data',async()=>{
 app.profile.country='GB';await open('owners');
 fireEvent.click(screen.getByText('Required owner details'));
 fireEvent.change(screen.getByLabelText('Country of residence'),{target:{value:'US'}});
 expect(within(screen.getByLabelText('Identity document type')).queryByRole('option',{name:'Voter ID'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.people[0]?.residenceCountry).toBe('US'));
});

it('offers compact searchable product categories and persists the existing category values',async()=>{
 await open('products');
 fireEvent.click(screen.getByText('Choose an option',{selector:'summary'}));
 fireEvent.change(screen.getByLabelText('Search business categories'),{target:{value:'cloth'}});
 fireEvent.click(screen.getByRole('button',{name:'Clothing and accessories'}));
 expect(screen.getByText('Clothing and accessories').closest('details')).not.toHaveAttribute('open');
 fireEvent.change(screen.getByLabelText(/Description/),{target:{value:'Fictional clothing sales'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.category).toBe('CLOTHING'));
 expect(app.profile.description).toBe('Fictional clothing sales');
 fireEvent.click(screen.getByText('Payment options and business declarations'));
 expect(screen.getByLabelText('Credit and debit cards')).toBeVisible();
});

it('groups category choices beneath the reference headings',async()=>{
 await open('products');
 fireEvent.click(screen.getByText('Choose an option',{selector:'summary'}));
 const popular=screen.getByText('Most popular').closest('details')!;
 expect(popular).toHaveAttribute('open');
 expect(within(popular).getByRole('button',{name:'Software'})).toBeVisible();
 expect(within(popular).getByRole('button',{name:'Clothing and accessories'})).toBeVisible();
 expect(within(popular).getByRole('button',{name:'Consulting services'})).toBeVisible();
 const retail=screen.getByText('Retail',{selector:'summary'});
 expect(retail.closest('details')).not.toHaveAttribute('open');
 fireEvent.click(retail);
 fireEvent.click(screen.getByRole('button',{name:'Retail'}));
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.category).toBe('RETAIL'));
});

it('allows resetting a saved category to Choose an option',async()=>{
 app.profile.category='RETAIL';
 await open('products');
 fireEvent.click(screen.getByText('Retail',{selector:'.onboarding-category-picker > summary'}));
 fireEvent.click(screen.getByRole('button',{name:'Choose an option'}));
 expect(screen.getByText('Choose an option',{selector:'summary'})).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.category).toBe(''));
});
it('saves public contact details and receipt preference without copying a private address',async()=>{
 await open('public');
 expect(screen.getByLabelText('Customer support address line 1')).toHaveValue('');
 fireEvent.change(screen.getByLabelText('Customer support phone number'),{target:{value:'+919876543210'}});
 fireEvent.click(screen.getByRole('switch'));
 fireEvent.change(screen.getByLabelText('Customer support address line 1'),{target:{value:'Fictional public office'}});
 expect(screen.queryByLabelText('Customer support email *')).toBeNull();
 expect(screen.queryByText('Additional details')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.support.phone).toBe('+919876543210'));
 expect(app.profile.support.address?.line1).toBe('Fictional public office');
 expect(app.profile.support.showPhone).toBe(true);

});

it('persists descriptor edits and updates the statement preview',async()=>{
 await open('descriptor');
 fireEvent.change(screen.getByLabelText('Statement descriptor',{selector:'input'}),{target:{value:'FICTIONAL SHOP'}});
 expect(within(screen.getByLabelText('Bank statement preview')).getByText('FICTIONAL SHOP')).toBeVisible();
 fireEvent.change(screen.getByLabelText('Shortened descriptor'),{target:{value:'FICTSHOP'}});
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 await waitFor(()=>expect(app.profile.descriptor).toBe('FICTIONAL SHOP'));
 expect(app.profile.shortDescriptor).toBe('FICTSHOP');
});

it('offers genuine hosted enrollment choices without manufacturing recovery codes',async()=>{
 await open('security');
 for(const name of ['Add passkey','Add security key','Add authenticator app']) expect(screen.getByRole('button',{name})).toBeVisible();
 expect(screen.getByRole('button',{name:'Continue'})).toBeDisabled();
 fireEvent.click(screen.getByText('Show additional options'));
 expect(screen.getByRole('button',{name:'Save backup code'})).toBeVisible();
 expect(screen.queryByText('Passkey added')).toBeNull();
});

it('keeps onboarding blocked when direct passkey storage is unavailable',async()=>{
 await open('security');
 const popup=vi.spyOn(window,'open');
 vi.mocked(http.post).mockRejectedValue(new Error('Passkey storage is not configured'));
 fireEvent.click(screen.getByRole('button',{name:'Add passkey'}));
 await waitFor(()=>expect(http.post).toHaveBeenCalledWith('/auth/passkeys/options',{}));
 expect(popup).not.toHaveBeenCalled();
 expect(screen.getByRole('button',{name:'Continue'})).toBeDisabled();
 expect(screen.queryByText('Passkey added')).toBeNull();
 popup.mockRestore();
});

it('continues from confirmed security to saved extras and then review', async () => {
 const original = vi.mocked(http.get).getMockImplementation()!;
 vi.mocked(http.get).mockImplementation(async (...args) => args[0].includes('/security') ? {data:{confirmed:true,methods:['webauthn'],accountUrl:'https://idp.example.test/account/'},meta:{}} as never : original(...args));
 await open('security');
 await waitFor(()=>expect(screen.getByRole('button',{name:'Continue'})).toBeEnabled());
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 expect(await screen.findByRole('heading',{name:'Choose a fraud protection preference'})).toBeVisible();
 expect(app.step).toBe('fraud');
 expect(screen.getByRole('region',{name:'Optional services'})).toHaveTextContent('No charges or contributions are activated');
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 expect(await screen.findByRole('heading',{name:'Set your tax preferences'})).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Skip for now'}));
 expect(await screen.findByRole('heading',{name:'Choose a climate preference'})).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'No thanks'}));
 expect(await screen.findByRole('heading',{name:'Check your details and submit'})).toBeVisible();
 expect(app.step).toBe('review');
});

describe('country-specific fields', () => {
 it('clears India-only details when the business country changes and keeps them if the change is cancelled', async () => {
  app.profile = { ...blankProfile(), pan: 'ABCPV1234D', gstApplies: true, gstin: '36ABCPV1234D1Z5', bank: { holder: 'Fictional', account: '123456789012', ifsc: 'ABCD0123456' } };
  await open();
  vi.mocked(window.confirm).mockReturnValueOnce(false);
  const location = pickCountry('United Kingdom');
  expect(location).toHaveValue('🇮🇳 India');
  pickCountry('United Kingdom');
  expect(location).toHaveValue('🇬🇧 United Kingdom');
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(app.profile.country).toBe('GB'));
  expect([app.profile.pan, app.profile.gstin, app.profile.gstApplies, app.profile.bank.ifsc, app.profile.bank.account]).toEqual(['', '', false, '', '']);
  expect(app.profile.bank.holder).toBe('Fictional');
 });
 it.each([['IN', 'COMPANY', 'Corporate Identification Number (CIN) *'], ['IN', 'LLP', 'LLP Identification Number (LLPIN) *'], ['GB', 'COMPANY', 'Company registration number (CRN) (Optional)'], ['DE', 'COMPANY', 'Commercial register number (HRA/HRB and register court) (Optional)'], ['AQ', 'COMPANY', 'Business registration number (Optional)']])('shows the %s %s registration identifier', async (country, entity, label) => {
  app.profile = { ...blankProfile(), country, entity: entity as Profile['entity'], pan: '' };
  await open('tax');
  expect(screen.getByLabelText(label)).toBeVisible();
 });
 it('offers masked Aadhaar for Indian owners and asks only for the last 4 digits', async () => {
  await open('owners');
  const type = screen.getByLabelText('Identity document type');
  expect(within(type).getByRole('option', { name: 'Aadhaar (last 4 digits only)' })).toBeVisible();
  fireEvent.change(screen.getByLabelText('Government-issued ID number *'), { target: { value: 'A1234567' } });
  fireEvent.change(type, { target: { value: 'AADHAAR' } });
  expect(screen.getByLabelText('Last 4 digits of Aadhaar *')).toHaveValue('');
 });
 it('blocks Aadhaar card uploads and directs the person to DigiLocker or another document', async () => {
  app.requirements = [{ key: 'IDENTITY:person', name: 'Fictional Person — identity', subject: 'person', types: ['DIGILOCKER_AADHAAR'], checks: ['IDENTITY'], basis: 'IN_SANDBOX_ONBOARDING_1' }];
  await open('documents');
  fireEvent.click(await screen.findByRole('button', { name: /Fictional Person — identity/ }));
  expect(screen.getByLabelText('Document type')).toHaveValue('DIGILOCKER_AADHAAR');
  expect(screen.getByText(/Aadhaar card images cannot be uploaded/)).toBeVisible();
  fireEvent.click(screen.getByRole('checkbox', { name: /approved fictional sandbox evidence/ }));
  expect(screen.getByLabelText('Upload Document')).toBeDisabled();
  expect(vi.mocked(request).mock.calls.some(([, path]) => String(path).includes('/upload'))).toBe(false);
 });
 it('shows the shared PAN holder-type rule when a company enters a personal PAN', async () => {
  app.profile = { ...blankProfile(), country: 'IN', entity: 'COMPANY', pan: 'ABCPV1234D' };
  await open('tax');
  await screen.findByRole('heading', { name: 'Business tax records' }); fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect((await screen.findAllByText(/The 4th character of the business PAN must be C \(company\)/)).length).toBeGreaterThan(0);
  expect(screen.getByRole('textbox', { name: /^PAN\s*\*$/ })).toHaveAttribute('aria-invalid', 'true');
 });
 it('does not offer Aadhaar outside India', async () => {
  app.profile.country = 'GB'; app.profile.pan = '';
  await open('owners');
  expect(within(screen.getByLabelText('Identity document type')).queryByRole('option', { name: 'Aadhaar (last 4 digits only)' })).toBeNull();
 });
});

it('ticks filled steps for a draft-only country in the sidebar', async () => {
  app.profile = { ...blankProfile(), country: 'GB', entity: 'COMPANY', legalName: '', registration: '01234567', phone: '+442071234567', address: { line1: 'Fictional street 1', line2: '', city: 'London', region: 'Test', postal: 'SW1A 1AA' }, descriptor: 'FICTIONAL TEST' };
  await open('products');
  expect(document.getElementById('onboarding-nav-business')).toHaveTextContent('Details saved');
  expect(document.getElementById('onboarding-nav-descriptor')).toHaveTextContent('Details saved');
  expect(document.getElementById('onboarding-nav-representative')).toHaveTextContent('Incomplete');
  expect(document.querySelector('[data-complete="true"] #onboarding-nav-business')).not.toBeNull();
 });
describe('worldwide country journeys', () => {
 it.each(countryCatalogueForTests.map(c => c.code))('%s shows its configured tax, registration and bank fields', async (country) => {
  const config = countryConfigForTests(country);
  app.profile = { ...blankProfile(), country, entity: 'COMPANY', pan: '' };
  await open('tax');
  const tax = country === 'IN' ? 'PAN' : countryTaxForTests(country).label;
  // Several countries use one identifier for tax and registration (e.g. Belgian enterprise number), so a label may repeat.
  expect(screen.getAllByText(tax, { exact: false, selector: 'span' })[0]).toBeVisible();
  expect(screen.getAllByText(countryRegistrationForTests(country, 'COMPANY').label, { exact: false, selector: 'span' })[0]).toBeVisible();
  expect(document.querySelector('input[name="registration"]'), country).not.toBeNull();
  cleanup(); await open('bank');
  for (const r of [...config.routing, ...config.optionalBank]) expect(screen.getByText(r.label, { exact: false, selector: 'span' }), country + ' ' + r.label).toBeVisible();
  expect(screen.queryByText('Bank routing requirements are not configured for this country. Draft only.')).toBeNull();
 });
});

it('creates a new application from Register your business and hides staff queue controls', async () => {
 // No open registration for this owner: the button creates one (an open draft is resumed instead; see the resume tests).
 const original = vi.mocked(http.get).getMockImplementation()!;
 vi.mocked(http.get).mockImplementation(async (...args) => args[0].includes('/registration?') ? { data: { openApplication: null, businessName: '' }, meta: {} } as never : original(...args));
 mount(); const register = await screen.findByRole('button', { name: 'Register your business' });
 await waitFor(() => expect(register).toBeEnabled());
 expect(screen.queryByLabelText('Search loaded applications')).toBeNull();
 expect(screen.queryByLabelText('Application status')).toBeNull();
 expect(screen.queryByRole('button', { name: 'Next applications' })).toBeNull();
 vi.mocked(request).mockResolvedValueOnce({ data: { ...structuredClone(app), id: '22222222-2222-4222-8222-222222222222' }, meta: {} } as never);
 fireEvent.click(register);
 await screen.findByRole('main');
 expect(request).toHaveBeenCalledWith('POST', '/api/v1/onboarding/applications?tenant=ten_fictional', { profile: expect.any(Object) }, undefined, expect.objectContaining({ 'Idempotency-Key': expect.any(String) }));
 expect(screen.queryByLabelText('Search loaded applications')).toBeNull();
 expect(screen.queryByLabelText('Application status')).toBeNull();
 expect(screen.queryByRole('button', { name: 'Next applications' })).toBeNull();
});
it('shares the exact ten-digit UTR rule with the backend', () => {
 expect(countryTaxForTests('GB').pattern.test('0123456789')).toBe(true);
 for (const value of ['1231234567890', '123456789A', '1234567890\\n']) expect(countryTaxForTests('GB').pattern.test(value)).toBe(false);
});

it.each([
  ['Not started', 'Unassigned'],
  ['Verification pending', 'Sumsub'],
  ['Verified', 'Trulioo'],
  ['Failed', 'Cashfree Secure ID'],
  ['Resubmission required', 'Sumsub'],
  ['Additional review required', 'Compliance review'],
  ['Provider unavailable', 'Trulioo'],
] as const)('displays dashboard verification status "%s" with provider "%s" separately from merchant approval', async (dashboardStatus, providerName) => {
  app = {
    ...app,
    state: 'VERIFICATION_PENDING',
    submitted: '2026-12-17T10:00:00.000Z',
    verification: {
      lifecycle: { phase: 'AWAITING_PROVIDER', reason: 'awaiting_provider', updatedAt: '2026-12-17T10:00:00.000Z', retries: 0 },
      dashboard: {
        status: dashboardStatus,
        provider: 'SUMSUB',
        providerName,
        latestUpdateAt: '2026-12-17T10:05:00.000Z',
        checks: [{ slot: 'BUSINESS:business', kind: 'BUSINESS', status: dashboardStatus, provider: 'SUMSUB', providerName, updatedAt: '2026-12-17T10:05:00.000Z' }],
      },
    },
    paymentEligibility: {
      eligible: false,
      reason: 'Two-person compliance review required',
      liveEnabled: false,
      capabilities: [],
    },
  } as typeof app;
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /VERIFICATION PENDING/i }));
  const section = await screen.findByRole('region', { name: 'Verification status summary' });
  expect(within(section).getByTestId('verification-dashboard-status')).toHaveTextContent(dashboardStatus);
  expect(within(section).getByText(`Provider: ${providerName}`)).toBeVisible();
  expect(within(section).getByText('Latest verification update: 2026-12-17T10:05:00.000Z')).toBeVisible();
  expect(within(section).getByText('Individual verification checks are independent of final merchant account approval.')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Payment account activation' })).toBeVisible();
});

it('clearly displays DEMO / NOT GOVERNMENT VERIFIED for simulated verification results while keeping payments disabled', async () => {
  app = {
    ...app,
    state: 'UNDER_REVIEW',
    submitted: '2026-12-18T10:00:00.000Z',
    checks: [{ kind: 'PAN', state: 'PASSED', source: 'PROVIDER_SANDBOX', reason: 'pan_valid_name_matched', slot: 'PAN:business', simulated: true, mode: 'MOCK_SIMULATION' }],
    verification: {
      simulated: true,
      mode: 'MOCK_SIMULATION',
      disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED',
      lifecycle: { phase: 'WAITING_INDEPENDENT_REVIEW', reason: 'provider_checks_passed_waiting_for_independent_review', updatedAt: '2026-12-18T10:05:00.000Z', retries: 0 },
      dashboard: {
        status: 'Additional review required',
        provider: 'CASHFREE_SECUREID',
        providerName: 'Cashfree Secure ID',
        latestUpdateAt: '2026-12-18T10:05:00.000Z',
        simulated: true,
        mode: 'MOCK_SIMULATION',
        disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED',
        checks: [{
          slot: 'PAN:business',
          kind: 'PAN',
          status: 'Verified',
          provider: 'CASHFREE_SECUREID',
          providerName: 'Cashfree Secure ID',
          updatedAt: '2026-12-18T10:05:00.000Z',
          simulated: true,
          mode: 'MOCK_SIMULATION',
          disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED',
        }],
      },
    },
    paymentEligibility: {
      eligible: false,
      reason: 'Simulated/demo verification cannot activate real merchant accounts or payments.',
      liveEnabled: false,
      simulated: true,
      mode: 'MOCK_SIMULATION',
      disclaimer: 'DEMO / NOT GOVERNMENT VERIFIED',
      capabilities: [{ capability: 'CARD_PAYMENTS', decision: 'UNDER_REVIEW', activation: 'RESTRICTED' }],
    },
  } as unknown as typeof app;
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /UNDER REVIEW/i }));
  const section = await screen.findByRole('region', { name: 'Verification status summary' });
  expect(within(section).getByTestId('verification-demo-banner')).toHaveTextContent('DEMO / NOT GOVERNMENT VERIFIED');
  expect(within(section).getByText(/PAN · Verified · Cashfree Secure ID .* DEMO \/ NOT GOVERNMENT VERIFIED/)).toBeVisible();
  const activation = screen.getByRole('region', { name: 'Payment account activation' });
  expect(within(activation).getByText(/DEMO \/ NOT GOVERNMENT VERIFIED · TEST only/)).toBeVisible();
  expect(within(activation).getByText(/Simulated\/demo verification cannot activate real merchant accounts or payments/)).toBeVisible();
});

it('displays separated India statuses (FORMAT_VALID, DOCUMENT_AUTHENTICATED, REGISTRY_VERIFIED, BANK_VERIFIED, NOT_VERIFIED) and pending bank notice', async () => {
  app = {
    ...app,
    state: 'UNDER_REVIEW',
    officialSourceChecks: [{
      id: '33333333-3333-4333-8333-333333333333',
      kind: 'PAN',
      slot: 'PAN:business',
      source: 'INCOME_TAX_EPAN_PORTAL',
      portalUrl: 'https://www.incometax.gov.in/iec/foportal/',
      outcome: 'MATCH',
      officialStatus: 'ACTIVE',
      reviewer: 'risk.analyst',
      checkedAt: '2026-12-18T11:00:00.000Z',
      proofOfGovernmentVerification: false,
    }],
    verification: {
      lifecycle: { phase: 'UNDER_REVIEW', reason: 'awaiting_external_provider', updatedAt: '2026-12-18T11:00:00.000Z', retries: 0 },
      indiaStatuses: {
        country: 'IN',
        overallStatuses: ['FORMAT_VALID', 'DOCUMENT_AUTHENTICATED', 'NOT_VERIFIED'],
        capabilities: {
          manualOfficialSourceCheckable: ['PAN', 'GST', 'BUSINESS'],
          consentSignedIdentitySupported: true,
          requiresAuthorizedExternalAccess: ['Authorized bank account ownership verification'],
        },
        categories: {
          pan: {
            status: 'FORMAT_VALID',
            applicable: true,
            formatValid: true,
            documentAuthenticated: false,
            registryVerified: false,
            bankVerified: false,
            ocrMatched: true,
            manualOfficialSourceRecorded: true,
            manualOfficialSource: {
              source: 'INCOME_TAX_EPAN_PORTAL',
              portalUrl: 'https://www.incometax.gov.in/iec/foportal/',
              outcome: 'MATCH',
              officialStatus: 'ACTIVE',
              reviewer: 'risk.analyst',
              checkedAt: '2026-12-18T11:00:00.000Z',
              proofOfGovernmentVerification: false,
            },
            requiresAuthorizedExternalAccess: true,
            note: 'Manual official-source check recorded from Income Tax e-Filing portal; NOT automated government API verification.',
          },
          gstin: {
            status: 'REGISTRY_VERIFIED',
            applicable: true,
            formatValid: true,
            documentAuthenticated: false,
            registryVerified: true,
            bankVerified: false,
            ocrMatched: true,
            manualOfficialSourceRecorded: false,
            requiresAuthorizedExternalAccess: false,
            note: 'Verified via authorized provider API.',
          },
          cin: {
            status: 'NOT_VERIFIED',
            applicable: true,
            formatValid: false,
            documentAuthenticated: false,
            registryVerified: false,
            bankVerified: false,
            ocrMatched: false,
            manualOfficialSourceRecorded: false,
            requiresAuthorizedExternalAccess: true,
            note: 'Not verified.',
          },
          identity: {
            status: 'DOCUMENT_AUTHENTICATED',
            applicable: true,
            formatValid: true,
            documentAuthenticated: true,
            registryVerified: false,
            bankVerified: false,
            ocrMatched: false,
            manualOfficialSourceRecorded: false,
            requiresAuthorizedExternalAccess: true,
            note: 'Consent-based digitally signed identity document authenticated cryptographically.',
          },
          bank: {
            status: 'FORMAT_VALID',
            applicable: true,
            formatValid: true,
            documentAuthenticated: false,
            registryVerified: false,
            bankVerified: false,
            ocrMatched: true,
            manualOfficialSourceRecorded: false,
            requiresAuthorizedExternalAccess: true,
            note: 'Bank account ownership verification remains PENDING until an authorized bank or API integration is available.',
          },
        },
      },
    },
  } as unknown as typeof app;
  vi.mocked(http.get).mockImplementation(async (path) => ({
    data: path.endsWith('/options')
      ? { terms: 'ZOIKO_SANDBOX_TERMS_1', policy: 'IN_SANDBOX_ONBOARDING_1', tenantIds: ['ten_fictional'], entityTypes: ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'], reviewer: true, databaseConfigured: true, extras: [{ id: 'fraud', status: 'UNAVAILABLE', reason: 'No approved fraud plans configured.' }] }
      : path.includes('/security')
        ? { confirmed: false, methods: [], accountUrl: 'https://idp.example.test/account/' }
        : path.includes('/applications/')
          ? structuredClone(app)
          : [{ id, legalName: app.profile.legalName, state: 'UNDER_REVIEW', version: app.version }],
    meta: {},
  }) as never);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /UNDER REVIEW/i }));
  const panel = await screen.findByTestId('india-verification-panel');
  expect(within(panel).getByTestId('india-code-pan')).toHaveTextContent('FORMAT_VALID');
  expect(within(panel).getByTestId('india-code-gstin')).toHaveTextContent('REGISTRY_VERIFIED');
  expect(within(panel).getByTestId('india-code-cin')).toHaveTextContent('NOT_VERIFIED');
  expect(within(panel).getByTestId('india-code-identity')).toHaveTextContent('DOCUMENT_AUTHENTICATED');
  expect(within(panel).getByTestId('india-bank-pending')).toHaveTextContent(/PENDING/i);
  expect(within(panel).getByRole('button', { name: 'Confirm official-source check' })).toBeVisible();
});

it('displays verification engine status, granular consents, beneficial ownership and sanctions status panel', async () => {
  app = {
    ...app,
    state: 'UNDER_REVIEW',
    verification: {
      lifecycle: { phase: 'PROVIDER_UNAVAILABLE', reason: 'provider_or_entitlement_unavailable', updatedAt: '2026-12-18T11:30:00.000Z', retries: 0 },
      engine: {
        country: 'IN',
        draftOnly: false,
        blocked: false,
        overallStatus: 'NOT_VERIFIED',
        officialRegistryConfigured: false,
        sanctionsScreeningConfigured: false,
      },
      consents: {
        allRequiredActive: true,
        purposes: [
          { purpose: 'IDENTITY_VERIFICATION', status: 'ACTIVE' },
          { purpose: 'SANCTIONS_SCREENING', status: 'ACTIVE' },
        ],
      },
      beneficialOwnership: {
        status: 'NOT_VERIFIED',
        satisfied: false,
        totalDeclaredOwnership: 100,
        ownershipWithinLimit: true,
        complexOwnershipDeclared: false,
        note: 'Beneficial ownership verification stays PENDING / NOT_VERIFIED until registry UBO structure and all owner identities & sanctions checks pass.',
      },
      sanctions: {
        status: 'NOT_VERIFIED',
        consentActive: true,
        screenedSubjects: 0,
        confirmedHits: 0,
        pendingReviewHits: 0,
      },
      documentEvidence: {
        totalActive: 3,
        cleanCount: 3,
        flaggedCount: 0,
        licenceBarcodes: { checked: 1, matched: 1 },
      },
    },
  } as unknown as typeof app;
  vi.mocked(http.get).mockImplementation(async (path) => ({
    data: path.endsWith('/options')
      ? { terms: 'ZOIKO_SANDBOX_TERMS_1', policy: 'IN_SANDBOX_ONBOARDING_1', tenantIds: ['ten_fictional'], entityTypes: ['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'], reviewer: true, databaseConfigured: true, extras: [{ id: 'fraud', status: 'UNAVAILABLE', reason: 'No approved fraud plans configured.' }] }
      : path.includes('/security')
        ? { confirmed: false, methods: [], accountUrl: 'https://idp.example.test/account/' }
        : path.includes('/applications/')
          ? structuredClone(app)
          : [{ id, legalName: app.profile.legalName, state: 'UNDER_REVIEW', version: app.version }],
    meta: {},
  }) as never);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /UNDER REVIEW/i }));
  const workflowPanel = await screen.findByTestId('compliance-workflows-panel');
  expect(within(workflowPanel).getByTestId('engine-overall-status')).toHaveTextContent('NOT_VERIFIED');
  expect(within(workflowPanel).getByTestId('consent-workflow-status')).toHaveTextContent('2/2 active');
  expect(within(workflowPanel).getByTestId('ubo-workflow-status')).toHaveTextContent('NOT_VERIFIED');
  expect(within(workflowPanel).getByTestId('sanctions-workflow-status')).toHaveTextContent('NOT_VERIFIED');
  expect(within(workflowPanel).getByTestId('document-evidence-status')).toHaveTextContent('3/3 clean');
  expect(within(workflowPanel).getByTestId('document-evidence-status')).toHaveTextContent('Licence barcode: matched');
  expect(within(workflowPanel).getByRole('button', { name: 'Run sanctions screening' })).toBeVisible();
  expect(within(workflowPanel).getByRole('button', { name: 'Run official registry check' })).toBeVisible();
});

it('resumes the saved extras page',async()=>{await open('extras');expect(await screen.findByRole('heading',{name:'Choose a fraud protection preference'})).toBeVisible();});

it.each(['DRAFT','INFORMATION_REQUIRED'])('resumes an existing %s registration without creating another draft',async state=>{
 app.state=state;app.profile.legalName='Fictional sandbox business';
 mount();const button=await screen.findByRole('button',{name:'Continue registration'});
 await waitFor(()=>expect(button).toBeEnabled());fireEvent.click(button);
 await screen.findByRole('main');expect(request).not.toHaveBeenCalled();
 expect(screen.queryByLabelText('Search loaded applications')).toBeNull();expect(screen.queryByLabelText('Application status')).toBeNull();
 expect(screen.queryByRole('button',{name:'Previous applications'})).toBeNull();expect(screen.queryByRole('button',{name:'Next applications'})).toBeNull();
});
it('names unnamed owner drafts with the sandbox business name without changing legal details',async()=>{
 const original=vi.mocked(http.get).getMockImplementation()!;
 vi.mocked(http.get).mockImplementation(async (...args)=>args[0].includes('/registration?')?{data:{openApplication:{id,legalName:'',state:'DRAFT',version:1},businessName:'Fictional sandbox business'},meta:{}} as never:original(...args));
 mount();expect(await screen.findByRole('button',{name:'Fictional sandbox business · DRAFT'})).toBeVisible();expect(app.profile.legalName).toBe('');
});
it('keeps search, status and pagination available to staff reviewers',async()=>{
 const original=vi.mocked(http.get).getMockImplementation()!;
 vi.mocked(http.get).mockImplementation(async (...args)=>args[0].endsWith('/options')?{data:{terms:'TEST',policy:'TEST',tenantIds:['ten_fictional'],entityTypes:[],reviewer:true,databaseConfigured:true,extras:[]},meta:{}} as never:original(...args));
 mount();expect(await screen.findByLabelText('Search loaded applications')).toBeVisible();expect(screen.getByLabelText('Application status')).toBeVisible();expect(screen.getByRole('button',{name:'Next applications'})).toBeVisible();
});
it('finds an open draft even when it is outside the first queue page',async()=>{
 const original=vi.mocked(http.get).getMockImplementation()!;
 vi.mocked(http.get).mockImplementation(async (...args)=>args[0].includes('/application-queue?')?{data:{items:Array.from({length:20},(_,i)=>({id:'closed-'+i,legalName:'Closed '+i,state:'REJECTED',version:1})),nextCursor:'older-page'},meta:{}} as never:original(...args));
 mount();const resume=await screen.findByRole('button',{name:'Continue registration'});await waitFor(()=>expect(resume).toBeEnabled());fireEvent.click(resume);
 await screen.findByRole('main');expect(request).not.toHaveBeenCalled();expect(vi.mocked(http.get).mock.calls.some(([path])=>path.includes('/applications/'+id))).toBe(true);
});
