import {capabilityExecutionFailure} from './payment-capabilities.js';
import {onboardingSubmissionFailure,approvalBindingFailure,legacyReverificationFailure} from './kyc-binding.js';
import {providerProofFailure} from './provider-proof.js';
import {evidencePolicy} from '../domain/kyc-evidence.js';
import {testScenarios} from '@zoiko/contracts';
import { hash, id, secret, sql, TenantDatabase, Problem, notFound, event, type Actor, type RequestContext, type Role, type DomainEvent, seal, unseal, signWebhook,systemClock,type Clock } from '@zoiko/shared-kernel';
import { money } from '@zoiko/money';
interface Binding {
    subject: string;
    tenant_id: string;
    role: Role;
}
export class ControlService {
    async processingTenants():Promise<string[]>{return (await this.db.pool.query('SELECT id FROM control.worker_tenants()')).rows.map(row=>String(row.id));}
    async metrics(ctx:RequestContext) {this.requireHuman(ctx,['payops_analyst','payops_approver','finance','finance_approver']);return this.db.tenant(ctx.actor.tenantId,async tx=>({webhook_deliveries:(await tx.execute(sql`SELECT status,count(*)::text AS count FROM control.webhook_deliveries GROUP BY status ORDER BY status`)).rows}));}

    constructor(private readonly db: TenantDatabase, private readonly webhookConfig = { dataKey: '0'.repeat(64), allowedOrigins: ['http://127.0.0.1:4200', 'http://localhost:4200', 'http://host.docker.internal:4200'] },private readonly budgetClock:Clock=systemClock,private readonly paymentNotificationGate?:(tenant:string,e:DomainEvent)=>Promise<'ALLOW'|'DEFER'>) { }
    async consumeRequestBudget(tenant:string,principal:string,scope:string,limit:number):Promise<boolean> {
        if(!Number.isInteger(limit)||limit<1||limit>1000000)throw new Error('Invalid request budget');
        const window=Math.floor(this.budgetClock.now().getTime()/60000),digest=hash(scope+':'+principal);
        return this.db.tenant(tenant,async tx=>{
            const row=(await tx.execute(sql`INSERT INTO control.request_budgets(tenant_id,principal_hash,window_start,used_count) VALUES(${tenant},${digest},${window},1) ON CONFLICT(tenant_id,principal_hash,window_start) DO UPDATE SET used_count=LEAST(control.request_budgets.used_count+1,${limit+1}) RETURNING used_count`)).rows[0]!;
            return Number(row.used_count)<=limit;
        });
    }
    async purgeRequestBudgets(tenant:string) {
        const cutoff=Math.floor(this.budgetClock.now().getTime()/60000)-1440;
        return this.db.tenant(tenant,async tx=>{await tx.execute(sql`DELETE FROM control.request_budgets WHERE window_start<${cutoff}`);});
    }
    async chargeControl(ctx:RequestContext) {
        this.requireHuman(ctx,['merchant_admin','payops_analyst','payops_approver']);
        return this.db.tenant(ctx.actor.tenantId,async tx=>{const row=(await tx.execute(sql`SELECT new_charges_enabled,reason,changed_by,changed_at FROM control.charge_execution_controls`)).rows[0];return row??{new_charges_enabled:false,reason:'Tenant has no approved sandbox charge control'};});
    }
    async setChargeControl(ctx:RequestContext,enabled:boolean,reason:string) {
        this.requireHuman(ctx,enabled?['payops_approver']:['merchant_admin','payops_approver']);
        await this.db.tenant(ctx.actor.tenantId,async tx=>{
            await tx.execute(sql`INSERT INTO control.charge_execution_controls(tenant_id,new_charges_enabled,reason,changed_by) VALUES(${ctx.actor.tenantId},${enabled},${reason},${ctx.actor.sub}) ON CONFLICT(tenant_id) DO UPDATE SET new_charges_enabled=EXCLUDED.new_charges_enabled,reason=EXCLUDED.reason,changed_by=EXCLUDED.changed_by,changed_at=now()`);
            const e=event('control.sandbox_charge_control.changed.v1',ctx.actor.tenantId,ctx,{new_charges_enabled:enabled,reason});
            await tx.execute(sql`INSERT INTO control.outbox(event_id,tenant_id,event_type,aggregate_id,trace_id,payload) VALUES(${e.event_id},${e.tenant_id},${e.event_type},${e.aggregate_id},${e.trace_id},${JSON.stringify(e)}::jsonb)`);
        });return {new_charges_enabled:enabled,livemode:false};
    }
    async createWebhook(ctx: RequestContext, url: string) {
        this.requireHuman(ctx, ['merchant_admin', 'merchant_developer']);
        let parsed: URL;
        try {
            parsed = new URL(url);
        }
        catch {
            throw new Problem(400, 'invalid_webhook_url', 'Invalid webhook URL');
        }
        if (parsed.username || parsed.password || parsed.hash || !this.webhookConfig.allowedOrigins.includes(parsed.origin))
            throw new Problem(400, 'webhook_origin_not_allowed', 'The sandbox only sends to configured local webhook origins');
        const endpoint = id('we'), signingSecret = 'zp_whsec_test_' + secret();
        await this.db.tenant(ctx.actor.tenantId, async (tx) => { await tx.execute(sql `INSERT INTO control.webhook_endpoints(id,tenant_id,url,secret_cipher) VALUES(${endpoint},${ctx.actor.tenantId},${url},${seal(signingSecret, this.webhookConfig.dataKey)})`); });
        return { id: endpoint, url, signing_secret: signingSecret, livemode: false };
    }
    async webhookDeliveries(ctx: RequestContext) {
        this.requireHuman(ctx, ['merchant_admin', 'merchant_developer','merchant_finance']);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ items: (await tx.execute(sql `SELECT id,event_id,endpoint_id,attempts,status,last_status,available_at,CASE WHEN last_status=0 THEN 'TRANSPORT_OR_ACK_UNCONFIRMED' WHEN last_status>=300 THEN 'HTTP_NON_SUCCESS' WHEN status='FAILED' THEN 'RETRY_BUDGET_EXHAUSTED' ELSE NULL END AS failure_reason FROM control.webhook_deliveries ORDER BY available_at DESC LIMIT 100`)).rows }));
    }
    async queueEvent(e: DomainEvent) {
        if (!e.event_type.startsWith('payment.') && !e.event_type.startsWith('sandbox.refund.'))
            return;
        await this.db.tenant(e.tenant_id, async (tx) => {
            const endpoints = (await tx.execute(sql `SELECT id FROM control.webhook_endpoints WHERE enabled`)).rows;
            for (const row of endpoints)
                await tx.execute(sql `INSERT INTO control.webhook_deliveries(id,tenant_id,endpoint_id,event_id,payload) VALUES(${id('wd')},${e.tenant_id},${row.id},${e.event_id},${JSON.stringify(e)}::jsonb) ON CONFLICT DO NOTHING`);
        });
    }
    async deliverWebhooks(tenant: string) {
        const jobs = await this.db.tenant(tenant, async (tx) => {
            const rows = (await tx.execute(sql `SELECT d.id,d.payload,d.attempts,e.url,e.secret_cipher FROM control.webhook_deliveries d JOIN control.webhook_endpoints e ON e.id=d.endpoint_id WHERE d.status='PENDING' AND d.available_at<=now() AND (d.lease_until IS NULL OR d.lease_until<now()) AND e.enabled ORDER BY d.available_at LIMIT 10 FOR UPDATE OF d SKIP LOCKED`)).rows;
            const claimed:typeof rows=[];
            for(const row of rows){
                if(Number(row.attempts)>=5){await tx.execute(sql`UPDATE control.webhook_deliveries SET status='FAILED',lease_until=NULL,lease_token=NULL,last_status=COALESCE(last_status,0) WHERE id=${row.id}`);continue;}
                const e=row.payload as DomainEvent;
                if(['payment.capture.confirmed.v1','sandbox.refund.confirmed.v1'].includes(e.event_type)){
                    let allowed=false;try{allowed=Boolean(this.paymentNotificationGate&&await this.paymentNotificationGate(tenant,e)==='ALLOW');}catch{/* Defer when authoritative state cannot be checked. */}
                    if(!allowed){await tx.execute(sql`UPDATE control.webhook_deliveries SET available_at=now()+interval '30 seconds' WHERE id=${row.id}`);continue;}
                }
                const lease=id('lease');await tx.execute(sql`UPDATE control.webhook_deliveries SET lease_token=${lease},lease_until=now()+interval '30 seconds',attempts=attempts+1 WHERE id=${row.id}`);row.lease_token=lease;row.attempts=Number(row.attempts)+1;claimed.push(row);
            }
            return claimed;
        });
        for (const job of jobs) {
            const body = JSON.stringify(job.payload);
            let status = 0;
            try {
                const url = new URL(String(job.url));
                if (!this.webhookConfig.allowedOrigins.includes(url.origin))
                    throw new Error('Origin not allowed');
                const response = await fetch(url, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-Zoiko-Signature': signWebhook(body, unseal(String(job.secret_cipher), this.webhookConfig.dataKey)), 'X-Zoiko-Event-Id': String((job.payload as DomainEvent).event_id) }, body, signal: AbortSignal.timeout(3000) });
                status = response.status;
            }
            catch { /* Never log signing keys or payloads. */ }
            const attempts = Number(job.attempts);
            const state = status >= 200 && status < 300 ? 'DELIVERED' : attempts >= 5 ? 'FAILED' : 'PENDING';
            await this.db.tenant(tenant, async (tx) => { await tx.execute(sql `UPDATE control.webhook_deliveries SET attempts=${attempts},status=${state},last_status=${status},lease_until=NULL,lease_token=NULL,available_at=now()+make_interval(secs=>${2 ** attempts}) WHERE id=${job.id} AND lease_token=${job.lease_token} AND status='PENDING'`); });
        }
        return jobs.length;
    }
    async relay(tenantId: string, deliver: (e: DomainEvent) => Promise<void>) {
        return this.db.tenant(tenantId, async (db) => {
            const pending = await db.execute(sql `SELECT payload FROM control.outbox WHERE published_at IS NULL ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED`);
            for (const row of pending.rows) {
                const e = row.payload as unknown as DomainEvent;
                await deliver(e);
                await db.execute(sql `UPDATE control.outbox SET published_at=now() WHERE event_id=${e.event_id}`);
            }
            return pending.rows.length;
        });
    }
    async authenticateSubject(subject: string, tenant?: string): Promise<Actor> {
        const result = await this.db.pool.query<Binding>('SELECT * FROM control.resolve_membership($1,$2)', [subject, tenant ?? null]);
        if(result.rows.length>1)throw new Problem(400,'tenant_context_required','Select an approved tenant with X-Tenant-Id');
        const row = result.rows[0];
        if (!row)
            throw new Problem(403, 'membership_required', 'No approved membership for this tenant');
        return { sub: row.subject, tenantId: row.tenant_id, role: row.role, credential: 'oidc' };
    }
    async authenticateKey(key: string, tenant?: string): Promise<Actor> {
        if (!key.startsWith('zp_sandbox_') && !key.startsWith('zp_sk_test_'))
            throw new Problem(401, 'invalid_api_key', 'Only sandbox keys are accepted');
        const result = await this.db.pool.query<Binding>('SELECT * FROM control.resolve_api_key($1)', [hash(key)]);
        const row = result.rows[0];
        if (!row || (tenant && row.tenant_id !== tenant))
            throw new Problem(401, 'invalid_api_key', 'Invalid or revoked API key');
        return { sub: row.subject, tenantId: row.tenant_id, role: row.role, credential: 'api-key' };
    }
    async paymentMerchants(ctx:RequestContext){if(!['merchant_admin','merchant_developer','merchant_viewer','merchant_finance','payops_analyst','payops_approver'].includes(ctx.actor.role))throw new Problem(403,'forbidden','Payment read permission required');return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT id,status FROM control.merchants ORDER BY id`)).rows,livemode:false}));}
    async paymentDeliveries(ctx:RequestContext,payment:string){return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT id,event_id,endpoint_id,attempts,status,last_status,available_at,CASE WHEN last_status=0 THEN 'TRANSPORT_OR_ACK_UNCONFIRMED' WHEN last_status>=300 THEN 'HTTP_NON_SUCCESS' WHEN status='FAILED' THEN 'RETRY_BUDGET_EXHAUSTED' ELSE NULL END AS failure_reason FROM control.webhook_deliveries WHERE payload->'payload'->>'payment_intent'=${payment} ORDER BY available_at,id`)).rows}));}
    async merchant(ctx: RequestContext, merchantId: string) {
        return this.db.tenant(ctx.actor.tenantId, async (db) => {
            const r = await db.execute(sql `SELECT id,tenant_id,legal_cell_id,status FROM control.merchants WHERE id=${merchantId}`);
            if (!r.rows[0])
                throw notFound();
            return r.rows[0];
        });
    }
    async createKey(ctx: RequestContext, body: {
        label: string;
        mode?: string;
    }) {
        this.requireHuman(ctx, ['merchant_admin', 'merchant_developer']);
        if (body.mode && body.mode !== 'sandbox')
            throw new Problem(403, 'live_disabled', 'Live API keys are disabled in this pilot');
        const keyId = id('key');
        const value = 'zp_sk_test_' + secret();
        const publishable = 'zp_pk_test_' + secret();
        await this.db.tenant(ctx.actor.tenantId, async (db) => {
            await db.execute(sql `INSERT INTO control.api_keys(id,tenant_id,key_hash,label,mode,publishable_key) VALUES(${keyId},${ctx.actor.tenantId},${hash(value)},${body.label},'sandbox',${publishable})`);
            const e = event('control.api_key.created.v1', keyId, ctx, { key_id: keyId });
            await db.execute(sql `INSERT INTO control.outbox(event_id,tenant_id,event_type,aggregate_id,trace_id,payload) VALUES(${e.event_id},${e.tenant_id},${e.event_type},${e.aggregate_id},${e.trace_id},${JSON.stringify(e)}::jsonb)`);
        });
        return { id: keyId, key: value, secret_key: value, publishable_key: publishable, label: body.label, mode: 'sandbox', livemode: false };
    }
    async listKeys(ctx: RequestContext) {
        this.requireHuman(ctx, ['merchant_admin', 'merchant_developer','merchant_finance']);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ items: (await tx.execute(sql `SELECT id,label,mode,publishable_key,revoked_at,created_at FROM control.api_keys ORDER BY created_at DESC LIMIT 100`)).rows }));
    }
    async publicToken(key: string, scenario: string) {
        const result = await this.db.pool.query<Binding>('SELECT * FROM control.resolve_publishable_key($1)', [key]);
        if (!result.rows[0])
            throw new Problem(401, 'invalid_publishable_key', 'Invalid or revoked publishable test key');
        const token=testScenarios.find(s=>s.id===scenario)?.token;
        if (!token)
            throw new Problem(400, 'invalid_scenario', 'Unknown sandbox scenario');
        return { id: token, object: 'payment_method', livemode: false };
    }
    async revokeKey(ctx: RequestContext, keyId: string) {
        this.requireHuman(ctx, ['merchant_admin']);
        await this.db.tenant(ctx.actor.tenantId, async (db) => {
            const result = await db.execute(sql `UPDATE control.api_keys SET revoked_at=COALESCE(revoked_at,now()) WHERE id=${keyId} RETURNING id`);
            if (!result.rows[0])
                throw notFound();
            const e = event('control.api_key.revoked.v1', keyId, ctx, { key_id: keyId });
            await db.execute(sql `INSERT INTO control.outbox(event_id,tenant_id,event_type,aggregate_id,trace_id,payload) VALUES(${e.event_id},${e.tenant_id},${e.event_type},${e.aggregate_id},${e.trace_id},${JSON.stringify(e)}::jsonb)`);
        });
        return { revoked: true };
    }
    requireHuman(ctx: RequestContext, roles: Role[]) {
        if (ctx.actor.credential !== 'oidc' || !roles.includes(ctx.actor.role))
            throw new Problem(403, 'forbidden', 'Your role cannot perform this action');
    }
    async canExecute(ctx: RequestContext, input: {
        merchant_id: string;
        amount_minor: string;
        currency: string;
        method: string;
        processor: string;
        territory: string;
        channel?: 'API'|'WEB_CHECKOUT';
    }) {
        try {
            const amount = money(input.amount_minor, input.currency);
            if (amount.minor <= 0n)
                return { decision: 'DENY', reason: 'invalid_amount' };
        }
        catch {
            return { decision: 'DENY', reason: 'invalid_money' };
        }
        const merchant = await this.merchant(ctx, input.merchant_id) as {
            legal_cell_id: string;
            status: string;
        };
        return this.db.tenant(ctx.actor.tenantId, async (db) => {
            const control=(await db.execute(sql`SELECT new_charges_enabled FROM control.charge_execution_controls`)).rows[0];if(!control?.new_charges_enabled)return {decision:'DENY',reason:'new_charge_execution_disabled'};
            const r = await db.execute(sql `SELECT entity,market,segment,method,processor,currency,approval_status FROM control.legal_cells WHERE id=${merchant.legal_cell_id}`);
            const cell = r.rows[0];
            if (!cell || !['ACTIVE','ONBOARDING'].includes(merchant.status) || cell.approval_status !== 'SANDBOX_ONLY')
                return { decision: 'DENY', reason: 'cell_not_approved' };
            const kyc = (await db.execute(sql`SELECT id,status,policy_version,submitted_version FROM control.kyc_applications WHERE merchant_id=${input.merchant_id}`)).rows[0];
            if(!kyc){const exemption=(await db.execute(sql`SELECT merchant_id FROM control.kyc_sandbox_exemptions WHERE merchant_id=${input.merchant_id}`)).rows[0];if(!exemption)return {decision:'DENY',reason:'merchant_kyc_missing'};}
            if(kyc){
                if((await db.execute(sql`SELECT governance.kyc_case_hold(${ctx.actor.tenantId},${String(kyc.id)}) AS held`)).rows[0]?.held)return {decision:'DENY',reason:'merchant_investigation_hold'};
                const legacyFailure=await legacyReverificationFailure(db,String(kyc.id),Number(kyc.submitted_version));if(legacyFailure)return {decision:'DENY',reason:legacyFailure};
                if(kyc.policy_version!=='IN_SANDBOX_4')return {decision:'DENY',reason:'merchant_kyc_policy_outdated'};
                if((await db.execute(sql`SELECT i.application_id FROM control.kyc_identity_index i WHERE i.application_id=${kyc.id} AND EXISTS(SELECT 1 FROM control.kyc_identity_index x WHERE x.kind=i.kind AND x.fingerprint=i.fingerprint AND x.application_id<>i.application_id) LIMIT 1`)).rows.length)return {decision:'DENY',reason:'merchant_duplicate_identity_review_required'};
                if(kyc.status!=='APPROVED')return {decision:'DENY',reason:'merchant_kyc_not_approved'};
                const onboardingFailure=await onboardingSubmissionFailure(db,String(kyc.id),Number(kyc.submitted_version));if(onboardingFailure)return {decision:'DENY',reason:onboardingFailure};
                const checks=(await db.execute(sql`SELECT id,status,result FROM control.kyc_jobs WHERE application_id=${kyc.id} AND submission_version=${kyc.submitted_version}`)).rows;
                if(!(await db.execute(sql`SELECT version FROM control.kyc_submissions WHERE application_id=${kyc.id} AND version=${kyc.submitted_version} AND evidence_policy=${evidencePolicy} AND requirements_snapshot IS NOT NULL AND assurance='SANDBOX_ONLY'`)).rows.length)return {decision:'DENY',reason:'merchant_kyc_evidence_policy_refresh_required'};
                const frozen=(await db.execute(sql`SELECT manifest FROM control.kyc_submissions WHERE application_id=${kyc.id} AND version=${kyc.submitted_version}`)).rows[0]?.manifest as {id:string}[]|undefined;
                if(!checks.length||checks.some(j=>j.status!=='PASSED')||!frozen||frozen.length!==checks.length||frozen.some(x=>!checks.some(j=>j.id===x.id)))return {decision:'DENY',reason:'merchant_kyc_checks_incomplete'};
                const stale=(await db.execute(sql`SELECT id FROM control.kyc_jobs WHERE application_id=${kyc.id} AND submission_version=${kyc.submitted_version} AND (result->>'verified_until')::timestamptz<=now() LIMIT 1`)).rows;
                if(stale.length)return {decision:'DENY',reason:'merchant_provider_evidence_expired'};
                const withdrawn=(await db.execute(sql`SELECT s.id FROM control.kyc_provider_sessions s JOIN control.kyc_external_consents c ON c.tenant_id=s.tenant_id AND c.id=s.consent_id WHERE s.application_id=${kyc.id} AND s.submission_version=${kyc.submitted_version} AND c.revoked_at IS NOT NULL LIMIT 1`)).rows;
                const withdrawnDirect=(await db.execute(sql`SELECT e.job_id FROM control.kyc_external_attempts e JOIN control.kyc_jobs j ON j.tenant_id=e.tenant_id AND j.id=e.job_id JOIN control.kyc_external_consents c ON c.tenant_id=e.tenant_id AND c.id=e.consent_id WHERE j.application_id=${kyc.id} AND j.submission_version=${kyc.submitted_version} AND c.revoked_at IS NOT NULL LIMIT 1`)).rows;
                if(withdrawn.length||withdrawnDirect.length)return {decision:'DENY',reason:'merchant_provider_consent_revoked'};
                const risk=(await db.execute(sql`SELECT assessment FROM control.kyc_risk_assessments WHERE application_id=${kyc.id} AND submission_version=${kyc.submitted_version}`)).rows[0]?.assessment as {policy_version?:string;requested_capabilities?:string[]}|undefined;
                if(risk?.policy_version!=='IN_SANDBOX_4')return {decision:'DENY',reason:'merchant_kyc_risk_assessment_missing'};
                if(!risk.requested_capabilities?.includes('CARD_PAYMENTS'))return {decision:'DENY',reason:'merchant_capability_not_enabled'};
                const expired=(await db.execute(sql`SELECT id FROM control.kyc_documents WHERE application_id=${kyc.id} AND status<>'SUPERSEDED' AND (expires_on<=CURRENT_DATE OR status<>'READY' OR (validity_policy='LEGACY' AND mime<>'application/vnd.zoiko.synthetic-document+json')) LIMIT 1`)).rows;
                if(expired.length)return {decision:'DENY',reason:'merchant_kyc_evidence_invalid'};
                const bindingFailure=await approvalBindingFailure(db,String(kyc.id),Number(kyc.submitted_version));if(bindingFailure)return {decision:'DENY',reason:bindingFailure};
                const proofFailure=await providerProofFailure(db,String(kyc.id),Number(kyc.submitted_version));if(proofFailure)return {decision:'DENY',reason:proofFailure};
                const capabilityFailure=await capabilityExecutionFailure(db,String(kyc.id),Number(kyc.submitted_version));if(capabilityFailure)return {decision:'DENY',reason:capabilityFailure};
                if(input.channel==='WEB_CHECKOUT'){if(!risk.requested_capabilities?.includes('WEB_CHECKOUT'))return {decision:'DENY',reason:'website_checkout_not_requested'};const failure=await capabilityExecutionFailure(db,String(kyc.id),Number(kyc.submitted_version),'WEB_CHECKOUT');if(failure)return {decision:'DENY',reason:'website_checkout_not_approved'};}
            }
            if (input.currency !== cell.currency || input.method !== cell.method || input.processor !== cell.processor || input.territory !== cell.market)
                return { decision: 'DENY', reason: 'outside_pilot_scope' };
            return { decision: 'ALLOW', reason: 'sandbox_simulator_only', legal_cell_id: merchant.legal_cell_id };
        });
    }
}
