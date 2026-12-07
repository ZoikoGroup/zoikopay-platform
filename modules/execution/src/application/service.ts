import {recoveryReviewer,recoveryState,recoveryDecision} from './recovery-resolution.js';
import {randomBytes} from 'node:crypto';
import {queryPayments,paymentSummary,inspectPayment} from './payment-queries.js';
import {safeText,paymentMetadata,requireCheckout} from '../domain/payment-operations.js';
import {routePermission,routingHistory,decideRoute,routeConfig} from './routing.js';
import { TenantDatabase, seal, unseal, sql, notFound, Problem, id, event, hash, canonical, assertIdempotency, rejectCardData, verifyWebhook, type RequestContext, type Database, type DomainEvent } from '@zoiko/shared-kernel';
import { money } from '@zoiko/money';
import { testTokens, testScenarios, type RefundScenario, type ProviderAdapter, type ProviderObservation, type ProviderEvent, type TestToken } from '@zoiko/contracts';
import { reduceEvidence, type IntentStatus, type Outcome } from '../domain/reducer.js';
interface Intent {
    channel: 'API'|'WEB_CHECKOUT';
    created_at?:string;
    id: string;
    merchant_id: string;
    legal_cell_id: string;
    amount_minor: string;
    currency: string;
    status: IntentStatus;
    amount_captured_minor: string;
    amount_refunded_minor: string;
    external_reference: string;
    payment_method_token: TestToken;
    under_review: boolean;
}
interface Work {
    id: string;
    intent_id: string;
    kind: 'CHARGE' | 'REFUND';
    amount_minor: string;
    currency: string;
    outcome: Outcome;
    effect_key: string;
    requested_by: string;
    trace_id: string;
    provider_attempt_ref: string;
    token: TestToken;
    sent_at: string | null;
    dispatch_lease_until:string|null;
    recovery_escalated:boolean;
    conflicted:boolean;
}
export interface ExecutionOptions {
    dataKey?:string;
    provider?: ProviderAdapter;
    authorize?: (ctx: RequestContext, input: {
        merchant_id: string;
        amount_minor: string;
        currency: string;
        method: string;
        processor: string;
        territory: string;
        channel?: 'API'|'WEB_CHECKOUT';
    }) => Promise<{
        decision: string;
        reason: string;
        legal_cell_id?: string;
    }>;
    webhookSecret?: string;
}
const selectIntent = sql `SELECT id,merchant_id,legal_cell_id,amount_minor::text,currency,status,amount_captured_minor::text,amount_refunded_minor::text,external_reference,payment_method_token,under_review,channel,customer_reference,description,metadata,payment_method,created_at,updated_at FROM execution.payment_intents`;
export class ExecutionService {
    async metrics(ctx:RequestContext) {if(ctx.actor.credential!=='oidc'||!['payops_analyst','payops_approver','finance','finance_approver'].includes(ctx.actor.role))throw new Problem(403,'forbidden','Operator metrics permission required');return this.db.tenant(ctx.actor.tenantId,async tx=>({payments:(await tx.execute(sql`SELECT status,count(*)::text AS count FROM execution.payment_intents GROUP BY status ORDER BY status`)).rows,operations:(await tx.execute(sql`SELECT kind,outcome,count(*)::text AS count FROM execution.operations GROUP BY kind,outcome ORDER BY kind,outcome`)).rows}));}

    constructor(private readonly db: TenantDatabase, private readonly options: ExecutionOptions = {}) {if(options.provider&&(options.provider.descriptor.environment!=='sandbox'||options.provider.descriptor.id!=='SIM'||!options.provider.descriptor.simulated))throw new Problem(403,'provider_environment_mismatch','Only the registered SIM sandbox adapter is allowed');}
    private readPermission(ctx: RequestContext) { if (!['merchant_admin', 'merchant_viewer', 'merchant_developer', 'payops_analyst', 'payops_approver','merchant_finance'].includes(ctx.actor.role))
        throw new Problem(403, 'forbidden', 'Your role cannot read individual payments'); }
    private writePermission(ctx: RequestContext) { if (!['merchant_admin', 'merchant_developer', 'payops_approver'].includes(ctx.actor.role))
        throw new Problem(403, 'forbidden', 'Your role cannot change payments'); }
    private async intent(tx: Database, paymentId: string, lock = false): Promise<Intent> {
        const row = (await tx.execute(sql `${selectIntent} WHERE id=${paymentId} ${lock ? sql `FOR UPDATE` : sql ``}`)).rows[0];
        if (!row)
            throw notFound();
        return row as unknown as Intent;
    }
    private view(row: Intent) { const { payment_method_token: _token, ...view } = row; void _token; return { object: 'payment_intent', livemode: false, ...view }; }
    async payment(ctx: RequestContext, paymentId: string) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => this.view(await this.intent(tx, paymentId))); }
    async legacyList(ctx: RequestContext) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ items: (await tx.execute(sql `${selectIntent} ORDER BY created_at DESC LIMIT 100`)).rows.map(r => this.view(r as unknown as Intent)) })); }
    async list(ctx:RequestContext,query?:Record<string,unknown>){this.readPermission(ctx);if(!query||!Object.keys(query).length)return this.legacyList(ctx);return this.db.tenant(ctx.actor.tenantId,tx=>queryPayments(tx,query));}
    async summary(ctx:RequestContext,query:Record<string,unknown>={}){this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,tx=>paymentSummary(tx,query));}
    async inspection(ctx:RequestContext,payment:string){this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>({payment:this.view(await this.intent(tx,payment)),...await inspectPayment(tx,ctx,payment)}));}
    async routing(ctx:RequestContext){this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT * FROM execution.routing_policies ORDER BY created_at DESC,id LIMIT 100`)).rows,history:(await tx.execute(sql`SELECT * FROM execution.routing_history ORDER BY at DESC,id LIMIT 100`)).rows,decisions:(await tx.execute(sql`SELECT * FROM execution.routing_decisions ORDER BY created_at DESC,id LIMIT 100`)).rows,provider:'SIM',livemode:false}));}
    async createRouting(ctx:RequestContext,input:Record<string,unknown>,key?:string){routePermission(ctx);const config=routeConfig(input.config),name=safeText(input.name,120,true);if(config.merchant_id)await this.eligibility(ctx,{merchant_id:config.merchant_id,amount_minor:config.minimum_minor,currency:config.currency});return this.once(ctx,'routing:create',key,input,async tx=>{const row=(await tx.execute(sql`INSERT INTO execution.routing_policies(id,tenant_id,name,config,created_by,last_edited_by) VALUES(${id('rp')},${ctx.actor.tenantId},${name},${JSON.stringify(config)}::jsonb,${ctx.actor.sub},${ctx.actor.sub}) RETURNING *`)).rows[0]!;await routingHistory(tx,ctx,row,'Draft sandbox policy created');return row;});}
    async actRouting(ctx:RequestContext,policyId:string,input:Record<string,unknown>,key?:string){routePermission(ctx,input.action!=='update');const reason=safeText(input.reason,1000,true);return this.once(ctx,'routing:'+policyId,key,input,async tx=>{const row=(await tx.execute(sql`SELECT * FROM execution.routing_policies WHERE id=${policyId} FOR UPDATE`)).rows[0];if(!row)throw notFound();if(row.version!==input.version)throw new Problem(409,'routing_version_conflict','Refresh the routing policy');let state=String(row.status),config=row.config,name=row.name;if(input.action==='update'){if(state!=='DRAFT')throw new Problem(409,'routing_immutable','Only a draft policy can be edited');config=routeConfig(input.config);name=safeText(input.name??row.name,120,true);}else if(input.action==='approve'){if(state!=='DRAFT'||row.created_by===ctx.actor.sub||row.last_edited_by===ctx.actor.sub)throw new Problem(403,'independent_routing_approval_required','A different authorized operator must approve the draft');state='APPROVED';}else if(input.action==='activate'){if(state!=='APPROVED')throw new Problem(409,'routing_approval_required','Approve the policy independently first');state='ACTIVE';}else if(input.action==='retire'){state='RETIRED';}else throw new Problem(400,'invalid_routing_action','Choose a supported routing action');const version=Number(row.version)+1;const updated=(await tx.execute(sql`UPDATE execution.routing_policies SET name=${String(name)},config=${JSON.stringify(config)}::jsonb,status=${state},version=${version},last_edited_by=CASE WHEN ${input.action==='update'} THEN ${ctx.actor.sub} ELSE last_edited_by END,approved_by=CASE WHEN ${input.action==='approve'} THEN ${ctx.actor.sub} ELSE approved_by END WHERE id=${policyId} RETURNING *`)).rows[0]!;await routingHistory(tx,ctx,updated,reason);return updated;});}
    async testRouting(ctx:RequestContext,input:{merchant_id:string;amount_minor:string;currency:string}){routePermission(ctx);await this.eligibility(ctx,input);const health=await this.options.provider?.health();return this.db.tenant(ctx.actor.tenantId,tx=>decideRoute(tx,ctx,input,null,health?.status==='HEALTHY'));}
    private disputePermission(ctx:RequestContext,write=false){
        if(ctx.actor.credential!=='oidc'||!(write?['merchant_admin','payops_approver']:['merchant_admin','merchant_viewer','payops_analyst','payops_approver','merchant_finance']).includes(ctx.actor.role))throw new Problem(403,'forbidden','Human dispute permission required');
    }
    async disputes(ctx:RequestContext){this.disputePermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT id,payment_id,merchant_id,amount_minor::text,currency,reason,status,version,response_due_at,created_at FROM execution.sandbox_disputes ORDER BY created_at DESC LIMIT 100`)).rows,simulated:true,livemode:false,financial_effects:false}));}
    async dispute(ctx:RequestContext,disputeId:string){this.disputePermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>{
        const row=(await tx.execute(sql`SELECT id,payment_id,merchant_id,amount_minor::text,currency,reason,status,version,response_reference,response_due_at,created_at FROM execution.sandbox_disputes WHERE id=${disputeId}`)).rows[0];if(!row)throw notFound();
        return {...row,history:(await tx.execute(sql`SELECT actor,action,version,at FROM execution.sandbox_dispute_history WHERE dispute_id=${disputeId} ORDER BY version`)).rows,simulated:true,livemode:false,financial_effects:false};
    });}
    async openDispute(ctx:RequestContext,input:Record<string,unknown>,key?:string){
        this.disputePermission(ctx,true);if(input.simulated!==true||typeof input.payment_id!=='string'||!/^pi_[a-f0-9]{32}$/.test(input.payment_id)||!['FRAUDULENT','PRODUCT_NOT_RECEIVED','DUPLICATE','CREDIT_NOT_PROCESSED'].includes(String(input.reason)))throw new Problem(400,'invalid_dispute','Select a captured sandbox payment and a simulated dispute reason');
        return this.once(ctx,'/v1/disputes',key,input,async tx=>{
            const payment=await this.intent(tx,String(input.payment_id),true);
            if(payment.status!=='SUCCEEDED'||BigInt(payment.amount_captured_minor)<=BigInt(payment.amount_refunded_minor))throw new Problem(409,'payment_not_disputable','Only captured, not fully refunded sandbox payments can be disputed');
            if((await tx.execute(sql`SELECT id FROM execution.sandbox_disputes WHERE payment_id=${payment.id} AND status IN ('NEEDS_RESPONSE','UNDER_REVIEW')`)).rows.length)throw new Problem(409,'active_dispute_exists','This payment already has an active dispute exercise');
            const did=id('dp');await tx.execute(sql`INSERT INTO execution.sandbox_disputes(id,tenant_id,payment_id,merchant_id,amount_minor,currency,reason,created_by) VALUES(${did},${ctx.actor.tenantId},${payment.id},${payment.merchant_id},${(BigInt(payment.amount_captured_minor)-BigInt(payment.amount_refunded_minor)).toString()}::bigint,${payment.currency},${input.reason},${ctx.actor.sub})`);
            await tx.execute(sql`INSERT INTO execution.sandbox_dispute_history(id,tenant_id,dispute_id,actor,action,version) VALUES(${id('dh')},${ctx.actor.tenantId},${did},${ctx.actor.sub},'OPENED',1)`);
            await this.emit(tx,ctx,'sandbox.dispute.opened.v1',did,{dispute_id:did,payment_intent:payment.id,simulated:true,financial_effects:false});
            return {id:did,status:'NEEDS_RESPONSE',version:1,simulated:true,livemode:false,financial_effects:false};
        });
    }
    async actOnDispute(ctx:RequestContext,disputeId:string,input:Record<string,unknown>,key?:string){
        this.disputePermission(ctx,true);
        if(!Number.isInteger(input.version)||!['respond','accept','win','lose'].includes(String(input.action))||input.simulated!==true)throw new Problem(400,'invalid_dispute_action','Provide the current version and a simulated action');
        if(input.action==='respond'&&(typeof input.response_reference!=='string'||!/^TESTEVIDENCE_[A-Z0-9_]{2,60}$/.test(input.response_reference)))throw new Problem(400,'invalid_response_reference','Only labelled TESTEVIDENCE_ references are supported');
        return this.once(ctx,'/v1/disputes/'+disputeId+'/actions',key,input,async tx=>{
            const row=(await tx.execute(sql`SELECT *,response_due_at>now() AS within_deadline FROM execution.sandbox_disputes WHERE id=${disputeId} FOR UPDATE`)).rows[0];if(!row)throw notFound();if(row.version!==input.version)throw new Problem(409,'stale_dispute','Refresh the dispute before changing it');
            const deciding=['win','lose'].includes(String(input.action));
            if(deciding&&(ctx.actor.role!=='payops_approver'||ctx.actor.sub===row.responded_by||ctx.actor.sub===row.created_by))throw new Problem(403,'independent_dispute_operator_required','An independent sandbox operations approver must record the outcome');
            if(deciding?row.status!=='UNDER_REVIEW':row.status!=='NEEDS_RESPONSE')throw new Problem(409,'invalid_dispute_state','This action is unavailable in the current dispute state');
            if(input.action==='respond'&&!row.within_deadline)throw new Problem(409,'dispute_deadline_passed','The response deadline has passed; the exercise can only be accepted');
            const status=input.action==='respond'?'UNDER_REVIEW':input.action==='accept'?'ACCEPTED':input.action==='win'?'WON':'LOST',version=Number(row.version)+1;
            await tx.execute(sql`UPDATE execution.sandbox_disputes SET status=${status},version=${version},responded_by=CASE WHEN ${input.action==='respond'} THEN ${ctx.actor.sub} ELSE responded_by END,response_reference=CASE WHEN ${input.action==='respond'} THEN ${String(input.response_reference??'')} ELSE response_reference END,updated_at=now() WHERE id=${disputeId}`);
            await tx.execute(sql`INSERT INTO execution.sandbox_dispute_history(id,tenant_id,dispute_id,actor,action,version) VALUES(${id('dh')},${ctx.actor.tenantId},${disputeId},${ctx.actor.sub},${status},${version})`);
            await this.emit(tx,ctx,'sandbox.dispute.updated.v1',disputeId+':'+version,{dispute_id:disputeId,status,simulated:true,financial_effects:false});
            return {id:disputeId,status,version,simulated:true,livemode:false,financial_effects:false};
        });
    }
    private async eligibility(ctx: RequestContext, input: {
        merchant_id: string;
        amount_minor: string;
        currency: string;
        channel?: 'API'|'WEB_CHECKOUT';
    }) {
        if (!this.options.authorize)
            throw new Problem(503, 'eligibility_unavailable', 'Eligibility service is required');
        const result = await this.options.authorize(ctx, { ...input, method: 'card', processor: 'SIM', territory: 'Demo Market' });
        if (result.decision !== 'ALLOW' || !result.legal_cell_id)
            throw new Problem(403, 'capability_not_available', result.reason);
        return result.legal_cell_id;
    }
    private async once<T>(ctx: RequestContext, endpoint: string, key: string | undefined, body: unknown, work: (tx: Database) => Promise<T>): Promise<T> {
        const keyHash = hash(assertIdempotency(key));
        const digest = hash(canonical(body));
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            const scope = [ctx.actor.tenantId, ctx.actor.sub, endpoint, keyHash].join(':');
            const lock = BigInt('0x' + hash(scope).slice(0, 15)).toString();
            await tx.execute(sql `SELECT pg_advisory_xact_lock(${lock}::bigint)`);
            const old = (await tx.execute(sql `SELECT request_hash,response_body FROM execution.idempotency_records WHERE principal=${ctx.actor.sub} AND endpoint=${endpoint} AND key_hash=${keyHash}`)).rows[0];
            if (old) {
                if (old.request_hash !== digest)
                    throw new Problem(422, 'idempotency_mismatch', 'The idempotency key was reused with different parameters');
                return old.response_body as T;
            }
            const response = await work(tx);
            await tx.execute(sql `INSERT INTO execution.idempotency_records(tenant_id,principal,endpoint,key_hash,request_hash,response_body) VALUES(${ctx.actor.tenantId},${ctx.actor.sub},${endpoint},${keyHash},${digest},${JSON.stringify(response)}::jsonb)`);
            return response;
        });
    }
    private async emit(tx: Database, ctx: RequestContext, type: string, aggregate: string, payload: Record<string, unknown>) {
        const e = event(type, aggregate, ctx, { ...payload, livemode: false });
        await tx.execute(sql `INSERT INTO execution.outbox(event_id,tenant_id,event_type,aggregate_id,trace_id,payload) VALUES(${e.event_id},${e.tenant_id},${e.event_type},${aggregate},${ctx.traceId},${JSON.stringify(e)}::jsonb) ON CONFLICT(tenant_id,event_type,aggregate_id) DO NOTHING`);
    }
    private async log(tx: Database, ctx: RequestContext, intentId: string, kind: string, detail: unknown, operationId: string | null = null) {
        await tx.execute(sql `INSERT INTO execution.timeline(id,tenant_id,intent_id,operation_id,kind,detail,trace_id,actor) VALUES(${id('tl')},${ctx.actor.tenantId},${intentId},${operationId},${kind},${JSON.stringify(detail)}::jsonb,${ctx.traceId},${ctx.actor.sub})`);
    }
    async create(ctx: RequestContext, input: {
        merchant_id: string;
        amount_minor: string;
        currency: string;
        external_reference: string;
        payment_method_token: TestToken;
        channel?: 'API'|'WEB_CHECKOUT';customer_reference?:string;description?:string;metadata?:Record<string,string>;
    }, key: string | undefined) {
        this.writePermission(ctx);
        assertIdempotency(key);
        rejectCardData(input);
        let amount;
        try {
            amount = money(input.amount_minor, input.currency);
        }
        catch {
            throw new Problem(400, 'invalid_money', 'Use integer minor units and a supported currency');
        }
        if (amount.minor <= 0n)
            throw new Problem(400, 'invalid_amount', 'Amount must be positive');
        if (!testTokens.includes(input.payment_method_token))
            throw new Problem(400, 'invalid_test_token', 'Use a documented simulator token');
        if(input.channel!==undefined&&!['API','WEB_CHECKOUT'].includes(input.channel))throw new Problem(400,'invalid_channel','Unsupported payment channel');
        if(input.currency!=='USD')throw new Problem(403,'unsupported_sandbox_currency','Only USD is enabled in the registered simulator');
        safeText(input.customer_reference);safeText(input.description,500);paymentMetadata(input.metadata);safeText(input.external_reference,200,true);
        const cell = await this.eligibility(ctx,input);
        return this.once(ctx,'create',key,input,tx=>this.createRecord(tx,ctx,input,cell));
    }
    private async createRecord(tx:Database,ctx:RequestContext,input:Parameters<ExecutionService['create']>[1],cell:string,link?:{link:string;nonce:string;expiry:string}){
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.actor.tenantId+':reference:'+input.merchant_id+':'+input.external_reference},0))`);
        if((await tx.execute(sql`SELECT id FROM execution.payment_intents WHERE merchant_id=${input.merchant_id} AND external_reference=${input.external_reference} AND status NOT IN ('FAILED','CANCELED') LIMIT 1`)).rows.length)throw new Problem(409,'duplicate_external_reference','An active or succeeded payment already uses this merchant reference. Inspect it before creating another payment.');
        const intentId=id('pi');
        await tx.execute(sql`INSERT INTO execution.payment_intents(id,tenant_id,merchant_id,legal_cell_id,amount_minor,currency,status,external_reference,trace_id,payment_method_token,channel,customer_reference,description,metadata) VALUES(${intentId},${ctx.actor.tenantId},${input.merchant_id},${cell},${input.amount_minor}::bigint,${input.currency},'REQUIRES_CONFIRMATION',${input.external_reference},${ctx.traceId},${input.payment_method_token},${input.channel??'API'},${safeText(input.customer_reference)},${safeText(input.description,500)},${JSON.stringify(paymentMetadata(input.metadata))}::jsonb)`);
        if(input.channel==='WEB_CHECKOUT')await tx.execute(sql`INSERT INTO execution.checkout_sessions(id,tenant_id,intent_id,merchant_id,link_id,client_nonce,expires_at) VALUES(${id('cs')},${ctx.actor.tenantId},${intentId},${input.merchant_id},${link?.link??null},${link?.nonce??null},LEAST(now()+interval '15 minutes',${link?.expiry??'infinity'}::timestamptz))`);
        await this.log(tx,ctx,intentId,'ACCEPTED',{amount_minor:input.amount_minor,currency:input.currency});await this.emit(tx,ctx,'payment.intent.created.v1',intentId,{payment_intent:intentId});return this.view(await this.intent(tx,intentId));
    }

    private linkKey(){const key=this.options.dataKey;if(!key||!/^([a-f0-9]{64})$/.test(key)||/^0+$/.test(key))throw new Problem(503,'link_key_unavailable','Configure the private sandbox data-encryption key before issuing payment links');return key;}
    private async linkHistory(tx:Database,ctx:RequestContext,link:Record<string,unknown>,action:string,detail:Record<string,unknown>={}){await tx.execute(sql`INSERT INTO execution.link_history(id,tenant_id,link_id,version,action,actor,detail,trace_id) VALUES(${id('lh')},${ctx.actor.tenantId},${String(link.id)},${Number(link.version)},${action},${ctx.actor.sub},${JSON.stringify(detail)}::jsonb,${ctx.traceId})`);}
    async links(ctx:RequestContext){this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT l.id,l.merchant_id,l.amount_minor::text,l.currency,l.description,l.customer_reference,l.external_reference,l.expires_at,l.max_payments,l.return_path,l.status,l.version,l.created_at,count(p.id) FILTER(WHERE p.status='SUCCEEDED')::int AS paid_count,CASE WHEN l.status IN ('CANCELED','DISABLED','DRAFT') THEN l.status WHEN l.expires_at<=now() THEN 'EXPIRED' WHEN count(p.id) FILTER(WHERE p.status='SUCCEEDED')>=l.max_payments THEN 'PAID' WHEN count(p.id) FILTER(WHERE p.status='SUCCEEDED')>0 THEN 'PARTIALLY_PAID' ELSE 'ACTIVE' END AS lifecycle FROM execution.payment_links l LEFT JOIN execution.checkout_sessions c ON c.link_id=l.id LEFT JOIN execution.payment_intents p ON p.id=c.intent_id GROUP BY l.id ORDER BY l.created_at DESC LIMIT 100`)).rows,scope:'LATEST_100',livemode:false}));}
    async link(ctx:RequestContext,linkId:string){this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>{const row=(await tx.execute(sql`SELECT * FROM execution.payment_links WHERE id=${linkId}`)).rows[0];if(!row)throw notFound();const {token_hash:_hash,token_cipher:_cipher,...view}=row;void _hash;void _cipher;const history=(await tx.execute(sql`SELECT version,action,actor,detail,trace_id,at FROM execution.link_history WHERE link_id=${linkId} ORDER BY at,id`)).rows;const payments=(await tx.execute(sql`SELECT p.id,p.status,p.amount_minor::text,p.currency,c.expires_at FROM execution.checkout_sessions c JOIN execution.payment_intents p ON p.id=c.intent_id WHERE c.link_id=${linkId} ORDER BY c.created_at`)).rows;return {...view,history,payments,checkout_path:'/pay/'+linkId+'#'+unseal(String(row.token_cipher),this.linkKey()),livemode:false};});}
    async createLink(ctx:RequestContext,input:Record<string,unknown>,key?:string){this.writePermission(ctx);rejectCardData(input);const encryptionKey=this.linkKey();const merchant=safeText(input.merchant_id,100,true),description=safeText(input.description,500,true),reference=safeText(input.external_reference,200,true),customer=safeText(input.customer_reference);const amount=money(String(input.amount_minor),'USD');if(amount.minor<1n||input.currency!=='USD'||input.method!=='card'||typeof input.expires_at!=='string'||!Number.isFinite(Date.parse(input.expires_at))||Date.parse(input.expires_at)<=Date.now()||Date.parse(input.expires_at)>Date.now()+30*86400000||!Number.isInteger(input.max_payments)||Number(input.max_payments)<1||Number(input.max_payments)>100)throw new Problem(400,'invalid_link','Use a positive fixed USD/card amount, expiry within 30 days and a payment limit of 1–100');const returnPath=safeText(input.return_path??'/',200,true);if(!/^\/[a-zA-Z0-9/_-]*$/.test(returnPath)||returnPath.startsWith('//'))throw new Problem(400,'unsafe_return_path','Use a local return path without a hostname or query string');const scenario=testScenarios.find(s=>s.id===(input.scenario??'success'));if(!scenario)throw new Problem(400,'invalid_test_scenario','Choose a documented simulator scenario');await this.eligibility(ctx,{merchant_id:merchant,amount_minor:amount.minor.toString(),currency:'USD',channel:'WEB_CHECKOUT'});const saved=await this.once(ctx,'link:create',key,input,async tx=>{const linkId=id('pl'),token=randomBytes(32).toString('base64url');await tx.execute(sql`INSERT INTO execution.payment_links(id,tenant_id,merchant_id,amount_minor,currency,description,customer_reference,external_reference,expires_at,max_payments,return_path,method,scenario,token_hash,token_cipher,created_by) VALUES(${linkId},${ctx.actor.tenantId},${merchant},${amount.minor.toString()}::bigint,'USD',${description},${customer},${reference},${input.expires_at}::timestamptz,${Number(input.max_payments)},${returnPath},'card',${scenario.id},${hash(token)},${seal(token,encryptionKey)},${ctx.actor.sub})`);await this.linkHistory(tx,ctx,{id:linkId,version:1},'CREATED');return {id:linkId};});return this.link(ctx,saved.id);}
    async actLink(ctx:RequestContext,linkId:string,input:{action:string;version:number;reason:string},key?:string){this.writePermission(ctx);safeText(input.reason,1000,true);const statuses:Record<string,string>={activate:'ACTIVE',cancel:'CANCELED',disable:'DISABLED'};if(!statuses[input.action])throw new Problem(400,'invalid_link_action','Choose activate, cancel or disable');const data=await this.link(ctx,linkId) as Record<string,unknown>;if(input.action==='activate')await this.eligibility(ctx,{merchant_id:String(data.merchant_id),amount_minor:String(data.amount_minor),currency:'USD',channel:'WEB_CHECKOUT'});return this.once(ctx,'link:'+linkId,key,input,async tx=>{const row=(await tx.execute(sql`SELECT * FROM execution.payment_links WHERE id=${linkId} FOR UPDATE`)).rows[0];if(!row)throw notFound();if(row.version!==input.version||['CANCELED','DISABLED'].includes(String(row.status))||input.action==='activate'&&row.status!=='DRAFT'||new Date(String(row.expires_at)).getTime()<=Date.now())throw new Problem(409,'link_state_changed','This link cannot perform that action; refresh its status');const updated=(await tx.execute(sql`UPDATE execution.payment_links SET status=${statuses[input.action]!},version=version+1 WHERE id=${linkId} RETURNING id,version,status`)).rows[0]!;await this.linkHistory(tx,ctx,updated,input.action.toUpperCase(),{reason:input.reason});return {...updated,livemode:false};});}
    async publicLink(linkId:string,token:string,traceId:string,action='inspect',input:Record<string,unknown>={}){if(!/^pl_[a-f0-9]{32}$/.test(linkId)||!/[a-zA-Z0-9_-]{43}/.test(token)||token.length!==43)throw notFound();const resolved=await this.db.pool.query('SELECT tenant_id FROM execution.resolve_link($1,$2)',[linkId,hash(token)]);if(!resolved.rows[0])throw notFound();const tenant=String(resolved.rows[0].tenant_id),ctx:RequestContext={actor:{tenantId:tenant,sub:'checkout:'+linkId,role:'merchant_developer',credential:'api-key'},traceId};const link=await this.db.tenant(tenant,async tx=>(await tx.execute(sql`SELECT * FROM execution.payment_links WHERE id=${linkId}`)).rows[0]!);
      const safe={id:link.id,merchant_id:link.merchant_id,amount_minor:String(link.amount_minor),currency:link.currency,description:link.description,expires_at:link.expires_at,status:link.status,return_path:link.return_path,simulated:true,livemode:false};
      if(action==='inspect')return safe;
      if(typeof input.nonce!=='string'||!/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(input.nonce)||Object.keys(input).some(k=>k!=='nonce'))throw new Problem(400,'invalid_checkout_command','Use the checkout reservation reference only');
      const nonce=input.nonce;
      if(action==='redeem'){const cell=await this.eligibility(ctx,{merchant_id:String(link.merchant_id),amount_minor:String(link.amount_minor),currency:'USD',channel:'WEB_CHECKOUT'});return this.db.tenant(tenant,async tx=>{const l=(await tx.execute(sql`SELECT * FROM execution.payment_links WHERE id=${linkId} FOR UPDATE`)).rows[0]!;const existing=(await tx.execute(sql`SELECT intent_id FROM execution.checkout_sessions WHERE link_id=${linkId} AND client_nonce=${nonce}`)).rows[0];if(existing)return this.checkoutView(tx,String(existing.intent_id));if(l.status!=='ACTIVE'||new Date(String(l.expires_at)).getTime()<=Date.now())throw new Problem(410,'link_unavailable','The payment link is not active or has expired');const count=(await tx.execute(sql`SELECT count(*)::int AS count FROM execution.checkout_sessions c JOIN execution.payment_intents p ON p.id=c.intent_id WHERE c.link_id=${linkId} AND (p.status IN ('PROCESSING','REQUIRES_CUSTOMER_ACTION','SUCCEEDED') OR p.status='REQUIRES_CONFIRMATION' AND c.expires_at>now())`)).rows[0]!;if(Number(count.count)>=Number(l.max_payments))throw new Problem(409,'link_capacity_reached','The link has reached its payment limit or a payment is still processing');const scenario=testScenarios.find(s=>s.id===l.scenario)!;const payment=await this.createRecord(tx,ctx,{merchant_id:String(l.merchant_id),amount_minor:String(l.amount_minor),currency:'USD',payment_method_token:scenario.token,external_reference:String(l.external_reference)+':'+nonce,customer_reference:String(l.customer_reference),description:String(l.description),channel:'WEB_CHECKOUT'},cell,{link:linkId,nonce,expiry:String(l.expires_at)});await this.linkHistory(tx,ctx,l,'REDEEMED',{payment_intent:payment.id});return this.checkoutView(tx,payment.id);});}
      const session=await this.db.tenant(tenant,async tx=>(await tx.execute(sql`SELECT intent_id FROM execution.checkout_sessions WHERE link_id=${linkId} AND client_nonce=${nonce}`)).rows[0]);if(!session)throw notFound();const payment=String(session.intent_id);
      if(action==='confirm'){if(link.status!=='ACTIVE'||new Date(String(link.expires_at)).getTime()<=Date.now())throw new Problem(410,'link_unavailable','The payment link is inactive');await this.confirm(ctx,payment,'checkout-confirm-'+nonce);}
      else if(action==='authenticate')await this.completeAuthentication(ctx,payment,'checkout-auth-'+nonce);
      else if(action==='cancel')await this.cancel(ctx,payment,'checkout-cancel-'+nonce);
      else if(action!=='status')throw notFound();
      return this.db.tenant(tenant,tx=>this.checkoutView(tx,payment));
    }
    private async checkoutView(tx:Database,payment:string){const p=await this.intent(tx,payment);const session=(await tx.execute(sql`SELECT expires_at FROM execution.checkout_sessions WHERE intent_id=${payment}`)).rows[0];return {id:p.id,merchant_id:p.merchant_id,amount_minor:p.amount_minor,currency:p.currency,status:p.status,amount_captured_minor:p.amount_captured_minor,expires_at:session?.expires_at,under_review:p.under_review,simulated:true,livemode:false};}
    async confirm(ctx: RequestContext, intentId: string, key: string | undefined) {
        this.writePermission(ctx);
        const intent = await this.db.tenant(ctx.actor.tenantId, tx => this.intent(tx, intentId));
        await this.eligibility(ctx, intent);
        return this.once(ctx, `confirm:${intentId}`, key, {}, async (tx) => {
            const row = await this.intent(tx, intentId, true);
            if (row.status !== 'REQUIRES_CONFIRMATION')
                throw new Problem(409, 'payment_not_confirmable', 'Payment is already running or final');
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.actor.tenantId+':reference:'+row.merchant_id+':'+row.external_reference},0))`);
            if((await tx.execute(sql`SELECT id FROM execution.payment_intents WHERE merchant_id=${row.merchant_id} AND external_reference=${row.external_reference} AND id<>${row.id} AND status IN ('PROCESSING','REQUIRES_CUSTOMER_ACTION','SUCCEEDED') LIMIT 1`)).rows.length)throw new Problem(409,'duplicate_external_reference','Another payment with this merchant reference is already processing or succeeded. Inspect that payment before retrying.');
            await requireCheckout(tx,row);
            const route=await decideRoute(tx,ctx,row,intentId);if(route.decision!=='ALLOW')throw new Problem(409,'routing_restricted',route.reason);
            const operationId = id('op');
            await this.newOperation(tx, ctx, row, operationId, 'CHARGE', row.amount_minor, row.payment_method_token);
            await tx.execute(sql`UPDATE execution.operations SET routing_decision_id=${route.id} WHERE id=${operationId}`);
            await tx.execute(sql `UPDATE execution.payment_intents SET status='PROCESSING' WHERE id=${intentId}`);
            await this.log(tx, ctx, intentId, 'ATTEMPT_QUEUED', { provider_attempt_ref: 'sim_' + operationId }, operationId);
            return { ...this.view(await this.intent(tx,intentId)), operation_id: operationId };
        });
    }
    private async newOperation(tx: Database, ctx: RequestContext, row: Intent, op: string, kind: 'CHARGE' | 'REFUND', amount: string, token: TestToken) {
        await tx.execute(sql `INSERT INTO execution.operations(id,tenant_id,intent_id,kind,amount_minor,currency,outcome,effect_key,requested_by,trace_id) VALUES(${op},${ctx.actor.tenantId},${row.id},${kind},${amount}::bigint,${row.currency},'PENDING',${(kind === 'CHARGE' ? 'capture:' : 'refund:') + op},${ctx.actor.sub},${ctx.traceId})`);
        await tx.execute(sql `INSERT INTO execution.provider_attempts(id,tenant_id,operation_id,provider_attempt_ref,token) VALUES(${id('att')},${ctx.actor.tenantId},${op},${'sim_' + op},${token})`);
    }
    async completeAuthentication(ctx: RequestContext, intentId: string, key: string | undefined) {
        this.writePermission(ctx);assertIdempotency(key);
        if(!this.options.provider)throw new Problem(503,'provider_unavailable','Simulator adapter is required');
        const initial=await this.db.tenant(ctx.actor.tenantId,tx=>this.intent(tx,intentId));
        if(initial.status==='REQUIRES_CUSTOMER_ACTION'){
            if(initial.under_review)throw new Problem(409,'payment_under_review','Conflicting payment evidence requires review');
            await this.eligibility(ctx,initial);await this.db.tenant(ctx.actor.tenantId,tx=>requireCheckout(tx,initial));
        }
        // Persist the command identity before I/O. Replay reads current state, not a cached challenge.
        await this.once(ctx,`authenticate:${intentId}`,key,{},async tx=>{
            const p=await this.intent(tx,intentId,true);
            if(!['REQUIRES_CUSTOMER_ACTION','SUCCEEDED'].includes(p.status))throw new Problem(409,'authentication_not_required','Payment does not require customer authentication');
            await this.log(tx,ctx,intentId,'AUTHENTICATION_REQUESTED',{method:'SAME_PERSISTED_PROVIDER_ATTEMPT'});return {id:intentId};
        });
        const current=()=>this.db.tenant(ctx.actor.tenantId,async tx=>this.view(await this.intent(tx,intentId)));
        const p=await this.db.tenant(ctx.actor.tenantId,tx=>this.intent(tx,intentId));
        if(['SUCCEEDED','FAILED','CANCELED'].includes(p.status))return current();
        const operation=await this.db.tenant(ctx.actor.tenantId,async tx=>(await tx.execute(sql`SELECT id FROM execution.operations WHERE intent_id=${intentId} AND kind='CHARGE'`)).rows[0]);
        if(!operation)throw new Problem(409,'missing_operation','No authentication operation');
        const opId=String(operation.id);
        if(p.status==='PROCESSING'){await this.inquire(ctx.actor.tenantId,opId);return current();}
        const lease=id('auth');
        const claimed=await this.db.tenant(ctx.actor.tenantId,async tx=>{
            const payment=await this.intent(tx,intentId,true);if(payment.status!=='REQUIRES_CUSTOMER_ACTION'||payment.under_review)return false;
            const row=(await tx.execute(sql`UPDATE execution.provider_attempts SET dispatch_token=${lease},dispatch_lease_until=now()+interval '30 seconds' WHERE operation_id=${opId} AND (dispatch_lease_until IS NULL OR dispatch_lease_until<now()) RETURNING id`)).rows[0];
            if(row)await this.log(tx,ctx,intentId,'AUTHENTICATION_CLAIMED',{lease_id:lease},opId);return Boolean(row);
        });
        if(!claimed)return current();
        try{
            const op=await this.db.tenant(ctx.actor.tenantId,tx=>this.work(tx,opId));
            // An interrupted authentication may already have completed. Always inquire first.
            const found=await this.options.provider.inquire(ctx.actor.tenantId,op.provider_attempt_ref);
            await this.observe(ctx.actor.tenantId,opId,found??{attempt_ref:op.provider_attempt_ref,amount_minor:op.amount_minor,currency:op.currency,outcome:'UNKNOWN'},'INQUIRY');
            if(!found||found.outcome!=='REQUIRES_CUSTOMER_ACTION')return current();
            const latest=await this.db.tenant(ctx.actor.tenantId,async tx=>{
                const payment=await this.intent(tx,intentId,true);
                const active=(await tx.execute(sql`SELECT id FROM execution.provider_attempts WHERE operation_id=${opId} AND dispatch_token=${lease} AND dispatch_lease_until>now()`)).rows[0];
                return active&&payment.status==='REQUIRES_CUSTOMER_ACTION'&&!payment.under_review?payment:null;
            });
            if(!latest)return current();
            await this.eligibility(ctx,latest);await this.db.tenant(ctx.actor.tenantId,tx=>requireCheckout(tx,latest));
            let observed:ProviderObservation;
            try{observed=await this.options.provider.authenticate(ctx.actor.tenantId,op.provider_attempt_ref);}
            catch{await this.observe(ctx.actor.tenantId,opId,{attempt_ref:op.provider_attempt_ref,amount_minor:op.amount_minor,currency:op.currency,outcome:'UNKNOWN'},'RESPONSE');throw new Problem(503,'authentication_result_unknown','Authentication result unavailable; recover the same payment by inquiry');}
            await this.observe(ctx.actor.tenantId,opId,observed,'RESPONSE');return current();
        }finally{await this.db.tenant(ctx.actor.tenantId,tx=>tx.execute(sql`UPDATE execution.provider_attempts SET dispatch_token=NULL,dispatch_lease_until=NULL WHERE operation_id=${opId} AND dispatch_token=${lease}`));}
    }
    async operation(ctx: RequestContext, operationId: string) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => { const row = await this.work(tx, operationId); const { token: _token, ...view } = row; void _token; return { ...view, livemode: false }; }); }
    async cancel(ctx: RequestContext, intentId: string, key: string | undefined) {
        this.writePermission(ctx);
        return this.once(ctx, `cancel:${intentId}`, key, {}, async (tx) => {
            const row = await this.intent(tx, intentId, true);
            if (row.status !== 'REQUIRES_CONFIRMATION')
                throw new Problem(409, 'payment_not_cancelable', 'Only an undispatched sandbox payment can be canceled');
            await tx.execute(sql `UPDATE execution.payment_intents SET status='CANCELED' WHERE id=${intentId}`);
            await this.log(tx, ctx, intentId, 'CANCELED', {});
            await this.emit(tx,ctx,'payment.canceled.v1',intentId,{payment_intent:intentId,amount_minor:row.amount_minor,currency:row.currency,status:'CANCELED',provider:'SIM',simulated:true});
            return this.view(await this.intent(tx,intentId));
        });
    }
    async createRefund(ctx: RequestContext, input: {
        payment_intent: string;
        amount_minor: string;
        reason: string;
        simulation?:RefundScenario;internal_reference?:string;
    }, key: string | undefined) {
        this.writePermission(ctx);
        rejectCardData(input);
        safeText(input.reason,1000,true);safeText(input.internal_reference,200);
        const amount = money(input.amount_minor, 'USD');
        if (amount.minor <= 0n)
            throw new Problem(400, 'invalid_amount', 'Refund amount must be positive');
        return this.once(ctx, 'refund', key, input, async (tx) => {
            const row = await this.intent(tx, input.payment_intent, true);
            if (row.status !== 'SUCCEEDED' || row.under_review)
                throw new Problem(409, 'payment_not_refundable', 'Payment must be succeeded and clear of review');
            const pending = (await tx.execute(sql `SELECT (COALESCE((SELECT sum(amount_minor) FROM execution.operations WHERE intent_id=${row.id} AND kind='REFUND' AND outcome IN ('PENDING','UNKNOWN')),0)+COALESCE((SELECT sum(amount_minor) FROM execution.refund_requests WHERE intent_id=${row.id} AND approval_status='PENDING_APPROVAL'),0))::text AS amount`)).rows[0]!;
            if (BigInt(input.amount_minor) > BigInt(row.amount_captured_minor) - BigInt(row.amount_refunded_minor) - BigInt(String(pending.amount)))
                throw new Problem(409, 'amount_exceeds_refundable', 'Refund exceeds the unreserved refundable amount');
            if (BigInt(String(pending.amount)) > 0n)
                throw new Problem(409, 'operation_in_progress', 'Another refund is unresolved');
            if(amount.minor>=10000n){const request=id('rr');const scenario=testScenarios.find(s=>s.id===(input.simulation??'success'));if(!scenario)throw new Problem(400,'invalid_refund_scenario','Unknown refund scenario');await tx.execute(sql`INSERT INTO execution.refund_requests(id,tenant_id,intent_id,amount_minor,reason,internal_reference,requested_by,approval_status,simulation) VALUES(${request},${ctx.actor.tenantId},${row.id},${input.amount_minor}::bigint,${input.reason},${input.internal_reference??''},${ctx.actor.sub},'PENDING_APPROVAL',${input.simulation??'success'})`);await this.log(tx,ctx,row.id,'REFUND_REQUESTED',{request,amount_minor:input.amount_minor,policy_version:'SIM_REFUNDS_1'});return {id:request,object:'refund_request',payment_intent:row.id,amount_minor:input.amount_minor,currency:row.currency,status:'PENDING_APPROVAL',version:1,livemode:false};}
            const op = id('op'), refundId = id('re');
            const scenario=testScenarios.find(s=>s.id===(input.simulation??'success'));
            if(!scenario)throw new Problem(400,'invalid_refund_scenario','Unknown refund scenario');
            await this.newOperation(tx, ctx, row, op, 'REFUND', input.amount_minor, scenario.token);
            await tx.execute(sql `INSERT INTO execution.refunds(id,tenant_id,intent_id,operation_id,amount_minor,reason,requested_by,internal_reference) VALUES(${refundId},${ctx.actor.tenantId},${row.id},${op},${input.amount_minor}::bigint,${input.reason},${ctx.actor.sub},${input.internal_reference??''})`);
            await this.log(tx, ctx, row.id, 'REFUND_QUEUED', { refund: refundId, amount_minor: input.amount_minor }, op);
            return { id: refundId, object: 'refund', payment_intent: row.id, operation_id: op, amount_minor: input.amount_minor, currency: row.currency, status: 'PENDING', livemode: false };
        });
    }
    async refunds(ctx:RequestContext){if(!(ctx.actor.role==='finance_approver'&&ctx.actor.credential==='oidc'))this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT r.id,r.intent_id AS payment_intent,p.merchant_id,r.amount_minor::text,p.currency,r.reason,r.internal_reference,r.requested_by,r.created_at,o.outcome AS status,o.id AS operation_id,a.provider_attempt_ref FROM execution.refunds r JOIN execution.payment_intents p ON p.id=r.intent_id JOIN execution.operations o ON o.id=r.operation_id JOIN execution.provider_attempts a ON a.operation_id=o.id ORDER BY r.created_at DESC LIMIT 100`)).rows,requests:(await tx.execute(sql`SELECT r.id,r.intent_id AS payment_intent,p.merchant_id,r.amount_minor::text,p.currency,r.reason,r.internal_reference,r.requested_by,r.approved_by,r.approval_status AS status,r.version,r.refund_id,r.created_at,r.policy_version FROM execution.refund_requests r JOIN execution.payment_intents p ON p.id=r.intent_id ORDER BY r.created_at DESC LIMIT 100`)).rows,policy:{version:'SIM_REFUNDS_1',independent_approval_from_minor:'10000',currency:'USD',basis:'Internal sandbox control; not a regulatory threshold'},scope:'LATEST_100_PER_CATEGORY',livemode:false}));}
    async actRefund(ctx:RequestContext,requestId:string,input:{action:string;version:number;reason:string},key?:string){if(ctx.actor.credential!=='oidc'||!['payops_approver','finance_approver'].includes(ctx.actor.role))throw new Problem(403,'refund_approval_forbidden','Independent financial approver required');safeText(input.reason,1000,true);if(!['approve','reject','cancel'].includes(input.action))throw new Problem(400,'invalid_refund_action','Choose approve, reject or cancel');return this.once(ctx,'refund-request:'+requestId,key,input,async tx=>{const r=(await tx.execute(sql`SELECT * FROM execution.refund_requests WHERE id=${requestId} FOR UPDATE`)).rows[0];if(!r)throw notFound();if(r.version!==input.version||r.approval_status!=='PENDING_APPROVAL')throw new Problem(409,'refund_request_changed','Refresh the refund request');if(r.requested_by===ctx.actor.sub)throw new Problem(403,'independent_refund_approval_required','A different authorized approver is required');const payment=await this.intent(tx,String(r.intent_id),true);let refundId:string|null=null,op:string|null=null;if(input.action==='approve'){if(payment.status!=='SUCCEEDED'||payment.under_review)throw new Problem(409,'payment_not_refundable','Payment is not refundable');const pending=(await tx.execute(sql`SELECT COALESCE(sum(amount_minor),0)::text AS amount FROM execution.operations WHERE intent_id=${payment.id} AND kind='REFUND' AND outcome IN ('PENDING','UNKNOWN')`)).rows[0]!;if(BigInt(String(r.amount_minor))>BigInt(payment.amount_captured_minor)-BigInt(payment.amount_refunded_minor)-BigInt(String(pending.amount)))throw new Problem(409,'amount_exceeds_refundable','Refund balance changed');if(BigInt(String(pending.amount)))throw new Problem(409,'operation_in_progress','A refund is unresolved');op=id('op');refundId=id('re');const scenario=testScenarios.find(s=>s.id===r.simulation);if(!scenario)throw new Problem(409,'invalid_refund_scenario','Unsupported saved refund scenario');await this.newOperation(tx,ctx,payment,op,'REFUND',String(r.amount_minor),scenario.token);await tx.execute(sql`INSERT INTO execution.refunds(id,tenant_id,intent_id,operation_id,amount_minor,reason,requested_by,internal_reference) VALUES(${refundId},${ctx.actor.tenantId},${payment.id},${op},${String(r.amount_minor)}::bigint,${String(r.reason)},${String(r.requested_by)},${String(r.internal_reference)})`);}const status=input.action==='approve'?'APPROVED':input.action==='reject'?'REJECTED':'CANCELED';await tx.execute(sql`UPDATE execution.refund_requests SET approval_status=${status},approved_by=${ctx.actor.sub},refund_id=${refundId},version=version+1 WHERE id=${requestId}`);await this.log(tx,ctx,payment.id,'REFUND_'+status,{request:requestId,refund:refundId,reason:input.reason,version:Number(r.version)+1},op);return {id:requestId,status,version:Number(r.version)+1,refund_id:refundId,operation_id:op,livemode:false};});}
    async refund(ctx: RequestContext, refundId: string) {
        this.readPermission(ctx);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            const row = (await tx.execute(sql `SELECT r.id,r.intent_id AS payment_intent,r.operation_id,r.amount_minor::text,o.currency,o.outcome AS status FROM execution.refunds r JOIN execution.operations o ON o.id=r.operation_id WHERE r.id=${refundId}`)).rows[0];
            if (!row)
                throw notFound();
            return { object: 'refund', ...row, livemode: false };
        });
    }
    async timeline(ctx: RequestContext, intentId: string) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => { await this.intent(tx, intentId); return { items: (await tx.execute(sql `SELECT kind,detail,operation_id,trace_id,actor,at FROM execution.timeline WHERE intent_id=${intentId} ORDER BY at,id`)).rows }; }); }
    private async work(tx: Database, op: string): Promise<Work> {
        const row = (await tx.execute(sql `SELECT o.id,o.intent_id,o.kind,o.amount_minor::text,o.currency,o.outcome,o.effect_key,o.requested_by,o.trace_id,o.recovery_escalated,o.conflicted,a.provider_attempt_ref,a.token,a.sent_at,a.dispatch_lease_until FROM execution.operations o JOIN execution.provider_attempts a ON a.operation_id=o.id WHERE o.id=${op}`)).rows[0];
        if (!row)
            throw notFound();
        return row as unknown as Work;
    }
    async providerHealth(ctx:RequestContext) {
        this.readPermission(ctx);if(!this.options.provider)throw new Problem(503,'provider_unavailable','Provider adapter is not configured');return this.options.provider.health();
    }
    async pending(tenant: string) { return this.db.tenant(tenant, async (tx) => (await tx.execute(sql `SELECT id FROM execution.operations WHERE outcome IN ('PENDING','UNKNOWN') AND NOT recovery_escalated ORDER BY scheduled_at NULLS FIRST,created_at LIMIT 50`)).rows.map(r => String(r.id))); }
    async scheduled(tenant:string,operation:string){await this.db.tenant(tenant,tx=>tx.execute(sql`UPDATE execution.operations SET scheduled_at=now() WHERE id=${operation}`));}
    async financialHold(ctx:RequestContext){return this.db.tenant(ctx.actor.tenantId,async tx=>Boolean((await tx.execute(sql`SELECT execution.active_financial_hold(${ctx.actor.tenantId}) AS held`)).rows[0]?.held));}
    private context(tenant: string, op: Work): RequestContext { return { actor: { tenantId: tenant, sub: op.requested_by, role: 'merchant_developer', credential: 'api-key' }, traceId: op.trace_id }; }
    async recoveryResolution(ctx:RequestContext,operation:string,input?:Record<string,unknown>,key?:string){
        recoveryReviewer(ctx);
        if(input===undefined)return this.db.tenant(ctx.actor.tenantId,tx=>recoveryState(tx,ctx,operation));
        if(!input||typeof input!=='object'||Array.isArray(input))throw new Problem(400,'invalid_recovery_review','Provide a recovery review object');
        if(Object.keys(input).some(k=>!['action','proposal_id','reason'].includes(k))||!['propose','approve'].includes(String(input.action))||input.action==='propose'&&input.proposal_id!==undefined||input.action==='approve'&&(typeof input.proposal_id!=='string'||!/^rrv_[a-f0-9]{32}$/.test(input.proposal_id)))throw new Problem(400,'invalid_recovery_review','Choose propose or approve with a valid proposal reference');
        const reason=safeText(input.reason,1000,true),command={action:String(input.action),reason,...(input.proposal_id?{proposal_id:String(input.proposal_id)}:{})};
        const receipt=await this.once(ctx,'recovery-resolution:'+operation,key,command,async tx=>{
            const result=await recoveryDecision(tx,ctx,operation,command);
            if(result.created)await this.log(tx,ctx,result.intent_id,'RECOVERY_RESOLUTION_'+result.receipt.action,{decision_id:result.receipt.id,proof_id:result.receipt.proof_id,proposal_id:result.receipt.proposal_id,reason},operation);
            return result.receipt;
        });
        // A cached immutable decision never implies a cached release: contradictions may arrive later.
        const state=await this.db.tenant(ctx.actor.tenantId,tx=>recoveryState(tx,ctx,operation));
        return {...receipt,operation_id:operation,resolved:state.resolved,tenant_financial_hold:await this.financialHold(ctx),environment:'sandbox',provider:'SIM',livemode:false};
    }
    async escalate(tenant: string, opId: string) {
        return this.db.tenant(tenant, async tx=>{
            const first=await this.work(tx,opId);await this.intent(tx,first.intent_id,true);const op=await this.work(tx,opId);
            if(['PENDING','UNKNOWN'].includes(op.outcome)&&!op.recovery_escalated){
                await tx.execute(sql`UPDATE execution.operations SET recovery_escalated=true WHERE id=${opId}`);
                await this.log(tx,this.context(tenant,op),op.intent_id,'RECOVERY_ESCALATED',{operation_id:opId},opId);
                await this.emit(tx,this.context(tenant,op),'sandbox.operation.unresolved.v1',opId,{operation_id:opId,payment_intent:op.intent_id});
            }
        });
    }
    async process(tenant: string, opId: string) {
        if (!this.options.provider)
            throw new Problem(503, 'provider_unavailable', 'Simulator adapter is required');
        const current = await this.db.tenant(tenant, tx => this.work(tx, opId));
        if (!['PENDING', 'UNKNOWN'].includes(current.outcome))
            return current.outcome;
        if(current.sent_at&&current.dispatch_lease_until&&new Date(current.dispatch_lease_until)>new Date())return this.inquire(tenant,opId);
        const token=id('dispatch');
        const claimed=await this.db.tenant(tenant,async tx=>(await tx.execute(sql`UPDATE execution.provider_attempts SET dispatch_token=${token},dispatch_lease_until=now()+interval '30 seconds' WHERE operation_id=${opId} AND (dispatch_lease_until IS NULL OR dispatch_lease_until<now()) RETURNING id`)).rows.length>0);
        if(!claimed)return this.inquire(tenant,opId);
        try{
          if(current.sent_at){
            const lookup=await this.options.provider.lookup?.(tenant,current.provider_attempt_ref);
            if(lookup?.state==='FOUND')return this.observe(tenant,opId,lookup.observation,'INQUIRY');
            if(lookup?.state!=='NOT_FOUND'||!this.options.provider.safeIdempotentReplay)return this.inquire(tenant,opId);
          }
          const ctx=this.context(tenant,current),intent=await this.db.tenant(tenant,tx=>this.intent(tx,current.intent_id));
          if(current.kind==='CHARGE'){await this.eligibility(ctx,intent);await this.db.tenant(tenant,tx=>requireCheckout(tx,intent));}
          await this.db.tenant(tenant,tx=>tx.execute(sql`UPDATE execution.provider_attempts SET sent_at=COALESCE(sent_at,now()) WHERE operation_id=${opId} AND dispatch_token=${token}`));
          const observed=await this.options.provider.execute(tenant,{attempt_ref:current.provider_attempt_ref,kind:current.kind,amount_minor:current.amount_minor,currency:current.currency,token:current.token});
          return this.observe(tenant,opId,observed,'RESPONSE');
        }finally{await this.db.tenant(tenant,tx=>tx.execute(sql`UPDATE execution.provider_attempts SET dispatch_lease_until=NULL,dispatch_token=NULL WHERE operation_id=${opId} AND dispatch_token=${token}`));}
    }

    async recover(ctx:RequestContext,operationId:string,input:{reason:string},key?:string){if(ctx.actor.credential!=='oidc'||ctx.actor.role!=='payops_approver')throw new Problem(403,'recovery_forbidden','A human payment operations approver is required');safeText(input.reason,1000,true);await this.once(ctx,'recover:'+operationId,key,input,async tx=>{const op=await this.work(tx,operationId);await this.log(tx,ctx,op.intent_id,'RECOVERY_REQUESTED',{reason:input.reason,method:'AUTHORITATIVE_INQUIRY_ONLY'},operationId);return {operation_id:operationId};});await this.inquire(ctx.actor.tenantId,operationId,true);return this.operation(ctx,operationId);}
    async inquire(tenant: string, opId: string, recoveryProof=false) {
        if (!this.options.provider)
            throw new Problem(503, 'provider_unavailable', 'Simulator adapter is required');
        const op = await this.db.tenant(tenant, tx => this.work(tx, opId));
        if (['SUCCEEDED', 'FAILED'].includes(op.outcome)&&!(recoveryProof&&op.outcome==='SUCCEEDED'&&op.recovery_escalated&&!op.conflicted))
            return op.outcome;
        const observed = await this.options.provider.inquire(tenant, op.provider_attempt_ref);
        if (!observed)return this.observe(tenant,opId,{attempt_ref:op.provider_attempt_ref,amount_minor:op.amount_minor,currency:op.currency,outcome:'UNKNOWN'},'INQUIRY');
        return this.observe(tenant, opId, observed, 'INQUIRY');
    }
    async observe(tenant: string, opId: string, observation: ProviderObservation, source: 'RESPONSE' | 'INQUIRY' | 'WEBHOOK') {
        return this.db.tenant(tenant,tx=>this.applyObservation(tx,tenant,opId,observation,source));
    }
    private async applyObservation(tx:Database,tenant:string,opId:string,observation:ProviderObservation,source:'RESPONSE'|'INQUIRY'|'WEBHOOK') {
            const initial = await this.work(tx, opId);
            const intent = await this.intent(tx, initial.intent_id, true);
            const op = await this.work(tx, opId);
            const ctx = this.context(tenant, op);
            if (observation.attempt_ref !== op.provider_attempt_ref)
                throw new Problem(409, 'provider_scope_mismatch', 'Evidence belongs to another provider attempt');
            const evidence = id('ev');
            await tx.execute(sql `INSERT INTO execution.provider_evidence(id,tenant_id,operation_id,source,payload_raw,signature_valid) VALUES(${evidence},${tenant},${opId},${source},${JSON.stringify(observation)}::jsonb,true)`);
            const decision = reduceEvidence({ status: intent.status, outcome: op.outcome, kind: op.kind, amount_minor: op.amount_minor, currency: op.currency }, observation);
            await this.log(tx, ctx, intent.id, source, { ...observation, evidence_id: evidence }, opId);
            if (decision.conflict) {
                await tx.execute(sql `UPDATE execution.operations SET conflicted=true WHERE id=${opId}`);
                await tx.execute(sql `UPDATE execution.payment_intents SET under_review=true WHERE id=${intent.id}`);
                await this.emit(tx, ctx, 'sandbox.operation.conflict.v1', opId, { payment_intent: intent.id, operation_id: opId, reason: 'CONTRADICTORY_EVIDENCE' });
                return op.outcome;
            }
            if (!decision.changed)
                return op.outcome;
            await tx.execute(sql `UPDATE execution.operations SET outcome=${decision.outcome} WHERE id=${opId}`);
            let captured = intent.amount_captured_minor, refunded = intent.amount_refunded_minor;
            if (decision.outcome === 'SUCCEEDED') {
                if (op.kind === 'CHARGE')
                    captured = op.amount_minor;
                else
                    refunded = (BigInt(refunded) + BigInt(op.amount_minor)).toString();
            }
            await tx.execute(sql `UPDATE execution.payment_intents SET status=${decision.status},amount_captured_minor=${captured}::bigint,amount_refunded_minor=${refunded}::bigint WHERE id=${intent.id}`);
            if (decision.outcome === 'SUCCEEDED')
                await this.emit(tx, ctx, op.kind === 'CHARGE' ? 'payment.capture.confirmed.v1' : 'sandbox.refund.confirmed.v1', opId, { payment_intent: intent.id, operation_id: opId, amount_minor: op.amount_minor, currency: op.currency, effect_key: op.effect_key, evidence_id: evidence, provider_attempt_ref: op.provider_attempt_ref, kind: op.kind });
            if(decision.outcome==='FAILED')await this.emit(tx,ctx,op.kind==='CHARGE'?'payment.failed.v1':'sandbox.refund.failed.v1',opId,{payment_intent:intent.id,operation_id:opId,amount_minor:op.amount_minor,currency:op.currency,evidence_id:evidence,provider_attempt_ref:op.provider_attempt_ref,status:'FAILED',provider:'SIM',simulated:true});
            if (decision.outcome === 'UNKNOWN')
                await this.emit(tx, ctx, 'payment.outcome.unknown.v1', opId, { payment_intent: intent.id, operation_id: opId });
            return decision.outcome;
    }
    async webhook(raw: string, signature: string | undefined) {
        const valid = verifyWebhook(raw, signature, this.options.webhookSecret ?? 'local-dev-only-provider-webhook');
        let input: ProviderEvent | undefined;
        try {
            input = JSON.parse(raw);
        }
        catch { /* Rejected bytes are retained by hash only. */ }
        const structurallyValid = Boolean(input && /^ten_[a-z0-9_]{1,60}$/.test(input.tenant_id) && typeof input.event_id === 'string' && input.event_id.length > 0 && input.event_id.trim()===input.event_id && input.event_id.length <= 100 && /^sim_op_[a-f0-9]{32}$/.test(input.attempt_ref) && typeof input.amount_minor === 'string' && /^[0-9]{1,15}$/.test(input.amount_minor) && input.currency === 'USD' && ['SUCCEEDED', 'FAILED', 'REQUIRES_CUSTOMER_ACTION', 'UNKNOWN'].includes(input.outcome) && Object.keys(input).sort().join(',') === 'amount_minor,attempt_ref,currency,event_id,outcome,tenant_id');
        const accepted = valid && structurallyValid;
        const tenant = accepted ? input!.tenant_id : 'ten_security';
        let conflicting=false;
        await this.db.tenant(tenant,async tx=>{
          if(accepted){
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenant+':'+input!.event_id},0))`);
            const old=(await tx.execute(sql`SELECT payload_raw FROM execution.webhook_inbox WHERE provider_event_id=${input!.event_id}`)).rows[0];
            if(old&&hash(canonical(old.payload_raw))!==hash(canonical(input))){conflicting=true;
              await tx.execute(sql`INSERT INTO execution.webhook_conflicts(id,tenant_id,provider_event_id,original_hash,conflicting_hash,payload) VALUES(${id('wc')},${tenant},${input!.event_id},${hash(canonical(old.payload_raw))},${hash(canonical(input))},${JSON.stringify(input)}::jsonb) ON CONFLICT DO NOTHING`);
              for(const ref of [input!.attempt_ref,String((old.payload_raw as ProviderEvent).attempt_ref)]){
                const op=(await tx.execute(sql`SELECT o.id,o.intent_id,o.requested_by,o.trace_id FROM execution.operations o JOIN execution.provider_attempts a ON a.operation_id=o.id WHERE a.provider_attempt_ref=${ref}`)).rows[0];
                if(op){await tx.execute(sql`UPDATE execution.operations SET conflicted=true WHERE id=${op.id}`);await tx.execute(sql`UPDATE execution.payment_intents SET under_review=true WHERE id=${op.intent_id}`);await this.emit(tx,{actor:{tenantId:tenant,sub:String(op.requested_by),role:'merchant_developer',credential:'api-key'},traceId:String(op.trace_id)},'sandbox.operation.conflict.v1',String(op.id),{payment_intent:op.intent_id,operation_id:op.id,reason:'WEBHOOK_EVENT_ID_REUSED'});}
              }
              return;
            }
          }
          await tx.execute(sql`INSERT INTO execution.webhook_inbox(id,tenant_id,provider_event_id,payload_raw,signature_valid) VALUES(${id('whi')},${tenant},${accepted?input!.event_id:'invalid_'+hash(raw)},${JSON.stringify(accepted?input:{sha256:hash(raw),rejected:true})}::jsonb,${accepted}) ON CONFLICT DO NOTHING`);
        });
        if (!accepted)
            throw new Problem(400, 'invalid_webhook', 'Invalid webhook signature, timestamp or payload');
        return { accepted: true, ...(conflicting?{conflict:true}: {}) };
    }
    async expireCheckouts(tenant:string){
        return this.db.tenant(tenant,async tx=>{
            const rows=(await tx.execute(sql`SELECT p.id,p.status,p.amount_minor::text,p.currency FROM execution.payment_intents p JOIN execution.checkout_sessions c ON c.intent_id=p.id AND c.tenant_id=p.tenant_id WHERE c.expires_at<=now() AND p.status IN ('REQUIRES_CONFIRMATION','REQUIRES_CUSTOMER_ACTION') AND NOT EXISTS(SELECT 1 FROM execution.outbox e WHERE e.aggregate_id=p.id AND e.event_type='payment.checkout.expired.v1') ORDER BY c.expires_at,p.id LIMIT 25 FOR UPDATE OF p SKIP LOCKED`)).rows;
            for(const row of rows){const ctx:RequestContext={actor:{tenantId:tenant,sub:'checkout-expiry-worker',role:'merchant_developer',credential:'api-key'},traceId:id('trace')};await this.log(tx,ctx,String(row.id),'CHECKOUT_EXPIRED',{payment_status:row.status});await this.emit(tx,ctx,'payment.checkout.expired.v1',String(row.id),{payment_intent:row.id,amount_minor:row.amount_minor,currency:row.currency,status:row.status,checkout_status:'EXPIRED',provider:'SIM',simulated:true});}
            return rows.length;
        });
    }
    async processInbox(tenant: string) {
        // Observation, economic outbox and inbox acknowledgement commit together.
        // Unmatched callbacks remain pending; they cannot hide matched work behind them.
        return this.db.tenant(tenant,async tx=>{
            const entries=(await tx.execute(sql`SELECT w.id,w.payload_raw,a.operation_id FROM execution.webhook_inbox w JOIN execution.provider_attempts a ON a.provider_attempt_ref=w.payload_raw->>'attempt_ref' AND a.tenant_id=w.tenant_id WHERE w.signature_valid AND w.processed_at IS NULL ORDER BY w.received_at,w.id LIMIT 25 FOR UPDATE OF w SKIP LOCKED`)).rows;
            for(const entry of entries){
                await this.applyObservation(tx,tenant,String(entry.operation_id),entry.payload_raw as unknown as ProviderEvent,'WEBHOOK');
                await tx.execute(sql`UPDATE execution.webhook_inbox SET processed_at=now() WHERE id=${entry.id}`);
            }
            return entries.length;
        });
    }
    async notificationEligibility(tenant:string,e:DomainEvent):Promise<'ALLOW'|'DEFER'> {
        if(e.tenant_id!==tenant||e.payload.livemode!==false)return 'DEFER';
        const kind=e.event_type==='payment.capture.confirmed.v1'?'CHARGE':e.event_type==='sandbox.refund.confirmed.v1'?'REFUND':null;
        if(!kind)return 'ALLOW';
        return this.db.tenant(tenant,async tx=>{
            const row=(await tx.execute(sql`SELECT o.id FROM execution.operations o JOIN execution.payment_intents p ON p.id=o.intent_id AND p.tenant_id=o.tenant_id JOIN execution.provider_attempts a ON a.operation_id=o.id AND a.tenant_id=o.tenant_id JOIN execution.provider_evidence v ON v.id=${String(e.payload.evidence_id??'')} AND v.operation_id=o.id AND v.tenant_id=o.tenant_id WHERE o.id=${e.aggregate_id} AND o.kind=${kind} AND o.outcome='SUCCEEDED' AND NOT o.conflicted AND p.status='SUCCEEDED' AND NOT p.under_review AND o.amount_minor::text=${String(e.payload.amount_minor??'')} AND o.currency=${String(e.payload.currency??'')} AND v.signature_valid AND v.payload_raw->>'outcome'='SUCCEEDED' AND v.payload_raw->>'attempt_ref'=a.provider_attempt_ref AND v.payload_raw->>'amount_minor'=o.amount_minor::text AND v.payload_raw->>'currency'=o.currency AND (NOT o.recovery_escalated OR execution.recovery_resolved(${tenant},o.id))`)).rows[0];
            return row?'ALLOW':'DEFER';
        });
    }
    async relay(tenant: string, deliver: (event: DomainEvent) => Promise<void>) {
        return this.db.tenant(tenant, async (tx) => {
            const rows = (await tx.execute(sql `SELECT payload FROM execution.outbox WHERE published_at IS NULL ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED`)).rows;
            for (const row of rows) {
                const e = row.payload as unknown as DomainEvent;
                await deliver(e);
                await tx.execute(sql `UPDATE execution.outbox SET published_at=now() WHERE event_id=${e.event_id}`);
            }
            return rows.length;
        });
    }
    async events(ctx: RequestContext) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ items: (await tx.execute(sql `SELECT event_id,event_type,aggregate_id,payload,created_at FROM execution.outbox ORDER BY created_at DESC LIMIT 100`)).rows })); }
    async settlementFacts(ctx: RequestContext) { return this.db.tenant(ctx.actor.tenantId, async (tx) => (await tx.execute(sql `SELECT o.id AS operation_id,o.intent_id,o.kind,o.amount_minor::text,o.currency,a.provider_attempt_ref FROM execution.operations o JOIN execution.provider_attempts a ON a.operation_id=o.id WHERE o.outcome='SUCCEEDED' AND NOT o.conflicted`)).rows); }
}
