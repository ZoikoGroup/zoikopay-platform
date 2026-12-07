import type {CashfreeRuntimeConfig} from '@zoiko/control';
import 'reflect-metadata';
import { Controller, All, Req, Res, Module, Catch, HttpException, type ExceptionFilter, type ArgumentsHost } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import type { RawBodyRequest } from '@nestjs/common';
import { TenantDatabase, Problem, assertRuntimeDatabase,rejectCardData, type RequestContext, type Actor, type Clock } from '@zoiko/shared-kernel';
import { ControlService, KycService } from '@zoiko/control';
import { ExecutionService, SimAdapter } from '@zoiko/execution';
import { FinanceService, type SettlementFact } from '@zoiko/finance';
import { testTokens, testScenarios, simulatorDescriptor, openApiDocument } from '@zoiko/contracts';
import { GovernanceService } from '@zoiko/governance';
import { validBody,validOperationBody,merchantKycView,merchantProblem,isMerchantRole } from '@zoiko/contracts';
import { tracer } from './tracing.js';
import {canReadTransactionTechnical,businessTransaction,technicalTransaction,transactionReadPath} from '@zoiko/contracts';
import { verifier } from './auth.js';
export interface AppConfig {
    controlUrl: string;
    executionUrl: string;
    governanceUrl: string;
    issuer: string;
    audience: string;
    jwksUrl?: string;
    mode: 'sandbox';
    consoleBridgeKey?:string;
    financeUrl?: string;
    simulatorUrl?: string;
    simSecret?: string;
    providerWebhookSecret?: string;
    corexUrl?: string;
    corexSecret?: string;
    dataKey?: string;
    kycDataKey?: string;
    cashfree?:CashfreeRuntimeConfig;
    kycLegacyDataKey?:string;
    kycCallbackSecret?: string;
    webhookAllowedOrigins?: string[];
    rateLimits?:{edgePerMinute?:number;principalPerMinute?:number;namespace?:string;clock?:Clock};
    log?: (line: string) => void;
}
export async function createApp(config: AppConfig) {
    const edgeLimit=config.rateLimits?.edgePerMinute??6000,principalLimit=config.rateLimits?.principalPerMinute??3000;
    for(const limit of [edgeLimit,principalLimit])if(!Number.isInteger(limit)||limit<1||limit>1000000)throw new Error('Invalid request rate limit');
    if (config.mode !== 'sandbox')
        throw new Error('Only sandbox mode is implemented');
    const controlDb = new TenantDatabase('control', config.controlUrl);
    const executionDb = new TenantDatabase('execution', config.executionUrl);
    const governanceDb = new TenantDatabase('governance', config.governanceUrl);
    const financeUrl = new URL(config.financeUrl ?? config.executionUrl);
    if (!config.financeUrl) {
        financeUrl.username = 'zp_finance_ts';
        financeUrl.password = 'local-dev-only-finance';
    }
    const financeDb = new TenantDatabase('finance', financeUrl.href);
    const databases = [controlDb, executionDb, governanceDb, financeDb];
    try {
        await Promise.all(databases.map(assertRuntimeDatabase));
    }
    catch (error) {
        await Promise.all(databases.map(db => db.close()));
        throw error;
    }
    const control:ControlService = new ControlService(controlDb, { dataKey: config.dataKey ?? '0'.repeat(64), allowedOrigins: config.webhookAllowedOrigins ?? ['http://127.0.0.1:4200', 'http://localhost:4200', 'http://host.docker.internal:4200'] },config.rateLimits?.clock,(tenant,e)=>execution.notificationEligibility(tenant,e)), governance = new GovernanceService(governanceDb);
    const kyc = new KycService(controlDb,{cashfree:config.cashfree,dataKey:config.kycDataKey??config.dataKey??'0'.repeat(64),legacyDataKey:config.kycLegacyDataKey,callbackSecret:config.kycCallbackSecret});
    const execution:ExecutionService = new ExecutionService(executionDb, { dataKey:config.kycDataKey??config.dataKey,provider: new SimAdapter(config.simulatorUrl ?? 'http://127.0.0.1:4101', config.simSecret ?? 'local-dev-only-sim'), authorize: (ctx, input) => control.canExecute(ctx, input), webhookSecret: config.providerWebhookSecret });
    const finance = new FinanceService(financeDb, { url: config.corexUrl ?? 'http://127.0.0.1:4102', secret: config.corexSecret ?? 'local-dev-only-corex' },undefined,ctx=>execution.financialHold(ctx));
    const verify = verifier(config.issuer, config.audience, config.jwksUrl,config.consoleBridgeKey);
    const log = config.log ?? console.info;
    @Controller()
    class ApiController {
        @All('*path')
        async handle(
        @Req()
        req: RawBodyRequest<Request>,
        @Res()
        res: Response) {
            const span = tracer.startSpan('pilot.request');
            const traceId = span.spanContext().traceId;
            res.setHeader('X-Trace-Id', traceId);
            res.once('finish', () => { span.setAttribute('http.response.status_code', res.statusCode); span.end(); });
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Zoiko-Mode', 'sandbox');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'");res.setHeader('Referrer-Policy','no-referrer');
            let ctx: RequestContext | undefined;
            let identitySubject: string | undefined;
            let status = 200;
            let result: unknown;
            let code: string | undefined;
            const path = req.path;
            try {
                if(path!=='/healthz'&&!await control.consumeRequestBudget('ten_security',req.socket.remoteAddress??'unknown',(config.rateLimits?.namespace??'sandbox-v1')+':edge',edgeLimit)){res.setHeader('Retry-After','60');throw new Problem(429,'rate_limit_exceeded','Request rate limit exceeded');}
                if(path!=='/webhooks/providers/sim'){
                  // A typed KYC bank account is not a payment-card PAN. Keep card-data rejection for every other field.
                  const body=req.body;const kycProfile=req.method==='POST'&&(/^\/v1\/merchant_applications$/.test(path)||/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/update$/.test(path))&&body?.profile&&body.profile.bank;
                  const bankReview=req.method==='POST'&&/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/documents\/kd_[a-f0-9]{32}\/field_reviews$/.test(path)&&typeof body?.fields?.account==='string'&&/^[0-9]{6,20}$/.test(body.fields.account);
                  rejectCardData(kycProfile?{...body,profile:{...body.profile,bank:{...body.profile.bank,account:'[bank-account]'}}}:bankReview?{...body,fields:{...body.fields,account:'[bank-account]'}}:body);
                }
                if (req.method === 'GET' && path === '/healthz') {
                    await Promise.all(databases.map(db => db.pool.query('SELECT 1')));
                    result = { status: 'ok', mode: 'sandbox', stage: 2 };
                }
                else if (req.method === 'GET' && path === '/openapi.json')
                    result = openApiDocument;
                else if (req.method === 'POST' && path === '/webhooks/providers/sim') {
                    result = await execution.webhook(req.rawBody?.toString('utf8') ?? '', req.get('X-Zoiko-Signature'));
                    status = 202;
                }
                else if(req.method==='POST'&&path==='/webhooks/verification/sumsub'){result=await kyc.providerCallback(req.rawBody??Buffer.alloc(0),req.get('X-Payload-Digest'),req.get('X-Payload-Digest-Alg'));status=202;}
                else if(req.method==='POST'&&path==='/webhooks/verification/mock'){result=await kyc.callback(req.rawBody?.toString('utf8')??'',req.get('X-Zoiko-Signature'));status=202;}
                else if(/^\/public\/v1\/payment_links\/pl_[a-f0-9]{32}(?:\/(redeem|confirm|authenticate|status|cancel))?$/.test(path)){const action=path.split('/')[5]??'inspect';if(req.method!==(action==='inspect'?'GET':'POST'))throw new Problem(404,'resource_not_found','Resource not found');result=await execution.publicLink(path.split('/')[4]!,req.get('X-Link-Token')??'',String(req.get('X-Request-Id')??crypto.randomUUID()),action,req.body??{});}
                else if (req.method === 'POST' && path === '/v1/payment_methods') {
                    if (!validBody('testPaymentMethod', req.body))
                        throw new Problem(400, 'invalid_request', 'Choose a documented test scenario');
                    result = await control.publicToken(req.get('X-Publishable-Key') ?? '', req.body.scenario);
                    status = 201;
                }
                else {
                    const tenant = req.get('X-Tenant-Id');
                    if (tenant && !/^ten_[a-z0-9_]{1,60}$/.test(tenant))
                        throw new Problem(400, 'invalid_tenant', 'Invalid tenant context');
                    const apiKey = req.get('X-Api-Key');
                    let actor: Actor;
                    if (apiKey)
                        actor = await control.authenticateKey(apiKey, tenant);
                    else {
                        identitySubject = await verify(req.get('Authorization'),tenant);
                        actor = await control.authenticateSubject(identitySubject, tenant);
                    }
                    ctx = { actor, traceId };
                    if(!await control.consumeRequestBudget(actor.tenantId,actor.sub,(config.rateLimits?.namespace??'sandbox-v1')+':principal',principalLimit)){res.setHeader('Retry-After','60');throw new Problem(429,'rate_limit_exceeded','Request rate limit exceeded');}
                    if(!validOperationBody(req.method,path,req.body))throw new Problem(400,'invalid_request','Request body does not match the API contract');
                    if (req.method === 'GET' && path === '/v1/me')
                        result = { subject: actor.sub, tenant_id: actor.tenantId, role: actor.role, credential: actor.credential };
                    else if(/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/investigations$/.test(path)){
                        const aid=path.split('/')[3]!;
                        if(req.method==='GET'){await kyc.investigationContext(ctx,aid);result=await governance.kycCases(ctx,aid,req.query.cursor);}
                        else if(req.method==='POST')result=await kyc.withInvestigation(ctx,aid,basis=>governance.reviewKyc(ctx!,basis,req.body,req.get('Idempotency-Key')));
                        else throw new Problem(404,'resource_not_found','Resource not found');
                    }
                    else if(req.method==='GET'&&path==='/v1/merchant_applications')result=await kyc.list(ctx);
                    else if(req.method==='POST'&&path==='/v1/merchant_applications'){result=await kyc.create(ctx,req.body,req.get('Idempotency-Key'));status=201;}
                    else if(/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}(?:\/(?:update|documents|submit|review|retry|remediate|external_consent|provider_sessions|reuse_document|ckycr_consent|capabilities))?$/.test(path)){
                        const aid=path.split('/')[3]!,action=path.split('/')[4];
                        if(req.method==='GET'&&!action)result=await kyc.get(ctx,aid);
                        else if(req.method==='POST'&&action==='capabilities')result=await kyc.decideCapability(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='reuse_document')result=await kyc.reuseDocument(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='provider_sessions')result=await kyc.startProviderSession(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='ckycr_consent')result=await kyc.ckycrConsent(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='external_consent')result=await kyc.externalConsent(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='update')result=await kyc.update(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='documents'){result=await kyc.upload(ctx,aid,req.body,req.get('Idempotency-Key'));status=201;}
                        else if(req.method==='POST'&&action==='submit'){result=await kyc.submit(ctx,aid,req.body,req.get('Idempotency-Key'));status=202;}
                        else if(req.method==='POST'&&action==='remediate')result=await kyc.remediate(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='retry')result=await kyc.retry(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else if(req.method==='POST'&&action==='review')result=await kyc.review(ctx,aid,req.body,req.get('Idempotency-Key'));
                        else throw new Problem(404,'resource_not_found','Resource not found');
                    }
                    else if(req.method==='GET'&&/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/history$/.test(path))result=await kyc.historyPage(ctx,path.split('/')[3]!,req.query);
                    else if(req.method==='GET'&&/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/provider_sessions\/ks_[a-f0-9]{32}\/launch$/.test(path))result=await kyc.providerLaunch(ctx,path.split('/')[3]!,path.split('/')[5]!);
                    else if(req.method==='POST'&&/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/documents\/kd_[a-f0-9]{32}\/field_reviews$/.test(path))result=await kyc.fieldReview(ctx,path.split('/')[3]!,path.split('/')[5]!,req.body,req.get('Idempotency-Key'));
                    else if(req.method==='GET'&&/^\/v1\/merchant_applications\/ka_[a-f0-9]{32}\/documents\/kd_[a-f0-9]{32}\/preview$/.test(path))result=await kyc.preview(ctx,path.split('/')[3]!,path.split('/')[5]!);
                    else if (req.method === 'GET' && /^\/v1\/merchants\/[^/]+$/.test(path))
                        result = await control.merchant(ctx, path.split('/')[3]!);
                    else if (req.method === 'GET' && /^\/v1\/payment_intents\/[^/]+$/.test(path))
                        result = await execution.payment(ctx, path.split('/')[3]!);
                    else if (req.method === 'GET' && path === '/v1/sandbox')
                        result = { mode: 'sandbox', livemode: false, provider: 'SIM', environment_id:'zoiko-local-sim', environment_label:'Zoiko local simulator', stripe:{connected:false,status:'NOT_INTEGRATED',live_enabled:false}, test_tokens: testTokens,scenarios:testScenarios,provider_descriptor:simulatorDescriptor, documentation: '/openapi.json' };
                    else if(req.method==='GET'&&path==='/v1/disputes')result=await execution.disputes(ctx);
                    else if(req.method==='POST'&&path==='/v1/disputes'){result=await execution.openDispute(ctx,req.body,req.get('Idempotency-Key'));status=201;}
                    else if(req.method==='GET'&&/^\/v1\/disputes\/dp_[a-f0-9]{32}$/.test(path))result=await execution.dispute(ctx,path.split('/')[3]!);
                    else if(req.method==='POST'&&/^\/v1\/disputes\/dp_[a-f0-9]{32}\/actions$/.test(path))result=await execution.actOnDispute(ctx,path.split('/')[3]!,req.body,req.get('Idempotency-Key'));
                    else if(req.method==='GET'&&path==='/v1/providers/health')result=await execution.providerHealth(ctx);
                    else if(req.method==='GET'&&path==='/v1/readiness')result={environment:'sandbox',simulated:true,live:{enabled:false,status:'NO_GO',blockers:['no_verified_live_adapter','no_authorized_live_credentials','approval_gates_incomplete','financial_oracle_is_draft','production_security_and_operations_not_verified']},provider:simulatorDescriptor};
                    else if(req.method==='GET'&&path==='/internal/v1/metrics') {control.requireHuman(ctx,['payops_analyst','payops_approver','finance','finance_approver']);const [executionMetrics,deliveryMetrics,financeMetrics,governanceMetrics]=await Promise.all([execution.metrics(ctx),control.metrics(ctx),finance.metrics(ctx),governance.metrics(ctx)]);result={environment:'sandbox',source:'database',execution:executionMetrics,delivery:deliveryMetrics,finance:financeMetrics,governance:governanceMetrics};}
                    else if(req.method==='GET'&&path==='/v1/sandbox/execution_control')result=await control.chargeControl(ctx);
                    else if(req.method==='POST'&&path==='/v1/sandbox/execution_control')result=await control.setChargeControl(ctx,req.body.enabled,req.body.reason);
                    else if (req.method === 'GET' && path === '/v1/api_keys')
                        result = await control.listKeys(ctx);
                    else if(req.method==='GET'&&path==='/v1/payment_links')result=await execution.links(ctx);
                    else if(req.method==='POST'&&path==='/v1/payment_links')result=await execution.createLink(ctx,req.body,req.get('Idempotency-Key'));
                    else if(req.method==='GET'&&/^\/v1\/payment_links\/pl_[a-f0-9]{32}$/.test(path))result=await execution.link(ctx,path.split('/')[3]!);
                    else if(req.method==='POST'&&/^\/v1\/payment_links\/pl_[a-f0-9]{32}\/actions$/.test(path))result=await execution.actLink(ctx,path.split('/')[3]!,req.body,req.get('Idempotency-Key'));
                    else if(req.method==='GET'&&path==='/v1/payment_summary')result=await execution.summary(ctx,req.query);
                    else if(req.method==='GET'&&path==='/v1/payment_merchants')result=await control.paymentMerchants(ctx);
                    else if(req.method==='GET'&&/^\/v1\/payment_intents\/[^/]+\/(inspection|technical)$/.test(path)){
                        const technical=path.endsWith('/technical');
                        if(technical&&!canReadTransactionTechnical(actor.role))throw new Problem(403,'technical_data_forbidden','Separate payments.technical.read permission is required');
                        const payment=path.split('/')[3]!,detail=await execution.inspection(ctx,payment);
                        const inspected={...detail,ledger:await finance.paymentJournals(ctx,payment,detail.attempts.map(a=>({operation_id:String(a.operation_id),kind:String(a.kind)}))),deliveries:await control.paymentDeliveries(ctx,payment),settlement:await finance.settlement(ctx,payment,await execution.settlementFacts(ctx) as unknown as SettlementFact[])};
                        result=technical?{...technicalTransaction(inspected),technical_permission:'payments.technical.read'}:businessTransaction(inspected);
                    }
                    else if(req.method==='GET'&&path==='/v1/routing_policies')result=await execution.routing(ctx);
                    else if(req.method==='POST'&&path==='/v1/routing_policies')result=await execution.createRouting(ctx,req.body,req.get('Idempotency-Key'));
                    else if(req.method==='POST'&&path==='/v1/routing_policies/test')result=await execution.testRouting(ctx,req.body);
                    else if(req.method==='POST'&&/^\/v1\/routing_policies\/rp_[a-f0-9]{32}\/actions$/.test(path))result=await execution.actRouting(ctx,path.split('/')[3]!,req.body,req.get('Idempotency-Key'));
                    else if (req.method === 'GET' && path === '/v1/payment_intents')
                        result = await execution.list(ctx,req.query);
                    else if (req.method === 'POST' && path === '/v1/payment_intents') {
                        if (!validBody('createPayment', req.body))
                            throw new Problem(400, 'invalid_request', 'Invalid payment intent fields');
                        result = await execution.create(ctx, req.body, req.get('Idempotency-Key'));
                        status = 201;
                    }
                    else if (req.method === 'POST' && /^\/v1\/payment_intents\/[^/]+\/confirm$/.test(path)) {
                        if (!validBody('confirmPayment', req.body))
                            throw new Problem(400, 'invalid_request', 'Confirm accepts an empty JSON object');
                        result = await execution.confirm(ctx, path.split('/')[3]!, req.get('Idempotency-Key'));
                        status = 202;
                    }
                    else if (req.method === 'POST' && /^\/v1\/payment_intents\/[^/]+\/cancel$/.test(path)) {
                        if (!validBody('cancelPayment', req.body))
                            throw new Problem(400, 'invalid_request', 'Cancel accepts an empty JSON object');
                        result = await execution.cancel(ctx, path.split('/')[3]!, req.get('Idempotency-Key'));
                    }
                    else if (req.method === 'GET' && /^\/v1\/payment_intents\/[^/]+\/timeline$/.test(path))
                        result = await execution.timeline(ctx, path.split('/')[3]!);
                    else if (req.method === 'GET' && /^\/v1\/payment_intents\/[^/]+\/settlement$/.test(path)) {
                        await execution.payment(ctx, path.split('/')[3]!);
                        result = await finance.settlement(ctx, path.split('/')[3]!, await execution.settlementFacts(ctx) as unknown as SettlementFact[]);
                    }
                    else if(req.method==='GET'&&path==='/v1/refunds')result=await execution.refunds(ctx);
                    else if(req.method==='POST'&&/^\/v1\/refund_requests\/rr_[a-f0-9]{32}\/actions$/.test(path))result=await execution.actRefund(ctx,path.split('/')[3]!,req.body,req.get('Idempotency-Key'));
                    else if (req.method === 'POST' && path === '/v1/refunds') {
                        if (!validBody('createRefund', req.body))
                            throw new Problem(400, 'invalid_request', 'Invalid refund fields');
                        result = await execution.createRefund(ctx, req.body, req.get('Idempotency-Key'));
                        status = 202;
                    }
                    else if (req.method === 'GET' && /^\/v1\/refunds\/[^/]+$/.test(path))
                        result = await execution.refund(ctx, path.split('/')[3]!);
                    else if (req.method === 'GET' && path === '/v1/events')
                        result = await execution.events(ctx);
                    else if(['GET','POST'].includes(req.method??'')&&/^\/v1\/operations\/op_[a-f0-9]{32}\/recovery_resolution$/.test(path))result=await execution.recoveryResolution(ctx,path.split('/')[3]!,req.method==='POST'?(req.body??null):undefined,req.get('Idempotency-Key'));
                    else if(req.method==='POST'&&/^\/v1\/operations\/op_[a-f0-9]{32}\/recover$/.test(path))result=await execution.recover(ctx,path.split('/')[3]!,req.body,req.get('Idempotency-Key'));
                    else if (req.method === 'GET' && /^\/v1\/operations\/[^/]+$/.test(path))
                        result = await execution.operation(ctx, path.split('/')[3]!);
                    else if (req.method === 'POST' && /^\/v1\/payment_intents\/[^/]+\/complete_authentication$/.test(path)) {
                        if (!validBody('completeAuthentication', req.body))
                            throw new Problem(400, 'invalid_request', 'Authentication accepts an empty object');
                        result = await execution.completeAuthentication(ctx, path.split('/')[3]!, req.get('Idempotency-Key'));
                    }
                    else if (req.method === 'POST' && path === '/v1/webhook_endpoints') {
                        if (!validBody('createWebhook', req.body))
                            throw new Problem(400, 'invalid_request', 'Provide a local webhook URL');
                        result = await control.createWebhook(ctx, req.body.url);
                        status = 201;
                    }
                    else if (req.method === 'GET' && path === '/v1/webhook_deliveries')
                        result = await control.webhookDeliveries(ctx);
                    else if (req.method === 'GET' && path === '/v1/finance/sandbox_files')
                        result = await finance.syntheticFiles(ctx, await execution.settlementFacts(ctx) as unknown as SettlementFact[]);
                    else if (req.method === 'GET' && path === '/v1/finance/journals')
                        result = await finance.journals(ctx);
                    else if (req.method === 'POST' && path === '/v1/finance/reconcile')
                        result = await finance.reconcile(ctx, await execution.settlementFacts(ctx) as unknown as SettlementFact[]);
                    else if (req.method === 'GET' && path === '/v1/finance/balances')
                        result = await finance.balances(ctx);
                    else if (req.method === 'GET' && path === '/v1/finance/exceptions')
                        result = await finance.exceptions(ctx);
                    else if(req.method==='GET'&&path==='/v1/finance/corrections')result=await finance.corrections(ctx);
                    else if (req.method === 'POST' && path === '/v1/finance/corrections') {
                        if (!validBody('proposeCorrection', req.body))
                            throw new Problem(400, 'invalid_request', 'Provide a journal and reason');
                        result = await finance.proposeCorrection(ctx, req.body.journal_id, req.body.reason);
                        status = 201;
                    }
                    else if (req.method === 'POST' && /^\/v1\/finance\/corrections\/[^/]+\/approve$/.test(path))
                        result = await finance.approveCorrection(ctx, path.split('/')[4]!);
                    else if(req.method==='POST'&&/^\/v1\/finance\/exceptions\/[^/]+\/claim$/.test(path))result=await finance.assignException(ctx,path.split('/')[4]!);
                    else if (req.method === 'POST' && /^\/v1\/finance\/exceptions\/[^/]+\/resolve$/.test(path)) {
                        if (!validBody('resolveException', req.body))
                            throw new Problem(400, 'invalid_request', 'Provide a resolution');
                        result = await finance.resolveException(ctx, path.split('/')[4]!, req.body.resolution);
                    }
                    else if (req.method === 'POST' && path === '/v1/finance/imports') {
                        if (!validBody('financeImport', req.body))
                            throw new Problem(400, 'invalid_request', 'Provide a supported import kind and lines');
                        result = await finance.importFile(ctx, req.body, await execution.settlementFacts(ctx) as unknown as SettlementFact[]);
                        status = 201;
                    }
                    else if (req.method === 'POST' && path === '/v1/finance/corex_batches') {
                        result = await finance.createBatch(ctx,req.body.business_date);
                        status = 201;
                    }
                    else if (req.method === 'POST' && /^\/v1\/finance\/corex_batches\/[^/]+\/approve$/.test(path))
                        result = await finance.approveBatch(ctx, path.split('/')[4]!);
                    else if (req.method === 'POST' && /^\/v1\/finance\/corex_batches\/[^/]+\/send$/.test(path))
                        result = await finance.sendBatch(ctx, path.split('/')[4]!);
                    else if (req.method === 'GET' && path === '/v1/cases')
                        result = await governance.cases(ctx);
                    else if (req.method === 'POST' && /^\/v1\/cases\/[^/]+\/resolve$/.test(path)) {
                        if (!validBody('resolveCase', req.body))
                            throw new Problem(400, 'invalid_request', 'Provide a resolution note');
                        result = await governance.resolveCase(ctx, path.split('/')[3]!, req.body.resolution);
                    }
                    else if (req.method === 'POST' && path === '/v1/api_keys') {
                        if (!validBody('createKey', req.body) || !req.body.label.trim())
                            throw new Problem(400, 'invalid_request', 'Provide a label of 1–100 characters');
                        result = await control.createKey(ctx, { label: req.body.label, mode: req.body.mode });
                        status = 201;
                    }
                    else if (req.method === 'DELETE' && /^\/v1\/api_keys\/[^/]+$/.test(path))
                        result = await control.revokeKey(ctx, path.split('/')[3]!);
                    else if (req.method === 'POST' && path === '/internal/can_execute') {
                        control.requireHuman(ctx, ['merchant_admin', 'merchant_developer', 'payops_analyst']);
                        if (!validBody('canExecute', req.body))
                            throw new Problem(400, 'invalid_request', 'Eligibility fields must be strings');
                        result = await control.canExecute(ctx, req.body);
                    }
                    else if (req.method === 'GET' && path === '/internal/audit') {
                        control.requireHuman(ctx, ['finance', 'finance_approver', 'payops_approver']);
                        result = { items: await governance.auditRows(actor.tenantId) };
                    }
                    else
                        throw new Problem(404, 'route_not_found', 'Route not found');
                }
            }
            catch (error) {
                const problem = error instanceof Problem ? error : new Problem(503, 'service_unavailable', 'Service temporarily unavailable');
                status = problem.status;
                code = problem.code;
                result = { type: `urn:zoikopay:problem:${code}`, title: problem.message, status, trace_id: traceId };
            }
            if (path !== '/healthz') {
                try {
                    await governance.audit({ tenantId: ctx?.actor.tenantId ?? 'ten_security', actor: ctx?.actor.sub ?? identitySubject ?? 'unauthenticated', action: req.method, resource: path.slice(0, 250), outcome: status < 400 ? 'ALLOWED' : 'DENIED', traceId, code });
                }
                catch {
                    status = 503;
                    result = { type: 'urn:zoikopay:problem:audit_unavailable', title: 'Audit recording unavailable', status, trace_id: traceId };
                }
            }
            log(JSON.stringify({ trace_id: traceId, method: req.method, status, code }));
            // Command replies must not become an alternate route to technical data.
            // This projects the response only; command execution and persistence are unchanged.
            if(status<400&&ctx&&transactionReadPath(path)){
                if(!canReadTransactionTechnical(ctx.actor.role))result=businessTransaction(result);
                else result=technicalTransaction(result);
            }
            if(isMerchantRole(ctx?.actor.role)){
                if(path.startsWith('/v1/merchant_applications'))result=merchantKycView(result);
                if(result&&typeof result==='object'&&(result as {decision?:string}).decision==='DENY'&&/risk|screening|sanction|investigat|duplicate_identity|escalat|enhanced_approval/i.test(String((result as {reason?:string}).reason)))result={...(result as object),reason:'merchant_processing_restricted'};
                if(status>=400)result=merchantProblem(result);
            }
            res.status(status).json(result);
        }
    }
    @Module({ controllers: [ApiController] })
    class AppModule {
    }
    @Catch()
    class RequestErrorFilter implements ExceptionFilter {
        async catch(error: unknown, host: ArgumentsHost) {
            const request = host.switchToHttp().getRequest<RawBodyRequest<Request>>(), response = host.switchToHttp().getResponse<Response>();
            if (response.headersSent)
                return;
            const span = tracer.startSpan('pilot.rejected_request'), traceId = span.spanContext().traceId;
            let status = error instanceof HttpException ? error.getStatus() : 503;
            if (request.path === '/webhooks/providers/sim')
                try {
                    await execution.webhook(request.rawBody?.toString('utf8') ?? '', request.get('X-Zoiko-Signature'));
                }
                catch { /* Invalid bytes are retained only by hash. */ }
            try {
                await governance.audit({ tenantId: 'ten_security', actor: 'unauthenticated', action: request.method, resource: request.path.slice(0, 250), outcome: 'DENIED', traceId, code: 'invalid_http_request' });
            }
            catch {
                status = 503;
            }
            log(JSON.stringify({ trace_id: traceId, method: request.method, status, code: 'invalid_http_request' }));
            response.setHeader('X-Trace-Id', traceId);
            response.setHeader('X-Zoiko-Mode', 'sandbox');
            response.status(status).json({ type: 'urn:zoikopay:problem:invalid_http_request', title: status >= 500 ? 'Service temporarily unavailable' : 'Invalid HTTP request', status, trace_id: traceId });
            span.end();
        }
    }
    const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false, rawBody: true });
    app.useBodyParser('json',{limit:'3mb'});
    app.useGlobalFilters(new RequestErrorFilter());
    app.enableCors({ origin: ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3000'], credentials: false, exposedHeaders: ['X-Trace-Id', 'X-Zoiko-Mode'] });
    return { app, control, kyc, execution, finance, governance, databases, async close() { await app.close(); await Promise.all(databases.map(db => db.close())); }, async relay(tenantId: string) {
            // D1 owns its SQL; delivery uses only D4's public interface. Inbox makes replay harmless.
            const deliver = async (e: import('@zoiko/shared-kernel').DomainEvent) => { await governance.acceptEvent(e); await finance.acceptEvent(e); await control.queueEvent(e); };
            return await control.relay(tenantId, deliver) + await execution.relay(tenantId, deliver);
        } };
}
