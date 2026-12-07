import {bankBinding,bankVerification} from './kyc-bank.js';
import {kycGovernance} from '../domain/kyc-governance.js';
import {merchantHistoryActions,isMerchantRole} from '@zoiko/contracts';
import {onboardingPolicy,onboardingPolicyVersion} from '@zoiko/contracts';
import {capabilityApprovalFailure,paymentCapabilities,paymentCapabilityLabels} from './payment-capabilities.js';
import {verificationState} from './kyc-state.js';
import {redactNote,safeHistory} from './kyc-history.js';
import {onboardingSubmissionFailure,decisionMaterial,approvalBindingFailure,legacyReverificationFailure} from './kyc-binding.js';
import {providerProofFailure} from './provider-proof.js';
import {requirementBasis,ckycrAvailability,ownershipScope,cddPeople} from '../domain/kyc-policy.js';
import {documentRule,documentValidity,canReuse,documentProcessing,evidencePolicy} from '../domain/kyc-evidence.js';
import {ManagedKycPipeline} from './kyc-managed.js';
import {managedKinds} from './sumsub-sandbox.js';
import {ExternalKycPipeline} from './kyc-external.js';
import type {CashfreeRuntimeConfig} from './verification-config.js';
import { createHmac } from 'node:crypto';
import { riskPolicy, riskAssessment, verificationPlan } from '../domain/kyc-risk.js';
import { TenantDatabase, Problem, notFound, id, sql, seal, unseal, canonical, hash, assertIdempotency, event, verifyWebhook, type Database, type RequestContext } from '@zoiko/shared-kernel';
import { profile, requirements, documentKinds, expectedFields, verificationSubject, submissionIssues, syntheticVerification, syntheticProfile, MockVerificationProvider, VerificationUnavailable, type KycProfile, type VerificationProvider, type VerificationResult } from '../domain/kyc.js';
import { decodeDocument, inspectDocument, inspectCapture, documentHash, documentFieldFindings } from './kyc-documents.js';
interface Application { assigned_reviewer?:string|null;review_escalated?:boolean; id: string; tenant_id: string; merchant_id: string; created_by: string; status: string; version: number; submitted_version: number | null; profile_cipher: string; policy_version: string }
interface Document { id: string; kind: string; subject_id: string; status: string; expires_on: string|null; mime: string; content_cipher: string; findings: string[]; extraction_cipher: string | null; application_id: string; content_hash: string; source_document_id?:string;document_type?:string;validity_policy:string;issued_on?:string;document_expires_on?:string }
interface Job { id: string; tenant_id: string; application_id: string; document_id: string | null; submission_version: number; kind: string; attempts: number; lease_token: string; request_id: string;subject_id:string;retry_round?:number;exhausted?:boolean }
const objectResult=(value:unknown)=>value&&typeof value==='object'?value as Record<string,unknown>:{};
const reviewers = ['compliance_reviewer', 'compliance_approver', 'payops_analyst', 'payops_approver'];
const approvers = ['compliance_approver', 'payops_approver'];
export class KycService {
  private readonly provider: VerificationProvider;
  private readonly external: ExternalKycPipeline;
  private readonly managed: ManagedKycPipeline;
  constructor(private readonly db: TenantDatabase, private readonly config: { dataKey: string; cashfree?:CashfreeRuntimeConfig; cashfreeTransport?:typeof fetch; legacyDataKey?:string; callbackSecret?: string; provider?: VerificationProvider; inspector?: typeof inspectDocument; verificationTimeoutMs?: number }) {
    if (!/^[a-f0-9]{64}$/.test(config.dataKey)) throw new Error('KYC encryption key required');
    if (config.callbackSecret && config.callbackSecret.length < 32) throw new Error('KYC callback signing secret must contain at least 32 characters');
    this.provider = config.provider ?? new MockVerificationProvider();
    this.managed=new ManagedKycPipeline(db,config.cashfree?.sumsub,config.dataKey,config.cashfreeTransport);
    this.external=new ExternalKycPipeline(db,config.cashfree,config.cashfreeTransport,this.managed);
    if(config.verificationTimeoutMs!==undefined&&(!Number.isInteger(config.verificationTimeoutMs)||config.verificationTimeoutMs<1||config.verificationTimeoutMs>90000))throw new Error('Invalid sandbox verification deadline');
    if (this.provider.id !== 'ZOIKO_MOCK') throw new Error('Live KYC providers require a separately approved implementation');
  }
  private plan(p:KycProfile){return [...verificationPlan(p),...(!syntheticProfile(p)?[{kind:'DOCUMENT_AUTHENTICITY',subject_id:'business'},...cddPeople(p).flatMap(x=>['LIVENESS','FACE_MATCH','DOCUMENT_AUTHENTICITY','SANCTIONS',...(x.role!=='OWNER'&&x.ownership_percent>0&&!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)?['OWNERSHIP']:[])].map(kind=>({kind,subject_id:x.id})))]:[])];}
  private encrypt(value:string){return 'kyc2:'+seal(value,this.config.dataKey);}
  private decrypt(value:string){if(value.startsWith('kyc2:'))return unseal(value.slice(5),this.config.dataKey);try{return unseal(value,this.config.dataKey);}catch(error){if(this.config.legacyDataKey)return unseal(value,this.config.legacyDataKey);throw error;}}
  private storage(p:KycProfile){if(!syntheticProfile(p)&&/^0+$/.test(this.config.dataKey))throw new Problem(503,'private_kyc_storage_required','Private KYC storage must be configured before saving normal-format identifiers');}
  private permit(ctx: RequestContext, roles: string[]) { if (ctx.actor.credential !== 'oidc' || !roles.includes(ctx.actor.role)) throw new Problem(403, 'kyc_forbidden', 'A permitted human identity is required'); }
  private readable(ctx: RequestContext) { this.permit(ctx, ['merchant_admin', 'merchant_viewer', ...reviewers]); }
  private async maker(db: Database, ctx: RequestContext, a: Application) { return a.created_by === ctx.actor.sub || Boolean((await db.execute(sql`SELECT id FROM control.kyc_history WHERE application_id=${a.id} AND actor=${ctx.actor.sub} AND action IN ('application.created','profile.updated','document.uploaded','application.submitted','application.remediation_requested','external_consent.granted','ckycr.consent_granted','provider.session_requested','provider.capture_link_viewed') LIMIT 1`)).rows[0]); }
  private async application(db: Database, key: string, lock = false): Promise<Application> { const r = await db.execute(sql`SELECT * FROM control.kyc_applications WHERE id=${key} ${lock ? sql`FOR UPDATE` : sql``}`); if (!r.rows[0]) throw notFound(); return r.rows[0] as unknown as Application; }
  private async history(db: Database, ctx: RequestContext, a: Application, action: string, detail: Record<string, unknown> = {}) {
    if (['application.created', 'profile.updated', 'application.submitted'].includes(action)) await db.execute(sql`INSERT INTO control.kyc_profile_versions(tenant_id,application_id,version,actor,profile_cipher) SELECT tenant_id,id,version,${ctx.actor.sub},profile_cipher FROM control.kyc_applications WHERE id=${a.id}`);
    await db.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail) VALUES(${id('kh')},${ctx.actor.tenantId},${a.id},${ctx.actor.sub},${action},${a.version},${JSON.stringify({correlation_id:ctx.traceId,submission_version:a.submitted_version,...safeHistory(detail) as Record<string,unknown>})}::jsonb)`);
    if(['review.approve','review.suspend','review.reject','review.request_information','application.remediation_requested','external_consent.revoked','evidence.expired'].includes(action))await db.execute(sql`INSERT INTO control.kyc_history(id,tenant_id,application_id,actor,action,application_version,detail) VALUES(${id('kh')},${ctx.actor.tenantId},${a.id},${ctx.actor.sub},'payment_eligibility.reevaluation_required',${a.version},${JSON.stringify({cause:action,correlation_id:ctx.traceId,submission_version:a.submitted_version,live_enabled:false})}::jsonb)`);
    const e = event('sandbox.merchant.kyc.changed.v1', a.id, ctx, { action, version: a.version, status: a.status, simulated: true });
    await db.execute(sql`INSERT INTO control.outbox(event_id,tenant_id,event_type,aggregate_id,trace_id,payload) VALUES(${e.event_id},${e.tenant_id},${e.event_type},${e.aggregate_id},${e.trace_id},${JSON.stringify(e)}::jsonb)`);
  }
  private async command(ctx: RequestContext, route: string, key: string | undefined, input: unknown, work: (db: Database) => Promise<Record<string, unknown>>) {
    const k = assertIdempotency(key), digest = hash(canonical(input));
    return this.db.tenant(ctx.actor.tenantId, async db => {
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${canonical([ctx.actor.tenantId, ctx.actor.sub, route, k])},0))`);
      const old = (await db.execute(sql`SELECT digest,response FROM control.kyc_commands WHERE actor=${ctx.actor.sub} AND route=${route} AND key=${k}`)).rows[0];
      if (old) { if (old.digest !== digest) throw new Problem(409, 'idempotency_conflict', 'This key belongs to a different request'); return old.response as Record<string, unknown>; }
      const response = await work(db);
      // Responses contain identifiers only. Never persist decrypted identity data in command receipts.
      await db.execute(sql`INSERT INTO control.kyc_commands(tenant_id,actor,route,key,digest,response) VALUES(${ctx.actor.tenantId},${ctx.actor.sub},${route},${k},${digest},${JSON.stringify(response)}::jsonb)`);
      return response;
    });
  }
  private version(a: Application, input: Record<string, unknown>) { if (input.version !== a.version) throw new Problem(409, 'stale_application', 'Refresh the application before continuing'); }
  private async advance(db: Database, a: Application, status: string, submittedVersion?: number, policyVersion?:string) {
    const next = a.version + 1; await db.execute(sql`UPDATE control.kyc_applications SET assigned_reviewer=${a.assigned_reviewer??null},review_escalated=${a.review_escalated??false},policy_version=${policyVersion??a.policy_version},status=${status},version=${next},submitted_version=${submittedVersion ?? a.submitted_version},updated_at=now() WHERE id=${a.id}`); const merchantStatus = status === 'APPROVED' ? 'ACTIVE' : status === 'SUSPENDED' ? 'SUSPENDED' : status === 'REJECTED' ? 'REJECTED' : 'ONBOARDING';
    await db.execute(sql`UPDATE control.merchants SET status=${merchantStatus} WHERE id=${a.merchant_id}`);
    a.version = next; a.status = status;a.policy_version=policyVersion??a.policy_version; if (submittedVersion) a.submitted_version = submittedVersion;
  }
  private async indexIdentity(db:Database,a:Application,p:KycProfile){
    // Lock only the tenant's identity registry; keyed fingerprints never contain raw identifiers.
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${a.tenant_id+':kyc-identity-index'},0))`);
    await db.execute(sql`DELETE FROM control.kyc_identity_index WHERE application_id=${a.id}`);
    const values=[{kind:'PAN',subject_id:'business',value:p.tax_pan},...p.persons.flatMap(x=>[{kind:'PAN',subject_id:x.id,value:x.tax_pan??''},{kind:'IDENTITY',subject_id:x.id,value:x.identity_reference}])];
    for(const v of values.filter(x=>x.value)){
      const digest=createHmac('sha256',this.config.dataKey).update(a.tenant_id+'|'+v.kind+'|'+v.value.trim().toUpperCase()).digest('hex');
      await db.execute(sql`INSERT INTO control.kyc_identity_index(tenant_id,application_id,kind,subject_id,fingerprint) VALUES(${a.tenant_id},${a.id},${v.kind},${v.subject_id},${digest})`);
    }
  }
  private async duplicateCount(db:Database,aid:string){return Number((await db.execute(sql`SELECT count(DISTINCT i.fingerprint)::int AS count FROM control.kyc_identity_index i WHERE i.application_id=${aid} AND EXISTS(SELECT 1 FROM control.kyc_identity_index x WHERE x.kind=i.kind AND x.fingerprint=i.fingerprint AND x.application_id<>i.application_id)`)).rows[0]?.count??0);}
  async list(ctx: RequestContext) { this.readable(ctx); return this.db.tenant(ctx.actor.tenantId, async db => ({items:await Promise.all((await db.execute(sql`SELECT a.id,(SELECT required_assurance FROM control.kyc_reverification_holds h WHERE h.application_id=a.id) AS required_assurance,a.assigned_reviewer,a.review_escalated,count(*) FILTER(WHERE a.status IN ('UNDER_REVIEW','VERIFICATION_PENDING')) OVER(PARTITION BY a.assigned_reviewer) AS reviewer_workload,a.merchant_id,a.status,a.version,a.policy_version,a.created_at,a.updated_at,a.profile_cipher,(SELECT assessment->>'level' FROM control.kyc_risk_assessments r WHERE r.application_id=a.id ORDER BY submission_version DESC LIMIT 1) AS risk_level FROM control.kyc_applications a ORDER BY a.created_at DESC LIMIT 100`)).rows.map(async row=>{const {profile_cipher,...safe}=row;const p=JSON.parse(this.decrypt(String(profile_cipher))) as KycProfile;return {...safe,legal_name:p.legal_name,approval_integrity:row.status==='APPROVED'?await approvalBindingFailure(db,String(row.id),Number((await this.application(db,String(row.id))).submitted_version))??'BOUND_SANDBOX_DECISION':null,assurance:'SANDBOX_ONLY',real_verification_complete:false};})),environment:'sandbox',simulated:true})); }
  async get(ctx: RequestContext, key: string) {
this.readable(ctx); return this.db.tenant(ctx.actor.tenantId, async db => {
      const a = await this.application(db, key), p = JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;
      const docs = (await db.execute(sql`SELECT id,kind,subject_id,filename,mime,expires_on,status,scan,findings,extraction_cipher,created_at,(SELECT j.status FROM control.kyc_jobs j WHERE j.document_id=control.kyc_documents.id ORDER BY j.created_at DESC LIMIT 1) AS job_status,source_document_id,document_type,validity_policy,validity_basis,issued_on,document_expires_on FROM control.kyc_documents WHERE application_id=${key} ORDER BY created_at`)).rows;
      const missing=requirements(p).filter(r=>!docs.some(d=>d.kind===r.kind&&d.subject_id===r.subject_id&&d.status!=='SUPERSEDED'&&(d.validity_policy===evidencePolicy||d.mime==='application/vnd.zoiko.synthetic-document+json')));
      const expired=docs.filter(d=>!d.source_document_id&&d.status!=='SUPERSEDED'&&d.expires_on&&String(d.expires_on).slice(0,10)<=new Date().toISOString().slice(0,10));
      const correction=(await db.execute(sql`SELECT detail FROM control.kyc_history WHERE application_id=${key} AND action='review.request_information' ORDER BY application_version DESC,at DESC LIMIT 1`)).rows[0]?.detail as {reason?:string;correction_document_ids?:string[]}|undefined;
      const providerFindings=(await db.execute(sql`SELECT result->'risk_flags' AS flags FROM control.kyc_jobs WHERE application_id=${a.id} AND submission_version=${a.submitted_version??0}`)).rows.flatMap(x=>Array.isArray(x.flags)?x.flags.filter((v):v is string=>typeof v==='string'):[]);
      const assessment=riskAssessment(p,await this.duplicateCount(db,a.id),providerFindings);
      const riskSnapshot=(await db.execute(sql`SELECT assessment,submission_version,created_at FROM control.kyc_risk_assessments WHERE application_id=${a.id} ORDER BY submission_version DESC LIMIT 1`)).rows[0]??null;
      await this.history(db, ctx, a, 'application.viewed');
      const bankJobs=(await db.execute(sql`SELECT id,kind,status,submission_version,result FROM control.kyc_jobs WHERE application_id=${key} AND kind='BANK' ORDER BY created_at DESC`)).rows as {id:unknown;kind:unknown;status:unknown;submission_version:unknown;result:unknown}[];
      return {policy_governance:kycGovernance(),bank_verification:bankVerification(p,a,bankJobs,await providerProofFailure(db,a.id,a.submitted_version??0)),provider_registry:await this.external.registry(db,a.id),onboarding_policy:onboardingPolicy(p),onboarding_policy_refresh_required:a.submitted_version?Boolean(await onboardingSubmissionFailure(db,a.id,a.submitted_version)):false,payment_capabilities:await paymentCapabilities(db,a,p),reverification_hold:(await db.execute(sql`SELECT 'REVERIFICATION_REQUIRED' AS classification,reason,required_assurance,created_at FROM control.kyc_reverification_holds WHERE application_id=${key}`)).rows[0]??null,approval_integrity:a.status==='APPROVED'?{status:await approvalBindingFailure(db,a.id,a.submitted_version??0)??'BOUND_SANDBOX_DECISION',real_verification_complete:false}:null,decision_history:(await db.execute(sql`SELECT actor,action,application_version,detail,at FROM control.kyc_history WHERE application_id=${key} AND action IN ('review.approve','review.reject','review.suspend','review.request_information','review.under_review','capability.decision') ORDER BY application_version DESC,at DESC`)).rows.map(row=>({...row,detail:safeHistory(row.detail)})),verification_readiness:await this.external.readiness(db,ctx.actor.tenantId,key,['DRAFT','INFORMATION_REQUIRED'].includes(a.status)?null:a.submitted_version,a.version,p,this.plan(p)),ownership_scope:ownershipScope(p),ckycr:{...ckycrAvailability(),consent_events:(await db.execute(sql`SELECT actor,action,detail,at FROM control.kyc_history WHERE application_id=${key} AND action IN ('ckycr.consent_granted','ckycr.consent_revoked') ORDER BY at DESC LIMIT 50`)).rows},evidence_policy:evidencePolicy,approval_assurance:'SANDBOX_ONLY',real_verification_complete:false, risk:assessment,risk_snapshot:riskSnapshot,external_verification:await this.external.view(db,key),provider_sessions:await this.managed.view(db,key),verification_adapters:this.external.availability(ctx.actor.tenantId,p),verification_plan:this.plan(p).map(r=>({...r,policy_mapping:requirementBasis(p,r.kind,r.subject_id)})), assigned_reviewer:a.assigned_reviewer,review_escalated:a.review_escalated,id: a.id, merchant_id: a.merchant_id, status: a.status, version: a.version, submitted_version: a.submitted_version, policy_version: a.policy_version, submission_issues:submissionIssues(p), remediation:{correction_request:a.status==='INFORMATION_REQUIRED'&&correction?{reason:redactNote(correction.reason??''),document_ids:correction.correction_document_ids??[]}:null,missing_documents:missing,expired_document_ids:expired.map(d=>d.id),requires_resubmission:a.status==='INFORMATION_REQUIRED'}, profile: p, requirements: requirements(p).map(r=>({...r,policy_mapping:requirementBasis(p,r.kind,r.subject_id),document_rule:documentRule(p,r.kind,r.subject_id),reuse_candidates:docs.filter(d=>!d.source_document_id&&d.status!=='SUPERSEDED'&&d.status!=='REJECTED'&&!(d.findings as string[])?.length&&(d.validity_policy===evidencePolicy||d.mime==='application/vnd.zoiko.synthetic-document+json')&&(!d.expires_on||String(d.expires_on).slice(0,10)>new Date().toISOString().slice(0,10))&&canReuse(p,d as {kind:string;subject_id:string},r)).map(d=>({id:d.id,filename:d.filename,subject_id:d.subject_id})),expected_fields:expectedFields(p,r.kind,r.subject_id)})), documents: docs.map(d => { const { extraction_cipher, ...safe } = d; return { ...safe,policy_refresh_required:d.mime!=='application/vnd.zoiko.synthetic-document+json'&&d.validity_policy!==evidencePolicy,processing_status:d.status!=='SUPERSEDED'&&d.expires_on&&String(d.expires_on).slice(0,10)<=new Date().toISOString().slice(0,10)?'VALIDITY_ENDED':documentProcessing(String(d.status),d.findings as string[],d.job_status as string|undefined), extraction: extraction_cipher ? JSON.parse(this.decrypt(String(extraction_cipher))) : null }; }), field_reviews: (await db.execute(sql`SELECT document_id,submission_version,actor,reason,at FROM control.kyc_field_reviews WHERE application_id=${key} ORDER BY at`)).rows.map(row=>({...row,reason:redactNote(String(row.reason))})), jobs: (await db.execute(sql`SELECT id,kind,subject_id,document_id,status,attempts,result,submission_version,request_id,available_at,lease_until,completed_at,retry_round FROM control.kyc_jobs WHERE application_id=${key} ORDER BY created_at,id`)).rows.map(row=>({...row,verification_state:verificationState(String(row.status),row.result)})), attempt_history:(await db.execute(sql`SELECT h.job_id,h.attempt,h.action,h.actor,h.detail,h.at FROM control.kyc_job_history h JOIN control.kyc_jobs j ON j.id=h.job_id WHERE j.application_id=${key} ORDER BY h.at DESC LIMIT 300`)).rows.map(row=>safeHistory(row)), history: (await db.execute(sql`SELECT actor,action,application_version,detail,at FROM control.kyc_history WHERE application_id=${key} AND action NOT IN ('application.viewed','document.previewed') ORDER BY at DESC LIMIT 100`)).rows.map(row=>safeHistory(row)) as {actor:string;action:string;at:string;detail:{reason?:string}}[], environment: 'sandbox', simulated: syntheticProfile(p), live_enabled: false };
    });
}
  async historyPage(ctx:RequestContext,aid:string,query:Record<string,unknown>){
    this.readable(ctx);const category=String(query.category??'application'),q=String(query.q??'');
    if(!['application','attempts','decisions'].includes(category)||q.length>80)throw new Problem(400,'invalid_history_filter','Choose a history category and search up to 80 characters');
    let cursor:{at:string;id:string}|undefined;
    if(query.cursor){try{cursor=JSON.parse(Buffer.from(String(query.cursor),'base64url').toString());if(!cursor||typeof cursor.id!=='string'||cursor.id.length>80||typeof cursor.at!=='string'||!Number.isFinite(Date.parse(cursor.at)))throw Error();}catch{throw new Problem(400,'invalid_history_cursor','Invalid history cursor');}}
    return this.db.tenant(ctx.actor.tenantId,async db=>{
      await this.application(db,aid);
      const merchant=isMerchantRole(ctx.actor.role);
      if(merchant&&category==='attempts')return {items:[],next_cursor:null,category,environment:'sandbox'};
      const source=category==='attempts'?sql`SELECT h.id,h.actor,h.action,h.at,j.submission_version AS application_version,h.detail FROM control.kyc_job_history h JOIN control.kyc_jobs j ON j.id=h.job_id WHERE j.application_id=${aid}`:sql`SELECT id,actor,action,at,application_version,detail FROM control.kyc_history WHERE application_id=${aid} AND action NOT IN ('application.viewed','document.previewed') ${category==='decisions'?sql`AND action IN ('review.approve','review.reject','review.suspend','review.request_information','review.under_review','review.assign','review.claim','review.escalate','capability.decision')`:sql``}`;
      const rows=(await db.execute(sql`SELECT h.*,h.at::text AS cursor_at FROM (${source}) h WHERE ${merchant?sql`h.action IN (${sql.join(merchantHistoryActions.map(action=>sql`${action}`),sql`,`)}) AND strpos(lower(h.action||' '||h.id),lower(${q}))>0`:sql`strpos(lower(h.action||' '||h.actor||' '||coalesce(h.detail->>'reason','')),lower(${q}))>0`} ${cursor?sql`AND (h.at,h.id)<(${cursor.at}::timestamptz,${cursor.id})`:sql``} ORDER BY h.at DESC,h.id DESC LIMIT 51`)).rows;
      const page=rows.slice(0,50),last=page.at(-1);return {items:page.map(row=>safeHistory(row)),next_cursor:rows.length>50&&last?Buffer.from(JSON.stringify({at:String(last.cursor_at),id:last.id})).toString('base64url'):null,category,environment:'sandbox'};
    });
  }
  async create(ctx: RequestContext, input: Record<string, unknown>, key?: string) {
this.permit(ctx, ['merchant_admin']); const p = profile(input.profile,{draft:true});this.storage(p);
    return this.command(ctx, 'create', key, input, async db => {
      const aid = id('ka'), mid = id('mer');
      // Existing legal cells are deliberately SIM/USD only. New merchants inherit no live capabilities.
      const cell = (await db.execute(sql`SELECT id FROM control.legal_cells WHERE approval_status='SANDBOX_ONLY' AND processor='SIM' AND currency='USD' ORDER BY id LIMIT 1`)).rows[0]; if (!cell) throw new Problem(409, 'sandbox_cell_missing', 'No sandbox legal cell is configured');
      await db.execute(sql`INSERT INTO control.merchants(id,tenant_id,legal_cell_id,status) VALUES(${mid},${ctx.actor.tenantId},${cell.id},'ONBOARDING')`);
      await db.execute(sql`INSERT INTO control.kyc_applications(id,tenant_id,merchant_id,created_by,profile_cipher) VALUES(${aid},${ctx.actor.tenantId},${mid},${ctx.actor.sub},${this.encrypt(JSON.stringify(p))})`);
      const a = await this.application(db, aid); await this.indexIdentity(db,a,p); await this.history(db, ctx, a, 'application.created', { consent: true, notice_version: 'IN_SANDBOX_4',onboarding_policy_version:onboardingPolicyVersion }); return { id: aid, merchant_id: mid, version: 1, status: 'DRAFT', simulated: syntheticProfile(p) };
    });
  }
  async update(ctx: RequestContext, aid: string, input: Record<string, unknown>, key?: string) {
this.permit(ctx, ['merchant_admin']); const p = profile(input.profile,{draft:true});this.storage(p); return this.command(ctx, aid + '/update', key, input, async db => {
      const a = await this.application(db, aid, true); this.version(a, input); if (!['DRAFT', 'INFORMATION_REQUIRED'].includes(a.status)) throw new Problem(409, 'application_locked', 'Request information before changing submitted evidence');
      const needed=requirements(p);
      for(const d of (await db.execute(sql`SELECT id,kind,subject_id FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED'`)).rows)if(!needed.some(r=>r.kind===d.kind&&r.subject_id===d.subject_id))await db.execute(sql`UPDATE control.kyc_documents SET status='SUPERSEDED' WHERE id=${d.id}`);
      await db.execute(sql`UPDATE control.kyc_applications SET profile_cipher=${this.encrypt(JSON.stringify(p))},version=version+1,updated_at=now() WHERE id=${aid}`); a.version++; await this.indexIdentity(db,a,p); await this.history(db, ctx, a, 'profile.updated', { consent: true, notice_version: 'IN_SANDBOX_4',onboarding_policy_version:onboardingPolicyVersion }); return { id: aid, version: a.version, status: a.status };
    });
}
  async upload(ctx: RequestContext, aid: string, input: Record<string, unknown>, key?: string) {
this.permit(ctx, ['merchant_admin']);
    if (!documentKinds.includes(input.kind as typeof documentKinds[number]) || typeof input.subject_id !== 'string' || typeof input.filename !== 'string' || !/^[\w .()-]{1,100}$/.test(input.filename) || typeof input.mime !== 'string' || typeof input.content_base64 !== 'string') throw new Problem(400, 'invalid_document', 'Provide a supported document and verification subject');
    if (input.mime !== 'application/vnd.zoiko.synthetic-document+json' && /^0+$/.test(this.config.dataKey)) throw new Problem(503, 'kyc_key_required', 'Set a private PILOT_KYC_DATA_KEY before uploading PDF or image files');
    const bytes = decodeDocument(input.mime, input.content_base64), digest = documentHash(bytes);
    return this.command(ctx, aid + '/documents', key, { ...input, content_base64: digest }, async db => {
      const a = await this.application(db, aid, true); this.version(a, input); if (!['DRAFT', 'INFORMATION_REQUIRED'].includes(a.status)) throw new Problem(409, 'application_locked', 'Only draft or information-required documents may change');
      const p = JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;
      if (!requirements(p).some(r => r.kind === input.kind && r.subject_id === input.subject_id)) throw new Problem(400, 'unexpected_document', 'Document does not match an application requirement');
      const validity=documentValidity(p,String(input.kind),String(input.subject_id),input,String(input.mime));
      let source:Document|undefined;
      if(input.source_document_id!==undefined){
        source=(await db.execute(sql`SELECT * FROM control.kyc_documents WHERE id=${String(input.source_document_id)} AND application_id=${aid} FOR UPDATE`)).rows[0] as unknown as Document|undefined;
        if(!source||source.source_document_id||(source.validity_policy!==evidencePolicy&&source.mime!=='application/vnd.zoiko.synthetic-document+json')||['SUPERSEDED','REJECTED'].includes(source.status)||source.findings.length||source.content_hash!==digest||(source.expires_on&&String(source.expires_on).slice(0,10)<=new Date().toISOString().slice(0,10))||!canReuse(p,source,{kind:String(input.kind),subject_id:String(input.subject_id)}))throw new Problem(409,'evidence_reuse_not_allowed','This document is not compatible, current or safe for the selected requirement');
        if(source.expires_on&&(!validity.expires_on||String(source.expires_on).slice(0,10)<validity.expires_on))validity.expires_on=String(source.expires_on).slice(0,10);
      }
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.actor.tenantId+':document:'+digest},0))`);
      const duplicates = (await db.execute(sql`SELECT id FROM control.kyc_documents WHERE content_hash=${digest} AND source_document_id IS NULL AND status<>'SUPERSEDED' AND NOT(application_id=${aid} AND kind=${String(input.kind)} AND subject_id=${String(input.subject_id)})`)).rows;
      if(duplicates.length&&!source)throw new Problem(409,'duplicate_evidence_requires_link','This file is already uploaded. Use an eligible Reuse document option, or upload the correct different evidence. Renaming a file does not resolve duplication.');
      const previous = (await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${aid} AND kind=${String(input.kind)} AND subject_id=${String(input.subject_id)} AND status<>'SUPERSEDED'`)).rows;
      for (const d of previous) await db.execute(sql`WITH RECURSIVE linked AS (SELECT id FROM control.kyc_documents WHERE id=${d.id} UNION ALL SELECT child.id FROM control.kyc_documents child JOIN linked parent ON child.source_document_id=parent.id WHERE child.application_id=${aid}) UPDATE control.kyc_documents SET status='SUPERSEDED' WHERE id IN (SELECT id FROM linked)`);
      const did = id('kd');
      await db.execute(sql`INSERT INTO control.kyc_documents(id,tenant_id,application_id,kind,subject_id,application_version,filename,mime,content_cipher,content_hash,expires_on,findings,supersedes,source_document_id,document_type,validity_policy,validity_basis,issued_on,document_expires_on) VALUES(${did},${ctx.actor.tenantId},${aid},${String(input.kind)},${String(input.subject_id)},${a.version + 1},${input.filename},${input.mime},${this.encrypt(input.content_base64 as string)},${digest},${validity.expires_on}::date,'[]'::jsonb,${previous[0]?.id ?? null},${source?.id??null},${validity.document_type},${validity.validity_policy},${validity.validity_basis},${validity.issued_on}::date,${validity.document_expires_on}::date)`);
      await this.advance(db, a, a.status); await this.history(db, ctx, a, 'document.uploaded', { document_id: did, kind: input.kind,source_document_id:source?.id??null,validity_policy:validity.validity_policy, replaced: previous[0]?.id ?? null }); return { id: did, application_id: aid, version: a.version, status: 'QUARANTINED',processing_status:'UPLOADED_AWAITING_SUBMISSION' };
    });
  }
  async reuseDocument(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,['merchant_admin']);
    if(typeof input.source_document_id!=='string')throw new Problem(400,'evidence_source_required','Select a source document');
    const source=await this.db.tenant(ctx.actor.tenantId,async db=>(await db.execute(sql`SELECT * FROM control.kyc_documents WHERE id=${String(input.source_document_id)} AND application_id=${aid}`)).rows[0] as unknown as Document|undefined);
    if(!source)throw notFound();
    const p=await this.db.tenant(ctx.actor.tenantId,async db=>JSON.parse(this.decrypt((await this.application(db,aid)).profile_cipher)) as KycProfile);
    if(source.source_document_id||!canReuse(p,source,{kind:String(input.kind),subject_id:String(input.subject_id)}))throw new Problem(409,'evidence_reuse_not_allowed','The selected original does not support this requirement');
    return this.upload(ctx,aid,{version:input.version,kind:input.kind,subject_id:input.subject_id,source_document_id:source.id,document_type:source.kind==='IDENTITY'&&input.kind==='ADDRESS'?'GOVERNMENT_ADDRESS':source.document_type,filename:'Linked evidence '+source.id.slice(-12),mime:source.mime,content_base64:this.decrypt(source.content_cipher),issued_on:source.issued_on?String(source.issued_on).slice(0,10):undefined,document_expires_on:source.document_expires_on?String(source.document_expires_on).slice(0,10):undefined,expires_on:source.expires_on?String(source.expires_on).slice(0,10):undefined},key);
  }
  async externalConsent(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,['merchant_admin']);
    return this.command(ctx,aid+'/external_consent',key,input,async db=>{
      const a=await this.application(db,aid,true);this.version(a,input);
      if(input.action==='revoke'){
        await db.execute(sql`UPDATE control.kyc_external_consents SET revoked_at=now() WHERE application_id=${aid} AND revoked_at IS NULL`);
        await this.history(db,ctx,a,'external_consent.revoked',{providers:['CASHFREE_SANDBOX','SUMSUB_SANDBOX']});
        return {id:aid,version:a.version,status:a.status};
      }
      if(input.action!=='grant'||!['EXTERNAL_SANDBOX_1','EXTERNAL_SANDBOX_2'].includes(String(input.policy_version))||input.test_data_only!==true)throw new Problem(400,'external_consent_required','Explicit consent to Cashfree sandbox disclosure of authorized test data is required');
      if(!['DRAFT','INFORMATION_REQUIRED'].includes(a.status))throw new Problem(409,'consent_submission_locked','Grant consent for the completed draft before submitting');
      const provider=input.provider??'CASHFREE_SANDBOX',policy=String(input.policy_version),scopes=policy==='EXTERNAL_SANDBOX_1'?['PAN','GST','BUSINESS','BANK']:input.scopes;
      if(!['CASHFREE_SANDBOX','SUMSUB_SANDBOX'].includes(String(provider))||provider==='SUMSUB_SANDBOX'&&policy!=='EXTERNAL_SANDBOX_2'||!Array.isArray(scopes)||!scopes.length||scopes.length>20||new Set(scopes).size!==scopes.length||scopes.some(x=>typeof x!=='string'||![...managedKinds,'PAN','GST','BANK'].includes(x)))throw new Problem(400,'invalid_provider_consent','Select a supported provider and explicit verification scopes');
      await db.execute(sql`UPDATE control.kyc_external_consents SET revoked_at=now() WHERE application_id=${aid} AND provider=${String(provider)} AND revoked_at IS NULL`);
      const cid=id('kc');await db.execute(sql`INSERT INTO control.kyc_external_consents(id,tenant_id,application_id,profile_version,provider,actor,purpose,policy_version,test_data_only,scopes,expires_at) VALUES(${cid},${ctx.actor.tenantId},${aid},${a.version},${String(provider)},${ctx.actor.sub},'MERCHANT_KYC',${policy},true,${JSON.stringify(scopes)}::jsonb,now()+interval '24 hours')`);
      await this.history(db,ctx,a,'external_consent.granted',{provider,scopes,consent_id:cid,profile_version:a.version,policy_version:policy});
      return {id:aid,version:a.version,status:a.status,consent_id:cid};
    });
  }
  async startProviderSession(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,['merchant_admin']);
    return this.command(ctx,aid+'/provider_sessions',key,input,async db=>{
      const a=await this.application(db,aid,true);this.version(a,input);
      const p=JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile,subject=String(input.subject_id??'');
      if(syntheticProfile(p))throw new Problem(409,'provider_fixture_profile_required','Use provider-issued test details for hosted verification; TEST references use the local simulator');
      const sid=await this.managed.start(db,ctx,a,p,subject);
      const jobs=(await db.execute(sql`SELECT id,kind,subject_id,result FROM control.kyc_jobs WHERE application_id=${aid} AND submission_version=${a.submitted_version!} AND status='INCONCLUSIVE' FOR UPDATE`)).rows;
      for(const j of jobs){const bound=subject==='business'?(j.subject_id==='business'||['OWNERSHIP','DIRECTOR','AUTHORITY'].includes(String(j.kind))):j.subject_id===subject;
        if(bound&&objectResult(j.result).source==='UNAVAILABLE'&&managedKinds.includes(String(j.kind) as typeof managedKinds[number]))await db.execute(sql`UPDATE control.kyc_jobs SET status='QUEUED',available_at=now(),attempts=0,completed_at=NULL WHERE id=${j.id}`);
      }
      if(a.status==='UNDER_REVIEW')await this.advance(db,a,'VERIFICATION_PENDING');
      await this.history(db,ctx,a,'provider.session_requested',{provider:'SUMSUB_SANDBOX',session_id:sid,subject_id:subject});return {id:aid,session_id:sid,version:a.version,status:a.status};
    });
  }
  async ckycrConsent(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,['merchant_admin']);return this.command(ctx,aid+'/ckycr_consent',key,input,async db=>{
      const a=await this.application(db,aid,true);this.version(a,input);const p=JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;
      if(!['DRAFT','INFORMATION_REQUIRED'].includes(a.status))throw new Problem(409,'application_locked','Record retrieval consent before submission');
      if(!['grant','revoke'].includes(String(input.action))||input.policy_version!=='CKYCR_CONSENT_1'||input.purpose!=='MERCHANT_CDD'||!['business',...cddPeople(p).map(x=>x.id)].includes(String(input.subject_id)))throw new Problem(400,'invalid_ckycr_consent','Provide a current subject, explicit purpose and CKYCR consent policy');
      await this.history(db,ctx,a,'ckycr.consent_'+(input.action==='grant'?'granted':'revoked'),{subject_id:input.subject_id,purpose:input.purpose,policy_version:input.policy_version,profile_version:a.version,retrieval_enabled:false,authorization_status:'NOT_AUTHORIZED'});
      return {application_id:aid,subject_id:input.subject_id,consent_recorded:true,action:input.action,retrieval_status:'BLOCKED_NOT_AUTHORIZED',satisfies_requirements:false,live_enabled:false};
    });
  }
  async providerLaunch(ctx:RequestContext,aid:string,sid:string){return this.managed.launch(ctx,aid,sid);}
  async providerCallback(raw:Buffer,signature:unknown,algorithm:unknown){return this.managed.callback(raw,signature,algorithm);}
  async submit(ctx: RequestContext, aid: string, input: Record<string, unknown>, key?: string) {
this.permit(ctx, ['merchant_admin']); return this.command(ctx, aid + '/submit', key, input, async db => {
      const a = await this.application(db, aid, true); this.version(a, input); if (!['DRAFT', 'INFORMATION_REQUIRED'].includes(a.status)) throw new Problem(409, 'application_locked', 'Application cannot be submitted in its current state');
      const p = JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;
      await this.indexIdentity(db,a,p);
      const assessment=riskAssessment(p,await this.duplicateCount(db,aid));
      const incomplete=submissionIssues(p);if(incomplete.length)throw new Problem(400,'incomplete_application',incomplete.join(' '));
      if (!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type)&&!ownershipScope(p).complete) throw new Problem(400, 'ownership_required', 'Declare beneficial ownership and control');
      if (!['INDIVIDUAL','SOLE_PROPRIETOR'].includes(p.entity_type) && !p.registration_id) throw new Problem(400, 'registration_required', 'Provide the business registration reference');
      const docs = (await db.execute(sql`SELECT id,kind,subject_id FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED' AND (expires_on IS NULL OR expires_on>CURRENT_DATE)`)).rows;
      if (requirements(p).some(r => !docs.some(d => d.kind === r.kind && d.subject_id === r.subject_id))) throw new Problem(400, 'missing_documents', 'Upload all required, unexpired documents');
      const active=(await db.execute(sql`SELECT * FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED'`)).rows as unknown as Document[];
      if(a.status==='INFORMATION_REQUIRED'){
        const requested=(await db.execute(sql`SELECT detail FROM control.kyc_history WHERE application_id=${aid} AND action='review.request_information' ORDER BY application_version DESC,at DESC LIMIT 1`)).rows[0]?.detail as {correction_document_ids?:string[]}|undefined;
        if(requested?.correction_document_ids?.some(did=>active.some(d=>d.id===did)))throw new Problem(409,'document_corrections_required','Replace the documents identified in the information request before resubmitting');
      }
      for(const d of active){
        if(d.mime!=='application/vnd.zoiko.synthetic-document+json'&&d.validity_policy!==evidencePolicy)throw new Problem(409,'evidence_policy_refresh_required','Replace legacy uploads using the current document-specific date policy');
        if(d.mime!=='application/vnd.zoiko.synthetic-document+json')documentValidity(p,d.kind,d.subject_id,{document_type:d.document_type,issued_on:d.issued_on?String(d.issued_on).slice(0,10):undefined,document_expires_on:d.document_expires_on?String(d.document_expires_on).slice(0,10):undefined},d.mime);
        if(d.source_document_id){const parent=active.find(x=>x.id===d.source_document_id);if(!parent||!canReuse(p,parent,d))throw new Problem(409,'evidence_link_invalid','The linked evidence no longer matches this requirement; replace or relink it');}
      }
      a.assigned_reviewer=null;
      const consentProfileVersion=a.version;
      await this.advance(db, a, 'SUBMITTED', a.version + 1,'IN_SANDBOX_4');
      await db.execute(sql`UPDATE control.kyc_external_consents SET submission_version=${a.submitted_version!} WHERE application_id=${aid} AND profile_version=${consentProfileVersion} AND submission_version IS NULL AND revoked_at IS NULL AND expires_at>now()`); await this.history(db, ctx, a, 'application.submitted');
      await db.execute(sql`INSERT INTO control.kyc_risk_assessments(tenant_id,application_id,submission_version,assessment) VALUES(${ctx.actor.tenantId},${a.id},${a.submitted_version!},${JSON.stringify(assessment)}::jsonb)`);
      const manifest:Record<string,unknown>[]=[];
      for(const doc of docs)manifest.push(await this.enqueue(db,ctx,a,'DOCUMENT',String(doc.subject_id),String(doc.id)));
      for(const check of this.plan(p))manifest.push(await this.enqueue(db,ctx,a,check.kind,check.subject_id));
      await db.execute(sql`INSERT INTO control.kyc_submissions(tenant_id,application_id,version,manifest,evidence_policy,requirements_snapshot) VALUES(${ctx.actor.tenantId},${a.id},${a.submitted_version!},${JSON.stringify(manifest)}::jsonb,${evidencePolicy},${JSON.stringify(requirements(p).map(r=>({...r,...requirementBasis(p,r.kind,r.subject_id),onboarding_policy_version:onboardingPolicyVersion})))}::jsonb)`);
      await this.advance(db, a, 'VERIFICATION_PENDING'); await this.history(db, ctx, a, 'verification.queued'); return { id: aid, status: a.status, version: a.version };
    });
}
  private async simulated(db:Database,documentId:string|null|undefined){return !documentId||(await db.execute(sql`SELECT mime FROM control.kyc_documents WHERE id=${documentId}`)).rows[0]?.mime==='application/vnd.zoiko.synthetic-document+json';}
  private async enqueue(db:Database,ctx:RequestContext,a:Application,kind:string,subject:string,document?:string){
    const jid=id('kj'),p=JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;
    const simulated=document?await this.simulated(db,document):syntheticVerification(kind,verificationSubject(p,kind,subject));
    const provider=document?'DOCUMENT_PIPELINE':simulated?'ZOIKO_MOCK':this.external.providerFor(kind,verificationSubject(p,kind,subject));
    await db.execute(sql`INSERT INTO control.kyc_jobs(id,tenant_id,application_id,document_id,submission_version,kind,request_id,subject_id,result) VALUES(${jid},${ctx.actor.tenantId},${a.id},${document??null},${a.submitted_version!},${kind},${jid},${subject},${JSON.stringify({provider,simulated,code:'queued',outcome:'NOT_RUN',request_id:jid})}::jsonb)`);
    return {id:jid,kind,subject_id:subject,document_id:document??null};
  }
  private async jobHistory(db:Database,job:Job,action:string,detail:Record<string,unknown>,actor='kyc-worker'){await db.execute(sql`INSERT INTO control.kyc_job_history(id,tenant_id,job_id,attempt,action,actor,detail) VALUES(${id('kjh')},${job.tenant_id},${job.id},${job.attempts},${action},${actor},${JSON.stringify({application_id:job.application_id,submission_version:job.submission_version,evidence_id:job.document_id,correlation_id:job.request_id,retry_round:job.retry_round??0,...safeHistory(detail) as Record<string,unknown>})}::jsonb)`);}
  async retry(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,['merchant_admin',...reviewers]);
    if(typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.length>2000)throw new Problem(400,'retry_reason_required','Provide a retry reason');
    return this.command(ctx,aid+'/retry',key,input,async db=>{
      const a=await this.application(db,aid,true);this.version(a,input);
      if(!['UNDER_REVIEW','VERIFICATION_PENDING'].includes(a.status))throw new Problem(409,'retry_not_allowed','Only interrupted verification may be retried');
      const jobs=(await db.execute(sql`SELECT * FROM control.kyc_jobs WHERE application_id=${aid} AND submission_version=${a.submitted_version!} AND status='ERROR' AND retry_round<3 FOR UPDATE`)).rows;
      if(!jobs.length){const exhausted=(await db.execute(sql`SELECT id FROM control.kyc_jobs WHERE application_id=${aid} AND submission_version=${a.submitted_version!} AND status='ERROR' LIMIT 1`)).rows.length;throw new Problem(409,exhausted?'retry_budget_exhausted':'nothing_to_retry',exhausted?'Retry budget exhausted. Request corrected evidence through compliance.':'No retryable error checks; failed evidence requires correction');}
      for(const row of jobs){await db.execute(sql`UPDATE control.kyc_jobs SET status='QUEUED',attempts=0,retry_round=retry_round+1,available_at=now(),lease_token=NULL,lease_until=NULL,completed_at=NULL,result=${JSON.stringify({code:'manual_retry_queued',outcome:'NOT_RUN',simulated:(row.result as {simulated?:boolean})?.simulated??false,provider:(row.result as {provider?:string})?.provider??(row.kind==='DOCUMENT'?'DOCUMENT_PIPELINE':'NOT_CONFIGURED'),request_id:row.request_id})}::jsonb WHERE id=${row.id}`);await this.jobHistory(db,row as unknown as Job,'RETRY_REQUESTED',{reason:redactNote(String(input.reason)),retry_round:Number(row.retry_round)+1},ctx.actor.sub);}
      await this.advance(db,a,'VERIFICATION_PENDING');await this.history(db,ctx,a,'verification.retry_requested',{reason:redactNote(String(input.reason)),job_ids:jobs.map(j=>j.id)});return {id:aid,version:a.version,status:a.status,retried:jobs.length};
    });
  }
  async investigationContext(ctx:RequestContext,aid:string){return this.withInvestigation(ctx,aid,async basis=>basis);}
  async withInvestigation<T>(ctx:RequestContext,aid:string,work:(basis:{application_id:string;application_version:number;submission_version:number|null;context_digest:string;match_type:'EXACT_REFERENCE';match_count:number;maker:boolean})=>Promise<T>):Promise<T>{
    this.permit(ctx,reviewers);return this.db.tenant(ctx.actor.tenantId,async db=>{
      // Hold the existing application row lock through the Governance commit so a concurrent
      // evidence replacement cannot make a newly confirmed case refer to obsolete material.
      const a=await this.application(db,aid,true),material=await decisionMaterial(db,aid,a.submitted_version??0);
      return work({application_id:a.id,application_version:a.version,submission_version:a.submitted_version,context_digest:material.digest,match_type:'EXACT_REFERENCE',match_count:await this.duplicateCount(db,aid),maker:await this.maker(db,ctx,a)});
    });
  }
  async review(ctx: RequestContext, aid: string, input: Record<string, unknown>, key?: string) {
this.permit(ctx, reviewers);
    if (!['note', 'request_information', 'under_review', 'approve', 'reject', 'suspend','claim','assign','escalate'].includes(String(input.action)) || typeof input.reason !== 'string' || input.reason.trim().length < 5 || input.reason.length > 2000) throw new Problem(400, 'review_reason_required', 'Select a decision and provide a reason of 5–2000 characters');
    return this.command(ctx, aid + '/review', key, input, async db => {
      const a = await this.application(db, aid, true); this.version(a, input);
      if (await this.maker(db, ctx, a)) throw new Problem(403, 'maker_checker', 'The application maker cannot review their own application');
      const action = String(input.action);
      const correctionIds=input.correction_document_ids;
      if(correctionIds!==undefined){
        if(action!=='request_information'||!Array.isArray(correctionIds)||correctionIds.length>100||correctionIds.some(x=>typeof x!=='string')||new Set(correctionIds).size!==correctionIds.length)throw new Problem(400,'invalid_correction_documents','Select distinct current documents for an information request');
        const current=(await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED'`)).rows;
        if(correctionIds.some(x=>!current.some(d=>d.id===x)))throw new Problem(400,'invalid_correction_documents','Correction documents must belong to this application and be current');
      }
      if (['approve', 'reject', 'suspend'].includes(action)) this.permit(ctx, approvers);
      if(['claim','assign','escalate'].includes(action)){
        if(!['UNDER_REVIEW','VERIFICATION_PENDING'].includes(a.status))throw new Problem(409,'review_not_ready','Only submitted cases can be assigned or escalated');
        if(action==='assign'){
          this.permit(ctx,approvers);
          if(typeof input.assignee!=='string'||input.assignee.length>150)throw new Problem(400,'reviewer_required','Select an authorized reviewer');
          const target=(await db.execute(sql`SELECT subject,role FROM control.resolve_membership(${input.assignee},${ctx.actor.tenantId})`)).rows[0];
          if(!target||!reviewers.includes(String(target.role))||await this.maker(db,{...ctx,actor:{...ctx.actor,sub:input.assignee}},a))throw new Problem(403,'invalid_reviewer','The assignee must be an independent authorized reviewer in this tenant');
          a.assigned_reviewer=input.assignee;
        }else if(action==='claim'){
          if(a.assigned_reviewer&&a.assigned_reviewer!==ctx.actor.sub)throw new Problem(409,'reviewer_assigned','This case is assigned to another reviewer');
          a.assigned_reviewer=ctx.actor.sub;
        }else{a.review_escalated=true;a.assigned_reviewer=null;}
        if(a.review_escalated&&action!=='escalate')this.permit(ctx,['compliance_reviewer','compliance_approver']);
        await this.advance(db,a,a.status);await this.history(db,ctx,a,'review.'+action,{reason:redactNote(String(input.reason)),assigned_reviewer:a.assigned_reviewer,escalated:a.review_escalated,authority:ctx.actor.role});
        return {id:aid,status:a.status,version:a.version};
      }
      if(action==='under_review'){
        if(a.assigned_reviewer&&a.assigned_reviewer!==ctx.actor.sub)throw new Problem(409,'reviewer_assigned','Only the assigned reviewer can recommend this case');
        if(a.review_escalated)this.permit(ctx,['compliance_reviewer','compliance_approver']);
        a.assigned_reviewer=ctx.actor.sub;
      }
      if (action === 'note') { await this.history(db, ctx, a, 'review.note', { reason: redactNote(String(input.reason)) }); return { id: aid, version: a.version, status: a.status }; }
      const allowed: Record<string, string[]> = { request_information: ['UNDER_REVIEW', 'VERIFICATION_PENDING', 'REJECTED', 'SUSPENDED','APPROVED'], under_review: ['UNDER_REVIEW'], approve: ['UNDER_REVIEW'], reject: ['UNDER_REVIEW','INFORMATION_REQUIRED','VERIFICATION_PENDING'], suspend: ['APPROVED'] };
      if (!allowed[action]?.includes(a.status)) throw new Problem(409, 'invalid_transition', 'Decision is not allowed in this application state');
      if (action === 'approve') {
        if((await db.execute(sql`SELECT governance.kyc_case_hold(${ctx.actor.tenantId},${aid}) AS held`)).rows[0]?.held)throw new Problem(409,'merchant_investigation_hold','The investigation disposition cannot waive current verification or release an unapproved policy hold');
        const onboardingFailure=await onboardingSubmissionFailure(db,aid,a.submitted_version??0);if(onboardingFailure)throw new Problem(409,onboardingFailure,'Resubmit retained evidence under the current onboarding policy before independent approval');
        const issues=submissionIssues(JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile);if(issues.length)throw new Problem(409,'onboarding_incomplete',issues.join(' '));
        const legacyFailure=await legacyReverificationFailure(db,aid,a.submitted_version??0);if(legacyFailure)throw new Problem(409,legacyFailure,'This legacy application requires fresh authorized provider sandbox evidence; simulator checks cannot release the hold');
        if((await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED' AND kind='ADDRESS' AND subject_id<>'business' AND document_type='UTILITY_BILL' AND mime<>'application/vnd.zoiko.synthetic-document+json' LIMIT 1`)).rows.length)throw new Problem(409,'current_ovd_follow_up_required','Replace interim personal utility evidence with a current-address OVD before approval; the supported route cannot waive follow-up');
        if(!(await db.execute(sql`SELECT version FROM control.kyc_submissions WHERE application_id=${aid} AND version=${a.submitted_version!} AND evidence_policy=${evidencePolicy} AND requirements_snapshot IS NOT NULL`)).rows.length)throw new Problem(409,'evidence_policy_refresh_required','Resubmit for the current entity-specific evidence policy');
        if(a.policy_version!=='IN_SANDBOX_4')throw new Problem(409,'kyc_policy_refresh_required','Resubmit against the current sandbox ownership policy before approval');
        const invalidProvider=(await db.execute(sql`SELECT j.id FROM control.kyc_jobs j WHERE j.application_id=${aid} AND j.submission_version=${a.submitted_version!} AND ((j.result->>'verified_until')::timestamptz<=now() OR EXISTS(SELECT 1 FROM control.kyc_external_attempts e JOIN control.kyc_external_consents c ON c.tenant_id=e.tenant_id AND c.id=e.consent_id WHERE e.job_id=j.id AND c.revoked_at IS NOT NULL) OR EXISTS(SELECT 1 FROM control.kyc_provider_sessions s JOIN control.kyc_external_consents c ON c.tenant_id=s.tenant_id AND c.id=s.consent_id WHERE s.application_id=j.application_id AND s.submission_version=j.submission_version AND c.revoked_at IS NOT NULL)) LIMIT 1`)).rows;
        if(invalidProvider.length)throw new Problem(409,'provider_evidence_expired_or_withdrawn','Refresh expired evidence or withdrawn provider consent before approval');
        const proofFailure=await providerProofFailure(db,aid,a.submitted_version??0);if(proofFailure)throw new Problem(409,proofFailure,'Every external passing check must have a current, bound provider receipt; configuration or a status flag is insufficient');
        const jobs = (await db.execute(sql`SELECT id,status,kind,subject_id FROM control.kyc_jobs WHERE application_id=${aid} AND submission_version=${a.submitted_version!}`)).rows;
        const required=this.plan(JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile);
        if(required.some(r=>!jobs.some(j=>j.kind===r.kind&&j.subject_id===r.subject_id)))throw new Problem(409,'verification_plan_outdated','Resubmit for the complete current verification plan');
        const expired = (await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED' AND (expires_on<=CURRENT_DATE OR status<>'READY' OR (validity_policy='LEGACY' AND mime<>'application/vnd.zoiko.synthetic-document+json'))`)).rows;
        const frozen=(await db.execute(sql`SELECT manifest FROM control.kyc_submissions WHERE application_id=${aid} AND version=${a.submitted_version!}`)).rows[0]?.manifest as {id:string}[]|undefined;
        if(!frozen||frozen.length!==jobs.length||frozen.some(x=>!jobs.some(j=>j.id===x.id)))throw new Problem(409,'verification_manifest_invalid','Every frozen verification must have a traceable result');
        if (!jobs.length || jobs.some(j => j.status !== 'PASSED') || expired.length) throw new Problem(409, 'verification_incomplete', 'Every required check must pass for current, unexpired evidence');
        const assessment=(await db.execute(sql`SELECT assessment FROM control.kyc_risk_assessments WHERE application_id=${aid} AND submission_version=${a.submitted_version!}`)).rows[0]?.assessment as {policy_version?:string;enhanced_due_diligence?:boolean}|undefined;
        if(assessment?.policy_version!==riskPolicy)throw new Problem(409,'risk_assessment_required','Resubmit for current risk assessment and verification plan');
        if(assessment.enhanced_due_diligence||a.review_escalated)this.permit(ctx,['compliance_approver']);
        if(await this.duplicateCount(db,aid))throw new Problem(409,'duplicate_identity_review_required','Resolve linked duplicate identity references before approval');
        if((await db.execute(sql`SELECT id FROM control.kyc_history WHERE application_id=${aid} AND actor=${ctx.actor.sub} AND action='document.fields_attested' AND application_version>${a.submitted_version!} LIMIT 1`)).rows.length)throw new Problem(403,'independent_checker_required','The final checker cannot attest the evidence they approve');
        const reviewer = (await db.execute(sql`SELECT actor,application_version FROM control.kyc_history WHERE application_id=${aid} AND action='review.under_review' AND application_version>${a.submitted_version!} ORDER BY at DESC LIMIT 1`)).rows[0];
        if (!reviewer || reviewer.actor === ctx.actor.sub || reviewer.application_version !== a.version) throw new Problem(403, 'independent_checker_required', 'A different reviewer must recommend this submission before approval');
      }
      if(['request_information','reject','suspend'].includes(action))a.assigned_reviewer=null;
      const material=await decisionMaterial(db,aid,a.submitted_version??0);
      const priorDecision=(await db.execute(sql`SELECT id FROM control.kyc_history WHERE application_id=${aid} AND action IN ('review.approve','review.reject','review.suspend') ORDER BY application_version DESC,at DESC LIMIT 1`)).rows[0]?.id??null;
      const reviewedVersion=a.version;
      const status = { request_information: 'INFORMATION_REQUIRED', under_review: 'UNDER_REVIEW', approve: 'APPROVED', reject: 'REJECTED', suspend: 'SUSPENDED' }[action]!;
      const evidence = (await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${aid} AND status<>'SUPERSEDED' ORDER BY id`)).rows.map(x => x.id);
      const checks = (await db.execute(sql`SELECT id FROM control.kyc_jobs WHERE application_id=${aid} AND submission_version=${a.submitted_version ?? 0} ORDER BY id`)).rows.map(x => x.id);
      await this.advance(db, a, status); await this.history(db, ctx, a, 'review.' + action, { decision_digest:material.digest,decision_snapshot:material.snapshot,reviewed_application_version:reviewedVersion,authority:ctx.actor.role,assigned_reviewer:a.assigned_reviewer,escalated:a.review_escalated,previous_decision_id:priorDecision,evidence_ids: evidence, check_ids: checks, correction_document_ids:correctionIds??[],reason: redactNote(String(input.reason)), submission_version: a.submitted_version, policy_version: a.policy_version, environment: 'sandbox', assurance:'SANDBOX_ONLY',real_verification_complete:false, live_enabled: false }); return { id: aid, status: a.status, version: a.version,assurance:'SANDBOX_ONLY',real_verification_complete:false,live_enabled:false };
    });
  }
  async decideCapability(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,approvers);
    if(!Object.hasOwn(paymentCapabilityLabels,String(input.capability))||!['UNDER_REVIEW','APPROVED','RESTRICTED','REJECTED'].includes(String(input.status))||typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.length>2000)throw new Problem(400,'invalid_capability_decision','Select a capability, decision and reason');
    return this.command(ctx,aid+'/capabilities',key,input,async db=>{
      const a=await this.application(db,aid,true);this.version(a,input);
      if(await this.maker(db,ctx,a))throw new Problem(403,'maker_checker','The application maker cannot decide capabilities');
      const p=JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;
      if(!p.due_diligence?.capabilities.includes(input.capability as keyof typeof paymentCapabilityLabels))throw new Problem(409,'capability_not_requested','The merchant has not requested this capability');
      if(!a.submitted_version)throw new Problem(409,'capability_review_not_ready','Submit and verify the application before capability review');
      if(input.status==='APPROVED'){
        if(input.capability==='CROSS_BORDER')throw new Problem(409,'cross_border_authorization_required','Cross-border acquiring authorization is unavailable; this capability remains restricted');
        if(a.status!=='APPROVED')throw new Problem(409,'merchant_kyc_not_approved','Complete independent KYC approval first');
        const failure=await capabilityApprovalFailure(db,a);if(failure)throw new Problem(409,failure,'Current KYC evidence is not eligible for capability approval');
      }
      await this.advance(db,a,a.status);
      await this.history(db,ctx,a,'capability.decision',{capability:input.capability,status:input.status,reason:redactNote(input.reason as string),submission_version:a.submitted_version,scope:'ZOIKO_SIMULATOR_ONLY',live_enabled:false,provider_authorized:false});
      await this.history(db,ctx,a,'payment_eligibility.reevaluation_required',{cause:'capability.decision',capability:input.capability,live_enabled:false});
      return {id:aid,version:a.version,payment_capabilities:await paymentCapabilities(db,a,p),live_enabled:false};
    });
  }
  async fieldReview(ctx: RequestContext, aid: string, did: string, input: Record<string, unknown>, key?: string) {
this.permit(ctx, reviewers);
    if (typeof input.reason !== 'string' || input.reason.trim().length < 5 || input.reason.length > 2000 || !input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) throw new Problem(400, 'invalid_field_review', 'Provide a reason and transcribed fields');
    return this.command(ctx, aid + '/' + did + '/field_review', key, input, async db => {
      const a = await this.application(db, aid, true); this.version(a, input);
      if (await this.maker(db, ctx, a)) throw new Problem(403, 'maker_checker', 'The maker cannot attest their own documents');
      if (a.status !== 'UNDER_REVIEW') throw new Problem(409, 'review_not_ready', 'Wait for all checks before transcribing evidence');
      const d = (await db.execute(sql`SELECT * FROM control.kyc_documents WHERE id=${did} AND application_id=${aid} AND status='READY' AND (expires_on IS NULL OR expires_on>CURRENT_DATE)`)).rows[0] as unknown as Document | undefined;
      if (!d || !d.extraction_cipher) throw new Problem(409, 'unsafe_document', 'Only readable scanned evidence can be transcribed');
      const extract = JSON.parse(this.decrypt(d.extraction_cipher)) as { text: string; simulated: boolean };
      if (extract.simulated || extract.text.trim().length < 10 || d.findings.some(f => f !== 'manual_field_confirmation_required' && !f.startsWith('mismatch:'))) throw new Problem(409, 'unresolved_document_risk', 'Replace unreadable, duplicated or alteration-flagged evidence');
      const p = JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile, expected = expectedFields(p, d.kind, d.subject_id), fields = input.fields as Record<string, unknown>;
      if (Object.keys(fields).length !== Object.keys(expected).length || Object.entries(expected).some(([k, v]) => typeof fields[k] !== 'string' || (fields[k] as string).trim().toLowerCase() !== v.trim().toLowerCase())) throw new Problem(409, 'field_mismatch', 'Transcribed fields do not match the application; request corrected information');
      const updated = await db.execute(sql`UPDATE control.kyc_jobs SET status='PASSED',completed_at=now(),result=COALESCE(result,'{}'::jsonb)||jsonb_build_object('outcome','PASSED','code','human_transcribed_match','provider','HUMAN_FIELD_REVIEW','source','MANUAL_TRANSCRIPTION','assurance','FIELDS_ONLY','real_verification_complete',false,'simulated',true,'environment','sandbox','authenticity','NOT_ESTABLISHED','request_id',request_id,'checked_at',now()) WHERE document_id=${did} AND submission_version=${a.submitted_version!} AND kind='DOCUMENT' AND status='INCONCLUSIVE' AND result->>'code'='document_review_required' RETURNING id`);
      if (!updated.rows.length) throw new Problem(409, 'already_reviewed', 'This evidence has no outstanding transcription check');
      for(const row of updated.rows){const job=(await db.execute(sql`SELECT * FROM control.kyc_jobs WHERE id=${row.id}`)).rows[0] as unknown as Job;await this.jobHistory(db,job,'FIELDS_ATTESTED',{outcome:'PASSED',reason:redactNote(String(input.reason))},ctx.actor.sub);}
      await db.execute(sql`INSERT INTO control.kyc_field_reviews(id,tenant_id,application_id,document_id,submission_version,actor,reason,fields_cipher) VALUES(${id('kfr')},${ctx.actor.tenantId},${aid},${did},${a.submitted_version!},${ctx.actor.sub},${redactNote(String(input.reason))},${this.encrypt(JSON.stringify(fields))})`);
      await this.advance(db, a, a.status); await this.history(db, ctx, a, 'document.fields_attested', { document_id: did, reason: redactNote(String(input.reason)), authenticity: 'NOT_ESTABLISHED' }); return { id: did, version: a.version, status: 'MANUAL_FIELDS_MATCHED', simulated: true };
    });
  }
  async preview(ctx: RequestContext, aid: string, did: string) {
this.readable(ctx); return this.db.tenant(ctx.actor.tenantId, async db => {
      const a = await this.application(db, aid); const d = (await db.execute(sql`SELECT * FROM control.kyc_documents WHERE id=${did} AND application_id=${aid}`)).rows[0] as unknown as Document | undefined;
      if (!d) throw notFound(); if (d.status !== 'READY') throw new Problem(409, 'unsafe_document', 'Only scanned, current documents may be previewed');
      await this.history(db, ctx, a, 'document.previewed', { document_id: did }); return { mime: d.mime, content_base64: this.decrypt(d.content_cipher), extraction: d.extraction_cipher ? JSON.parse(this.decrypt(d.extraction_cipher)) : null };
    });
}
  /** Durable leased jobs. Stable provider request ID is reused across retries; stale workers cannot commit. */
  async process(tenant: string) {
    await this.expire(tenant);
    await this.recover(tenant);
    const job=await this.db.tenant(tenant,async db=>{
      const row=(await db.execute(sql`SELECT * FROM control.kyc_jobs WHERE ((status IN ('QUEUED','WAITING') AND available_at<=now()) OR (status='RUNNING' AND (lease_until IS NULL OR lease_until<now()))) ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];if(!row)return null;
      const token=id('lease'),j={...row,attempts:Number(row.attempts)+1,lease_token:token} as unknown as Job;
      if(Number(row.attempts)>=3){await db.execute(sql`UPDATE control.kyc_jobs SET status='ERROR',completed_at=now(),lease_token=NULL,lease_until=NULL,result=${JSON.stringify({code:'interrupted_attempts_exhausted',outcome:'ERROR',provider:(row.result as {provider?:string})?.provider??'NOT_CONFIGURED',simulated:(row.result as {simulated?:boolean})?.simulated??false,request_id:j.request_id,subject_id:j.subject_id,environment:'sandbox'})}::jsonb WHERE id=${j.id}`);j.attempts=Number(row.attempts);await this.jobHistory(db,j,'EXHAUSTED',{code:'interrupted_attempts_exhausted'});return {...j,exhausted:true};}
      await db.execute(sql`UPDATE control.kyc_jobs SET status='RUNNING',attempts=attempts+1,lease_token=${token},lease_until=now()+interval '120 seconds',result=COALESCE(result,'{}'::jsonb)||jsonb_build_object('outcome','RUNNING','code','verification_running','request_id',request_id,'started_at',now(),'attempt',attempts+1,'retry_round',retry_round) WHERE id=${j.id}`);await this.jobHistory(db,j,row.status==='RUNNING'?'LEASE_RECOVERED':'STARTED',{request_id:j.request_id});return j;
    });
    if(!job){await this.recover(tenant);return false;}
    if(job.exhausted){await this.settle(tenant,job.application_id);return true;}
    let externalDispatch=false;
    try {
      const material = await this.db.tenant(tenant, async db => { const a = await this.application(db, job.application_id); const d = job.document_id ? (await db.execute(sql`SELECT * FROM control.kyc_documents WHERE id=${job.document_id}`)).rows[0] as unknown as Document : undefined; return { a, p: JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile, d }; });
      if(material.a.status!=='VERIFICATION_PENDING'||material.a.submitted_version!==job.submission_version){await this.finish(job,{outcome:'INCONCLUSIVE',code:'superseded_submission'});return true;}
      let result: Record<string, unknown>, inspection: Awaited<ReturnType<typeof inspectDocument>> | undefined;
      if (material.d) {
inspection = await this.bounded((material.d.kind==='SELFIE'?inspectCapture:this.config.inspector ?? inspectDocument)(material.d.mime, Buffer.from(this.decrypt(material.d.content_cipher), 'base64')),90000,'document_processing_timeout'); const p = material.p, kind = material.d.kind;
        const expected = expectedFields(p, kind, material.d.subject_id);
        const mismatches = documentFieldFindings(expected,inspection.extraction);
        const findings = [...new Set(material.d.kind==='SELFIE'?[...inspection.findings]:[...material.d.findings.filter(f=>f==='duplicate_content'), ...inspection.findings, ...(inspection.extraction.text.trim().length < 3 ? ['unreadable_document'] : []), ...mismatches])]; inspection.findings = findings;
        result = { outcome: inspection.scan.status === 'INFECTED' ? 'FAILED' : findings.length ? 'INCONCLUSIVE' : 'PASSED', provider: 'DOCUMENT_PIPELINE', simulated: inspection.scan.simulated, code:material.d.kind==='SELFIE'?'capture_scanned_not_verified': findings.length ? 'document_review_required' : inspection.scan.simulated?'synthetic_document_match':'document_fields_matched', findings, authenticity: 'NOT_ESTABLISHED' };
      } else {
        const p=verificationSubject(material.p,job.kind,job.subject_id);
        externalDispatch=!syntheticVerification(job.kind,p);
        if(externalDispatch){
          const capture=await this.biometric(job,'SELFIE'),comparison=job.kind==='FACE_MATCH'?await this.biometric(job,'IDENTITY'):undefined;
          if(capture&&'pending'in capture||comparison&&'pending'in comparison)result={outcome:'INCONCLUSIVE',pending:true,provider:'DOCUMENT_PIPELINE',source:'UNAVAILABLE',simulated:false,code:'awaiting_scanned_biometric_evidence'};
          else result=await this.external.verify(job,p,capture,comparison,material.p);
          if(result.code==='provider_rate_limited')throw new VerificationUnavailable('provider_rate_limited');
        }else{
          result={...await this.bounded(this.provider.verify(job.kind,p,job.request_id),this.config.verificationTimeoutMs??10000,'verification_timeout')};
          if(!((result.provider==='ZOIKO_MOCK'&&result.simulated===true)||(result.provider==='NOT_CONFIGURED'&&result.simulated===false&&result.outcome==='INCONCLUSIVE'))||typeof result.code!=='string'||!result.code||result.code.length>100||typeof result.checked_at!=='string'||!Number.isFinite(Date.parse(result.checked_at))||!['PASSED','FAILED','INCONCLUSIVE'].includes(String(result.outcome)))throw new VerificationUnavailable('untrusted_verification_response');
        }
      }
      result={...result,...(job.kind==='BANK'?{bank_binding:bankBinding(material.a.merchant_id,job.submission_version,material.p)}:{}),request_id:job.request_id,subject_id:job.subject_id,checked_at:new Date().toISOString(),environment:'sandbox'};
      if(result.pending===true){await this.defer(job,result);return true;}
      await this.finish(job, result, inspection);
    }catch(error){await this.db.tenant(tenant,async db=>{
      const a=await this.application(db,job.application_id,true);
      const terminal=job.attempts>=3,detail={code:error instanceof VerificationUnavailable?error.code:'verification_unavailable',outcome:terminal?'ERROR':'RETRY_PENDING',provider:externalDispatch?'CASHFREE_SANDBOX':job.kind==='DOCUMENT'?'DOCUMENT_PIPELINE':'ZOIKO_MOCK',simulated:externalDispatch?false:await this.simulated(db,job.document_id),request_id:job.request_id,subject_id:job.subject_id,environment:'sandbox',attempt:job.attempts,retryable:!terminal};
      const changed=await db.execute(sql`UPDATE control.kyc_jobs SET status=${terminal?'ERROR':'QUEUED'},completed_at=${terminal?new Date():null},available_at=now()+(${externalDispatch?60*job.attempts:Math.min(300,2**job.attempts)}*interval '1 second'),lease_until=NULL,lease_token=NULL,result=${JSON.stringify(detail)}::jsonb WHERE id=${job.id} AND lease_token=${job.lease_token} AND status='RUNNING' RETURNING id`);
      if(changed.rows.length){await this.jobHistory(db,job,terminal?'ERROR':'RETRY_SCHEDULED',detail);await this.finalize(db,a);}
    });}
    await this.settle(tenant, job.application_id); return true;
  }
  private async biometric(job:Job,kind:string){
    if(!['LIVENESS','FACE_MATCH'].includes(job.kind))return undefined;
    return this.db.tenant(job.tenant_id,async db=>{
      const d=(await db.execute(sql`SELECT d.*,(SELECT j.status FROM control.kyc_jobs j WHERE j.application_id=d.application_id AND j.document_id=d.id AND j.kind='DOCUMENT' AND j.submission_version=${job.submission_version} LIMIT 1) AS scan_job_state FROM control.kyc_documents d JOIN control.kyc_submissions s ON s.application_id=d.application_id AND s.tenant_id=d.tenant_id WHERE d.application_id=${job.application_id} AND s.version=${job.submission_version} AND d.kind=${kind} AND d.subject_id=${job.subject_id} AND d.status<>'SUPERSEDED' AND (d.expires_on IS NULL OR d.expires_on>CURRENT_DATE) AND d.mime IN ('image/jpeg','image/png') AND EXISTS(SELECT 1 FROM jsonb_array_elements(s.manifest) m WHERE m->>'document_id'=d.id) LIMIT 1`)).rows[0];
      if(d&&['QUEUED','RUNNING','WAITING'].includes(String(d.scan_job_state)))return {pending:true} as const;
      return d?.status==='READY'?{mime:String(d.mime),bytes:Buffer.from(this.decrypt(String(d.content_cipher)),'base64')}:undefined;
    });
  }
  private async defer(job:Job,result:Record<string,unknown>){await this.db.tenant(job.tenant_id,async db=>{
    const a=await this.application(db,job.application_id,true);
    if(a.status!=='VERIFICATION_PENDING'||a.submitted_version!==job.submission_version)return;
    const changed=await db.execute(sql`UPDATE control.kyc_jobs SET status='WAITING',available_at=now()+interval '30 seconds',attempts=GREATEST(0,attempts-1),lease_token=NULL,lease_until=NULL,result=${JSON.stringify({...result,request_id:job.request_id,subject_id:job.subject_id,environment:'sandbox'})}::jsonb WHERE id=${job.id} AND status='RUNNING' AND lease_token=${job.lease_token} RETURNING id`);
    if(changed.rows.length)await this.jobHistory(db,job,'AWAITING_PROVIDER',{code:result.code});
  });}
  private async finish(job: Job, result: Record<string, unknown>, inspection?: Awaited<ReturnType<typeof inspectDocument>>) {
await this.db.tenant(job.tenant_id, async db => {
      const a = await this.application(db, job.application_id, true); const locked = (await db.execute(sql`SELECT status,lease_token FROM control.kyc_jobs WHERE id=${job.id} FOR UPDATE`)).rows[0];
      if (!locked || locked.status !== 'RUNNING' || locked.lease_token !== job.lease_token) return;
      if (a.submitted_version !== job.submission_version || a.status !== 'VERIFICATION_PENDING') { await db.execute(sql`UPDATE control.kyc_jobs SET status='INCONCLUSIVE',completed_at=now(),lease_until=NULL,lease_token=NULL,result=${JSON.stringify({outcome:'INCONCLUSIVE',code:'superseded_submission',request_id:job.request_id,subject_id:job.subject_id,provider:job.kind==='DOCUMENT'?'DOCUMENT_PIPELINE':'ZOIKO_MOCK',simulated:await this.simulated(db,job.document_id),environment:'sandbox'})}::jsonb WHERE id=${job.id}`);await this.jobHistory(db,job,'SUPERSEDED',{request_id:job.request_id}); return; }
      if(result.provider==='SUMSUB_SANDBOX'&&result.source==='PROVIDER_SANDBOX'){
        const session=(await db.execute(sql`SELECT generation,state,report_cipher,evidence FROM control.kyc_provider_sessions WHERE id=${String(result.session_id)} AND application_id=${job.application_id} AND submission_version=${job.submission_version} FOR UPDATE`)).rows[0];
        const receipt=session?.evidence as Record<string,unknown>|undefined;
        if(!session||session.generation!==result.session_generation||session.state!=='COMPLETE'||!session.report_cipher||receipt?.response_digest!==result.response_digest){
          await db.execute(sql`UPDATE control.kyc_jobs SET status='WAITING',available_at=now(),lease_token=NULL,lease_until=NULL,result=${JSON.stringify({provider:'SUMSUB_SANDBOX',source:'UNAVAILABLE',outcome:'INCONCLUSIVE',code:'provider_session_generation_changed',request_id:job.request_id,environment:'sandbox',simulated:false})}::jsonb WHERE id=${job.id}`);
          await this.jobHistory(db,job,'STALE_PROVIDER_RESULT_DISCARDED',{session_id:result.session_id,session_generation:result.session_generation,submission_version:job.submission_version,correlation_id:job.request_id});return;
        }
      }
      await db.execute(sql`UPDATE control.kyc_jobs SET status=${String(result.outcome)},result=${JSON.stringify(result)}::jsonb,completed_at=now(),lease_until=NULL,lease_token=NULL WHERE id=${job.id}`);
      if (inspection && job.document_id) await db.execute(sql`UPDATE control.kyc_documents SET status=${inspection.scan.status === 'CLEAN' ? 'READY' : 'REJECTED'},scan=${JSON.stringify(inspection.scan)}::jsonb,extraction_cipher=${this.encrypt(JSON.stringify(inspection.extraction))},findings=${JSON.stringify(inspection.findings)}::jsonb WHERE id=${job.document_id} AND status<>'SUPERSEDED'`);
      await this.jobHistory(db,job,'COMPLETED',{outcome:result.outcome,request_id:job.request_id});
      await this.history(db, { actor: { sub: 'kyc-worker', tenantId: job.tenant_id, role: 'compliance_reviewer', credential: 'oidc' }, traceId: job.request_id }, a, 'verification.completed', { job_id: job.id, kind: job.kind, outcome: result.outcome });
      await this.finalize(db,a);
    });
}
  private async finalize(db:Database,a:Application){
    if(a.status!=='VERIFICATION_PENDING')return false;
    const jobs=(await db.execute(sql`SELECT id,status FROM control.kyc_jobs WHERE application_id=${a.id} AND submission_version=${a.submitted_version!}`)).rows;
    if(jobs.some(j=>['QUEUED','RUNNING','WAITING'].includes(String(j.status))))return false;
    const manifest=(await db.execute(sql`SELECT manifest FROM control.kyc_submissions WHERE application_id=${a.id} AND version=${a.submitted_version!}`)).rows[0]?.manifest as {id:string}[]|undefined;
    if(!manifest||!jobs.length||manifest.length!==jobs.length||manifest.some(x=>!jobs.some(j=>j.id===x.id))){await this.advance(db,a,'INFORMATION_REQUIRED');await this.history(db,{actor:{sub:'kyc-worker',tenantId:a.tenant_id,role:'compliance_reviewer',credential:'oidc'},traceId:id('trace')},a,'verification.manifest_invalid',{reason:'Verification records are incomplete; resubmit for a complete traceable check set.'});return true;}
    await this.advance(db,a,'UNDER_REVIEW');await this.history(db,{actor:{sub:'kyc-worker',tenantId:a.tenant_id,role:'compliance_reviewer',credential:'oidc'},traceId:id('trace')},a,'review.ready',{all_checks_passed:jobs.length>0&&jobs.every(j=>j.status==='PASSED'),verification_count:jobs.length});return true;
  }
  private async settle(tenant:string,aid:string){return this.db.tenant(tenant,async db=>this.finalize(db,await this.application(db,aid,true)));}
  async recover(tenant:string){return this.db.tenant(tenant,async db=>{
    const rows=(await db.execute(sql`SELECT * FROM control.kyc_applications a WHERE status='VERIFICATION_PENDING' AND NOT EXISTS(SELECT 1 FROM control.kyc_jobs j WHERE j.application_id=a.id AND j.submission_version=a.submitted_version AND j.status IN ('QUEUED','RUNNING','WAITING')) ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 25`)).rows;
    for(const row of rows)await this.finalize(db,row as unknown as Application);return rows.length;
  });}
  private async bounded<T>(work:Promise<T>,milliseconds:number,code:string):Promise<T>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{return await Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new VerificationUnavailable(code)),milliseconds);})]);}finally{if(timer)clearTimeout(timer);}
  }
  /** Expiry is a persisted request for replacement, not a silent approval override. */
  async expire(tenant:string){return this.db.tenant(tenant,async db=>{
    const rows=(await db.execute(sql`SELECT * FROM control.kyc_applications a WHERE status IN ('APPROVED','UNDER_REVIEW','VERIFICATION_PENDING','SUBMITTED') AND (EXISTS(SELECT 1 FROM control.kyc_jobs j WHERE j.application_id=a.id AND j.submission_version=a.submitted_version AND (j.result->>'verified_until')::timestamptz<=now()) OR EXISTS(SELECT 1 FROM control.kyc_provider_sessions s JOIN control.kyc_external_consents c ON c.id=s.consent_id AND c.tenant_id=s.tenant_id WHERE s.application_id=a.id AND s.submission_version=a.submitted_version AND c.revoked_at IS NOT NULL) OR EXISTS(SELECT 1 FROM control.kyc_external_attempts e JOIN control.kyc_jobs j ON j.id=e.job_id AND j.tenant_id=e.tenant_id JOIN control.kyc_external_consents c ON c.id=e.consent_id AND c.tenant_id=e.tenant_id WHERE j.application_id=a.id AND j.submission_version=a.submitted_version AND c.revoked_at IS NOT NULL) OR policy_version<>'IN_SANDBOX_4' OR EXISTS(SELECT 1 FROM control.kyc_documents d WHERE d.application_id=a.id AND d.status<>'SUPERSEDED' AND (d.expires_on<=CURRENT_DATE OR (d.validity_policy='LEGACY' AND d.mime<>'application/vnd.zoiko.synthetic-document+json')))) ORDER BY a.updated_at FOR UPDATE SKIP LOCKED LIMIT 25`)).rows;
    for(const row of rows){const a=row as unknown as Application;const expired=(await db.execute(sql`SELECT id,kind,subject_id FROM control.kyc_documents WHERE application_id=${a.id} AND status<>'SUPERSEDED' AND expires_on<=CURRENT_DATE`)).rows;
      await this.advance(db,a,'INFORMATION_REQUIRED');await this.history(db,{actor:{sub:'kyc-worker',tenantId:tenant,role:'compliance_reviewer',credential:'oidc'},traceId:id('trace')},a,a.policy_version==='IN_SANDBOX_4'?'evidence.expired':'policy.refresh_required',{reason:a.policy_version==='IN_SANDBOX_4'?'Evidence is expired or requires the current document policy. Replace it and resubmit for independent review.':'Resubmit against IN_SANDBOX_4 for current ownership and authority checks. Earlier decisions are preserved.',documents:expired});
    }return rows.length;
  });}
  async remediate(ctx:RequestContext,aid:string,input:Record<string,unknown>,key?:string){
    this.permit(ctx,['merchant_admin']);if(typeof input.reason!=='string'||input.reason.trim().length<5||input.reason.length>2000)throw new Problem(400,'remediation_reason_required','Explain the correction in 5–2000 characters');
    return this.command(ctx,aid+'/remediate',key,input,async db=>{const a=await this.application(db,aid,true);this.version(a,input);
      if(!['APPROVED','UNDER_REVIEW','VERIFICATION_PENDING'].includes(a.status))throw new Problem(409,'remediation_not_allowed','Compliance must reopen rejected or suspended applications');
      await this.advance(db,a,'INFORMATION_REQUIRED');await this.history(db,ctx,a,'application.remediation_requested',{reason:redactNote(String(input.reason)),approval_withdrawn:true});return {id:aid,version:a.version,status:a.status,simulated:true};
    });
  }
  async callback(raw: string, signature: string | undefined) {
    if (!this.config.callbackSecret || !verifyWebhook(raw, signature, this.config.callbackSecret)) throw new Problem(401, 'invalid_signature', 'Invalid verification callback');
    let decoded:unknown;try{decoded=JSON.parse(raw);}catch{throw new Problem(400,'invalid_callback','Invalid verification callback JSON');}
    if(!decoded||typeof decoded!=='object'||Array.isArray(decoded))throw new Problem(400,'invalid_callback','Invalid verification callback');
    const b = decoded as { event_id: string; tenant_id: string; job_id: string; request_id: string; result: VerificationResult };
    if (typeof b.tenant_id!=='string'||!/^ten_[a-z0-9_]{1,60}$/.test(b.tenant_id)||typeof b.job_id!=='string'||!/^kj_[a-f0-9]{32}$/.test(b.job_id)||typeof b.request_id!=='string'||b.request_id.length>100||!/^evt_[a-f0-9]{32}$/.test(b.event_id) || !b.result || b.result.provider !== 'ZOIKO_MOCK' || b.result.simulated !== true || !['PASSED', 'FAILED', 'INCONCLUSIVE'].includes(b.result.outcome)) throw new Problem(400, 'invalid_callback', 'Only signed synthetic verification results are accepted');
    const response = await this.db.tenant(b.tenant_id, async db => {
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${b.tenant_id + b.event_id},0))`);
      const digest = hash(raw), old = (await db.execute(sql`SELECT digest FROM control.kyc_callback_inbox WHERE event_id=${b.event_id}`)).rows[0];
      if (old) { if (old.digest !== digest) throw new Problem(409, 'callback_conflict', 'Callback identifier reused'); return { received: true, replayed: true, simulated: true }; }
      const job = (await db.execute(sql`SELECT * FROM control.kyc_jobs WHERE id=${b.job_id} AND request_id=${b.request_id} AND kind<>'DOCUMENT'`)).rows[0] as unknown as Job | undefined;
      if (!job) throw notFound();
      const a = await this.application(db, job.application_id, true);
      const p=JSON.parse(this.decrypt(a.profile_cipher)) as KycProfile;const subjectProfile=verificationSubject(p,job.kind,job.subject_id);
      if(!syntheticVerification(job.kind,subjectProfile))throw new Problem(409,'verification_provider_not_configured','A mock callback cannot verify normal-format identifiers');
      const locked = (await db.execute(sql`SELECT status FROM control.kyc_jobs WHERE id=${job.id} FOR UPDATE`)).rows[0]!;
      if (a.status !== 'VERIFICATION_PENDING' || a.submitted_version !== job.submission_version) throw new Problem(409, 'stale_callback', 'Callback does not belong to the active submission');
      await db.execute(sql`INSERT INTO control.kyc_callback_inbox(tenant_id,event_id,digest) VALUES(${b.tenant_id},${b.event_id},${digest})`);
      // A signed callback may complete only its own pending provider check, never scanning or compliance.
      if (['QUEUED', 'RUNNING'].includes(String(locked.status))) {
        const result = { outcome: b.result.outcome, provider: 'ZOIKO_MOCK', simulated: true, code: 'signed_synthetic_callback', checked_at: new Date().toISOString() };
        await db.execute(sql`UPDATE control.kyc_jobs SET status=${result.outcome},result=${JSON.stringify({...result,request_id:job.request_id,subject_id:job.subject_id})}::jsonb,completed_at=now(),lease_until=NULL,lease_token=NULL WHERE id=${job.id}`);
        await this.jobHistory(db,job,'CALLBACK_COMPLETED',{outcome:result.outcome,event_id:b.event_id},'mock-verification-callback');
        await this.history(db, { actor: { sub: 'mock-verification-callback', tenantId: b.tenant_id, role: 'compliance_reviewer', credential: 'oidc' }, traceId: b.event_id }, a, 'verification.callback', { job_id: job.id, outcome: result.outcome });await this.finalize(db,a);
      } else throw new Problem(409, 'terminal_check', 'A completed check cannot be overwritten');
      return { received: true, replayed: false, simulated: true };
    });
    const parent = await this.db.tenant(b.tenant_id, async db => (await db.execute(sql`SELECT application_id FROM control.kyc_jobs WHERE id=${b.job_id}`)).rows[0]);
    if (parent) await this.settle(b.tenant_id, String(parent.application_id));
    return response;
  }
}
