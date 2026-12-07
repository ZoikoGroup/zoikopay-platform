import {financeControlLock,businessDate,assertExportEligible} from './export-policy.js';
import { TenantDatabase, sql, id, Problem, notFound, canonical, hash, rejectCardData, type Database, type DomainEvent, type RequestContext, type Clock, systemClock } from '@zoiko/shared-kernel';
export interface SettlementFact {
    operation_id: string;
    intent_id: string;
    kind: string;
    amount_minor: string;
    currency: string;
    provider_attempt_ref: string;
}
interface SettlementLine {
    provider_attempt_ref: string;
    kind: 'CHARGE' | 'REFUND';
    gross_minor: string;
    fee_minor: string;
    net_minor: string;
    currency: string;
    payout_batch_id: string;
    value_date: string;
}
interface BankLine {
    amount_minor: string;
    currency: string;
    reference: string;
    value_date: string;
}
export class FinanceService {
    async metrics(ctx:RequestContext) {if(ctx.actor.credential!=='oidc'||!['payops_analyst','payops_approver','finance','finance_approver'].includes(ctx.actor.role))throw new Problem(403,'forbidden','Operator metrics permission required');return this.db.tenant(ctx.actor.tenantId,async tx=>({exceptions:(await tx.execute(sql`SELECT status,blocking,count(*)::text AS count FROM finance.recon_exceptions GROUP BY status,blocking ORDER BY status,blocking`)).rows,exports:(await tx.execute(sql`SELECT status,count(*)::text AS count FROM finance.corex_batches GROUP BY status ORDER BY status`)).rows}));}

    constructor(private readonly db: TenantDatabase, private readonly corex?: {
        url: string;
        secret: string;
    },private readonly clock:Clock=systemClock,private readonly executionHold?:(ctx:RequestContext)=>Promise<boolean>) { }
    private async checkExecution(ctx:RequestContext){if(this.executionHold&&await this.executionHold(ctx))throw new Problem(409,"execution_evidence_hold","Unresolved payment evidence prevents export");}
    private permission(ctx: RequestContext, approve = false) { if (ctx.actor.credential !== 'oidc' || !(approve ? ['finance_approver'] : ['finance', 'finance_approver']).includes(ctx.actor.role))
        throw new Problem(403, 'forbidden', 'Finance permission is required'); }
    private readPermission(ctx:RequestContext){if(ctx.actor.credential!=='oidc'||!['finance','finance_approver','merchant_finance'].includes(ctx.actor.role))throw new Problem(403,'forbidden','Finance read permission is required');}
    private async post(tx: Database, tenant: string, input: {
        effect: string;
        sourceType: string;
        sourceId: string;
        trace: string;
        amount: string;
        debit: string;
        credit: string;
    }) {
        if (BigInt(input.amount) <= 0n)
            return null;
        const journal = id('jn');
        const inserted = await tx.execute(sql `INSERT INTO finance.journals(id,tenant_id,effect_key,source_type,source_id,trace_id) VALUES(${journal},${tenant},${input.effect},${input.sourceType},${input.sourceId},${input.trace}) ON CONFLICT(tenant_id,effect_key) DO NOTHING RETURNING id`);
        if (!inserted.rows.length)
            return (await tx.execute(sql `SELECT id FROM finance.journals WHERE effect_key=${input.effect}`)).rows[0]!.id;
        for (const [direction, account] of [['DEBIT', input.debit], ['CREDIT', input.credit]])
            await tx.execute(sql `INSERT INTO finance.journal_entries(id,tenant_id,journal_id,account_code,direction,amount_minor,currency) VALUES(${id('je')},${tenant},${journal},${account},${direction},${input.amount}::bigint,'USD')`);
        return journal;
    }
    async acceptEvent(e: DomainEvent) {
        if(['sandbox.operation.conflict.v1','sandbox.operation.unresolved.v1'].includes(e.event_type)){
          await this.db.tenant(e.tenant_id,async tx=>{await financeControlLock(tx,e.tenant_id);await tx.execute(sql`INSERT INTO finance.execution_holds(tenant_id,resource,reason,event_id) VALUES(${e.tenant_id},${e.aggregate_id},${e.event_type},${e.event_id}) ON CONFLICT DO NOTHING`);});return;
        }
        if (!['payment.capture.confirmed.v1', 'sandbox.refund.confirmed.v1'].includes(e.event_type))
            return;
        const p = e.payload;
        if (p.livemode !== false || p.currency !== 'USD' || typeof p.amount_minor !== 'string' || !/^\d{1,15}$/.test(p.amount_minor) || typeof p.operation_id !== 'string' || typeof p.evidence_id !== 'string')
            throw new Error('Invalid sandbox economic fact');
        return this.db.tenant(e.tenant_id, async (tx) => {
            const seen = await tx.execute(sql `INSERT INTO finance.inbox(tenant_id,event_id) VALUES(${e.tenant_id},${e.event_id}) ON CONFLICT DO NOTHING RETURNING event_id`);
            if (!seen.rows.length)
                return;
            const refund = e.event_type === 'sandbox.refund.confirmed.v1';
            const journal=await this.post(tx, e.tenant_id, { effect: (refund ? 'refund:' : 'capture:') + p.operation_id, sourceType: 'PROVIDER_EVIDENCE', sourceId: p.evidence_id as string, trace: e.trace_id, amount: p.amount_minor as string, debit: refund ? '2100' : '1100', credit: refund ? '1100' : '2100' });
            if(journal&&typeof p.payment_intent==='string')await tx.execute(sql`INSERT INTO finance.journal_links(tenant_id,journal_id,operation_id,payment_intent_id,event_id,trace_id) VALUES(${e.tenant_id},${journal},${p.operation_id},${p.payment_intent},${e.event_id},${e.trace_id}) ON CONFLICT DO NOTHING`);
        });
    }
    async syntheticFiles(ctx: RequestContext, facts: SettlementFact[]) {
        this.readPermission(ctx);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            const known = (await tx.execute(sql `SELECT left_ref FROM finance.matches WHERE level='PSP'`)).rows.map(r => String(r.left_ref));
            const pending = facts.filter(f => !known.includes(f.provider_attempt_ref));
            if (!pending.length)
                throw new Problem(409, 'nothing_to_reconcile', 'No unmatched economic facts');
            const batch = id('payout'), date = new Date().toISOString().slice(0, 10);
            let total = 0n;
            const lines = pending.map(f => { const net = (f.kind === 'REFUND' ? -1n : 1n) * BigInt(f.amount_minor); total += net; return { provider_attempt_ref: f.provider_attempt_ref, kind: f.kind, gross_minor: f.amount_minor, fee_minor: '0', net_minor: net.toString(), currency: f.currency, payout_batch_id: batch, value_date: date }; });
            if (total <= 0n)
                throw new Problem(409, 'nonpositive_payout', 'This synthetic report needs a positive net credit');
            return { livemode: false, settlement: { kind: 'PSP_SETTLEMENT', lines }, bank: { kind: 'BANK_STATEMENT', lines: [{ amount_minor: total.toString(), currency: 'USD', reference: batch, value_date: date }] } };
        });
    }
    /** Read-only relationship recovery for journals posted before journal_links existed.
     * Execution supplies only operations read from this tenant's persisted payment.
     * No journal, entry or relationship row is written or reposted here.
     */
    async paymentJournals(ctx:RequestContext,payment:string,operations:{operation_id:string;kind:string}[]=[]){
        const expected=operations.filter(o=>/^op_[a-f0-9]{32}$/.test(o.operation_id)&&['CHARGE','REFUND'].includes(o.kind)).map(o=>({operation_id:o.operation_id,effect_key:(o.kind==='CHARGE'?'capture:':'refund:')+o.operation_id}));
        return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`WITH RECURSIVE related AS (
          SELECT journal_id,operation_id,event_id,'PERSISTED_LINK'::text AS relationship_source FROM finance.journal_links WHERE payment_intent_id=${payment}
          UNION
          SELECT j.id,x.operation_id,NULL::text,'HISTORICAL_EFFECT_KEY'::text FROM finance.journals j
          JOIN jsonb_to_recordset(${JSON.stringify(expected)}::jsonb) AS x(operation_id text,effect_key text) ON j.effect_key=x.effect_key
          WHERE j.source_type='PROVIDER_EVIDENCE' AND NOT EXISTS(SELECT 1 FROM finance.journal_links l WHERE l.journal_id=j.id)
          UNION
          SELECT j.id,r.operation_id,r.event_id,r.relationship_source FROM finance.journals j JOIN related r ON j.corrects_journal_id=r.journal_id
        ) SELECT j.id,j.source_type,j.source_id,j.corrects_journal_id,j.posted_at,l.operation_id,l.event_id,l.relationship_source,e.account_code,e.direction,e.amount_minor::text,e.currency FROM related l JOIN finance.journals j ON j.id=l.journal_id JOIN finance.journal_entries e ON e.journal_id=j.id ORDER BY j.posted_at,j.id,e.direction`)).rows,oracle_status:'DRAFT_SANDBOX'}));
    }
    async corrections(ctx:RequestContext){this.readPermission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>({items:(await tx.execute(sql`SELECT id,journal_id,reason,status,created_by,approved_by,reversal_journal_id FROM finance.corrections ORDER BY id DESC LIMIT 100`)).rows,scope:'LATEST_100',livemode:false}));}
    async journals(ctx: RequestContext) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ livemode: false, oracle_status: 'DRAFT_SANDBOX', items: (await tx.execute(sql `SELECT j.id,j.effect_key,j.source_type,j.source_id,j.trace_id,j.approval_status,j.posted_at,jsonb_agg(jsonb_build_object('account',e.account_code,'direction',e.direction,'amount_minor',e.amount_minor::text,'currency',e.currency) ORDER BY e.direction,e.account_code) AS entries FROM finance.journals j JOIN finance.journal_entries e ON e.journal_id=j.id GROUP BY j.id ORDER BY j.posted_at DESC LIMIT 100`)).rows })); }
    async balances(ctx: RequestContext) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ livemode: false, oracle_status: 'DRAFT_SANDBOX', items: (await tx.execute(sql `SELECT a.code,a.name,a.currency,COALESCE(sum(CASE e.direction WHEN 'DEBIT' THEN e.amount_minor ELSE -e.amount_minor END),0)::text AS debit_balance_minor FROM finance.ledger_accounts a LEFT JOIN finance.journal_entries e ON e.account_code=a.code GROUP BY a.code ORDER BY a.code`)).rows })); }
    async importFile(ctx: RequestContext, input: {
        kind: 'PSP_SETTLEMENT' | 'BANK_STATEMENT';
        lines: unknown[];
    }, facts: SettlementFact[]) {
        this.permission(ctx);
        rejectCardData(input);
        const raw = canonical(input);
        if (raw.length > 100000 || input.lines.length > 100)
            throw new Problem(400, 'file_too_large', 'Sandbox imports support at most 100 lines');
        const tenant = ctx.actor.tenantId, digest = hash(raw);
        return this.db.tenant(tenant, async (tx) => {
            await financeControlLock(tx,tenant);
            const prior = (await tx.execute(sql `SELECT id FROM finance.import_files WHERE kind=${input.kind} AND sha256=${digest}`)).rows[0];
            if (prior)
                return { id: prior.id, duplicate: true };
            const fileId = id('file');
            await tx.execute(sql `INSERT INTO finance.import_files(id,tenant_id,kind,sha256,raw) VALUES(${fileId},${tenant},${input.kind},${digest},${raw})`);
            const exception=(type:string,refs:unknown)=>this.raiseException(tx,ctx,type,refs);
            if (input.kind === 'PSP_SETTLEMENT') {
                const supplied = new Set<string>();
                for (const value of input.lines) {
                    const line = value as SettlementLine;
                    this.validateLine(line, ['provider_attempt_ref', 'kind', 'gross_minor', 'fee_minor', 'net_minor', 'currency', 'payout_batch_id', 'value_date']);
                    if (!['CHARGE', 'REFUND'].includes(line.kind) || !this.amount(line.gross_minor) || !this.amount(line.fee_minor) || !this.amount(line.net_minor, true) || line.currency !== 'USD' || !this.date(line.value_date))
                        throw new Problem(400, 'invalid_line', 'Invalid settlement line');
                    const fact = facts.find(f => f.provider_attempt_ref === line.provider_attempt_ref);
                    const duplicate = supplied.has(line.provider_attempt_ref) || (await tx.execute(sql `SELECT id FROM finance.matches WHERE level='PSP' AND left_ref=${line.provider_attempt_ref}`)).rows.length > 0;
                    supplied.add(line.provider_attempt_ref);
                    if (duplicate) {
                        await exception('DUPLICATE', { file_id: fileId, provider_attempt_ref: line.provider_attempt_ref });
                        continue;
                    }
                    if ((await tx.execute(sql `SELECT id FROM finance.journals WHERE effect_key=${'payout:' + line.payout_batch_id}`)).rows.length) {
                        await exception('BATCH_MANIFEST_CHANGED', { file_id: fileId, batch_id: line.payout_batch_id, provider_attempt_ref: line.provider_attempt_ref });
                        continue;
                    }
                    const expected = (line.kind === 'REFUND' ? -BigInt(line.gross_minor) : BigInt(line.gross_minor)) - BigInt(line.fee_minor);
                    const ledger = Boolean(fact && (await tx.execute(sql `SELECT id FROM finance.journals WHERE effect_key=${(fact.kind === 'REFUND' ? 'refund:' : 'capture:') + fact.operation_id}`)).rows.length);
                    const matched = Boolean(ledger && fact && fact.kind === line.kind && fact.amount_minor === line.gross_minor && fact.currency === line.currency && expected === BigInt(line.net_minor));
                    const lineId = id('sl');
                    await tx.execute(sql `INSERT INTO finance.settlement_lines(id,tenant_id,file_id,operation_id,intent_id,provider_attempt_ref,kind,gross_minor,fee_minor,net_minor,currency,payout_batch_id,value_date,matched) VALUES(${lineId},${tenant},${fileId},${fact?.operation_id ?? null},${fact?.intent_id ?? null},${line.provider_attempt_ref},${line.kind},${line.gross_minor}::bigint,${line.fee_minor}::bigint,${line.net_minor}::bigint,${line.currency},${line.payout_batch_id},${line.value_date}::date,${matched})`);
                    if (matched) {
                        await tx.execute(sql `INSERT INTO finance.matches(id,tenant_id,level,left_ref,right_ref) VALUES(${id('match')},${tenant},'PSP',${line.provider_attempt_ref},${lineId})`);
                        await this.post(tx, tenant, { effect: 'psp_fee:' + lineId, sourceType: 'SETTLEMENT_LINE', sourceId: lineId, trace: ctx.traceId, amount: line.fee_minor, debit: '5100', credit: '1100' });
                    }
                    else
                        await exception(!fact ? 'UNKNOWN_PAYMENT' : !ledger ? 'JOURNAL_MISSING' : 'AMOUNT_MISMATCH', { line_id: lineId, provider_attempt_ref: line.provider_attempt_ref });
                }
                // An import is a complete synthetic report for the currently supplied facts.
                for (const fact of facts)
                    if (!supplied.has(fact.provider_attempt_ref) && !(await tx.execute(sql `SELECT id FROM finance.settlement_lines WHERE provider_attempt_ref=${fact.provider_attempt_ref}`)).rows.length)
                        await exception('MISSING_LINE', { operation_id: fact.operation_id, provider_attempt_ref: fact.provider_attempt_ref });
            }
            else {
                for (const value of input.lines) {
                    const line = value as BankLine;
                    this.validateLine(line, ['amount_minor', 'currency', 'reference', 'value_date']);
                    if (!this.amount(line.amount_minor) || BigInt(line.amount_minor) <= 0n || line.currency !== 'USD' || !this.date(line.value_date))
                        throw new Problem(400, 'invalid_line', 'Invalid bank line');
                    const inserted = await tx.execute(sql `INSERT INTO finance.bank_lines(id,tenant_id,file_id,amount_minor,currency,reference,value_date) VALUES(${id('bl')},${tenant},${fileId},${line.amount_minor}::bigint,${line.currency},${line.reference},${line.value_date}::date) ON CONFLICT DO NOTHING RETURNING id`);
                    if (!inserted.rows.length)
                        await exception('DUPLICATE_BANK_LINE', { reference: line.reference });
                }
            }
            await this.matchBank(tx, ctx, exception);
            return { id: fileId, duplicate: false, livemode: false };
        });
    }
    private validateLine(value: unknown, fields: string[]) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== [...fields].sort().join(',') || Object.values(value).some(v => typeof v !== 'string' || v.length > 120))
        throw new Problem(400, 'invalid_line', 'Import fields must exactly match the documented schema'); }
    private amount(value: string, signed = false) { return typeof value === 'string' && (signed ? /^-?\d{1,15}$/ : /^\d{1,15}$/).test(value); }
    private date(value: string) { return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value); }
    async reconcile(ctx: RequestContext, facts: SettlementFact[]) {
        this.permission(ctx);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            await financeControlLock(tx,ctx.actor.tenantId);
            const lines = (await tx.execute(sql `SELECT id,provider_attempt_ref,kind,gross_minor::text,fee_minor::text,net_minor::text,currency,payout_batch_id FROM finance.settlement_lines s WHERE s.intent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM finance.matches m WHERE m.level='PSP' AND m.left_ref=s.provider_attempt_ref) ORDER BY id`)).rows;
            for (const line of lines) {
                const fact = facts.find(f => f.provider_attempt_ref === line.provider_attempt_ref);
                if (!fact || fact.amount_minor !== line.gross_minor || fact.currency !== line.currency || fact.kind !== line.kind)
                    continue;
                const net = (fact.kind === 'REFUND' ? -1n : 1n) * BigInt(fact.amount_minor) - BigInt(String(line.fee_minor));
                if (net.toString() !== line.net_minor)
                    continue;
                if (!(await tx.execute(sql `SELECT id FROM finance.journals WHERE effect_key=${(fact.kind === 'REFUND' ? 'refund:' : 'capture:') + fact.operation_id}`)).rows.length)
                    continue;
                if ((await tx.execute(sql `SELECT id FROM finance.journals WHERE effect_key=${'payout:' + String(line.payout_batch_id)}`)).rows.length)
                    continue;
                const inserted = await tx.execute(sql `INSERT INTO finance.matches(id,tenant_id,level,left_ref,right_ref) VALUES(${id('match')},${ctx.actor.tenantId},'PSP',${line.provider_attempt_ref},${line.id}) ON CONFLICT DO NOTHING RETURNING id`);
                if (inserted.rows.length)
                    await this.post(tx, ctx.actor.tenantId, { effect: 'psp_fee:' + String(line.id), sourceType: 'SETTLEMENT_LINE', sourceId: String(line.id), trace: ctx.traceId, amount: String(line.fee_minor), debit: '5100', credit: '1100' });
            }
            await this.matchBank(tx,ctx,(type,refs)=>this.raiseException(tx,ctx,type,refs));
            return { status: 'COMPLETE', livemode: false };
        });
    }
    private async history(tx:Database,ctx:RequestContext,caseId:string,action:string,reason:string,actor=ctx.actor.sub) {
        await tx.execute(sql`INSERT INTO finance.exception_history(id,tenant_id,exception_id,action,actor,reason,trace_id) VALUES(${id('eh')},${ctx.actor.tenantId},${caseId},${action},${actor},${reason},${ctx.traceId})`);
    }
    private async raiseException(tx:Database,ctx:RequestContext,type:string,refs:unknown):Promise<void> {
        const key=hash(type+':'+canonical(refs));
        const old=(await tx.execute(sql`SELECT id FROM finance.recon_exceptions WHERE type=${type} AND refs=${JSON.stringify(refs)}::jsonb AND status<>'RESOLVED' LIMIT 1`)).rows[0];if(old)return;
        const caseId=id('ex'),blocking=!['DUPLICATE','DUPLICATE_BANK_LINE'].includes(type);
        const inserted=await tx.execute(sql`INSERT INTO finance.recon_exceptions(id,tenant_id,type,refs,owner,exception_key,blocking) VALUES(${caseId},${ctx.actor.tenantId},${type},${JSON.stringify(refs)}::jsonb,'queue:finance',${key},${blocking}) ON CONFLICT DO NOTHING RETURNING id`);
        if(inserted.rows.length)await this.history(tx,ctx,caseId,'OPENED',type,'system:reconciliation');
    }
    private async closeBankCases(tx:Database,ctx:RequestContext,batch:string,evidence:string) {
        const rows=(await tx.execute(sql`UPDATE finance.recon_exceptions SET status='RESOLVED',owner=COALESCE(owner,'queue:finance'),resolution=${'Verified bank match '+evidence} WHERE status<>'RESOLVED' AND type IN ('MISSING_BANK_RECEIPT','LATE_SETTLEMENT') AND refs->>'batch_id'=${batch} RETURNING id`)).rows;
        for(const row of rows)await this.history(tx,ctx,String(row.id),'EVIDENCE_RESOLVED','Verified bank match '+evidence,'system:reconciliation');
    }
    async assignException(ctx:RequestContext,exceptionId:string) {
        this.permission(ctx);return this.db.tenant(ctx.actor.tenantId,async tx=>{
            await financeControlLock(tx,ctx.actor.tenantId);
            const row=(await tx.execute(sql`UPDATE finance.recon_exceptions SET owner=${ctx.actor.sub},status='INVESTIGATING' WHERE id=${exceptionId} AND status<>'RESOLVED' RETURNING id`)).rows[0];if(!row)throw notFound();
            await this.history(tx,ctx,exceptionId,'ASSIGNED','Claimed by authenticated Finance user');return {id:exceptionId,owner:ctx.actor.sub,status:'INVESTIGATING'};
        });
    }
    private async matchBank(tx: Database, ctx: RequestContext, exception: (type: string, refs: unknown) => Promise<void>) {
        const tenant = ctx.actor.tenantId;
        const batches = (await tx.execute(sql `SELECT s.payout_batch_id,s.currency,sum(s.net_minor)::text AS net,bool_and(true) AS valid,max(s.value_date)::text AS value_date FROM finance.settlement_lines s JOIN finance.matches m ON m.right_ref=s.id AND m.level='PSP' GROUP BY s.payout_batch_id,s.currency`)).rows;
        for (const batch of batches) {
            if (!batch.valid || BigInt(String(batch.net)) <= 0n)
                continue;
            const batchId = String(batch.payout_batch_id);
            await this.post(tx, tenant, { effect: 'payout:' + batchId, sourceType: 'PSP_PAYOUT', sourceId: batchId, trace: ctx.traceId, amount: String(batch.net), debit: '1200', credit: '1100' });
            const old = (await tx.execute(sql `SELECT id FROM finance.matches WHERE level='BANK' AND left_ref=${batchId}`)).rows[0];
            if(old){await this.closeBankCases(tx,ctx,batchId,String(old.id));continue;}
            const candidates = (await tx.execute(sql `SELECT id,amount_minor::text,value_date::text FROM finance.bank_lines WHERE reference=${batchId} AND currency=${batch.currency}`)).rows;
            const match = candidates.find(row => String(row.amount_minor) === String(batch.net) && this.businessDays(String(batch.value_date), String(row.value_date)) <= 3);
            if (match) {
                await tx.execute(sql `INSERT INTO finance.matches(id,tenant_id,level,left_ref,right_ref) VALUES(${id('match')},${tenant},'BANK',${batchId},${match.id})`);
                await this.post(tx, tenant, { effect: 'bank_receipt:' + String(match.id), sourceType: 'BANK_LINE', sourceId: String(match.id), trace: ctx.traceId, amount: String(batch.net), debit: '1000', credit: '1200' });
            }
            else if (candidates.length)
                await exception('SHORT_SETTLEMENT', { batch_id: batchId, expected_minor: batch.net });
            else {
                await exception('MISSING_BANK_RECEIPT',{batch_id:batchId});
                if(this.clock.now().toISOString().slice(0,10)>=String(batch.value_date)&&this.businessDays(String(batch.value_date),this.clock.now().toISOString().slice(0,10))>3)await exception('LATE_SETTLEMENT',{batch_id:batchId});
            }
            if(match)await this.closeBankCases(tx,ctx,batchId,String(match.id));
        }
        const unknown = (await tx.execute(sql `SELECT id,reference FROM finance.bank_lines b WHERE NOT EXISTS(SELECT 1 FROM finance.settlement_lines s WHERE s.payout_batch_id=b.reference)`)).rows;
        for (const bank of unknown)
            await exception('UNKNOWN_CREDIT', { bank_line_id: bank.id, reference: bank.reference });
    }
    private businessDays(a: string, b: string) { let date = new Date(a), days = 0; const end = new Date(b); if (end < date)
        return Infinity; while (date < end && days < 4) {
        date = new Date(date.getTime() + 86400000);
        if (![0, 6].includes(date.getUTCDay()))
            days++;
    } return days; }
    async settlement(ctx: RequestContext, intentId: string, expectedFacts: SettlementFact[] = []) {
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            const rows = (await tx.execute(sql `SELECT s.payout_batch_id,true AS matched,s.provider_attempt_ref FROM finance.settlement_lines s JOIN finance.matches m ON m.right_ref=s.id AND m.level='PSP' WHERE s.intent_id=${intentId}`)).rows;
            if (!rows.length || rows.some(r => !r.matched) || expectedFacts.filter(f => f.intent_id === intentId).some(f => !rows.some(row => row.provider_attempt_ref === f.provider_attempt_ref)))
                return { status: 'UNSETTLED', livemode: false };
            const bank = await Promise.all(rows.map(row => tx.execute(sql `SELECT id FROM finance.matches WHERE level='BANK' AND left_ref=${row.payout_batch_id}`)));
            return { status: bank.every(r => r.rows.length) ? 'BANK_RECEIVED' : 'PSP_SETTLED', livemode: false, evidence: 'SYNTHETIC_SANDBOX' };
        });
    }
    async exceptions(ctx: RequestContext) { this.readPermission(ctx); return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ items: (await tx.execute(sql `SELECT * FROM finance.recon_exceptions ORDER BY created_at DESC LIMIT 100`)).rows })); }
    async resolveException(ctx: RequestContext, exceptionId: string, resolution: string) {
        this.permission(ctx);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            await financeControlLock(tx,ctx.actor.tenantId);
            const row = (await tx.execute(sql `UPDATE finance.recon_exceptions SET owner=${ctx.actor.sub},status='RESOLVED',resolution=${resolution} WHERE id=${exceptionId} RETURNING id`)).rows[0];
            if (!row)
                throw notFound();
            await this.history(tx,ctx,exceptionId,'RESOLVED',resolution);
            return { id: exceptionId, status: 'RESOLVED', note: 'Review note recorded; settlement still derives only from evidence' };
        });
    }
    async proposeCorrection(ctx: RequestContext, journalId: string, reason: string) {
        this.permission(ctx);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            if (!(await tx.execute(sql `SELECT id FROM finance.journals WHERE id=${journalId}`)).rows.length)
                throw notFound();
            const correction = id('correction');
            await tx.execute(sql `INSERT INTO finance.corrections(id,tenant_id,journal_id,reason,created_by) VALUES(${correction},${ctx.actor.tenantId},${journalId},${reason},${ctx.actor.sub}) ON CONFLICT(tenant_id,journal_id) DO NOTHING`);
            return (await tx.execute(sql `SELECT id,journal_id,status,created_by,approved_by,reversal_journal_id FROM finance.corrections WHERE journal_id=${journalId}`)).rows[0];
        });
    }
    async approveCorrection(ctx: RequestContext, correctionId: string) {
        this.permission(ctx, true);
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            const correction = (await tx.execute(sql `SELECT * FROM finance.corrections WHERE id=${correctionId} FOR UPDATE`)).rows[0];
            if (!correction)
                throw notFound();
            if (correction.created_by === ctx.actor.sub)
                throw new Problem(403, 'four_eyes_required', 'Another Finance approver must approve the correction');
            if (correction.status === 'APPROVED')
                return { id: correctionId, status: 'APPROVED', journal_id: correction.reversal_journal_id };
            const journal = id('jn');
            await tx.execute(sql `INSERT INTO finance.journals(id,tenant_id,effect_key,source_type,source_id,trace_id,corrects_journal_id) VALUES(${journal},${ctx.actor.tenantId},${'correction:' + correctionId},'APPROVED_CORRECTION',${correctionId},${ctx.traceId},${correction.journal_id})`);
            const entries = (await tx.execute(sql `SELECT account_code,direction,amount_minor::text,currency FROM finance.journal_entries WHERE journal_id=${correction.journal_id}`)).rows;
            for (const entry of entries)
                await tx.execute(sql `INSERT INTO finance.journal_entries(id,tenant_id,journal_id,account_code,direction,amount_minor,currency) VALUES(${id('je')},${ctx.actor.tenantId},${journal},${entry.account_code},${entry.direction === 'DEBIT' ? 'CREDIT' : 'DEBIT'},${entry.amount_minor}::bigint,${entry.currency})`);
            await tx.execute(sql `UPDATE finance.corrections SET status='APPROVED',approved_by=${ctx.actor.sub},reversal_journal_id=${journal} WHERE id=${correctionId}`);
            return { id: correctionId, status: 'APPROVED', journal_id: journal, livemode: false };
        });
    }
    async createBatch(ctx:RequestContext,date:string) {
        this.permission(ctx);businessDate(date);await this.checkExecution(ctx);
        return this.db.tenant(ctx.actor.tenantId,async tx=>{
            await financeControlLock(tx,ctx.actor.tenantId);
            const rows=(await tx.execute(sql`SELECT j.id,j.effect_key,jsonb_agg(jsonb_build_object('account',e.account_code,'direction',e.direction,'amount_minor',e.amount_minor::text,'currency',e.currency) ORDER BY e.id) AS entries FROM finance.journals j JOIN finance.journal_entries e ON e.journal_id=j.id WHERE (j.posted_at AT TIME ZONE 'UTC')::date=${date}::date AND NOT EXISTS(SELECT 1 FROM finance.exported_journals x WHERE x.tenant_id=j.tenant_id AND x.journal_id=j.id) GROUP BY j.id ORDER BY j.id LIMIT 500`)).rows;
            await assertExportEligible(tx,ctx,rows.map(row=>String(row.id)),date);
            const batch=id('batch'),payload={contract_version:'corex-gl-export.v1',batch_id:batch,tenant_id:ctx.actor.tenantId,business_date:date,sandbox:true,oracle_status:'DRAFT_SANDBOX',journals:rows};
            await tx.execute(sql`INSERT INTO finance.corex_batches(id,tenant_id,payload,created_by,status,business_date) VALUES(${batch},${ctx.actor.tenantId},${JSON.stringify(payload)}::jsonb,${ctx.actor.sub},'DRAFT',${date}::date)`);
            for(const row of rows)await tx.execute(sql`INSERT INTO finance.exported_journals(tenant_id,journal_id,batch_id) VALUES(${ctx.actor.tenantId},${row.id},${batch})`);
            return {id:batch,status:'DRAFT',business_date:date,livemode:false};
        });
    }
    private batchJournals(payload:unknown):string[] {
        const value=payload as {journals?:{id?:unknown}[]};
        if(!Array.isArray(value.journals)||value.journals.some(j=>typeof j.id!=='string'))throw new Problem(409,'invalid_export_snapshot','Export snapshot is invalid');
        return value.journals.map(j=>String(j.id));
    }
    async approveBatch(ctx:RequestContext,batchId:string) {
        this.permission(ctx,true);await this.checkExecution(ctx);
        return this.db.tenant(ctx.actor.tenantId,async tx=>{
            await financeControlLock(tx,ctx.actor.tenantId);
            const row=(await tx.execute(sql`SELECT created_by,status,payload,business_date::text FROM finance.corex_batches WHERE id=${batchId} FOR UPDATE`)).rows[0];if(!row)throw notFound();
            if(row.created_by===ctx.actor.sub)throw new Problem(403,'four_eyes_required','Another Finance approver must approve');
            if(row.status==='ACKNOWLEDGED')return {id:batchId,status:row.status,livemode:false};
            if(typeof row.business_date!=='string')throw new Problem(409,'legacy_export_unscoped','Legacy unacknowledged export requires an explicit migration review');
            await assertExportEligible(tx,ctx,this.batchJournals(row.payload),row.business_date);
            if(row.status==='DRAFT')await tx.execute(sql`UPDATE finance.corex_batches SET status='APPROVED',approved_by=${ctx.actor.sub} WHERE id=${batchId}`);
            return {id:batchId,status:'APPROVED',business_date:row.business_date,livemode:false};
        });
    }
    async sendBatch(ctx:RequestContext,batchId:string) {
        this.permission(ctx);if(!this.corex)throw new Problem(503,'corex_unavailable','CoreX stub not configured');
        return this.db.tenant(ctx.actor.tenantId,async tx=>{
            // Bounded local-stub handoff: reconciliation writers share this lock.
            // A production dispatch outbox is still required before live integration.
            await financeControlLock(tx,ctx.actor.tenantId);
            const row=(await tx.execute(sql`SELECT status,payload,ack_ref,business_date::text FROM finance.corex_batches WHERE id=${batchId} FOR UPDATE`)).rows[0];if(!row)throw notFound();
            if(row.status==='ACKNOWLEDGED')return {id:batchId,status:row.status,ack_ref:row.ack_ref,livemode:false};
            if(row.status!=='APPROVED')throw new Problem(409,'approval_required','Approve the batch before export');
            if(typeof row.business_date!=='string')throw new Problem(409,'legacy_export_unscoped','Legacy unacknowledged export requires an explicit migration review');
            const headers={'Content-Type':'application/json','X-Corex-Secret':this.corex!.secret,'X-Tenant-Id':ctx.actor.tenantId};
            let ack:string|undefined;
            try {
                const previous=await fetch(this.corex!.url+'/batches/'+encodeURIComponent(batchId),{headers,signal:AbortSignal.timeout(3000)});
                if(previous.ok){const saved=await previous.json() as {ack_ref?:string;request_hash?:string};if(saved.request_hash!==hash(canonical(row.payload)))throw new Problem(409,'export_ack_mismatch','Remote acknowledgement belongs to different contents');ack=saved.ack_ref;}
                else if(previous.status!==404)throw new Problem(503,'corex_unavailable','Cannot verify the previous export outcome');
                if(!ack){
                    await this.checkExecution(ctx);
                    await assertExportEligible(tx,ctx,this.batchJournals(row.payload),row.business_date);
                    const response=await fetch(this.corex!.url+'/batches',{method:'POST',headers,body:JSON.stringify(row.payload),signal:AbortSignal.timeout(3000)});
                    if(!response.ok)throw new Problem(503,'corex_unavailable','CoreX stub did not acknowledge');
                    ack=(await response.json() as {ack_ref?:string}).ack_ref;
                }
            }catch(error){if(error instanceof Problem)throw error;throw new Problem(503,'corex_unavailable','Export outcome is uncertain; retry the same batch to verify it');}
            if(typeof ack!=='string'||!ack.startsWith('ack_'))throw new Problem(503,'invalid_ack','Invalid CoreX acknowledgement');
            await tx.execute(sql`UPDATE finance.corex_batches SET status='ACKNOWLEDGED',ack_ref=${ack} WHERE id=${batchId}`);
            return {id:batchId,status:'ACKNOWLEDGED',ack_ref:ack,livemode:false};
        });
    }
}
