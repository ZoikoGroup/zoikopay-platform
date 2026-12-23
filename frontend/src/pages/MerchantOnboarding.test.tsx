import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { MerchantOnboarding } from './MerchantOnboarding';
import { blankProfile, type Profile } from './onboardingModel';
import { http, request } from '../services/http';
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
    it('shows business structure for the default unregistered business', async () => { app.profile.country = 'US'; await open(); const section = screen.getByRole('region', { name: 'Business structure' }); expect(within(section).getAllByRole('button')).toHaveLength(4); expect(within(section).getByRole('button', { name: 'Single-member LLC' })).toBeEnabled(); });
    it('shows structures below business types on the same page for registered businesses', async () => { app.profile.country = 'US'; app.profile.entity = 'COMPANY'; await open(); const section = screen.getByRole('region', { name: 'Business structure' }); expect(within(section).getByRole('button', { name: 'Partnership' })).toBeVisible(); expect(within(section).getByRole('button', { name: /^Single-member LLC/ })).toBeEnabled(); fireEvent.click(within(section).getByRole('button', { name: 'Partnership' })); expect(within(section).getByRole('button', { name: 'Partnership' })).toHaveAttribute('aria-pressed', 'true'); expect(screen.getByRole('heading', { name: 'Set up your business profile' })).toBeVisible(); });
    it('shows selectable LLC draft cards without changing existing entity values until selected', async () => { app.profile.country = 'US'; app.profile.entity = 'COMPANY'; await open('businessStructure'); expect(screen.getByRole('button', { name: /^Single-member LLC/ })).toBeEnabled(); expect(screen.getByRole('button', { name: /^Multi-member LLC/ })).toBeEnabled(); expect(screen.getByRole('button', { name: 'Private corporation' })).toHaveAttribute('aria-pressed', 'true'); expect(app.profile.entity).toBe('COMPANY'); });
    it.each(['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'] as const)('preserves existing %s drafts without marking verification passed', async entity => { app.profile.country = 'US'; app.profile.entity = entity; await open('businessStructure'); expect(app.profile.entity).toBe(entity); expect(screen.queryByText('Verified', { exact: true })).toBeNull(); expect(screen.getByRole('button', { name:'Single-member LLC' })).toBeEnabled(); });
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

it.each([['CA','Business number (BN)','123456789'],['DE','Business tax identification number','FICTIONAL-TAX']])('saves and resumes %s tax identifiers separately from PAN',async (country,label,value)=>{
 app.profile.country=country; await open('tax');
 expect(screen.queryByLabelText(/^PAN/)).toBeNull();
 fireEvent.change(screen.getByLabelText(label+' (Optional)'),{target:{value}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.taxIdentifiers?.[country]).toBe(value));
 expect(app.profile.pan).toBe('');
 cleanup(); await open('tax'); expect(screen.getByLabelText(label+' (Optional)')).toHaveValue(value);
 expect(screen.getByText(/Draft only/)).toBeVisible();
});

it('offers all countries and continues to a country-specific tax draft',async()=>{
 await open(); const location=screen.getByLabelText('Business location'); expect(location).toHaveValue('India'); expect(document.querySelectorAll('#business-location-options option')).toHaveLength(249);
 fireEvent.change(location,{target:{value:'US'}});fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 expect(await screen.findByRole('heading',{name:'Business tax records'})).toBeVisible();
 expect(screen.getByLabelText('Employer Identification Number (EIN) (Optional)')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));
 expect(await screen.findByRole('heading',{name:'Your business at a glance'})).toBeVisible();expect(app.step).toBe('business');expect(app.profile.country).toBe('US');
});

it.each([['Single-member LLC','SINGLE_MEMBER_LLC'],['Multi-member LLC','MULTI_MEMBER_LLC'],['Partnership','PARTNERSHIP'],['Private corporation','PRIVATE_CORPORATION']])('selects, saves and resumes %s',async(name,value)=>{
 app.profile.country='US'; await open();fireEvent.click(screen.getByRole('button',{name}));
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
 expect(screen.queryByText('Last 4 digits of Social Security number')).toBeNull();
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

it('collects US details: state of incorporation, account type, state dropdown and ZIP code',async()=>{
 app.profile.country='US';app.profile.entity='COMPANY';await open('tax');
 fireEvent.change(screen.getByLabelText('State of incorporation or organization *'),{target:{value:'Delaware'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.stateOfFormation).toBe('Delaware'));
 cleanup();await open('bank');
 fireEvent.change(screen.getByLabelText('Account type *'),{target:{value:'CHECKING'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.bank.accountType).toBe('CHECKING'));
 cleanup();await open('business');
 expect(screen.getByLabelText('ZIP code *')).toBeVisible();
 expect(within(screen.getByLabelText('State *')).getByRole('option',{name:'Texas'})).toBeInTheDocument();
});

it('collects UK details: Ltd/PLC/LLP cards, CRN and VAT, postcode and county, PSC confirmation',async()=>{
 app.profile.country='GB';app.profile.entity='COMPANY';await open();
 for (const name of ['Private limited company (Ltd)','Public limited company (PLC)','Partnership','Limited liability partnership (LLP)']) expect(screen.getByRole('button',{name})).toBeVisible();
 expect(screen.queryByRole('button',{name:'Single-member LLC'})).toBeNull();
 expect(screen.getByRole('button',{name:'Private limited company (Ltd)'})).toHaveAttribute('aria-pressed','true');
 fireEvent.click(screen.getByRole('button',{name:'Public limited company (PLC)'}));
 cleanup();await open('tax');
 fireEvent.change(screen.getByLabelText('Company Registration Number (CRN) *'),{target:{value:'12345678'}});
 fireEvent.change(screen.getByLabelText('VAT number (Optional)'),{target:{value:'GB123456789'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.vatNumber).toBe('GB123456789'));
 expect(app.profile.registration).toBe('12345678');
 cleanup();await open('business');
 expect(screen.getByLabelText('Postcode *')).toBeVisible();expect(screen.getByLabelText('County (Optional)')).toBeVisible();
 cleanup();await open('owners');
 fireEvent.click(screen.getByLabelText(/match our PSC register/));
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.pscConfirmed).toBe(true));
});

it('India: state dropdown, CIN label, Udyam number and a TEST bank name from the IFSC',async()=>{
 app.profile.entity='COMPANY';await open('business');
 expect(within(screen.getByLabelText('State or union territory *')).getByRole('option',{name:'Telangana'})).toBeInTheDocument();
 cleanup();await open('tax');
 expect(screen.getByLabelText('Corporate Identification Number (CIN) *')).toBeVisible();
 fireEvent.change(screen.getByLabelText('Udyam registration number (Optional)'),{target:{value:'UDYAM-MH-12-1234567'}});
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile.udyam).toBe('UDYAM-MH-12-1234567'));
 cleanup();await open('bank');
 fireEvent.change(screen.getByLabelText('IFSC *'),{target:{value:'HDFC0001234'}});
 expect(screen.getByText('HDFC Bank')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Use this bank name'}));
 expect(screen.getByLabelText('Bank name (Optional)')).toHaveValue('HDFC Bank');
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

it('India shows its own business structures, not US LLC cards',async()=>{
 await open(); const section=screen.getByRole('region',{name:'Business structure'});
 for(const name of ['Private limited company','Public limited company','One person company (OPC)','Limited liability partnership (LLP)','Partnership firm','Sole proprietorship']) expect(within(section).getByRole('button',{name})).toBeEnabled();
 expect(within(section).queryByRole('button',{name:'Single-member LLC'})).toBeNull();
 expect(within(section).getByRole('button',{name:'Sole proprietorship'})).toHaveAttribute('aria-pressed','true');
 fireEvent.click(within(section).getByRole('button',{name:'One person company (OPC)'}));
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 await waitFor(()=>expect(app.profile).toMatchObject({entity:'COMPANY',businessStructure:'IN_OPC'}));
});
it('Start over clears an unfinished draft and keeps the same application',async()=>{
 app.profile.legalName='Old Cloths Pvt Ltd'; app.profile.pan='ABCPV1234D';
 mount(); fireEvent.click(await screen.findByRole('button',{name:'Start over'}));
 await waitFor(()=>expect(app.profile.legalName).toBe(''));
 expect(app.profile.pan).toBe(''); expect(app.step).toBe('businessType'); expect(app.id).toBe(id);
 expect(await screen.findByText('Started over. Your registration is empty.')).toBeVisible();
});
it('Start over asks first and does nothing when cancelled',async()=>{
 vi.mocked(window.confirm).mockReturnValue(false); app.profile.legalName='Old Cloths Pvt Ltd';
 mount(); fireEvent.click(await screen.findByRole('button',{name:'Start over'}));
 expect(app.profile.legalName).toBe('Old Cloths Pvt Ltd'); expect(request).not.toHaveBeenCalled();
});
it('a save refused for a field on another step lists it, links to that step and still lets the person move',async()=>{
 const { ApiError }=await vi.importActual<typeof import('../services/http')>('../services/http');
 vi.mocked(request).mockRejectedValue(new ApiError(400,'VALIDATION_FAILED','Correct the highlighted fields',undefined,[{path:'pan',message:'Enter PAN in the format ABCPV1234D. Format is not verification.'}]));
 app.profile.pan='BAD'; await open('businessType');
 fireEvent.click(screen.getByRole('button',{name:'Partnership firm'}));
 fireEvent.click(screen.getByRole('button',{name:'Save draft'}));
 const list=await screen.findByText('Complete these details to continue'); const box=list.closest('.onboarding-validation') as HTMLElement;
 expect(within(box).getByText(/Enter PAN in the format/)).toBeVisible();
 fireEvent.click(within(box).getByRole('button',{name:/^Fix in /}));
 await waitFor(()=>expect(screen.queryByRole('region',{name:'Business structure'})).toBeNull());
 expect(document.getElementById('pan-error')).toHaveTextContent(/Enter PAN in the format/);
});

it('a restarted registration asks for the business location first, then shows that country\'s business types',async()=>{
 app.profile.legalName='Old Cloths Pvt Ltd';
 mount(); fireEvent.click(await screen.findByRole('button',{name:'Start over'}));
 const location=await screen.findByLabelText('Business location'); expect(location).toHaveValue('');
 expect(screen.queryByRole('region',{name:'Business structure'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Continue'})); expect(await screen.findByText('Choose your business location.')).toBeVisible();
 fireEvent.change(location,{target:{value:'GB'}});
 expect(within(screen.getByRole('region',{name:'Business structure'})).getByRole('button',{name:'Private limited company (Ltd)'})).toBeVisible();
});

it('lets the person type a business location and pick it from the suggestions',async()=>{
 await open(); const location=screen.getByLabelText('Business location');
 fireEvent.change(location,{target:{value:'United K'}}); expect(app.profile.country).toBe('IN'); expect(location).toHaveValue('United K');
 fireEvent.change(location,{target:{value:'United Kingdom'}}); expect(location).toHaveValue('United Kingdom');
 expect(within(screen.getByRole('region',{name:'Business structure'})).getByRole('button',{name:'Private limited company (Ltd)'})).toBeVisible();
 fireEvent.change(location,{target:{value:'Narnia'}}); expect(screen.getByText('No country matches “Narnia”.')).toBeVisible();
 fireEvent.blur(location); expect(location).toHaveValue('United Kingdom');
});

it('checks an India PAN, GSTIN, CIN and IFSC as soon as the person leaves the box, and shows example formats',async()=>{
 app.profile.entity='COMPANY'; app.profile.businessStructure='IN_PRIVATE_LIMITED'; app.profile.gstApplies=true; await open('tax');
 const pan=await screen.findByLabelText('PAN *'); expect(pan).not.toHaveAttribute('placeholder'); expect(screen.getAllByText('Example: ABCPV1234D')[0]).toBeVisible();
 fireEvent.change(pan,{target:{value:'ABCPV'}}); fireEvent.blur(pan);
 expect(await screen.findByText(/Enter PAN in the format ABCPV1234D/)).toBeVisible();
 fireEvent.change(pan,{target:{value:'ABCPV1234D'}}); fireEvent.blur(pan);
 await waitFor(()=>expect(screen.queryByText(/Enter PAN in the format/)).toBeNull());
 const gstin=screen.getByLabelText('GSTIN *'); expect(screen.getByText('Example: 22ABCPV1234D1Z5')).toBeVisible();
 fireEvent.change(gstin,{target:{value:'22ABC'}}); fireEvent.blur(gstin); expect(await screen.findByText('Enter a valid GSTIN format.')).toBeVisible();
 const cin=screen.getByLabelText(/Corporate Identification Number/); expect(screen.getByText('Example: U12345MH2020PTC123456')).toBeVisible();
 fireEvent.change(cin,{target:{value:'U123'}}); fireEvent.blur(cin); expect(await screen.findByText(/Enter the 21-character CIN/)).toBeVisible();
});

it('keeps the cursor in the box while the draft saves automatically',async()=>{
 app.profile.gstApplies=true; await open('tax');
 const gstin=await screen.findByLabelText('GSTIN *'); gstin.focus(); fireEvent.change(gstin,{target:{value:'77ytresdfg678t'}});
 await waitFor(()=>expect(request).toHaveBeenCalled(),{timeout:3000});
 await new Promise(r=>setTimeout(r,100));
 expect(document.activeElement).toBe(gstin); expect(gstin).toBeEnabled();
});

it('copies a box value with its Copy button and shows a tick',async()=>{
 const writeText=vi.fn().mockResolvedValue(undefined); Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true});
 app.profile.pan='ABCPV1234D'; await open('tax');
 expect(screen.queryByRole('button',{name:'Copy Legal business name'})).toBeNull();
 const copy=await screen.findByRole('button',{name:'Copy PAN'}); fireEvent.click(copy);
 await waitFor(()=>expect(writeText).toHaveBeenCalledWith('ABCPV1234D'));
 await waitFor(()=>expect(copy).toHaveAttribute('title','Copied'));
 expect(document.activeElement).not.toBe(screen.getByLabelText('PAN *'));
});
