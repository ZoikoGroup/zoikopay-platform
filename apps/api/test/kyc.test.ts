import {ExternalKycPipeline,cashfreeFields,fixtureHash} from '../../../modules/control/src/application/kyc-external.js';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { migrate } from '../dist/migrate.js';
import { KycService, ControlService } from '@zoiko/control';
import { TenantDatabase, sql, id, signWebhook, seal, type RequestContext } from '@zoiko/shared-kernel';
let container: StartedPostgreSqlContainer, db: TenantDatabase, kyc: KycService, control: ControlService;
const context = (sub: string, role: RequestContext['actor']['role'] = 'merchant_admin', tenantId = 'ten_demo'): RequestContext => ({ actor: { sub, role, tenantId, credential: 'oidc' }, traceId: id('trace') });
const maker = context('maker'), reviewer = context('reviewer', 'compliance_reviewer'), checker = context('checker', 'compliance_approver');
const data = () => ({ due_diligence:{capabilities:['CARD_PAYMENTS'],category:'RETAIL',annual_turnover_minor:'0',complex_ownership:false,politically_exposed:false,source_of_funds:'',business_model:''}, legal_name: 'ABC Shoes Sandbox', entity_type: 'SOLE_PROPRIETOR', address: 'Synthetic street, India', country: 'IN', activity: 'Fictional footwear', tax_pan: 'TESTPAN_ABC', gst_applicable: false, gstin: '', registration_id: 'TESTREG_ABC', persons: [{ id: 'person_signatory', name: 'Fictional Signer', role: 'SIGNATORY', ownership_percent: 100, tax_pan:'TESTPAN_PERSON',address:'Fictional residential address, India',identity_reference: 'TESTID_SIGNER' }], bank: { holder: 'ABC Shoes Sandbox', account: 'TESTBANK_ABC', ifsc: 'TESTIFSC_ABC' }, contact:{email:'support@example.test',phone:'+91 90000 00000',website:''},consent: true });
beforeAll(async () => { container = await new PostgreSqlContainer('postgres:16.6-alpine').withDatabase('zoikopay_pilot').withUsername('pilot_admin').withPassword('local-dev-only-admin').start(); await migrate(container.getConnectionUri()); const url = new URL(container.getConnectionUri()); url.username = 'zp_control'; url.password = 'local-dev-only-control'; db = new TenantDatabase('control', url.href); kyc = new KycService(db, { dataKey: 'a'.repeat(64), callbackSecret: 'synthetic-callback-only-secret-32-chars' }); control = new ControlService(db, { dataKey: 'a'.repeat(64), allowedOrigins: [] }); }, 120000);
afterAll(async () => { await db?.close(); await container?.stop(); });
async function application(overrides: Record<string, unknown> = {}) { const n = id('test'), p = data(); p.tax_pan='TESTPAN_'+n.toUpperCase();p.registration_id='TESTREG_'+n.toUpperCase();p.bank.account='TESTBANK_'+n.toUpperCase();p.persons[0]!.identity_reference='TESTID_'+n.toUpperCase();p.persons[0]!.tax_pan='TESTPAN_PERSON_'+n.slice(-20).toUpperCase();p.legal_name += ' ' + n; p.bank.holder = p.legal_name; p.persons[0]!.name += ' ' + n; return await kyc.create(maker, { profile: { ...p, ...overrides } }, id('request')); }
async function evidence(aid: string, scenario = 'PASS') {
  let a = await kyc.get(maker, aid);
  for (const r of a.requirements) {
const fields = r.expected_fields;
    await kyc.upload(maker, aid, { version: a.version, kind: r.kind, subject_id: r.subject_id, filename: r.kind + '.json', mime: 'application/vnd.zoiko.synthetic-document+json', content_base64: Buffer.from(JSON.stringify({ synthetic: true, application_id:aid,document_kind:r.kind,subject_id:r.subject_id,scenario, fields })).toString('base64'), expires_on: '2030-01-01' }, id('request')); a = await kyc.get(maker, aid);
}
  return a;
}
async function processAll(aid: string,service=kyc) { for (let i = 0; i < 160; i++) { if (!await service.process('ten_demo')) break; } return service.get(maker, aid); }
describe('persisted merchant KYC', () => {
  it('saves a minimal encrypted draft but cannot submit, verify or execute payments',async()=>{
    const created=await kyc.create(maker,{profile:{legal_name:'Fictional incomplete draft '+id('draft'),entity_type:'INDIVIDUAL',country:'IN',consent:true}},id('request')),aid=String(created.id),a=await kyc.get(maker,aid);
    expect(a.status).toBe('DRAFT');expect(a.profile.bank).toEqual({holder:'',account:'',ifsc:''});expect(a.profile.persons).toEqual([]);expect(a.jobs).toHaveLength(0);expect(a.onboarding_policy.version).toBe('IN_ONBOARDING_1');expect(a.submission_issues.length).toBeGreaterThan(3);
    await expect(kyc.submit(maker,aid,{version:a.version},id('request'))).rejects.toMatchObject({code:'incomplete_application'});
    expect((await control.canExecute(maker,{merchant_id:String(created.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).decision).toBe('DENY');
  });
  it.each(['INDIVIDUAL','SOLE_PROPRIETOR','PARTNERSHIP','LLP','COMPANY','TRUST'])('completes the dynamic %s lifecycle without treating mock evidence as real verification',async(entity_type)=>{
    const tag=id('fixture').slice(-16).toUpperCase(),base=data().persons[0]!,person=(suffix:string,role:'OWNER'|'DIRECTOR'|'SIGNATORY',share:number,relationship:string)=>({...base,id:'person_'+suffix,name:'Fictional '+suffix+' '+tag,role,ownership_percent:share,relationship,tax_pan:'TESTPAN_'+suffix.toUpperCase()+'_'+tag,identity_reference:'TESTID_'+suffix.toUpperCase()+'_'+tag,address:'Fictional '+suffix+' address, India'});
    const persons=entity_type==='TRUST'?[person('trustee','SIGNATORY',0,'TRUSTEE'),person('settlor','OWNER',0,'SETTLOR'),person('beneficiary','OWNER',10,'BENEFICIARY')]:['PARTNERSHIP','LLP'].includes(entity_type)?[person('partner_signer','SIGNATORY',60,'PARTNER'),person('partner','OWNER',40,'PARTNER')]:entity_type==='COMPANY'?[person('director_signer','SIGNATORY',70,'DIRECTOR'),person('owner','OWNER',30,'OTHER')]:[person('signer','SIGNATORY',100,'PROPRIETOR')];
    const gst_applicable=['PARTNERSHIP','COMPANY'].includes(entity_type),created=await application({entity_type,persons,gst_applicable,gstin:gst_applicable?'TESTGST_'+tag:'',...(['INDIVIDUAL','SOLE_PROPRIETOR'].includes(entity_type)?{registration_id:''}:{})}),aid=String(created.id);let a=await evidence(aid);
    expect(a.onboarding_policy.fields.registration_id?.required).toBe(!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(entity_type));expect(a.requirements.some(r=>r.kind==='GST')).toBe(gst_applicable);expect(a.requirements.some(r=>r.kind==='CONSTITUTION')).toBe(['PARTNERSHIP','LLP','COMPANY','TRUST'].includes(entity_type));
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);expect(a.jobs.every(j=>(j.result as {simulated?:boolean})?.simulated===true)).toBe(true);
    const snapshot=await db.tenant('ten_demo',async tx=>(await tx.execute(sql`SELECT requirements_snapshot FROM control.kyc_submissions WHERE application_id=${aid} AND version=${a.submitted_version}`)).rows[0]?.requirements_snapshot);expect((snapshot as {onboarding_policy_version:string}[]).every(x=>x.onboarding_policy_version==='IN_ONBOARDING_1')).toBe(true);
    a=await approve(aid);expect(a.status).toBe('APPROVED');expect(a.real_verification_complete).toBe(false);expect(a.live_enabled).toBe(false);expect(a.payment_capabilities.find(c=>c.capability==='CARD_PAYMENTS')).toMatchObject({activation_status:'ACTIVE',provider_authorized:false,live_enabled:false});
  });
  it('rejects legal-structure and required-field omissions without discarding a saved draft',async()=>{
    const c=await application({entity_type:'COMPANY',persons:[{...data().persons[0]!,relationship:'OTHER'}]}),aid=String(c.id);let a=await kyc.get(maker,aid);expect(a.submission_issues.some(x=>x.includes('director'))).toBe(true);await expect(kyc.submit(maker,aid,{version:a.version},id('request'))).rejects.toMatchObject({code:'incomplete_application'});expect((await kyc.get(maker,aid)).version).toBe(a.version);
    await kyc.update(maker,aid,{version:a.version,profile:{...a.profile,persons:a.profile.persons.map(p=>({...p,relationship:'DIRECTOR'}))}},id('request'));a=await kyc.get(maker,aid);expect(a.submission_issues.some(x=>x.includes('director'))).toBe(false);expect(a.status).toBe('DRAFT');
  });

  it('persists capability requests without activation and binds independent decisions to current KYC',async()=>{
    const c=await application({due_diligence:{...data().due_diligence,capabilities:['CARD_PAYMENTS','WEB_CHECKOUT']},contact:{...data().contact,website:'https://fictional.example.test'}}),aid=String(c.id),input={merchant_id:String(c.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'};let a=await kyc.get(maker,aid);
    expect(a.payment_capabilities.find(x=>x.capability==='CARD_PAYMENTS')).toMatchObject({requested:true,status:'REQUESTED',sandbox_enabled:false,live_enabled:false});
    await expect(kyc.decideCapability(checker,aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'No draft activation permitted'},id('request'))).rejects.toMatchObject({code:'capability_review_not_ready'});
    a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    expect(a.payment_capabilities.find(x=>x.capability==='CARD_PAYMENTS')?.status).toBe('UNDER_REVIEW');
    await expect(kyc.decideCapability(checker,aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'KYC approval must precede activation'},id('request'))).rejects.toMatchObject({code:'merchant_kyc_not_approved'});
    await kyc.review(reviewer,aid,{version:a.version,action:'under_review',reason:'Independent review of sandbox evidence'},id('request'));a=await kyc.get(checker,aid);await kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Independent sandbox KYC decision'},id('request'));a=await kyc.get(maker,aid);
    expect(await control.canExecute(maker,input)).toMatchObject({decision:'DENY',reason:'merchant_capability_not_approved'});
    await expect(kyc.decideCapability(context('maker','compliance_approver'),aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Self activation forbidden'},id('request'))).rejects.toMatchObject({code:'maker_checker'});
    await expect(kyc.decideCapability(context('foreign','compliance_approver','ten_negative'),aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Other tenant forbidden'},id('request'))).rejects.toThrow();
    const body={version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Independent local simulator authorization'},key=id('request');const granted=await kyc.decideCapability(checker,aid,body,key);expect(await kyc.decideCapability(checker,aid,body,key)).toEqual(granted);
    expect(granted.payment_capabilities.find(x=>x.capability==='CARD_PAYMENTS')).toMatchObject({status:'APPROVED',sandbox_enabled:true,live_enabled:false,provider_authorized:false});
    expect((await control.canExecute(maker,input)).decision).toBe('ALLOW');expect((await control.canExecute(maker,{...input,channel:'WEB_CHECKOUT'})).decision).toBe('DENY');
    await expect(kyc.decideCapability(checker,aid,{...body,status:'REJECTED'},id('request'))).rejects.toMatchObject({code:'stale_application'});
    a=await kyc.get(checker,aid);await kyc.decideCapability(checker,aid,{version:a.version,capability:'WEB_CHECKOUT',status:'APPROVED',reason:'Independent website checkout simulation authorization'},id('request'));expect((await control.canExecute(maker,{...input,channel:'WEB_CHECKOUT'})).decision).toBe('ALLOW');
    a=await kyc.get(checker,aid);await kyc.decideCapability(checker,aid,{version:a.version,capability:'CARD_PAYMENTS',status:'RESTRICTED',reason:'Temporarily restrict local card processing'},id('request'));expect((await control.canExecute(maker,input)).decision).toBe('DENY');
    a=await kyc.get(checker,aid);await kyc.decideCapability(checker,aid,{version:a.version,capability:'CARD_PAYMENTS',status:'REJECTED',reason:'Independent local capability rejection'},id('request'));a=await kyc.get(maker,aid);expect(a.payment_capabilities.find(x=>x.capability==='CARD_PAYMENTS')?.status).toBe('REJECTED');
  });
  it('persists multiple capability selections and never authorizes cross-border or unrequested capabilities',async()=>{
    const c=await application({due_diligence:{...data().due_diligence,capabilities:['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER'],source_of_funds:'Fictional capital',business_model:'Fictional online retail'},contact:{...data().contact,website:'https://example.test'}}),aid=String(c.id);let a=await kyc.get(maker,aid);
    expect(a.profile.due_diligence?.capabilities).toEqual(['CARD_PAYMENTS','WEB_CHECKOUT','CROSS_BORDER']);expect(a.payment_capabilities.every(x=>!x.live_enabled&&!x.sandbox_enabled)).toBe(true);expect(a.payment_capabilities.find(x=>x.capability==='CROSS_BORDER')).toMatchObject({status:'RESTRICTED',authorization_required:true});
    a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    await expect(kyc.decideCapability(checker,aid,{version:a.version,capability:'CROSS_BORDER',status:'APPROVED',reason:'Cannot invent acquiring authorization'},id('request'))).rejects.toMatchObject({code:'cross_border_authorization_required'});
    const single=await application(),other=await kyc.get(maker,String(single.id));await expect(kyc.decideCapability(checker,String(single.id),{version:other.version,capability:'WEB_CHECKOUT',status:'APPROVED',reason:'Cannot approve an unrequested capability'},id('request'))).rejects.toMatchObject({code:'capability_not_requested'});
  });

  it('never releases a legacy reverification hold through local simulator success',async()=>{
    const c=await application(),aid=String(c.id);const admin=new TenantDatabase('control',container.getConnectionUri());try{await admin.pool.query("INSERT INTO control.kyc_reverification_holds(tenant_id,application_id,reason,required_assurance) VALUES('ten_demo',$1,'Fictional legacy regression fixture','AUTHORIZED_PROVIDER_SANDBOX')",[aid]);}finally{await admin.close();}
    let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);a=await kyc.get(reviewer,aid);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);
    await kyc.review(reviewer,aid,{version:a.version,action:'under_review',reason:'Reviewed simulated fixture independently'},id('request'));a=await kyc.get(checker,aid);
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Simulation must not release legacy hold'},id('request'))).rejects.toMatchObject({code:'legacy_authorized_reverification_required'});
    expect(await control.canExecute(maker,{merchant_id:String(c.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY',reason:'legacy_authorized_reverification_required'});
  });
  it('locks reviewer ownership, preserves maker-checker and escalates to compliance authority',async()=>{
    const c=await application(),aid=String(c.id),a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);
    let current=await kyc.get(reviewer,aid);await kyc.review(reviewer,aid,{version:current.version,action:'claim',reason:'Claim independent sandbox case'},id('request'));current=await kyc.get(reviewer,aid);expect(current.assigned_reviewer).toBe(reviewer.actor.sub);
    await expect(kyc.review(context('other-reviewer','compliance_reviewer'),aid,{version:current.version,action:'under_review',reason:'Cannot steal assigned case'},id('request'))).rejects.toMatchObject({code:'reviewer_assigned'});
    await expect(kyc.review(reviewer,aid,{version:current.version,action:'assign',assignee:'maker',reason:'Unauthorized reassignment attempt'},id('request'))).rejects.toMatchObject({code:'kyc_forbidden'});
    await expect(kyc.review(checker,aid,{version:current.version,action:'assign',assignee:'unknown-user',reason:'Unknown user is not a reviewer'},id('request'))).rejects.toMatchObject({code:'invalid_reviewer'});
    await kyc.review(checker,aid,{version:current.version,action:'assign',assignee:'00000000-0000-4000-8000-000000000107',reason:'Supervisor assigns registered compliance reviewer'},id('request'));current=await kyc.get(checker,aid);expect(current.assigned_reviewer).toBe('00000000-0000-4000-8000-000000000107');
    await kyc.review(reviewer,aid,{version:current.version,action:'escalate',reason:'Requires enhanced compliance investigation'},id('request'));current=await kyc.get(reviewer,aid);expect(current.review_escalated).toBe(true);expect(current.assigned_reviewer).toBeNull();
    await expect(kyc.review(context('payops','payops_analyst'),aid,{version:current.version,action:'claim',reason:'Payops cannot claim escalated case'},id('request'))).rejects.toMatchObject({code:'kyc_forbidden'});
    await kyc.review(reviewer,aid,{version:current.version,action:'under_review',reason:'Compliance reviewed all current evidence'},id('request'));current=await kyc.get(checker,aid);
    await expect(kyc.review(context('payops-checker','payops_approver'),aid,{version:current.version,action:'approve',reason:'Insufficient final authority'},id('request'))).rejects.toMatchObject({code:'kyc_forbidden'});
    await kyc.review(checker,aid,{version:current.version,action:'approve',reason:'Independent compliance approval'},id('request'));expect((await kyc.get(checker,aid)).status).toBe('APPROVED');
  });
  it('paginates and redacts immutable history without exposing another tenant',async()=>{
    const c=await application(),aid=String(c.id),a=await kyc.get(reviewer,aid);
    for(let n=0;n<53;n++)await kyc.review(reviewer,aid,{version:a.version,action:'note',reason:'Searchable note '+n+' ABCDE1234F bank 1234567890'},id('request'));
    const first=await kyc.historyPage(reviewer,aid,{category:'application',q:'Searchable note'});expect(first.items).toHaveLength(50);expect(first.next_cursor).toBeTruthy();expect(JSON.stringify(first)).not.toContain('ABCDE1234F');
    const second=await kyc.historyPage(reviewer,aid,{category:'application',q:'Searchable note',cursor:first.next_cursor});expect(second.items).toHaveLength(3);expect(second.next_cursor).toBeNull();
    const ids=[...first.items,...second.items].map(x=>(x as {id:string}).id);expect(new Set(ids).size).toBe(53);
    await expect(kyc.historyPage(context('outsider','compliance_reviewer','ten_northwind'),aid,{})).rejects.toThrow();
    await expect(kyc.historyPage(reviewer,aid,{cursor:'invalid'})).rejects.toMatchObject({code:'invalid_history_cursor'});
    expect((await kyc.historyPage(reviewer,aid,{category:'attempts'})).items).toHaveLength(0);
    await db.tenant('ten_demo',async tx=>{await tx.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail,at) SELECT 'kh_'||md5(${aid}||g::text),'ten_demo',${aid},'test-reviewer','review.note',${a.version},'{"reason":"microsecond tie fixture"}'::jsonb,'2026-01-01 00:00:00.123456+00'::timestamptz FROM generate_series(1,53) g`);});
    const ties=await kyc.historyPage(reviewer,aid,{q:'microsecond tie fixture'});expect(ties.items).toHaveLength(50);const older=await kyc.historyPage(reviewer,aid,{q:'microsecond tie fixture',cursor:ties.next_cursor});expect(older.items).toHaveLength(3);

  });
  it('protects immutable KYC history from truncation even with database-owner privileges',async()=>{
    const admin=new TenantDatabase('control',container.getConnectionUri());try{for(const table of ['kyc_history','kyc_job_history','kyc_provider_inbox'])await expect(admin.pool.query('TRUNCATE control.'+table)).rejects.toThrow('append-only');}finally{await admin.close();}
  });
  it('freezes approval material and denies changed or legacy approval bindings',async()=>{
    const c=await application(),aid=String(c.id),a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);await approve(aid);
    const approved=await kyc.get(checker,aid);expect(approved.approval_integrity?.status).toBe('BOUND_SANDBOX_DECISION');
    const decision=approved.decision_history.find(x=>x.action==='review.approve')!;expect(decision.detail).toMatchObject({authority:'compliance_approver',submission_version:approved.submitted_version});expect(JSON.stringify(decision.detail)).not.toContain(approved.profile.tax_pan);
    const admin=new TenantDatabase('control',container.getConnectionUri());try{await admin.pool.query("UPDATE control.kyc_jobs SET result=result||'{\"code\":\"changed_after_approval\"}'::jsonb WHERE application_id=$1",[aid]);}finally{await admin.close();}
    expect((await kyc.get(checker,aid)).approval_integrity?.status).toBe('merchant_kyc_approval_evidence_changed');
    expect(await control.canExecute(maker,{merchant_id:String(c.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY',reason:'merchant_kyc_approval_evidence_changed'});
  });
  it('reports concrete access blockers without claiming an unconfigured provider is connected',async()=>{
    const c=await application(),a=await kyc.get(maker,String(c.id)),readiness=a.verification_readiness;
    expect(readiness).toMatchObject({environment:'sandbox',real_verified:false,live_enabled:false});
    for(const check of readiness.checks){expect(check.real_verified).toBe(false);expect(check.authorized_provider_connected).toBe(false);expect(check.status).toBe('BLOCKED');expect(check.blockers.some(b=>b.code==='PROVIDER_ACCOUNT_AND_CREDENTIALS_REQUIRED')).toBe(true);}
    expect(readiness.ckycr.blockers.map(b=>b.code)).toContain('CKYCR_CURRENT_API_CONTRACT_REQUIRED');
    expect(JSON.stringify(readiness)).not.toContain(a.profile.tax_pan);
  });
  it('persists idempotent subject-specific CKYCR consent without authorizing retrieval',async()=>{
    const created=await application(),aid=String(created.id),a=await kyc.get(maker,aid),body={version:a.version,action:'grant',subject_id:'business',purpose:'MERCHANT_CDD',policy_version:'CKYCR_CONSENT_1'},key=id('request');
    const first=await kyc.ckycrConsent(maker,aid,body,key);expect(await kyc.ckycrConsent(maker,aid,body,key)).toEqual(first);expect(first).toMatchObject({retrieval_status:'BLOCKED_NOT_AUTHORIZED',satisfies_requirements:false,live_enabled:false});
    expect((await kyc.get(maker,aid)).ckycr.consent_events).toHaveLength(1);
    await expect(kyc.ckycrConsent(reviewer,aid,body,id('request'))).rejects.toMatchObject({code:'kyc_forbidden'});
    await expect(kyc.ckycrConsent(context('outsider','merchant_admin','ten_negative'),aid,body,id('request'))).rejects.toThrow();
    await expect(kyc.ckycrConsent(maker,aid,{...body,subject_id:'person_unknown'},id('request'))).rejects.toMatchObject({code:'invalid_ckycr_consent'});
    await kyc.ckycrConsent(maker,aid,{...body,action:'revoke'},id('request'));expect((await kyc.get(maker,aid)).ckycr.consent_events).toHaveLength(2);
    expect((await kyc.get(maker,aid)).jobs).toHaveLength(0);
  });
  it('stores non-expiring normal evidence as NULL and freezes every requirement basis at submission',async()=>{
    const created=await application(),aid=String(created.id);let a=await kyc.get(maker,aid);
    await kyc.upload(maker,aid,{version:a.version,kind:'PAN',subject_id:'business',filename:'fictional.pdf',mime:'application/pdf',content_base64:Buffer.from('%PDF-1.4\nFictional PAN document '+aid+'\n%%EOF').toString('base64')},id('request'));
    a=await kyc.get(maker,aid);expect(a.documents[0]).toMatchObject({expires_on:null,validity_policy:'IN_EVIDENCE_2',processing_status:'UPLOADED_AWAITING_SUBMISSION'});
    await evidence(aid);a=await kyc.get(maker,aid);await kyc.submit(maker,aid,{version:a.version},id('request'));
    const snapshot=await db.tenant('ten_demo',async tx=>(await tx.execute(sql`SELECT evidence_policy,requirements_snapshot,assurance FROM control.kyc_submissions WHERE application_id=${aid}`)).rows[0]);
    expect(snapshot).toMatchObject({evidence_policy:'IN_EVIDENCE_2',assurance:'SANDBOX_ONLY'});expect(snapshot!.requirements_snapshot).toHaveLength(a.requirements.length);
    for(const item of snapshot!.requirements_snapshot as Record<string,unknown>[])expect(item).toMatchObject({mock_evidence_acceptable_for_real_approval:false});
  });
  it('links a typed personal OVD to address evidence but creates independent scans and field checks',async()=>{
    const suffix=id('test').slice(-16).toUpperCase(),created=await application({persons:[{...data().persons[0]!,identity_type:'PASSPORT',tax_pan:'TESTPAN_'+suffix,identity_reference:'TESTID_'+suffix}]}),aid=String(created.id);let a=await kyc.get(maker,aid);const person=a.profile.persons[0]!;
    const source=await kyc.upload(maker,aid,{version:a.version,kind:'IDENTITY',subject_id:person.id,filename:'fictional-passport.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,scenario:'PASS',fields:{name:person.name,identity_reference:person.identity_reference,address:person.address}})).toString('base64'),document_expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);
    const link=await kyc.reuseDocument(maker,aid,{version:a.version,kind:'ADDRESS',subject_id:person.id,source_document_id:source.id},id('request'));a=await kyc.get(maker,aid);
    expect(a.documents.find(d=>d.id===link.id)).toMatchObject({document_type:'GOVERNMENT_ADDRESS',source_document_id:source.id,status:'QUARANTINED'});expect(a.jobs).toHaveLength(0);
    for(const r of a.requirements.filter(r=>!(r.subject_id===person.id&&['IDENTITY','ADDRESS'].includes(r.kind)))){await kyc.upload(maker,aid,{version:a.version,kind:r.kind,subject_id:r.subject_id,filename:r.kind+'.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,document_kind:r.kind,subject_id:r.subject_id,scenario:'PASS',fields:r.expected_fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);}
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.filter(j=>j.kind==='DOCUMENT'&&[source.id,link.id].includes(j.document_id!))).toHaveLength(2);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);expect(a.real_verification_complete).toBe(false);
  });
  it('verifies an explicit senior-management fallback without pretending a zero-percent person is an equity owner',async()=>{
    const n=id('test').slice(-16).toUpperCase(),created=await application({entity_type:'COMPANY',persons:[{...data().persons[0]!,name:'Fictional Senior '+n,relationship:'DIRECTOR',ownership_percent:0,senior_managing_official:true,tax_pan:'TESTPAN_'+n,identity_reference:'TESTID_'+n}]}),aid=String(created.id);let a=await evidence(aid);
    expect(a.ownership_scope).toMatchObject({beneficial_owner_ids:[],senior_management_fallback_ids:['person_signatory'],complete:true});
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);await approve(aid);a=await kyc.get(maker,aid);expect(a).toMatchObject({status:'APPROVED',approval_assurance:'SANDBOX_ONLY',real_verification_complete:false,live_enabled:false});
  });
  it('links compatible proprietor PAN evidence, rescans each requirement and requires independent approval',async()=>{
    const pan='TESTPAN_'+id('test').slice(-20).toUpperCase(),person={...data().persons[0]!,name:'Fictional Reuse Owner '+id('test'),identity_reference:'TESTID_'+id('test').slice(-20).toUpperCase(),tax_pan:pan};
    const created=await application({tax_pan:pan,persons:[person]}),aid=String(created.id);let a=await kyc.get(maker,aid);
    const requirement=a.requirements.find(r=>r.kind==='PAN'&&r.subject_id==='business')!;
    const content=Buffer.from(JSON.stringify({synthetic:true,scenario:'PASS',fields:requirement.expected_fields})).toString('base64');
    const source=await kyc.upload(maker,aid,{version:a.version,kind:'PAN',subject_id:'business',filename:'proprietor-pan.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:content,expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);
    expect(a.requirements.find(r=>r.kind==='PAN'&&r.subject_id===person.id)?.reuse_candidates).toContainEqual(expect.objectContaining({id:source.id}));
    const request={version:a.version,kind:'PAN',subject_id:person.id,source_document_id:source.id},key=id('request');
    await expect(kyc.reuseDocument(maker,aid,{...request,version:a.version-1},id('request'))).rejects.toMatchObject({code:'stale_application'});
    const [linked,replayed]=await Promise.all([kyc.reuseDocument(maker,aid,request,key),kyc.reuseDocument(maker,aid,request,key)]);expect(replayed).toEqual(linked);
    a=await kyc.get(maker,aid);expect(a.documents.find(d=>d.id===linked.id)).toMatchObject({source_document_id:source.id,status:'QUARANTINED',processing_status:'UPLOADED_AWAITING_SUBMISSION'});expect(a.jobs).toHaveLength(0);
    await expect(kyc.reuseDocument(reviewer,aid,{...request,version:a.version},id('request'))).rejects.toMatchObject({code:'kyc_forbidden'});
    await expect(kyc.reuseDocument(context('outsider','merchant_admin','ten_negative'),aid,{...request,version:a.version},id('request'))).rejects.toThrow();
    await expect(kyc.reuseDocument(maker,aid,{...request,version:a.version,kind:'BANK',subject_id:'business'},id('request'))).rejects.toMatchObject({code:'evidence_reuse_not_allowed'});
    await expect(kyc.upload(maker,aid,{version:a.version,kind:'ADDRESS',subject_id:'business',filename:'renamed.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:content,expires_on:'2030-01-01'},id('request'))).rejects.toMatchObject({code:'duplicate_evidence_requires_link'});
    for(const r of a.requirements.filter(r=>r.kind!=='PAN')){await kyc.upload(maker,aid,{version:a.version,kind:r.kind,subject_id:r.subject_id,filename:r.kind+'.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,document_kind:r.kind,subject_id:r.subject_id,scenario:'PASS',fields:r.expected_fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);}
    let reusedScans=0;
    const scanning=new KycService(db,{dataKey:'a'.repeat(64),inspector:async(_mime,bytes)=>{if(bytes.toString('base64')===content)reusedScans++;return {scan:{engine:'OFFLINE_SCAN_COUNTER',status:'CLEAN',simulated:true},extraction:{text:'Fictional readable evidence',fields:JSON.parse(bytes.toString()).fields,engine:'OFFLINE_FIELDS',simulated:true,authenticity:'NOT_ESTABLISHED'},findings:[]};}});
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid,scanning);
    expect(reusedScans).toBe(2);
    expect(a.jobs.filter(j=>j.kind==='DOCUMENT'&&[source.id,linked.id].includes(j.document_id!))).toHaveLength(2);
    expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);expect(a.status).toBe('UNDER_REVIEW');
    await expect(kyc.review(maker,aid,{version:a.version,action:'approve',reason:'Maker must never approve reused evidence'},id('request'))).rejects.toThrow();
    await approve(aid);expect((await kyc.get(maker,aid)).status).toBe('APPROVED');
  });
  it('supersedes linked evidence when its original is replaced and rejects reuse chains',async()=>{
    const pan='TESTPAN_'+id('test').slice(-20).toUpperCase(),person={...data().persons[0]!,tax_pan:pan};
    const c=await application({tax_pan:pan,persons:[person]}),aid=String(c.id);let a=await kyc.get(maker,aid);
    const bytes=Buffer.from(JSON.stringify({synthetic:true,scenario:'PASS',fields:a.requirements.find(r=>r.kind==='PAN'&&r.subject_id==='business')!.expected_fields})).toString('base64');
    const input={kind:'PAN',subject_id:'business',filename:'pan.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:bytes,expires_on:'2030-01-01'};
    const source=await kyc.upload(maker,aid,{...input,version:a.version},id('request'));a=await kyc.get(maker,aid);const linked=await kyc.reuseDocument(maker,aid,{version:a.version,kind:'PAN',subject_id:person.id,source_document_id:source.id},id('request'));a=await kyc.get(maker,aid);
    await expect(kyc.reuseDocument(maker,aid,{version:a.version,kind:'PAN',subject_id:'business',source_document_id:linked.id},id('request'))).rejects.toMatchObject({code:'evidence_reuse_not_allowed'});
    await kyc.upload(maker,aid,{...input,version:a.version,content_base64:bytes},id('request'));
    a=await kyc.get(maker,aid);expect(a.documents.find(d=>d.id===source.id)?.status).toBe('SUPERSEDED');expect(a.documents.find(d=>d.id===linked.id)?.status).toBe('SUPERSEDED');
    await expect(kyc.submit(maker,aid,{version:a.version},id('request'))).rejects.toMatchObject({code:'missing_documents'});
    const replacement=a.documents.find(d=>d.kind==='PAN'&&d.subject_id==='business'&&d.status!=='SUPERSEDED')!;
    await kyc.reuseDocument(maker,aid,{version:a.version,kind:'PAN',subject_id:person.id,source_document_id:replacement.id},id('request'));a=await kyc.get(maker,aid);
    for(const r of a.requirements.filter(r=>!a.documents.some(d=>d.kind===r.kind&&d.subject_id===r.subject_id&&d.status!=='SUPERSEDED'))){await kyc.upload(maker,aid,{version:a.version,kind:r.kind,subject_id:r.subject_id,filename:'remaining.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,application_id:aid,document_kind:r.kind,subject_id:r.subject_id,scenario:'PASS',fields:r.expected_fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);}
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    const panDocs=a.documents.filter(d=>d.kind==='PAN'&&d.status!=='SUPERSEDED');expect(panDocs).toHaveLength(2);
    for(const doc of panDocs)expect(a.jobs.find(j=>j.document_id===doc.id&&j.submission_version===a.submitted_version)).toMatchObject({attempts:1});
    expect(a.status).toBe('UNDER_REVIEW');
  });


  it('rejects malicious reused evidence independently and prevents approval or further reuse',async()=>{
    const pan='TESTPAN_'+id('test').slice(-20).toUpperCase(),person={...data().persons[0]!,name:'Fictional Malware Owner '+id('test'),tax_pan:pan};
    const c=await application({tax_pan:pan,persons:[person]}),aid=String(c.id);let a=await evidence(aid);
    const original=a.documents.find(d=>d.kind==='PAN'&&d.subject_id==='business')!;
    const fields=a.requirements.find(r=>r.kind==='PAN'&&r.subject_id==='business')!.expected_fields;
    const root=await kyc.upload(maker,aid,{version:a.version,kind:'PAN',subject_id:'business',filename:'labelled-malware-test.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,scenario:'MALWARE',fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));
    a=await kyc.get(maker,aid);
    expect(a.documents.find(d=>d.id===original.id)?.status).toBe('SUPERSEDED');
    const link=await kyc.reuseDocument(maker,aid,{version:a.version,kind:'PAN',subject_id:person.id,source_document_id:root.id},id('request'));
    a=await kyc.get(maker,aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    for(const docId of [root.id,link.id]){expect(a.documents.find(d=>d.id===docId)?.status).toBe('REJECTED');expect(a.jobs.find(j=>j.document_id===docId)?.status).toBe('FAILED');}
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Malicious source and link must block approval'},id('request'))).rejects.toMatchObject({code:'verification_incomplete'});
    expect(await control.canExecute(maker,{merchant_id:String(c.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY'});
    await kyc.remediate(maker,aid,{version:a.version,reason:'Replace rejected source and linked requirements'},id('request'));a=await kyc.get(maker,aid);
    await expect(kyc.reuseDocument(maker,aid,{version:a.version,kind:'PAN',subject_id:person.id,source_document_id:root.id},id('request'))).rejects.toMatchObject({code:'evidence_reuse_not_allowed'});
  });
  it('persists enhanced risk assessments and refuses submission without enhanced rationale',async()=>{
    const due={...data().due_diligence,category:'REGULATED',politically_exposed:true},created=await application({due_diligence:due}),aid=String(created.id);
    let a=await kyc.get(maker,aid);expect(a.risk).toMatchObject({level:'HIGH',enhanced_due_diligence:true,confidence:null});expect(a.requirements).toContainEqual(expect.objectContaining({kind:'EDD'}));
    await expect(kyc.submit(maker,aid,{version:a.version},id('request'))).rejects.toMatchObject({code:'incomplete_application'});
    await kyc.update(maker,aid,{version:a.version,profile:{...a.profile,due_diligence:{...due,source_of_funds:'Fictional capital contribution',business_model:'Fictional regulated service evidence'}}},id('request'));
    a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    expect(a.risk_snapshot?.assessment).toMatchObject({policy_version:'IN_SANDBOX_4',enhanced_due_diligence:true});expect(a.jobs).toContainEqual(expect.objectContaining({kind:'EDD',status:'PASSED'}));
    await expect(kyc.review(context('operational-checker','payops_approver'),aid,{version:a.version,action:'approve',reason:'Operational reviewer must not approve enhanced due diligence'},id('request'))).rejects.toMatchObject({code:'kyc_forbidden'});
    await expect(db.tenant('ten_demo',tx=>tx.execute(sql`DELETE FROM control.kyc_risk_assessments WHERE application_id=${aid}`))).rejects.toThrow();
  });
  it('detects same-tenant duplicate identity references and blocks approval and execution',async()=>{
    const first=await application(),aid=String(first.id);let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);await approve(aid);
    a=await kyc.get(maker,aid);await application({tax_pan:a.profile.tax_pan});
    expect((await kyc.get(maker,aid)).risk.duplicate_identity).toBe(true);
    expect(await control.canExecute(maker,{merchant_id:String(first.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY',reason:'merchant_duplicate_identity_review_required'});
    const index=await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT fingerprint FROM control.kyc_identity_index WHERE application_id=${aid}`));expect(JSON.stringify(index.rows)).not.toContain(a.profile.tax_pan);
    const otherTenant=await kyc.create(context('other-maker','merchant_admin','ten_negative'),{profile:a.profile},id('request'));expect((await kyc.get(context('other-maker','merchant_admin','ten_negative'),String(otherTenant.id))).risk.duplicate_identity).toBe(false);
  });
  it('does not turn a cross-border capability request into card execution permission',async()=>{
    const due={...data().due_diligence,capabilities:['CROSS_BORDER'],source_of_funds:'Fictional share capital',business_model:'Fictional export retail'},created=await application({due_diligence:due}),aid=String(created.id);
    let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);a=await approve(aid);expect(a.status).toBe('APPROVED');
    expect(await control.canExecute(maker,{merchant_id:String(created.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY',reason:'merchant_capability_not_enabled'});
  });
  it('saves incomplete drafts but refuses submission without contact and personal details',async()=>{
    const created=await application({contact:undefined,persons:[{...data().persons[0]!,tax_pan:undefined,address:undefined}]}),aid=String(created.id);
    const draft=await kyc.get(maker,aid);expect(draft.status).toBe('DRAFT');expect(draft.submission_issues).toHaveLength(3);
    await expect(kyc.submit(maker,aid,{version:draft.version},id('request'))).rejects.toMatchObject({code:'incomplete_application'});
    expect((await kyc.get(maker,aid)).jobs).toHaveLength(0);
  });
  it('cannot approve a merchant with a failed personal PAN even when business checks pass',async()=>{
    const created=await application({persons:[{...data().persons[0]!,tax_pan:'TESTPAN_FAIL'}]}),aid=String(created.id),ready=await evidence(aid);
    await kyc.submit(maker,aid,{version:ready.version},id('request'));const a=await processAll(aid);
    expect(a.jobs.find(j=>j.kind==='PAN'&&j.subject_id==='business')?.status).toBe('PASSED');
    expect(a.jobs.find(j=>j.kind==='PAN'&&j.subject_id==='person_signatory')?.status).toBe('FAILED');
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Must not bypass personal PAN'},id('request'))).rejects.toMatchObject({code:'verification_incomplete'});
  });
  it('refuses a signed mock callback for a normal personal PAN',async()=>{
    const created=await application({persons:[{...data().persons[0]!,tax_pan:'ABCDE1234F'}]}),aid=String(created.id),ready=await evidence(aid);
    await kyc.submit(maker,aid,{version:ready.version},id('request'));
    const a=await kyc.get(maker,aid),job=a.jobs.find(j=>j.kind==='PAN'&&j.subject_id==='person_signatory')!;
    const raw=JSON.stringify({event_id:id('evt'),tenant_id:'ten_demo',job_id:job.id,request_id:job.request_id,result:{outcome:'PASSED',provider:'ZOIKO_MOCK',simulated:true}});
    await expect(kyc.callback(raw,signWebhook(raw,'synthetic-callback-only-secret-32-chars'))).rejects.toMatchObject({code:'verification_provider_not_configured'});
    const processed=await processAll(aid);expect(processed.jobs.find(j=>j.id===job.id)?.result).toMatchObject({provider:'CASHFREE_SANDBOX',outcome:'INCONCLUSIVE',simulated:false});
  });
  it('round trips encrypted support contacts without claiming contact verification',async()=>{
    const contact={email:'support@example.test',phone:'+91 90000 00000',website:'https://example.test'};
    const created=await application({contact});
    const saved=await kyc.get(maker,String(created.id));
    expect(saved.profile.contact).toEqual(contact);
    expect(saved.status).toBe('DRAFT');
    expect(saved.live_enabled).toBe(false);
  });
  it('replays creation without duplicate merchant, rejects changed request and isolates tenants', async () => { const key = id('request'), body = { profile: data() }, a = await kyc.create(maker, body, key); expect(await kyc.create(maker, body, key)).toEqual(a); await expect(kyc.create(maker, { profile: { ...data(), legal_name: 'Different' } }, key)).rejects.toMatchObject({ code: 'idempotency_conflict' }); await expect(kyc.get(context('outsider', 'merchant_admin', 'ten_negative'), String(a.id))).rejects.toMatchObject({ status: 404 }); await expect(kyc.list({ ...maker, actor: { ...maker.actor, credential: 'api-key' } })).rejects.toMatchObject({ status: 403 }); });
  it('blocks missing documents, stale commands and review by the maker', async () => { const a = await application(), aid = String(a.id); await expect(kyc.submit(maker, aid, { version: 1 }, id('request'))).rejects.toMatchObject({ code: 'missing_documents' }); await expect(kyc.update(maker, aid, { version: 0, profile: data() }, id('request'))).rejects.toMatchObject({ code: 'stale_application' }); await expect(kyc.review(context('maker', 'compliance_approver'), aid, { version: 1, action: 'note', reason: 'Own review' }, id('request'))).rejects.toMatchObject({ code: 'maker_checker' }); });
  it('finishes a complete mock flow, requires independent approval, and revokes payment eligibility on suspension', async () => {
    const created = await application(), aid = String(created.id), ready = await evidence(aid);
    const eligible = async () => control.canExecute(maker, { merchant_id: String(created.merchant_id), amount_minor: '2000', currency: 'USD', method: 'card', processor: 'SIM', territory: 'US' });
    expect((await eligible()).decision).toBe('DENY');
    await kyc.submit(maker, aid, { version: ready.version }, id('request')); let a = await processAll(aid); expect(a.status).toBe('UNDER_REVIEW'); expect(a.jobs.every(j => j.status === 'PASSED')).toBe(true);
    await expect(kyc.review(checker, aid, { version: a.version, action: 'approve', reason: 'All checks passed' }, id('request'))).rejects.toMatchObject({ code: 'independent_checker_required' });
    await kyc.review(reviewer, aid, { version: a.version, action: 'under_review', reason: 'Evidence reviewed independently' }, id('request')); a = await kyc.get(checker, aid);
    await expect(kyc.review(context('reviewer', 'compliance_approver'), aid, { version: a.version, action: 'approve', reason: 'Approve my recommendation' }, id('request'))).rejects.toMatchObject({ code: 'independent_checker_required' });
    await kyc.review(checker, aid, { version: a.version, action: 'approve', reason: 'Independent approval' }, id('request')); a = await kyc.get(maker, aid); expect(a.status).toBe('APPROVED'); expect(a.live_enabled).toBe(false);
    expect(await control.merchant(maker, String(created.merchant_id))).toMatchObject({status:'ACTIVE'});
    const cell = await db.tenant('ten_demo', async tx => (await tx.execute(sql`SELECT market,method FROM control.legal_cells WHERE id=(SELECT legal_cell_id FROM control.merchants WHERE id=${String(created.merchant_id)})`)).rows[0]!);
    a=await kyc.get(checker,aid);await kyc.decideCapability(checker,aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Explicit sandbox card capability approval'},id('request'));a=await kyc.get(checker,aid);
    expect((await control.canExecute(maker, { merchant_id: String(created.merchant_id), amount_minor: '2000', currency: 'USD', method: String(cell.method), processor: 'SIM', territory: String(cell.market) })).decision).toBe('ALLOW');
    await kyc.review(checker, aid, { version: a.version, action: 'suspend', reason: 'Review required following change' }, id('request')); expect((await eligible()).decision).toBe('DENY');
    const stored = await db.tenant('ten_demo', async tx => (await tx.execute(sql`SELECT profile_cipher FROM control.kyc_applications WHERE id=${aid}`)).rows[0]!); expect(stored.profile_cipher).not.toContain('ABC Shoes');
    await expect(db.tenant('ten_demo', async tx => tx.execute(sql`DELETE FROM control.kyc_history WHERE application_id=${aid}`))).rejects.toThrow();
  });
  it('retains acceptable evidence through targeted correction, reruns checks and requires independent reapproval',async()=>{
    const c=await application(),aid=String(c.id);let a=await evidence(aid);
    const target=a.documents.find(d=>d.kind==='BANK')!;
    const upload=async(scenario:string)=>{const r=a.requirements.find(r=>r.kind==='BANK')!;await kyc.upload(maker,aid,{version:a.version,kind:r.kind,subject_id:r.subject_id,filename:'bank.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,application_id:aid,scenario,fields:r.expected_fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);};
    await upload('ALTERED');await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    const bad=a.documents.find(d=>d.kind==='BANK'&&d.status!=='SUPERSEDED')!;
    const retained=a.documents.filter(d=>d.status!=='SUPERSEDED'&&d.id!==bad.id).map(d=>d.id),oldSubmission=a.submitted_version;
    expect(retained.length).toBeGreaterThan(0);
    await expect(kyc.review(reviewer,aid,{version:a.version,action:'request_information',reason:'Replace bank proof with a complete readable document',correction_document_ids:[target.id]},id('request'))).rejects.toMatchObject({code:'invalid_correction_documents'});
    await kyc.review(reviewer,aid,{version:a.version,action:'request_information',reason:'Replace bank proof with a complete readable document',correction_document_ids:[bad.id]},id('request'));a=await kyc.get(maker,aid);
    expect(a.remediation.correction_request).toMatchObject({document_ids:[bad.id],reason:expect.stringContaining('bank proof')});
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Must not approve during remediation'},id('request'))).rejects.toThrow();
    expect((await control.canExecute(maker,{merchant_id:String(c.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).decision).toBe('DENY');
    await expect(kyc.submit(maker,aid,{version:a.version},id('request'))).rejects.toMatchObject({code:'document_corrections_required'});
    await upload('PASS');expect(a.documents.filter(d=>retained.includes(d.id)).every(d=>d.status==='READY')).toBe(true);
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);
    expect(a.submitted_version).not.toBe(oldSubmission);expect(a.jobs.filter(j=>j.submission_version===a.submitted_version).every(j=>j.status==='PASSED')).toBe(true);
    for(const did of retained)expect(a.jobs.some(j=>j.document_id===did&&j.submission_version===a.submitted_version)).toBe(true);
    expect(a.jobs.some(j=>j.submission_version===oldSubmission&&j.document_id===bad.id)).toBe(true);
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Cannot reuse prior recommendation'},id('request'))).rejects.toThrow();
    a=await approve(aid);expect(a.status).toBe('APPROVED');expect(a.documents.filter(d=>retained.includes(d.id))).toHaveLength(retained.length);
    expect(a.history.some(h=>h.action==='review.request_information')).toBe(true);
  });
  it('retains unreadable/alteration findings and blocks approval; replacement creates fresh evidence', async () => {
    const created = await application(), aid = String(created.id), ready = await evidence(aid, 'ALTERED'); await kyc.submit(maker, aid, { version: ready.version }, id('request')); let a = await processAll(aid); expect(a.jobs.some(j => j.status === 'INCONCLUSIVE')).toBe(true);
    await kyc.review(reviewer, aid, { version: a.version, action: 'under_review', reason: 'Inspect alteration signal' }, id('request')); a = await kyc.get(checker, aid); await expect(kyc.review(checker, aid, { version: a.version, action: 'approve', reason: 'Should not bypass signal' }, id('request'))).rejects.toMatchObject({ code: 'verification_incomplete' });
    await kyc.review(reviewer, aid, { version: a.version, action: 'request_information', reason: 'Replace altered evidence' }, id('request')); a = await evidence(aid); expect(a.documents.some(d => d.status === 'SUPERSEDED')).toBe(true); await kyc.submit(maker, aid, { version: a.version }, id('request')); a = await processAll(aid); expect(a.jobs.filter(j => j.submission_version === a.submitted_version).every(j => j.status === 'PASSED')).toBe(true);
  });
  it('rejects preview of quarantine and MIME spoofing', async () => { const a = await application(), aid = String(a.id); await expect(kyc.upload(maker, aid, { version: 1, kind: 'PAN', subject_id: 'business', filename: 'x.png', mime: 'image/png', content_base64: Buffer.from('fake').toString('base64'), expires_on: '2030-01-01' }, id('request'))).rejects.toMatchObject({ code: 'invalid_file' }); await evidence(aid); const detail = await kyc.get(maker, aid); await expect(kyc.preview(maker, aid, String(detail.documents[0]!.id))).rejects.toMatchObject({ code: 'unsafe_document' }); });
  it('rejects invalid provider callbacks', async () => { await expect(kyc.callback('{}', 'bad')).rejects.toMatchObject({ status: 401 }); const raw = JSON.stringify({ event_id: id('evt'), tenant_id: 'ten_demo', job_id: id('kj'), request_id: 'missing', result: { outcome: 'PASSED', provider: 'ZOIKO_MOCK', simulated: true } }); await expect(kyc.callback(raw, signWebhook(raw, 'synthetic-callback-only-secret-32-chars'))).rejects.toMatchObject({ status: 404 }); });
  it('blocks malware evidence and recovers interrupted verification without inventing passes', async () => {
    const created = await application(), aid = String(created.id), ready = await evidence(aid, 'MALWARE'); await kyc.submit(maker, aid, { version: ready.version }, id('request')); const a = await processAll(aid);
    expect(a.documents.every(d => d.status === 'REJECTED')).toBe(true); expect(a.jobs.some(j => j.status === 'FAILED')).toBe(true);
    const second = await application(), sid = String(second.id), docs = await evidence(sid); await kyc.submit(maker, sid, { version: docs.version }, id('request'));
    const unavailable = new KycService(db, { dataKey: 'a'.repeat(64), inspector: async () => { throw new Error('Test scanner outage'); } });
    for (let i = 0; i < 35; i++) { await db.tenant('ten_demo', async tx => { await tx.execute(sql`UPDATE control.kyc_jobs SET available_at=now() WHERE application_id=${sid} AND status='QUEUED'`); }); if (!await unavailable.process('ten_demo')) break; }
    const failed = await kyc.get(maker, sid); expect(failed.jobs.some(j => j.status === 'ERROR' && j.attempts === 3)).toBe(true); expect(failed.documents.every(d => d.status === 'QUARANTINED')).toBe(true);
  });
  it('applies signed provider callbacks once and rejects conflicting replay', async () => {
    const created = await application(), aid = String(created.id), ready = await evidence(aid); await kyc.submit(maker, aid, { version: ready.version }, id('request'));
    const job = await db.tenant('ten_demo', async tx => (await tx.execute(sql`SELECT id,request_id FROM control.kyc_jobs WHERE application_id=${aid} AND kind='PAN'`)).rows[0]!);
    const body = { event_id: id('evt'), tenant_id: 'ten_demo', job_id: job.id, request_id: job.request_id, result: { outcome: 'PASSED', provider: 'ZOIKO_MOCK', simulated: true } }, raw = JSON.stringify(body);
    expect(await kyc.callback(raw, signWebhook(raw, 'synthetic-callback-only-secret-32-chars'))).toMatchObject({ received: true, replayed: false });
    expect(await kyc.callback(raw, signWebhook(raw, 'synthetic-callback-only-secret-32-chars'))).toMatchObject({ received: true, replayed: true });
    const changed = JSON.stringify({ ...body, result: { ...body.result, outcome: 'FAILED' } }); await expect(kyc.callback(changed, signWebhook(changed, 'synthetic-callback-only-secret-32-chars'))).rejects.toMatchObject({ code: 'callback_conflict' });
    const a = await processAll(aid); expect(a.status).toBe('UNDER_REVIEW');
  });
  it('requires atomic audit history for direct application mutations', async () => { const created = await application(); await expect(db.tenant('ten_demo', async tx => { await tx.execute(sql`UPDATE control.kyc_applications SET version=version+1,status='APPROVED' WHERE id=${String(created.id)}`); })).rejects.toThrow('atomic versioned history'); });

  it('keeps original OCR, requires independent transcription, and denies expired approved evidence', async () => {
    const created = await application(), aid = String(created.id); let a = await evidence(aid);
    await kyc.upload(maker, aid, { version: a.version, kind: 'PAN', subject_id: 'business', filename: 'synthetic-scanner-test.pdf', mime: 'application/pdf', content_base64: Buffer.from('%PDF-1.4 synthetic test bytes, no real document').toString('base64'), expires_on: '2030-01-01' }, id('request'));
    a = await kyc.get(maker, aid); await kyc.submit(maker, aid, { version: a.version }, id('request'));
    // Test double for an isolated scanner/OCR installation; this is not evidence that ClamAV ran.
    const scanner = new KycService(db, { dataKey: 'a'.repeat(64), inspector: async (mime, bytes) => mime === 'application/pdf' ? { scan: { engine: 'TEST_DOUBLE', status: 'CLEAN', simulated: false }, extraction: { text: 'Fictional readable PAN text for manual transcription', fields: {}, engine: 'TEST_OCR', simulated: false, authenticity: 'NOT_ESTABLISHED' }, findings: ['manual_field_confirmation_required'] } : { scan: { engine: 'TEST_DOUBLE', status: 'CLEAN', simulated: true }, extraction: { text: 'Synthetic extraction', fields: JSON.parse(bytes.toString()).fields, engine: 'TEST_DOUBLE', simulated: true, authenticity: 'NOT_ESTABLISHED' }, findings: [] } });
    for (let i = 0; i < 20; i++)if (!await scanner.process('ten_demo')) break;
    a = await kyc.get(reviewer, aid); const doc = a.documents.find(d => d.kind === 'PAN' && d.subject_id==='business' && d.status === 'READY')!;
    expect(doc.findings).toContain('manual_field_confirmation_required');expect(doc.findings.some(f=>f.startsWith('mismatch:'))).toBe(false);expect(doc.findings.filter(f=>f==='manual_field_confirmation_required')).toHaveLength(1);
    await expect(kyc.fieldReview(context('maker', 'compliance_reviewer'), aid, String(doc.id), { version: a.version, fields: { legal_name: a.profile.legal_name, tax_pan: a.profile.tax_pan }, reason: 'Maker attempting attestation' }, id('request'))).rejects.toMatchObject({ code: 'maker_checker' });
    await expect(kyc.fieldReview(reviewer, aid, String(doc.id), { version: a.version, fields: { legal_name: 'Mismatch', tax_pan: a.profile.tax_pan }, reason: 'Mismatch from evidence' }, id('request'))).rejects.toMatchObject({ code: 'field_mismatch' });
    await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_jobs SET status='INCONCLUSIVE',document_id=${String(doc.id)} WHERE application_id=${aid} AND subject_id='business' AND kind='PAN'`);});
    await kyc.fieldReview(reviewer, aid, String(doc.id), { version: a.version, fields: { legal_name: a.profile.legal_name, tax_pan: a.profile.tax_pan }, reason: 'Transcribed fictional scan' }, id('request'));
    const linkedProvider=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT status FROM control.kyc_jobs WHERE application_id=${aid} AND document_id=${String(doc.id)} AND kind='PAN'`))).rows;
    expect(linkedProvider).toHaveLength(1);expect(linkedProvider[0]?.status).toBe('INCONCLUSIVE');
    await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_jobs SET status='PASSED' WHERE application_id=${aid} AND document_id=${String(doc.id)} AND kind='PAN'`);});
    a = await kyc.get(reviewer, aid); expect(a.documents.find(d => d.id === doc.id)!.extraction).toMatchObject({ fields: {}, engine: 'TEST_OCR', authenticity: 'NOT_ESTABLISHED' });
    await kyc.review(reviewer, aid, { version: a.version, action: 'under_review', reason: 'Reviewed transcribed facts' }, id('request')); a = await kyc.get(checker, aid); await kyc.review(checker, aid, { version: a.version, action: 'approve', reason: 'Independent sandbox approval' }, id('request'));
    const admin = new TenantDatabase('control', container.getConnectionUri()); try { await admin.pool.query("UPDATE control.kyc_documents SET expires_on=CURRENT_DATE-1 WHERE id=$1", [doc.id]); } finally { await admin.close(); }
    expect(await control.canExecute(maker, { merchant_id: String(created.merchant_id), amount_minor: '2000', currency: 'USD', method: 'card', processor: 'SIM', territory: 'Demo Market' })).toMatchObject({ decision: 'DENY', reason: 'merchant_kyc_evidence_invalid' });
  });

  it('finishes atomically even if the worker dies before its post-commit finalization call',async()=>{
    const created=await application(),aid=String(created.id),ready=await evidence(aid);await kyc.submit(maker,aid,{version:ready.version},id('request'));
    while(true){const count=await db.tenant('ten_demo',async tx=>(await tx.execute(sql`SELECT count(*)::int AS n FROM control.kyc_jobs WHERE application_id=${aid} AND status IN ('QUEUED','RUNNING')`)).rows[0]!.n);if(count===1)break;await kyc.process('ten_demo');}
    const hooks=kyc as unknown as {settle:(tenant:string,aid:string)=>Promise<unknown>},original=hooks.settle;hooks.settle=async()=>{throw new Error('Injected worker death after final commit');};
    try{await expect(kyc.process('ten_demo')).rejects.toThrow('Injected worker death');}finally{hooks.settle=original;}
    const a=await kyc.get(maker,aid);expect(a.status).toBe('UNDER_REVIEW');expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);
    // Reproduce the pre-upgrade lost-finalization state, then repair without inventing any result.
    await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_applications SET version=version+1,status='VERIFICATION_PENDING' WHERE id=${aid}`);await tx.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail) VALUES(${id('kh')},'ten_demo',${aid},'test-fixture','legacy.pending',${a.version+1},'{}'::jsonb)`);});
    expect(await kyc.recover('ten_demo')).toBe(1);expect((await kyc.get(maker,aid)).status).toBe('UNDER_REVIEW');expect(await kyc.recover('ten_demo')).toBe(0);
  });
  it('recovers expired leases, exhausts interrupted attempts, and records bounded manual retry',async()=>{
    const created=await application(),aid=String(created.id),ready=await evidence(aid);await kyc.submit(maker,aid,{version:ready.version},id('request'));
    const pair=await db.tenant('ten_demo',async tx=>(await tx.execute(sql`SELECT id FROM control.kyc_jobs WHERE application_id=${aid} ORDER BY created_at,id LIMIT 2`)).rows);
    const recovered=pair[0]!,job=pair[1]!;
    await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_jobs SET status='RUNNING',attempts=1,lease_until=now()-interval '1 second',lease_token='interrupted-worker' WHERE id=${recovered.id}`));
    await kyc.process('ten_demo');expect((await kyc.get(maker,aid)).jobs.find(j=>j.id===recovered.id)).toMatchObject({status:'PASSED',attempts:2});
    await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_jobs SET status='RUNNING',attempts=3,lease_until=now()-interval '1 second',lease_token='stale-worker' WHERE id=${job.id}`));
    await kyc.process('ten_demo');let a=await processAll(aid);expect(a.status).toBe('UNDER_REVIEW');expect(a.jobs.find(j=>j.id===job.id)).toMatchObject({status:'ERROR',attempts:3});
    const key=id('request'),body={version:a.version,reason:'Scanner restored; retry interrupted check'};const retried=await kyc.retry(maker,aid,body,key);expect(await kyc.retry(maker,aid,body,key)).toEqual(retried);
    a=await processAll(aid);expect(a.jobs.every(j=>j.status==='PASSED')).toBe(true);expect(a.jobs.find(j=>j.id===job.id)).toMatchObject({retry_round:1});expect(a.attempt_history.some(x=>x.action==='RETRY_REQUESTED')).toBe(true);
    await expect(kyc.retry(maker,aid,{version:a.version,reason:'No errors remain'},id('request'))).rejects.toMatchObject({code:'nothing_to_retry'});
  });
  it('tracks an identity job per person and handles rejection and corrected resubmission',async()=>{
    const name='Company '+id('test');const p={...data(),legal_name:name,entity_type:'COMPANY',gst_applicable:true,gstin:'TESTGST_COMPANY',bank:{...data().bank,holder:name},persons:[...data().persons.map(x=>({...x,name:'Company Signer '+name,relationship:'DIRECTOR',ownership_percent:0})),{id:'person_owner',name:'Company Owner '+name,role:'OWNER',ownership_percent:100,identity_reference:'TESTID_OWNER_COMPANY',tax_pan:'TESTPAN_OWNER_COMPANY',address:'Fictional owner address, India'}]};
    const created=await kyc.create(maker,{profile:p},id('request')),aid=String(created.id);let a=await kyc.get(maker,aid);
    for(const r of a.requirements){const fields=r.expected_fields;await kyc.upload(maker,aid,{version:a.version,kind:r.kind,subject_id:r.subject_id,filename:r.kind+'.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,document_kind:r.kind,subject_id:r.subject_id,scenario:'PASS',fields})).toString('base64'),expires_on:'2030-01-01'},id('request'));a=await kyc.get(maker,aid);}
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.filter(j=>j.kind==='IDENTITY')).toHaveLength(2);expect(a.jobs.filter(j=>j.kind==='IDENTITY').map(j=>j.subject_id).sort()).toEqual(['person_owner','person_signatory']);
    await kyc.review(checker,aid,{version:a.version,action:'reject',reason:'Manual compliance rejection for test'},id('request'));a=await kyc.get(maker,aid);expect(a.status).toBe('REJECTED');await kyc.review(reviewer,aid,{version:a.version,action:'request_information',reason:'Allow corrected submission'},id('request'));a=await kyc.get(maker,aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.status).toBe('UNDER_REVIEW');
  });

  async function approve(aid:string){let a=await kyc.get(reviewer,aid);await kyc.review(reviewer,aid,{version:a.version,action:'under_review',reason:'Independent complete sandbox review'},id('request'));a=await kyc.get(checker,aid);await kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Checker approves synthetic evidence'},id('request'));a=await kyc.get(checker,aid);if(a.profile.due_diligence?.capabilities.includes('CARD_PAYMENTS'))await kyc.decideCapability(checker,aid,{version:a.version,capability:'CARD_PAYMENTS',status:'APPROVED',reason:'Explicit independent simulator card acceptance'},id('request'));return kyc.get(maker,aid);}
  it('expires approval, records remediation, replaces evidence and requires fresh independent reapproval',async()=>{
    const created=await application(),aid=String(created.id);let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);a=await approve(aid);
    const input={merchant_id:String(created.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'};
    expect((await control.canExecute(maker,input)).decision).toBe('ALLOW');
    const doc=a.documents.find(d=>d.kind==='PAN')!;const admin=new TenantDatabase('control',container.getConnectionUri());try{await admin.pool.query('UPDATE control.kyc_documents SET expires_on=CURRENT_DATE WHERE id=$1',[doc.id]);}finally{await admin.close();}
    expect((await control.canExecute(maker,input)).decision).toBe('DENY');expect(await kyc.expire('ten_demo')).toBeGreaterThanOrEqual(1);expect(await kyc.expire('ten_demo')).toBe(0);
    a=await kyc.get(maker,aid);expect(a.status).toBe('INFORMATION_REQUIRED');expect(a.remediation.expired_document_ids).toContain(doc.id);expect(a.history.some(h=>h.action==='evidence.expired')).toBe(true);
    await expect(kyc.submit(maker,aid,{version:a.version},id('request'))).rejects.toMatchObject({code:'missing_documents'});
    const oldCount=a.jobs.length;const fields=a.requirements.find(r=>r.kind==='PAN')!.expected_fields;
    await kyc.upload(maker,aid,{version:a.version,kind:'PAN',subject_id:'business',filename:'renewed-pan.json',mime:'application/vnd.zoiko.synthetic-document+json',content_base64:Buffer.from(JSON.stringify({synthetic:true,document_kind:'PAN',subject_id:'business',scenario:'PASS',fields})).toString('base64'),expires_on:'2031-01-01'},id('request'));
    a=await kyc.get(maker,aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.length).toBeGreaterThan(oldCount);expect((await control.canExecute(maker,input)).decision).toBe('DENY');
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Old recommendation must not apply'},id('request'))).rejects.toMatchObject({code:'independent_checker_required'});
    await approve(aid);expect((await control.canExecute(maker,input)).decision).toBe('ALLOW');
  });
  it('allows correction of approved information, supersedes removed requirements and preserves suspension controls',async()=>{
    const created=await application({gst_applicable:true,gstin:'TESTGST_CORRECT'}),aid=String(created.id);let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);a=await approve(aid);
    const body={version:a.version,reason:'Correct GST applicability in sandbox'},key=id('request');expect(await kyc.remediate(maker,aid,body,key)).toEqual(await kyc.remediate(maker,aid,body,key));
    a=await kyc.get(maker,aid);expect(a.status).toBe('INFORMATION_REQUIRED');expect((await control.canExecute(maker,{merchant_id:a.merchant_id,amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).decision).toBe('DENY');
    await kyc.update(maker,aid,{version:a.version,profile:{...a.profile,gst_applicable:false,gstin:''}},id('request'));a=await kyc.get(maker,aid);expect(a.documents.find(d=>d.kind==='GST')!.status).toBe('SUPERSEDED');
    await kyc.submit(maker,aid,{version:a.version},id('request'));await processAll(aid);a=await approve(aid);await kyc.review(checker,aid,{version:a.version,action:'suspend',reason:'Sandbox compliance suspension'},id('request'));a=await kyc.get(maker,aid);
    await expect(kyc.remediate(maker,aid,{version:a.version,reason:'Merchant tries to undo suspension'},id('request'))).rejects.toMatchObject({code:'remediation_not_allowed'});
    await kyc.review(reviewer,aid,{version:a.version,action:'request_information',reason:'Compliance permits corrected evidence'},id('request'));a=await kyc.get(maker,aid);expect(a.status).toBe('INFORMATION_REQUIRED');
  });
  it('bounds hanging adapters, records errors, and cannot turn a retry into an unverified pass',async()=>{
    const created=await application(),aid=String(created.id);let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));
    const hanging=new KycService(db,{dataKey:'a'.repeat(64),verificationTimeoutMs:5,provider:{id:'ZOIKO_MOCK',verify:()=>new Promise(()=>undefined)}});
    for(let i=0;i<80;i++){await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_jobs SET available_at=now() WHERE application_id=${aid} AND status='QUEUED'`));if(!await hanging.process('ten_demo'))break;}
    a=await kyc.get(maker,aid);expect(a.status).toBe('UNDER_REVIEW');expect(a.jobs.filter(j=>j.kind!=='DOCUMENT').every(j=>j.status==='ERROR'&&j.result?.code==='verification_timeout')).toBe(true);
    for(let round=1;round<=3;round++){await kyc.retry(maker,aid,{version:a.version,reason:'Dependency recovery round '+round},id('request'));for(let i=0;i<80;i++){await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_jobs SET available_at=now() WHERE application_id=${aid} AND status='QUEUED'`));if(!await hanging.process('ten_demo'))break;}a=await kyc.get(maker,aid);}
    await expect(kyc.retry(maker,aid,{version:a.version,reason:'Retry budget must be exhausted'},id('request'))).rejects.toMatchObject({code:'retry_budget_exhausted'});expect(a.attempt_history.some(h=>h.action==='ERROR')).toBe(true);
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Cannot approve unavailable checks'},id('request'))).rejects.toMatchObject({code:'verification_incomplete'});
  });
  it('rejects malformed signed callbacks and stale callbacks after a merchant requests correction',async()=>{
    for(const raw of ['null','{','[]'])await expect(kyc.callback(raw,signWebhook(raw,'synthetic-callback-only-secret-32-chars'))).rejects.toMatchObject({status:400});
    const created=await application(),aid=String(created.id),ready=await evidence(aid);await kyc.submit(maker,aid,{version:ready.version},id('request'));let a=await kyc.get(maker,aid);const job=a.jobs.find(j=>j.kind==='PAN')!;
    await kyc.remediate(maker,aid,{version:a.version,reason:'Correction while provider is pending'},id('request'));
    const raw=JSON.stringify({event_id:id('evt'),tenant_id:'ten_demo',job_id:job.id,request_id:job.request_id,result:{outcome:'PASSED',provider:'ZOIKO_MOCK',simulated:true}});
    await expect(kyc.callback(raw,signWebhook(raw,'synthetic-callback-only-secret-32-chars'))).rejects.toMatchObject({code:'stale_callback'});
    await processAll(aid);a=await kyc.get(maker,aid);expect(a.status).toBe('INFORMATION_REQUIRED');expect(a.jobs.every(j=>j.status==='INCONCLUSIVE')).toBe(true);
  });

  it('keeps failed and unknown PAN, GST, business, bank and identity checks out of approval',async()=>{
    const cases=[{tax_pan:'TESTPAN_FAIL'},{gst_applicable:true,gstin:'TESTGST_UNKNOWN'},{registration_id:'TESTREG_FAIL'},{bank:{...data().bank,holder:'Unrelated Holder',account:'TESTBANK_FAIL'}},{persons:[{...data().persons[0]!,identity_reference:'TESTID_UNKNOWN'}]}];
    for(const overrides of cases){const created=await application(overrides),aid=String(created.id);let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.some(j=>['FAILED','INCONCLUSIVE'].includes(j.status))).toBe(true);await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Negative check cannot be approved'},id('request'))).rejects.toMatchObject({code:'verification_incomplete'});await expect(kyc.retry(maker,aid,{version:a.version,reason:'Cannot retry a mismatch into success'},id('request'))).rejects.toMatchObject({code:'nothing_to_retry'});}
  });
  it('recovers missing verification records into remediation rather than claiming readiness',async()=>{
    const created=await application(),aid=String(created.id),ready=await evidence(aid);await kyc.submit(maker,aid,{version:ready.version},id('request'));
    const admin=new TenantDatabase('control',container.getConnectionUri());try{await admin.pool.query("DELETE FROM control.kyc_jobs WHERE id=(SELECT id FROM control.kyc_jobs WHERE application_id=$1 AND kind='PAN' LIMIT 1)",[aid]);}finally{await admin.close();}
    let a=await processAll(aid);expect(a.status).toBe('INFORMATION_REQUIRED');expect(a.history.some(h=>h.action==='verification.manifest_invalid')).toBe(true);
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.jobs.filter(j=>j.submission_version===a.submitted_version).every(j=>j.status==='PASSED')).toBe(true);await approve(aid);
  });
  it('serializes competing decisions and preserves exactly one final decision',async()=>{
    const created=await application(),aid=String(created.id),ready=await evidence(aid);await kyc.submit(maker,aid,{version:ready.version},id('request'));await processAll(aid);let a=await kyc.get(reviewer,aid);await kyc.review(reviewer,aid,{version:a.version,action:'under_review',reason:'Reviewed before concurrent decisions'},id('request'));a=await kyc.get(checker,aid);
    const results=await Promise.allSettled([kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Approve after independent review'},id('request')),kyc.review(context('other-checker','compliance_approver'),aid,{version:a.version,action:'reject',reason:'Concurrent rejection after review'},id('request'))]);
    expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(results.filter(x=>x.status==='rejected')).toHaveLength(1);a=await kyc.get(maker,aid);expect(a.history.filter(h=>['review.approve','review.reject'].includes(h.action))).toHaveLength(1);
  });

  it('withdraws legacy policy approval without rewriting decisions and requires a new policy submission',async()=>{
    const created=await application(),aid=String(created.id),ready=await evidence(aid);await kyc.submit(maker,aid,{version:ready.version},id('request'));await processAll(aid);let a=await approve(aid);
    await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_applications SET policy_version='IN_SANDBOX_1',version=version+1 WHERE id=${aid}`);await tx.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail) VALUES(${id('kh')},'ten_demo',${aid},'test-fixture','legacy.policy',${a.version+1},'{}'::jsonb)`);});
    const input={merchant_id:String(created.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'};expect(await control.canExecute(maker,input)).toMatchObject({decision:'DENY',reason:'merchant_kyc_policy_outdated'});
    await kyc.expire('ten_demo');a=await kyc.get(maker,aid);expect(a.status).toBe('INFORMATION_REQUIRED');expect(a.history.some(h=>h.action==='policy.refresh_required')).toBe(true);expect(a.history.filter(h=>h.action==='review.approve')).toHaveLength(1);
    await kyc.submit(maker,aid,{version:a.version},id('request'));a=await processAll(aid);expect(a.policy_version).toBe('IN_SANDBOX_4');await approve(aid);expect((await control.canExecute(maker,input)).decision).toBe('ALLOW');
  });

  it('saves normal-format onboarding data and keeps external checks explicitly unverified',async()=>{
    const created=await application({tax_pan:'ABCDE1234F',registration_id:'U12345MH2020PTC123456',gst_applicable:true,gstin:'27ABCDE1234F1Z5',persons:[{...data().persons[0]!,identity_reference:'ID-DOCUMENT-REFERENCE-01',tax_pan:'ABCDE1234F'}],bank:{holder:'ABC Shoes Sandbox',account:'12345678',ifsc:'ABCD0123456'}}),aid=String(created.id);
    expect(created.status).toBe('DRAFT');expect(created.simulated).toBe(false);let a=await evidence(aid);await kyc.submit(maker,aid,{version:a.version},id('request'));a=await kyc.get(maker,aid);const pending=a.jobs.find(j=>j.kind==='PAN')!;const raw=JSON.stringify({event_id:id('evt'),tenant_id:'ten_demo',job_id:pending.id,request_id:pending.request_id,result:{outcome:'PASSED',provider:'ZOIKO_MOCK',simulated:true}});await expect(kyc.callback(raw,signWebhook(raw,'synthetic-callback-only-secret-32-chars'))).rejects.toMatchObject({code:'verification_provider_not_configured'});a=await processAll(aid);
    const external=a.jobs.filter(j=>j.kind!=='DOCUMENT');expect(external.every(j=>j.status==='INCONCLUSIVE'&&['CASHFREE_SANDBOX','SUMSUB_SANDBOX'].includes(String(j.result?.provider))&&j.result?.simulated===false&&['provider_credentials_missing','sumsub_sandbox_access_required','provider_product_not_integrated','business_entity_product_not_integrated'].includes(String(j.result?.code)))).toBe(true);
    await expect(kyc.review(checker,aid,{version:a.version,action:'approve',reason:'Cannot fake external verification'},id('request'))).rejects.toMatchObject({code:'verification_incomplete'});
    const noPrivateKey=new KycService(db,{dataKey:'0'.repeat(64)});await expect(noPrivateKey.create(maker,{profile:{...data(),tax_pan:'ABCDE1234F'}},id('request'))).rejects.toMatchObject({code:'private_kyc_storage_required'});
  });
  it('reads legacy test ciphertext with the new private key without weakening new ciphertext',async()=>{
    const created=await application(),aid=String(created.id);let a=await kyc.get(maker,aid);
    const legacy=seal(JSON.stringify(a.profile),'0'.repeat(64));await db.tenant('ten_demo',async tx=>{await tx.execute(sql`UPDATE control.kyc_applications SET profile_cipher=${legacy},version=version+1 WHERE id=${aid}`);await tx.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail) VALUES(${id('kh')},'ten_demo',${aid},'test-fixture','legacy.cipher',${a.version+1},'{}'::jsonb)`);});
    const upgraded=new KycService(db,{dataKey:'b'.repeat(64),legacyDataKey:'0'.repeat(64)});const expectedPan=a.profile.tax_pan;a=await upgraded.get(maker,aid);expect(a.profile.tax_pan).toBe(expectedPan);
    await upgraded.update(maker,aid,{version:a.version,profile:a.profile},id('request'));expect((await upgraded.get(maker,aid)).profile.legal_name).toBe(a.profile.legal_name);
    await expect(kyc.get(maker,aid)).rejects.toThrow();
  });

});


describe('Cashfree external pipeline persisted sandbox integration (offline HTTP)',()=>{
 async function externalJob(consent=true,kind='PAN'){
  const bankName='Fictional Bank Recovery '+id('test');
  const created=await application({tax_pan:'ABCPV1234D',...(kind==='BANK'?{legal_name:bankName,bank:{holder:bankName,account:'1234567890',ifsc:'YESB0000001'}}:{})}),aid=String(created.id);let a=await evidence(aid);
  if(consent)await kyc.externalConsent(maker,aid,{version:a.version,action:'grant',policy_version:'EXTERNAL_SANDBOX_1',test_data_only:true},id('request'));
  await kyc.submit(maker,aid,{version:a.version},id('request'));a=await kyc.get(maker,aid);
  const j=a.jobs.find(x=>x.kind===kind&&x.subject_id==='business')!,lease=id('lease');
  // Isolate this direct-dispatch fixture from the separate full-worker test.
  await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_jobs SET status='INCONCLUSIVE',completed_at=now(),result=jsonb_build_object('code','offline_fixture_not_executed','outcome','INCONCLUSIVE') WHERE application_id=${aid} AND id<>${j.id}`));
  await db.tenant('ten_demo',tx=>tx.execute(sql`UPDATE control.kyc_jobs SET status='RUNNING',attempts=1,lease_token=${lease},lease_until=now()+interval '120 seconds' WHERE id=${j.id}`));
  return {aid,a,job:{...j,tenant_id:'ten_demo',application_id:aid,submission_version:a.submitted_version!,lease_token:lease,request_id:String(j.request_id),kind:String(j.kind),id:String(j.id)}};
 }
 function externalConfig(p:Parameters<typeof cashfreeFields>[1]){return {credentials:{clientId:'offline-client',clientSecret:'offline-secret'},authorizedTenants:['ten_demo'],fixtureHashes:[fixtureHash('PAN',cashfreeFields('PAN',p))]};}
 it('persists explicit consent, rejects reviewer consent and blocks cross-tenant access',async()=>{
  const a=await application(),aid=String(a.id),input={version:a.version,action:'grant',policy_version:'EXTERNAL_SANDBOX_1',test_data_only:true},key=id('request');
  await expect(kyc.externalConsent(reviewer,aid,input,key)).rejects.toMatchObject({code:'kyc_forbidden'});
  await kyc.externalConsent(maker,aid,input,key);await kyc.externalConsent(maker,aid,input,key);
  expect((await kyc.get(maker,aid)).external_verification.consents).toHaveLength(1);
  await expect(kyc.externalConsent(context('other','merchant_admin','ten_negative'),aid,input,id('request'))).rejects.toThrow();
  await kyc.externalConsent(maker,aid,{version:a.version,action:'revoke'},id('request'));
  expect((await kyc.get(maker,aid)).external_verification.consents[0]?.revoked_at).toBeTruthy();
 });
 it('refuses a job bound to another application even inside the same tenant',async()=>{
  const first=await externalJob(),second=await externalJob();let calls=0;
  const pipeline=new ExternalKycPipeline(db,externalConfig(second.a.profile),async()=>{calls++;return new Response('{}');});
  expect(await pipeline.verify({...first.job,application_id:second.aid,submission_version:second.job.submission_version},second.a.profile)).toMatchObject({code:'superseded_submission'});expect(calls).toBe(0);
 });
 it('does not send without persisted consent even with configured credentials',async()=>{
  const {a,job}=await externalJob(false);let calls=0;
  const pipeline=new ExternalKycPipeline(db,externalConfig(a.profile),async()=>{calls++;return new Response('{}');});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({code:'external_consent_required',outcome:'INCONCLUSIVE'});expect(calls).toBe(0);
 });
 it('commits dispatch evidence and reuses the receipt without duplicate POST',async()=>{
  const {a,aid,job}=await externalJob();let calls=0;
  const pipeline=new ExternalKycPipeline(db,externalConfig(a.profile),async()=>{calls++;return new Response(JSON.stringify({reference_id:123,valid:true,pan_status:'VALID',pan:a.profile.tax_pan,registered_name:a.profile.legal_name,type:'Individual',name_match_result:'DIRECT_MATCH'}));});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({source:'PROVIDER_SANDBOX',providerOutcome:'MATCH',outcome:'PASSED',simulated:true,assurance:'SANDBOX_TEST_ONLY',live_eligible:false});
  await pipeline.verify(job,a.profile);expect(calls).toBe(1);
  const saved=await kyc.get(maker,aid);expect(saved.external_verification.attempts[0]).toMatchObject({state:'COMPLETE',dispatches:1});expect(JSON.stringify(saved.external_verification)).not.toContain('offline-secret');
 });
 it('persists pending bank recovery and reuses its provider reference without duplicate dispatch',async()=>{
  const {a,job}=await externalJob(true,'BANK');let posts=0,gets=0;
  const config={...externalConfig(a.profile),fixtureHashes:[fixtureHash('BANK',cashfreeFields('BANK',a.profile))]};
  const pipeline=new ExternalKycPipeline(db,config,async(_url,init)=>{if(init?.method==='POST'){posts++;return Response.json({reference_id:456,account_status:'PROCESSING'});}gets++;return Response.json({reference_id:456,account_status:'VALID',account_status_code:'ACCOUNT_IS_VALID',name_at_bank:a.profile.bank.holder,name_match_result:'DIRECT_MATCH'});});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({pending:true,reference:'456'});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({outcome:'PASSED',reference:'456'});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({outcome:'PASSED'});expect(posts).toBe(1);expect(gets).toBe(1);
  const row=(await db.tenant('ten_demo',tx=>tx.execute(sql`SELECT state,dispatches,inquiries FROM control.kyc_external_attempts WHERE job_id=${job.id}`))).rows[0];expect(row).toMatchObject({state:'COMPLETE',dispatches:1,inquiries:1});
 });
 it('recovers an interrupted dispatch as unknown without repeating it',async()=>{
  const {a,job}=await externalJob();let calls=0;const config=externalConfig(a.profile);
  const c=(await kyc.get(maker,job.application_id)).external_verification.consents[0]!;
  await db.tenant('ten_demo',tx=>tx.execute(sql`INSERT INTO control.kyc_external_attempts(tenant_id,job_id,application_id,submission_version,provider,consent_id,state) VALUES('ten_demo',${job.id},${job.application_id},${job.submission_version},'CASHFREE_SANDBOX',${String(c.id)},'DISPATCHING')`));
  expect(await new ExternalKycPipeline(db,config,async()=>{calls++;return new Response('{}');}).verify(job,a.profile)).toMatchObject({code:'provider_dispatch_unknown_manual_reconciliation_required'});expect(calls).toBe(0);
 });
 it('retries only a rate-limit rejection and stops replaying network unknowns',async()=>{
  const {a,job}=await externalJob();let calls=0;
  const pipeline=new ExternalKycPipeline(db,externalConfig(a.profile),async()=>{calls++;if(calls===1)return new Response('',{status:429});throw new Error('network interrupted');});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({code:'provider_rate_limited'});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({code:'provider_transport_or_response_unknown'});
  expect(await pipeline.verify(job,a.profile)).toMatchObject({code:'provider_dispatch_unknown_manual_reconciliation_required'});expect(calls).toBe(2);
 });
 it('refuses expired and revoked consent before disclosure',async()=>{
  const {a,aid,job}=await externalJob();let calls=0;
  await kyc.externalConsent(maker,aid,{version:a.version,action:'revoke'},id('request'));
  expect(await new ExternalKycPipeline(db,externalConfig(a.profile),async()=>{calls++;return new Response('{}');}).verify(job,a.profile)).toMatchObject({code:'external_consent_required'});expect(calls).toBe(0);
 });
 it.each([{body:{valid:false,reference_id:123,pan:'ABCPV1234D'},outcome:'FAILED'},{body:{valid:true,pan_status:'VALID',name_match_result:'DIRECT_MATCH'},outcome:'INCONCLUSIVE'}])('maps a provider negative or untraceable response to $outcome',async sample=>{
  const {a,job}=await externalJob();const pipeline=new ExternalKycPipeline(db,externalConfig(a.profile),async()=>new Response(JSON.stringify(sample.body)));
  expect(await pipeline.verify(job,a.profile)).toMatchObject({outcome:sample.outcome,assurance:'SANDBOX_TEST_ONLY',live_eligible:false});
 });

});

it('runs external KYC through the real worker service and blocks approval of test-only evidence',async()=>{
 const created=await application({tax_pan:'ABCPV1234D'}),aid=String(created.id),ready=await evidence(aid);let calls=0;
 const service=new KycService(db,{dataKey:'a'.repeat(64),cashfree:{credentials:{clientId:'offline-client',clientSecret:'offline-secret'},authorizedTenants:['ten_demo'],fixtureHashes:[fixtureHash('PAN',cashfreeFields('PAN',ready.profile))]},cashfreeTransport:async()=>{calls++;return new Response(JSON.stringify({valid:true,pan_status:'VALID',pan:ready.profile.tax_pan,registered_name:ready.profile.legal_name,type:'Individual',name_match_result:'DIRECT_MATCH',reference_id:123}));}});
 await service.externalConsent(maker,aid,{version:ready.version,action:'grant',policy_version:'EXTERNAL_SANDBOX_1',test_data_only:true},id('request'));
 await service.submit(maker,aid,{version:ready.version},id('request'));
 const final=await processAll(aid,service);expect(final.status).toBe('UNDER_REVIEW');expect(calls).toBeGreaterThanOrEqual(1);
 expect(final.jobs.find(j=>j.kind==='PAN'&&j.subject_id==='business')?.result).toMatchObject({provider:'CASHFREE_SANDBOX',providerOutcome:'MATCH',outcome:'PASSED',source:'PROVIDER_SANDBOX'});
 await expect(service.review(checker,aid,{version:final.version,action:'approve',reason:'Sandbox evidence must not authorize real merchant verification'},id('request'))).rejects.toThrow();
 expect(await control.canExecute(maker,{merchant_id:String(created.merchant_id),amount_minor:'4900',currency:'USD',method:'card',processor:'SIM',territory:'Demo Market'})).toMatchObject({decision:'DENY'});
});
