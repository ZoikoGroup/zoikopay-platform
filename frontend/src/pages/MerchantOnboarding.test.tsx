import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { MerchantOnboarding } from './MerchantOnboarding';
import { engine } from '../services/engine';
vi.mock('../services/engine', () => ({ engine: { get: vi.fn(), command: vi.fn() } }));
const aid = 'ka_' + 'a'.repeat(32);
const detail = { id: aid, merchant_id: 'mer_test', status: 'UNDER_REVIEW', version: 7, profile: { legal_name: 'ABC Shoes Sandbox', entity_type: 'INDIVIDUAL', address: 'Fictional address', country: 'IN', activity: 'Fictional sales', tax_pan: 'TESTPAN_ABC', gst_applicable: false, gstin: '', registration_id: '', persons: [{ id: 'person_signatory', name: 'Fictional Signer', role: 'SIGNATORY', ownership_percent: 100, tax_pan:'TESTPAN_PERSON',address:'Fictional residential address, India',identity_reference: 'TESTID_ABC' }], bank: { holder: 'ABC Shoes Sandbox', account: 'TESTBANK_ABC', ifsc: 'TESTIFSC_ABC' }, consent: true }, requirements: [{ kind: 'PAN', subject_id: 'business' }], documents: [{ id: 'kd_test', kind: 'PAN', subject_id: 'business', filename: 'pan.json', mime: 'application/vnd.zoiko.synthetic-document+json', status: 'READY', expires_on: '2030-01-01', findings: ['mismatch:legal_name'], extraction: { text: 'Different name', fields: { legal_name: 'Different name' }, engine: 'SYNTHETIC_FIELDS', authenticity: 'NOT_ESTABLISHED' } }], jobs: [{ id: 'kj_test', kind: 'DOCUMENT', status: 'INCONCLUSIVE', attempts: 1, result: { code: 'document_review_required' } }], history: [] };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(engine.get).mockImplementation(async path => ({ data: path === ('/v1/merchant_applications/' + aid) ? detail : { items: [{ id: aid, merchant_id: 'mer_test', status: 'UNDER_REVIEW', version: 7 }] }, meta: {} } as never)); });
type RiskFixture={capabilities:string[];category:string;annual_turnover_minor:string;complex_ownership:boolean;politically_exposed:boolean;source_of_funds:string;business_model:string};
function persistedDraft(risk?:RiskFixture){
  let saved={...structuredClone(detail),status:'DRAFT',profile:{...structuredClone(detail.profile),...(risk?{due_diligence:structuredClone(risk)}:{})}};
  vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?structuredClone(saved):{items:[saved]},meta:{}} as never));
  vi.mocked(engine.command).mockImplementation(async(_method,path,input)=>{
    expect(path).toBe('/v1/merchant_applications/'+aid+'/update');
    const body=input as {profile:typeof saved.profile;version:number};expect(body.version).toBe(saved.version);
    saved={...saved,profile:structuredClone(body.profile),version:saved.version+1};
    return {data:{id:aid,status:'DRAFT',version:saved.version},meta:{}} as never;
  });
  return ()=>saved;
}
async function openDraft(){const view=render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));fireEvent.click(await screen.findByRole('link',{name:'1. Business & people'}));return view;}
describe('persisted merchant onboarding', () => {
  it('reopens and saves a missing risk profile without displaying or persisting invented defaults',async()=>{
    const saved=persistedDraft(),before=structuredClone(saved()),view=await openDraft();
    expect(screen.getByText(/No risk profile has been saved/)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox',{name:'Card payments'})).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Business category',{exact:true})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Save revised details'}));
    await waitFor(()=>expect(saved().version).toBe(before.version+1));
    expect(saved().profile).toEqual(before.profile);expect(saved().profile).not.toHaveProperty('due_diligence');
    expect(saved().documents).toEqual(before.documents);expect(saved().history).toEqual(before.history);
    view.unmount();await openDraft();expect(screen.getByRole('button',{name:'Add risk profile'})).toBeInTheDocument();
    expect(screen.queryByRole('checkbox',{name:'Card payments'})).not.toBeInTheDocument();
  });
  it.each([['CARD_PAYMENTS'],['WEB_CHECKOUT'],['CROSS_BORDER'],['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER']].map(capabilities=>({capabilities})))('round trips persisted risk values and capability set $capabilities without applying defaults',async({capabilities})=>{
    const risk:RiskFixture={capabilities,category:'DIGITAL',annual_turnover_minor:'12345',complex_ownership:true,politically_exposed:true,source_of_funds:'Fictional retained funding',business_model:'Fictional retained sales'},saved=persistedDraft(risk),before=structuredClone(saved()),view=await openDraft();
    for(const [value,label]of [['CARD_PAYMENTS','Card payments'],['WEB_CHECKOUT','Website checkout'],['CROSS_BORDER','Cross-border payments · authorization required']] as const)expect(screen.getByRole('checkbox',{name:label})).toHaveProperty('checked',capabilities.includes(value));
    expect(screen.getByLabelText('Business category',{exact:true})).toHaveValue('DIGITAL');expect(screen.getByLabelText('Politically exposed person declaration')).toHaveValue('true');expect(screen.getByLabelText('Indirect or complex ownership declaration')).toHaveValue('true');
    expect(screen.getByLabelText('Source of funds',{exact:true})).toHaveValue(risk.source_of_funds);expect(screen.getByLabelText('Business model and sales channels',{exact:true})).toHaveValue(risk.business_model);
    fireEvent.click(screen.getByRole('button',{name:'Save revised details'}));await waitFor(()=>expect(saved().version).toBe(before.version+1));expect(saved().profile).toEqual(before.profile);expect(saved().documents).toEqual(before.documents);expect(saved().history).toEqual(before.history);
    view.unmount();await openDraft();expect(screen.getByLabelText('Business category',{exact:true})).toHaveValue('DIGITAL');for(const [value,label]of [['CARD_PAYMENTS','Card payments'],['WEB_CHECKOUT','Website checkout'],['CROSS_BORDER','Cross-border payments · authorization required']] as const)expect(screen.getByRole('checkbox',{name:label})).toHaveProperty('checked',capabilities.includes(value));
    expect(saved().profile.due_diligence).toEqual(risk);expect(vi.mocked(engine.command).mock.calls).toHaveLength(1);
  });
  it('preserves an empty capability selection and explains the unchanged API minimum without selecting a fallback',async()=>{
    const risk:RiskFixture={capabilities:[],category:'SERVICES',annual_turnover_minor:'12345',complex_ownership:false,politically_exposed:false,source_of_funds:'Retained fictional funding',business_model:'Retained fictional model'},saved=persistedDraft(risk),before=structuredClone(saved());await openDraft();
    for(const label of ['Card payments','Website checkout','Cross-border payments · authorization required'])expect(screen.getByRole('checkbox',{name:label})).not.toBeChecked();
    fireEvent.click(screen.getByRole('button',{name:'Save revised details'}));
    expect(screen.getAllByText('Select at least one requested payment capability before saving a risk profile.').length).toBeGreaterThan(0);
    expect(engine.command).not.toHaveBeenCalled();expect(saved()).toEqual(before);expect(screen.getByLabelText('Business category',{exact:true})).toHaveValue('SERVICES');
    for(const label of ['Card payments','Website checkout','Cross-border payments · authorization required'])expect(screen.getByRole('checkbox',{name:label})).not.toBeChecked();
  });
  it('adds an explicit risk profile, saves current edits and reopens all three requested capabilities unchanged',async()=>{
    const saved=persistedDraft(),before=structuredClone(saved()),view=await openDraft();
    fireEvent.click(screen.getByRole('button',{name:'Add risk profile'}));
    for(const label of ['Card payments','Website checkout','Cross-border payments · authorization required']){expect(screen.getByRole('checkbox',{name:label})).not.toBeChecked();fireEvent.click(screen.getByRole('checkbox',{name:label}));}
    expect(screen.getByLabelText('Business category',{exact:true})).toHaveValue('RETAIL');expect(screen.getByLabelText('Politically exposed person declaration')).toHaveValue('false');
    fireEvent.change(screen.getByLabelText('Business category',{exact:true}),{target:{value:'SERVICES'}});fireEvent.change(screen.getByLabelText('Source of funds',{exact:true}),{target:{value:'Fictional explicit funding'}});fireEvent.change(screen.getByLabelText('Business model and sales channels',{exact:true}),{target:{value:'Fictional explicit sales'}});
    fireEvent.click(screen.getByRole('button',{name:'Save revised details'}));await waitFor(()=>expect(saved().version).toBe(before.version+1));const risk=saved().profile.due_diligence;
    expect(risk).toEqual({capabilities:['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER'],category:'SERVICES',annual_turnover_minor:'0',complex_ownership:false,politically_exposed:false,source_of_funds:'Fictional explicit funding',business_model:'Fictional explicit sales'});
    expect(saved().documents).toEqual(before.documents);view.unmount();await openDraft();for(const label of ['Card payments','Website checkout','Cross-border payments · authorization required'])expect(screen.getByRole('checkbox',{name:label})).toBeChecked();expect(saved().profile.due_diligence).toEqual(risk);
  });
  it('changes mandatory indicators and evidence with entity, GST and capability selections',async()=>{
    render(<MerchantOnboarding role="merchant_admin"/>);
    fireEvent.click(await screen.findByRole('button',{name:'Start application'}));
    expect(screen.getByLabelText('Legal name',{exact:true})).toHaveAttribute('aria-required','true');
    fireEvent.change(screen.getByLabelText('Entity type',{exact:true}),{target:{value:'SOLE_PROPRIETOR'}});
    expect(screen.getByLabelText('Business registration reference',{exact:true})).toHaveAttribute('aria-required','false');
    fireEvent.change(screen.getByLabelText('Entity type',{exact:true}),{target:{value:'COMPANY'}});
    expect(screen.getByLabelText('Business registration reference',{exact:true})).toHaveAttribute('aria-required','true');
    expect(screen.getByLabelText('Entity relationship',{exact:true})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox',{name:/GST applies/}));
    expect(screen.getByLabelText('GSTIN',{exact:true})).toHaveAttribute('aria-required','true');
    expect(screen.getByLabelText('Business website (HTTPS)',{exact:true})).toHaveAttribute('aria-required','false');
    fireEvent.click(screen.getByRole('checkbox',{name:'Website checkout'}));
    expect(screen.getByLabelText('Business website (HTTPS)',{exact:true})).toHaveAttribute('aria-required','true');
    fireEvent.change(screen.getByLabelText('Entity type',{exact:true}),{target:{value:'INDIVIDUAL'}});
    expect(screen.queryByLabelText('Business registration reference',{exact:true})).not.toBeInTheDocument();
    expect(screen.getAllByText('4. Documents and verification',{exact:true}).length).toBeGreaterThan(0);
  });
  it('keeps draft-only fields separate from submission validation and marks errors inline',async()=>{
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:'Start application'}));
    fireEvent.click(screen.getByRole('button',{name:'Review submission requirements'}));
    expect(screen.getByLabelText('PAN',{exact:true})).toHaveAttribute('aria-invalid','true');
    expect(screen.getByLabelText('Bank account number',{exact:true})).toHaveAttribute('aria-invalid','true');
    expect(screen.getAllByText(/Required to save draft/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Required before submission/).length).toBeGreaterThan(1);
    expect(engine.command).not.toHaveBeenCalled();
  });
  it('keeps labelled test upload controls for a synthetic proprietor without optional registration',async()=>{
    const draft={...detail,status:'DRAFT',profile:{...detail.profile,entity_type:'SOLE_PROPRIETOR',registration_id:'',bank:{holder:'Fictional',account:'TESTBANK_FICTIONAL',ifsc:'TESTIFSC_FICTIONAL'}},documents:[],jobs:[]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByRole('button',{name:'Use labelled synthetic test document'})).toBeInTheDocument();
    expect(screen.getByText(/Synthetic document scenario/)).toBeInTheDocument();
  });
  it('shows targeted correction reasons, retains saved evidence and blocks uncorrected resubmission',async()=>{
    const correction={...detail,status:'INFORMATION_REQUIRED',remediation:{missing_documents:[],expired_document_ids:[],requires_resubmission:true,correction_request:{reason:'Replace the unclear PAN scan only',document_ids:['kd_test']}}};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?correction:{items:[correction]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText('Please update the requested information and replace the identified documents, then resubmit.')).toBeInTheDocument();expect(screen.getByText(/pan.json — replacement requested/)).toBeInTheDocument();expect(screen.getByText(/Other uploaded evidence is retained/)).toBeInTheDocument();expect(screen.getByRole('button',{name:'Submit for verification'})).toBeDisabled();
  });
  it('sends selected document references with a reviewer information request',async()=>{
    vi.mocked(engine.command).mockResolvedValue({data:{},meta:{}} as never);
    render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));fireEvent.click(await screen.findByRole('link',{name:'4. Compliance review'}));
    fireEvent.click(screen.getByRole('checkbox',{name:/PAN · business · pan.json/}));fireEvent.change(screen.getByLabelText('Review note / decision reason'),{target:{value:'Replace the unclear PAN scan only'}});fireEvent.click(screen.getByRole('button',{name:'request information'}));
    await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/review',expect.objectContaining({action:'request_information',correction_document_ids:['kd_test']}),expect.anything()));
  });

  it('marks each applicable document as required without adding conditional requirements',async()=>{
    const draft={...detail,status:'DRAFT',documents:[],jobs:[],requirements:[{kind:'PAN',subject_id:'business'},{kind:'BANK',subject_id:'business'}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));expect(await screen.findAllByRole('img',{name:'Required document'})).toHaveLength(2);expect(screen.getByText(/Every document listed below is required for this application/)).toBeInTheDocument();expect(screen.queryByText('GST · Business')).toBeNull();expect(screen.getByRole('button',{name:'Submit for verification'})).toBeDisabled();
  });
  it('separates provider access blockers from unextracted document fields and disables unavailable capture',async()=>{
    const blocked={...detail,profile:{...detail.profile,tax_pan:'ABCPV1234D'},verification_adapters:[{kind:'IDENTITY',adapter:'SUMSUB_SANDBOX',authorized_provider_connected:false,configured:false}],documents:detail.documents.map(d=>({...d,findings:[],extraction:{...d.extraction,fields:{}}})),jobs:[{id:'document',kind:'DOCUMENT',document_id:'kd_test',status:'INCONCLUSIVE',attempts:1,result:{code:'document_review_required',findings:['mismatch:legal_name','unreadable_document','unreadable_document']}},{id:'identity',kind:'IDENTITY',status:'INCONCLUSIVE',attempts:1,result:{code:'sumsub_sandbox_access_required'}}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?blocked:{items:[blocked]},meta:{}} as never));render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText(/Sumsub sandbox access is not configured/)).toBeInTheDocument();fireEvent.click(screen.getByRole('link',{name:'3. Verification & recovery'}));expect(screen.getByRole('button',{name:'Start hosted verification · Business'})).toBeDisabled();expect(screen.getByText(/1 external check cannot run/)).toBeInTheDocument();expect(screen.getByText('Could not automatically extract legal name; reviewer confirmation is required.')).toBeInTheDocument();expect(screen.getAllByText('Document text could not be read reliably. Review the original or provide a clearer scan.')).toHaveLength(1);expect(engine.command).not.toHaveBeenCalled();
  });
  it('states accepted extensions, size and the actual document required in each slot',async()=>{
    const draft={...detail,status:'DRAFT',documents:[],jobs:[],requirements:[{kind:'BANK',subject_id:'business',document_rule:{accepted_documents:['Cancelled cheque','Bank statement'],document_types:['BANK_STATEMENT'],guidance:'Use the bank proof.',issued_on_required:false,document_expiry_required:false}}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText(/PDF \(.pdf\), JPG\/JPEG/)).toBeInTheDocument();expect(screen.getByText(/Word, Excel and ZIP files are not supported/)).toBeInTheDocument();expect(screen.getByText(/Cancelled cheque or Bank statement/)).toBeInTheDocument();expect(screen.getByText(/PDF scan or clear JPG\/JPEG\/PNG photo · maximum 2 MB/)).toBeInTheDocument();
  });
  it('explains three saved uploads, five remaining requirements and scans not yet started',async()=>{
    const requirements=[['ADDRESS','business'],['PAN','business'],['BANK','business'],['BUSINESS','business'],['BUSINESS_SECOND','business'],['IDENTITY','person_signatory'],['PAN','person_signatory'],['ADDRESS','person_signatory']].map(([kind,subject_id])=>({kind,subject_id,...(kind==='PAN'&&subject_id==='business'?{reuse_candidates:[{id:'saved-pan',filename:'fictional-pan.pdf',subject_id:'person_signatory'}]}:{})}));
    const documents=[['ADDRESS','business'],['BANK','business'],['PAN','person_signatory']].map(([kind,subject_id],i)=>({...detail.documents[0],id:'saved-'+i,kind,subject_id,filename:'fictional-'+i+'.pdf',status:'QUARANTINED',findings:[],processing_status:'UPLOADED_AWAITING_SUBMISSION'}));
    const draft={...detail,status:'DRAFT',requirements,documents,jobs:[]};vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    const checklist=await screen.findByRole('status',{name:'Remaining document checklist'});expect(within(checklist).getByText('3 of 8 required documents saved · 5 still required')).toBeInTheDocument();expect(within(checklist).getAllByRole('listitem')).toHaveLength(5);expect(within(checklist).getByText(/compatible upload available/)).toBeInTheDocument();
    expect(screen.getByText(/Not started — checks begin after submission/)).toBeInTheDocument();expect(screen.getByText(/no replacement file is selected/)).toBeInTheDocument();expect(screen.getByRole('button',{name:'Submit for verification'})).toBeDisabled();expect(engine.command).not.toHaveBeenCalled();
  });
  it('enables submission once all required uploads are saved without claiming scans passed',async()=>{
    const draft={...detail,status:'DRAFT',documents:detail.documents.map(d=>({...d,status:'QUARANTINED',findings:[]})),jobs:[]};vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));expect(await screen.findByRole('button',{name:'Submit for verification'})).toBeEnabled();expect(screen.queryByRole('status',{name:'Remaining document checklist'})).toBeNull();expect(screen.getByText(/All required files are saved/)).toBeInTheDocument();expect(engine.command).not.toHaveBeenCalled();
  });
  it('disables payment-operations approval for a manually escalated case',async()=>{
    const escalated={...detail,review_escalated:true,documents:detail.documents.map(d=>({...d,findings:[]})),jobs:detail.jobs.map(j=>({...j,status:'PASSED'}))};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?escalated:{items:[escalated]},meta:{}} as never));
    render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));expect(await screen.findByRole('button',{name:'approve'})).toBeDisabled();
  });
  it('masks identifiers in the reviewer business form while retaining merchant editing',async()=>{
    render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByLabelText('PAN')).toHaveValue('••••_ABC');
    expect(screen.getByLabelText('Bank account number')).toHaveValue('••••_ABC');
    expect(screen.getByLabelText('Personal PAN')).toHaveValue('••••RSON');
  });
  it('distinguishes a legacy approval from a bound sandbox decision',async()=>{
    const approved={...detail,status:'APPROVED',approval_integrity:{status:'merchant_kyc_approval_binding_missing'},decision_history:[{actor:'independent-checker',action:'review.approve',application_version:9,at:'2026-12-02T00:00:00Z',detail:{reason:'Historical sandbox approval'}}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?approved:{items:[approved]},meta:{}} as never));
    render(<MerchantOnboarding role="payops_approver" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText(/Historical or changed approval/)).toBeInTheDocument();
    expect(screen.getByText(/Legacy record: no immutable decision binding/)).toBeInTheDocument();
  });
  it('explains why an approver cannot upload evidence to a draft',async()=>{
    const draft={...detail,status:'DRAFT',documents:[],jobs:[]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
    render(<MerchantOnboarding role="payops_approver" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText('Document collection is read-only for your role.')).toBeInTheDocument();
    expect(screen.getByText(/Awaiting merchant submission/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Upload document')).toBeNull();expect(screen.queryByRole('button',{name:'approve'})).toBeNull();
    expect(screen.getByRole('button',{name:'Add review note'})).toBeDisabled();
  });
  it('lets a merchant administrator reopen a draft and find the upload control',async()=>{
    const draft={...detail,status:'DRAFT',documents:[],jobs:[]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByLabelText('Upload document')).toHaveAttribute('type','file');
    expect(screen.getByRole('link',{name:'Continue to documents'})).toHaveAttribute('href','#kyc-document-collection');
    expect(screen.getByText(/Verification has not started/)).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'Submit for verification'})).toBeDisabled();
  });
  it('keeps uploads locked until the refreshed application version is available',async()=>{
    let current={...detail,status:'DRAFT',documents:[],jobs:[]},reads=0,finish!:(r:never)=>void;
    vi.mocked(engine.get).mockImplementation(async path=>{if(path.endsWith(aid)){reads++;if(reads===2)return new Promise(resolve=>{finish=resolve;});return {data:current,meta:{}} as never;}return {data:{items:[current]},meta:{}} as never;});
    vi.mocked(engine.command).mockResolvedValue({data:{id:'kd_test',version:8},meta:{}} as never);
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    const upload=await screen.findByRole('button',{name:'Use labelled synthetic test document'});fireEvent.click(upload);
    await waitFor(()=>expect(reads).toBe(2));expect(upload).toBeDisabled();
    current={...current,version:8};finish({data:current,meta:{}} as never);
    await waitFor(()=>expect(upload).not.toBeDisabled());fireEvent.click(upload);
    await waitFor(()=>expect(engine.command).toHaveBeenCalledTimes(2));expect(vi.mocked(engine.command).mock.calls[1]?.[2]).toMatchObject({version:8});
  });
  it('requires a compliance approver for enhanced due diligence even when checks pass',async()=>{
    const a={...detail,jobs:detail.jobs.map(j=>({...j,status:'PASSED'})),risk:{policy_version:'IN_SANDBOX_4',score:40,level:'MEDIUM',method:'DETERMINISTIC_SANDBOX_RULES',confidence:null,confidence_reason:'Not identity proof.',enhanced_due_diligence:true,duplicate_identity:false,flags:[],requested_capabilities:['CARD_PAYMENTS']}};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?a:{items:[a]},meta:{}} as never));
    render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText(/Enhanced due diligence requires an independent compliance approver/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Review note / decision reason'),{target:{value:'Cannot override enhanced compliance permission'}});expect(screen.getByRole('button',{name:'approve'})).toBeDisabled();expect(engine.command).not.toHaveBeenCalled();
  });
  it('saves multiple requested capabilities without activating payment processing',async()=>{
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(screen.getByRole('button',{name:'Start application'}));fireEvent.click(screen.getByRole('button',{name:'Fill optional sandbox test details'}));
    fireEvent.click(screen.getByRole('checkbox',{name:'Website checkout'}));fireEvent.click(screen.getByRole('checkbox',{name:'Cross-border payments · authorization required'}));fireEvent.change(screen.getByLabelText('Business website (HTTPS)'),{target:{value:'https://fictional.example.test'}});fireEvent.change(screen.getByLabelText('Source of funds'),{target:{value:'Fictional shareholder funds'}});fireEvent.change(screen.getByLabelText('Business model and sales channels'),{target:{value:'Fictional online sales'}});fireEvent.click(screen.getByRole('checkbox',{name:/I am authorized/}));
    vi.mocked(engine.command).mockResolvedValue({data:{id:aid,status:'DRAFT'},meta:{}} as never);fireEvent.click(screen.getByRole('button',{name:'Save application'}));await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications',expect.objectContaining({profile:expect.objectContaining({due_diligence:expect.objectContaining({capabilities:['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER']})})}),expect.any(String)));expect(vi.mocked(engine.command).mock.calls.every(c=>!c[1].endsWith('/capabilities'))).toBe(true);
  });
  it('exposes an unambiguous business category label and saves enhanced-review context',async()=>{
    render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(screen.getByRole('button',{name:'Start application'}));fireEvent.click(screen.getByRole('button',{name:'Fill optional sandbox test details'}));
    fireEvent.change(screen.getByLabelText('Business category',{exact:true}),{target:{value:'REGULATED'}});fireEvent.change(screen.getByLabelText('Source of funds',{exact:true}),{target:{value:'Fictional shareholder capital'}});fireEvent.change(screen.getByLabelText('Business model and sales channels',{exact:true}),{target:{value:'Fictional regulated services'}});fireEvent.click(screen.getByRole('checkbox',{name:/I am authorized/}));
    vi.mocked(engine.command).mockResolvedValue({data:{id:aid,status:'DRAFT'},meta:{}} as never);fireEvent.click(screen.getByRole('button',{name:'Save application'}));await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications',expect.objectContaining({profile:expect.objectContaining({due_diligence:expect.objectContaining({category:'REGULATED',source_of_funds:'Fictional shareholder capital'})})}),expect.any(String)));
  });
  it('identifies the dedicated merchant account for legacy ten_demo drafts without exposing uploads to an approver',async()=>{
    const a={...detail,status:'DRAFT',documents:[],jobs:[]};vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?a:{items:[a]},meta:{}} as never));
    render(<MerchantOnboarding role="payops_approver" tenant="ten_demo"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));fireEvent.click(await screen.findByRole('link',{name:'2. Documents'}));
    expect(screen.getByText('sandbox.merchant')).toBeInTheDocument();expect(screen.queryByLabelText('Upload document')).toBeNull();
  });
  it('shows actual findings without offering merchant approval', async () => { render(<MerchantOnboarding role="merchant_admin" />); fireEvent.click(await screen.findByRole('button', { name: aid })); expect(await screen.findByText('Extracted legal name differs from the application; review the document and declared details.')).toBeInTheDocument(); expect(screen.queryByRole('button', { name: 'approve' })).not.toBeInTheDocument(); expect(screen.getByText(/OCR reads documents/)).toBeInTheDocument(); });
  it('requires a reason and sends a versioned review command', async () => { vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?{...detail,jobs:detail.jobs.map(j=>({...j,status:'PASSED'}))}:{items:[detail]},meta:{}} as never)); vi.mocked(engine.command).mockResolvedValue({ data: { id: aid, status: 'APPROVED' }, meta: {} } as never); render(<MerchantOnboarding role="compliance_approver" />); fireEvent.click(await screen.findByRole('button', { name: aid })); const approve = await screen.findByRole('button', { name: 'approve' }); expect(approve).toBeDisabled(); fireEvent.change(screen.getByLabelText('Review note / decision reason'), { target: { value: 'Independent fictional review' } }); fireEvent.click(approve); await waitFor(() => expect(engine.command).toHaveBeenCalledWith('POST', '/v1/merchant_applications/' + aid + '/review', { version: 7, action: 'approve', reason: 'Independent fictional review' }, expect.any(String))); });
  it('does not show made-up applications on connection failure', async () => { vi.mocked(engine.get).mockRejectedValue(new Error('Sandbox unavailable')); render(<MerchantOnboarding role="merchant_admin" />); expect(await screen.findByRole('alert')).toHaveTextContent('Sandbox unavailable'); expect(screen.queryByText(aid)).not.toBeInTheDocument(); });
  it('shows error outcomes and submits a versioned manual retry rather than claiming success',async()=>{
    const errored={...detail,jobs:[{id:'kj_error',kind:'PAN',subject_id:'business',request_id:'kj_error',status:'ERROR',attempts:3,retry_round:0,result:{code:'verification_unavailable',provider:'ZOIKO_MOCK',simulated:true}}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path===('/v1/merchant_applications/'+aid)?errored:{items:[{id:aid,merchant_id:'mer_test',status:'UNDER_REVIEW',version:7}]},meta:{}} as never));
    vi.mocked(engine.command).mockResolvedValue({data:{id:aid,status:'VERIFICATION_PENDING'},meta:{}} as never);
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText('ERROR')).toBeInTheDocument();expect(screen.getByText('verification_unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link',{name:'3. Verification & recovery'}));
    fireEvent.change(screen.getByLabelText('Reason for retry'),{target:{value:'Sandbox dependency restored'}});fireEvent.click(screen.getByRole('button',{name:'Retry interrupted checks'}));
    await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/retry',{version:7,reason:'Sandbox dependency restored'},expect.any(String)));
  });

  it('withdraws an approved application through a versioned correction request',async()=>{
    const approved={...detail,status:'APPROVED'};vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?approved:{items:[approved]},meta:{}} as never));vi.mocked(engine.command).mockResolvedValue({data:{id:aid,status:'INFORMATION_REQUIRED'},meta:{}} as never);
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    fireEvent.change(await screen.findByLabelText('Reason for correction'),{target:{value:'Change settlement bank details'}});fireEvent.click(screen.getByRole('button',{name:'Request correction'}));
    await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/remediate',{version:7,reason:'Change settlement bank details'},expect.any(String)));
  });
  it('shows expiry remediation, negative test document options and immutable attempt history',async()=>{
    const information={...detail,status:'INFORMATION_REQUIRED',remediation:{missing_documents:[],expired_document_ids:['kd_test'],requires_resubmission:true},attempt_history:[{job_id:'kj_test',attempt:3,action:'ERROR',actor:'kyc-worker',at:'2026-11-30T00:00:00Z',detail:{code:'verification_timeout'}}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?information:{items:[information]},meta:{}} as never));render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByText(/Expired documents: 1/)).toBeInTheDocument();expect(screen.getByRole('option',{name:'MALWARE'})).toBeInTheDocument();expect(screen.queryByText('verification_timeout')).toBeNull();expect(screen.queryByText(/Inspect worker and callback history/)).toBeNull();expect(screen.queryByRole('button',{name:'approve'})).toBeNull();
  });
  it('offers suspension only for an approved application',async()=>{
    render(<MerchantOnboarding role="compliance_approver" />);fireEvent.click(await screen.findByRole('button',{name:aid}));await screen.findByRole('button',{name:'approve'});expect(screen.queryByRole('button',{name:'suspend'})).toBeNull();
  });

  it('starts with blank identifiers and reports the actual invalid field before saving',async()=>{
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(screen.getByRole('button',{name:'Start application'}));expect(screen.getByLabelText('PAN')).toHaveValue('');
    fireEvent.click(screen.getByRole('button',{name:'Fill optional sandbox test details'}));fireEvent.change(screen.getByLabelText('Business registration reference'),{target:{value:'TESTREG_'}});fireEvent.click(screen.getByRole('button',{name:'Save application'}));
    expect((await screen.findAllByText(/TESTREG_ alone is incomplete/)).length).toBeGreaterThan(0);expect(engine.command).not.toHaveBeenCalled();
  });
  it('moves a successful save into document collection and keeps the application persisted',async()=>{
    vi.mocked(engine.command).mockResolvedValue({data:{id:aid,status:'DRAFT'},meta:{}} as never);
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(screen.getByRole('button',{name:'Start application'}));fireEvent.click(screen.getByRole('button',{name:'Fill optional sandbox test details'}));fireEvent.click(screen.getByRole('checkbox',{name:/I am authorized/}));fireEvent.click(screen.getByRole('button',{name:'Save application'}));
    expect(await screen.findByText('Application saved. Continue to Documents and evidence below.')).toBeInTheDocument();expect(await screen.findByRole('heading',{name:'Documents and evidence'})).toBeInTheDocument();expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications',expect.any(Object),expect.any(String));
  });
  it('shows document guidance, workflow navigation and blocks incomplete submission',async()=>{
    const draft={...detail,status:'DRAFT',policy_version:'IN_SANDBOX_3',submission_issues:['Add PAN for Fictional Signer.'],requirements:[...detail.requirements,{kind:'PAN',subject_id:'person_signatory',expected_fields:{legal_name:'Fictional Signer',tax_pan:'TESTPAN_PERSON'}},{kind:'ADDRESS',subject_id:'person_signatory',expected_fields:{name:'Fictional Signer',address:'Fictional residential address, India'}}]};
    vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(await screen.findByRole('button',{name:aid}));
    expect(await screen.findByRole('navigation',{name:'KYC workflow sections'})).toBeInTheDocument();
    expect(screen.getByText('PAN belonging to this named person, not the business PAN.')).toBeInTheDocument();
    expect(screen.getAllByText('Add PAN for Fictional Signer.').length).toBeGreaterThan(0);
    expect(screen.getByRole('button',{name:'Submit for verification'})).toBeDisabled();
    expect(screen.getByLabelText('Personal PAN')).toHaveValue('TESTPAN_PERSON');
    fireEvent.change(screen.getByLabelText('Search applications'),{target:{value:'not-an-application'}});
    expect(screen.queryByRole('button',{name:aid})).toBeNull();
  });
  it('shows a failed save beside the button and retains the entered details',async()=>{
    vi.mocked(engine.command).mockRejectedValue(new Error('Sandbox session expired'));
    render(<MerchantOnboarding role="merchant_admin" />);
    fireEvent.click(screen.getByRole('button',{name:'Start application'}));
    fireEvent.click(screen.getByRole('button',{name:'Fill optional sandbox test details'}));
    const name=(screen.getByLabelText('Legal name') as HTMLInputElement).value;
    fireEvent.click(screen.getByRole('checkbox',{name:/I am authorized/}));
    fireEvent.click(screen.getByRole('button',{name:'Save application'}));
    expect(await screen.findByText(/Application could not be saved/)).toBeInTheDocument();
    expect(document.getElementById('kyc-save-feedback')).toHaveTextContent('Sandbox session expired');
    expect(screen.getByLabelText('Legal name')).toHaveValue(name);
    expect(screen.getByRole('button',{name:'Save application'})).toBeEnabled();
  });
  it('does not present missing external verification as a simulated pass',async()=>{
    const unverified={...detail,jobs:[{id:'kj_unverified',kind:'PAN',status:'INCONCLUSIVE',attempts:1,result:{provider:'NOT_CONFIGURED',simulated:false,code:'verification_provider_not_configured'}}]};vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?unverified:{items:[unverified]},meta:{}} as never));
    render(<MerchantOnboarding role="merchant_admin" />);fireEvent.click(await screen.findByRole('button',{name:aid}));expect(await screen.findByText('Not verified · provider not connected')).toBeInTheDocument();expect(screen.queryByText('PASSED')).toBeNull();
  });

});

it('requires a fresh explicit opt-in before recording external sandbox consent',async()=>{
 const draft={...detail,status:'DRAFT',documents:[],jobs:[],external_verification:{provider:'CASHFREE_SANDBOX',policy_version:'EXTERNAL_SANDBOX_1',consents:[],attempts:[]}};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
 vi.mocked(engine.command).mockResolvedValue({data:{id:aid,version:7,status:'DRAFT'},meta:{}} as never);
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 fireEvent.click(await screen.findByRole('button',{name:'Review external verification consent'}));
 const grant=screen.getByRole('button',{name:'Authorize sandbox verification'});expect(grant).toBeDisabled();
 fireEvent.click(screen.getByRole('checkbox',{name:/I authorize disclosure/}));expect(grant).not.toBeDisabled();fireEvent.click(grant);
 await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/external_consent',{version:7,action:'grant',policy_version:'EXTERNAL_SANDBOX_1',test_data_only:true},expect.any(String)));
 await waitFor(()=>expect(grant).toBeDisabled());
});
it('does not expose external disclosure controls to a reviewer',async()=>{
 render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 fireEvent.click(await screen.findByRole('link',{name:/3. Verification/}));
 expect(screen.queryByRole('button',{name:'Authorize sandbox verification'})).toBeNull();
});

it('requires renewed opt-in after switching provider and saves hosted product scopes',async()=>{
 const draft={...detail,status:'DRAFT',documents:[],jobs:[]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
 vi.mocked(engine.command).mockResolvedValue({data:{id:aid,version:7,status:'DRAFT'},meta:{}} as never);
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));fireEvent.click(await screen.findByRole('button',{name:'Review external verification consent'}));
 fireEvent.click(screen.getByRole('checkbox',{name:/I authorize disclosure/}));
 fireEvent.change(screen.getByRole('combobox',{name:'Verification provider'}),{target:{value:'SUMSUB_SANDBOX'}});
 const grant=screen.getByRole('button',{name:'Authorize sandbox verification'});expect(grant).toBeDisabled();
 fireEvent.click(screen.getByRole('checkbox',{name:/I authorize disclosure/}));fireEvent.click(grant);
 await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/external_consent',expect.objectContaining({provider:'SUMSUB_SANDBOX',policy_version:'EXTERNAL_SANDBOX_2',scopes:expect.arrayContaining(['IDENTITY','LIVENESS','SANCTIONS','OWNERSHIP'])}),expect.any(String)));
});
it('shows hosted provider state without exposing capture actions to reviewers',async()=>{
 const hosted={...detail,submitted_version:6,provider_sessions:[{id:'ks_test',subject_id:'business',state:'PENDING',provider:'SUMSUB_SANDBOX',level_name:'company-test',polls:2,submission_version:6,evidence:{code:'provider_awaiting_capture_or_review'}}]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?hosted:{items:[hosted]},meta:{}} as never));
 render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));fireEvent.click(await screen.findByRole('link',{name:/3. Verification/}));
 expect(await screen.findByText('business · PENDING')).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Prepare secure capture link'})).toBeNull();expect(screen.queryByRole('link',{name:'Open secure provider capture'})).toBeNull();
});

it('marks missing fields individually, links errors and clears feedback as values are corrected',async()=>{
 render(<MerchantOnboarding role="merchant_admin"/>);
 fireEvent.click(await screen.findByRole('button',{name:'Start application'}));
 fireEvent.click(screen.getByRole('button',{name:'Review submission requirements'}));
 const legal=screen.getByRole('textbox',{name:'Legal name'}),name=screen.getByRole('textbox',{name:'Name'}),identity=screen.getByRole('textbox',{name:'Identity document reference'}),bank=screen.getByRole('textbox',{name:'Bank account number'});
 for(const input of [legal,name,identity,bank]){expect(input).toHaveAttribute('aria-invalid','true');expect(document.getElementById(input.getAttribute('aria-describedby')!)).toHaveClass('kyc-field-error');}
 expect(engine.command).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('link',{name:'Enter the legal name (at least two characters).'}));expect(legal).toHaveFocus();
 fireEvent.change(legal,{target:{value:'Fictional Test Business'}});expect(legal).toHaveAttribute('aria-invalid','false');expect(legal).not.toHaveAttribute('aria-describedby');
 expect(bank).toHaveAttribute('aria-invalid','true');
});
it('highlights personal submission requirements on an existing draft without enabling reviewer editing',async()=>{
 const draft={...detail,status:'DRAFT',documents:[],jobs:[],profile:{...detail.profile,persons:[{...detail.profile.persons[0],tax_pan:'',address:''}]}};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 fireEvent.click(await screen.findByRole('button',{name:'Review required fields'}));
 expect(screen.getByRole('textbox',{name:'Personal PAN'})).toHaveAttribute('aria-invalid','true');
 expect(screen.getByRole('textbox',{name:'Residential address'})).toHaveAttribute('aria-invalid','true');
 expect(engine.command).not.toHaveBeenCalled();
});

it('shows understandable pending processing and a traceable compatible reuse action',async()=>{
 const source='kd_'+'b'.repeat(32);
 const draft={...detail,status:'DRAFT',documents:[{...detail.documents[0],id:source,status:'QUARANTINED',findings:[],processing_status:'UPLOADED_AWAITING_SUBMISSION'}],requirements:[...detail.requirements,{kind:'PAN',subject_id:'person_signatory',reuse_candidates:[{id:source,filename:'owner-pan.pdf',subject_id:'business'}]}],jobs:[]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?draft:{items:[draft]},meta:{}} as never));
 vi.mocked(engine.command).mockResolvedValue({data:{id:'kd_link'},meta:{}} as never);
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 expect(await screen.findByText(/Uploaded — checks start after submission/)).toBeInTheDocument();
 expect(screen.queryByText(/QUARANTINED/)).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Reuse owner-pan.pdf'}));
 await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/reuse_document',{version:7,kind:'PAN',subject_id:'person_signatory',source_document_id:source},expect.any(String)));
});
it('shows document-specific dates for normal evidence instead of one universal expiry',async()=>{
 const normal={...detail,status:'DRAFT',profile:{...detail.profile,tax_pan:'ABCPV1234D'},documents:[],jobs:[],requirements:[{kind:'BANK',subject_id:'business',document_rule:{policy:'IN_EVIDENCE_1',accepted_documents:['Recent bank statement','Cancelled cheque'],document_types:['BANK_STATEMENT','CANCELLED_CHEQUE'],issued_on_required:true,document_expiry_required:false,guidance:'Enter the issue date for a recent statement.'}}]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?normal:{items:[normal]},meta:{}} as never));
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 expect(await screen.findByLabelText('Issue date for BANK business')).toBeInTheDocument();expect(screen.queryByLabelText('Evidence valid until')).toBeNull();
 fireEvent.change(screen.getByRole('combobox',{name:'Document type for BANK business'}),{target:{value:'CANCELLED_CHEQUE'}});
 expect(screen.queryByLabelText('Issue date for BANK business')).toBeNull();expect(screen.queryByLabelText('Printed expiry for BANK business')).toBeNull();
});


it('does not ask for expiry or a one-option selector on a PAN card',async()=>{
 const normal={...detail,status:'DRAFT',profile:{...detail.profile,tax_pan:'ABCPV1234D'},documents:[],jobs:[],requirements:[{kind:'PAN',subject_id:'business',document_rule:{policy:'IN_EVIDENCE_1',accepted_documents:['PAN card'],document_types:['PAN_CARD'],issued_on_required:false,document_expiry_required:false,guidance:'A periodic review date is assigned by policy.'}}]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?normal:{items:[normal]},meta:{}} as never));
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 expect(await screen.findByText('PAN card',{exact:true})).toBeInTheDocument();
 expect(screen.queryByRole('combobox',{name:'Document type for PAN business'})).toBeNull();
 expect(screen.queryByLabelText('Printed expiry for PAN business')).toBeNull();
 expect(screen.queryByLabelText('Issue date for PAN business')).toBeNull();
 expect(screen.getByLabelText('Upload document',{exact:true})).toBeEnabled();
 expect(screen.getByText('Upload and verification guidance').closest('details')).not.toHaveAttribute('open');
});
it('requires printed expiry only for an identity document configured to expire',async()=>{
 const normal={...detail,status:'DRAFT',profile:{...detail.profile,tax_pan:'ABCPV1234D'},documents:[],jobs:[],requirements:[{kind:'IDENTITY',subject_id:'person_signatory',document_rule:{policy:'IN_EVIDENCE_1',accepted_documents:['Passport'],document_types:['IDENTITY_DOCUMENT'],issued_on_required:false,document_expiry_required:true,guidance:'Enter the expiry printed on the identity document.'}}]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?normal:{items:[normal]},meta:{}} as never));
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 const expiry=await screen.findByLabelText('Printed expiry for IDENTITY person_signatory');
 expect(screen.getByLabelText('Upload document',{exact:true})).toBeDisabled();
 fireEvent.change(expiry,{target:{value:'2030-01-01'}});
 expect(screen.getByLabelText('Upload document',{exact:true})).toBeEnabled();
});

it('shows requirement provenance, no invented expiry and an explicitly blocked CKYCR route',async()=>{
 const current={...detail,status:'DRAFT',documents:[{...detail.documents[0],expires_on:null,status:'QUARANTINED',findings:[],processing_status:'UPLOADED_AWAITING_SUBMISSION'}],jobs:[],ckycr:{status:'BLOCKED_NOT_AUTHORIZED',reason:'Authorized reporting-entity credentials are not configured.',consent_events:[]},requirements:[{kind:'PAN',subject_id:'business',policy_mapping:{classification:'REGULATORY_BASELINE',basis:'RBI KYC paragraph 23',method:'Authorized PAN verification; upload alone is not verification',sources:[{url:'https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13141',section:'23'}]}}]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?current:{items:[current]},meta:{}} as never));
 vi.mocked(engine.command).mockResolvedValue({data:{consent_recorded:true,retrieval_status:'BLOCKED_NOT_AUTHORIZED'},meta:{}} as never);
 render(<MerchantOnboarding role="merchant_admin"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 expect(await screen.findByText(/no assumed expiry/)).toBeInTheDocument();
 expect(screen.getByText(/RBI KYC paragraph 23/)).toBeInTheDocument();
 expect(screen.getByText(/Authorized reporting-entity credentials/)).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Consent to authorized CKYCR retrieval'}));
 await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/'+aid+'/ckycr_consent',{version:7,subject_id:'business',action:'grant',purpose:'MERCHANT_CDD',policy_version:'CKYCR_CONSENT_1'},expect.any(String)));
});

it('removes raw list assessments, provider signals and private notes for merchants and on role downgrade',async()=>{
 const raw={...detail,risk:{policy_version:'IN_SANDBOX_4',score:99,level:'HIGH',method:'RULES',flags:[{code:'DUPLICATE_IDENTITY',severity:'HIGH',reason:'PRIVATE_CANARY',remediation:'PRIVATE_CANARY'}]},risk_level:'HIGH',review_escalated:true,assigned_reviewer:'PRIVATE_CANARY',history:[{actor:'reviewer',action:'review.note',at:'2026-12-02T00:00:00Z',detail:{reason:'PRIVATE_CANARY'}}],jobs:[{id:'kj_secret',kind:'PAN',status:'INCONCLUSIVE',attempts:1,result:{code:'screening_hit_PRIVATE_CANARY',provider:'SUMSUB_SANDBOX',simulated:false}}]};
 vi.mocked(engine.get).mockImplementation(async path=>({data:path.endsWith(aid)?raw:{items:[raw]},meta:{}} as never));
 const view=render(<MerchantOnboarding role="payops_approver"/>);fireEvent.click(await screen.findByRole('button',{name:aid}));
 expect(await screen.findByText('Rule score 99/100')).toBeInTheDocument();
 view.rerender(<MerchantOnboarding role="merchant_viewer"/>);
 await waitFor(()=>expect(screen.queryByText('Rule score 99/100')).toBeNull());
 expect(document.body.textContent).not.toContain('PRIVATE_CANARY');
 expect(document.body.textContent).not.toContain('HIGH risk priority');
 expect(screen.queryByText(/Risk & enhanced review/)).toBeNull();
});

it('preserves optional export turnover without treating it as a waiver or capability approval',async()=>{
 const saved=persistedDraft({capabilities:['CARD_PAYMENTS'],category:'RETAIL',annual_turnover_minor:'0',complex_ownership:false,politically_exposed:false,source_of_funds:'',business_model:''});await openDraft();
 const input=screen.getByRole('textbox',{name:/Annual export turnover/});expect(input).toHaveValue('');fireEvent.change(input,{target:{value:'250000'}});fireEvent.click(screen.getByRole('button',{name:'Save revised details'}));await waitFor(()=>expect(saved().profile).toHaveProperty('due_diligence.annual_export_turnover_minor','250000'));
 expect(screen.queryByText(/Rule score/)).toBeNull();
});
