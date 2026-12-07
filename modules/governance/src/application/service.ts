import {reviewKycCase,type KycCaseContext} from './kyc-cases.js';
import { TenantDatabase, sql, id, type DomainEvent, type RequestContext, Problem, notFound } from '@zoiko/shared-kernel';
export interface AuditInput {
    tenantId: string;
    actor: string;
    action: string;
    resource: string;
    outcome: 'ALLOWED' | 'DENIED';
    traceId: string;
    code?: string;
}
export class GovernanceService {
    async metrics(ctx:RequestContext) {if(ctx.actor.credential!=='oidc'||!['payops_analyst','payops_approver','finance','finance_approver'].includes(ctx.actor.role))throw new Problem(403,'forbidden','Operator metrics permission required');return this.db.tenant(ctx.actor.tenantId,async tx=>({cases:(await tx.execute(sql`SELECT status,count(*)::text AS count FROM governance.cases GROUP BY status ORDER BY status`)).rows}));}

    constructor(private readonly db: TenantDatabase) { }
    async audit(input: AuditInput) {
        await this.db.tenant(input.tenantId, async (db) => { await db.execute(sql `INSERT INTO governance.audit_log(id,tenant_id,actor,action,resource,outcome,trace_id,code) VALUES(${id('aud')},${input.tenantId},${input.actor},${input.action},${input.resource},${input.outcome},${input.traceId},${input.code ?? null})`); });
    }
    async acceptEvent(e: DomainEvent) {
        await this.db.tenant(e.tenant_id, async (db) => {
            const seen = await db.execute(sql `INSERT INTO governance.inbox(consumer,event_id,tenant_id) VALUES('audit',${e.event_id},${e.tenant_id}) ON CONFLICT DO NOTHING RETURNING event_id`);
            if (!seen.rows.length)
                return;
            if (['sandbox.operation.conflict.v1', 'sandbox.operation.unresolved.v1'].includes(e.event_type))
                await db.execute(sql `INSERT INTO governance.cases(id,tenant_id,resource,reason,opened_by) VALUES(${id('case')},${e.tenant_id},${e.aggregate_id},${e.event_type === 'sandbox.operation.conflict.v1' ? 'CONTRADICTORY_EVIDENCE' : 'UNRESOLVED_OPERATION'},'system') ON CONFLICT DO NOTHING`);
            await db.execute(sql `INSERT INTO governance.audit_log(id,tenant_id,actor,action,resource,outcome,trace_id) VALUES(${id('aud')},${e.tenant_id},'outbox',${e.event_type},${e.aggregate_id},'ALLOWED',${e.trace_id})`);
        });
    }
    async cases(ctx: RequestContext) {
        if (ctx.actor.credential !== 'oidc' || !['payops_analyst', 'payops_approver', 'finance', 'finance_approver'].includes(ctx.actor.role))
            throw new Problem(403, 'forbidden', 'Operations or Finance permission required');
        return this.db.tenant(ctx.actor.tenantId, async (tx) => ({ items: (await tx.execute(sql `SELECT * FROM governance.cases WHERE reason NOT LIKE 'KYC_%' OR ${['payops_analyst','payops_approver'].includes(ctx.actor.role)} ORDER BY created_at DESC LIMIT 100`)).rows }));
    }
    async reviewKyc(ctx:RequestContext,basis:KycCaseContext,input:Record<string,unknown>,key?:string){return this.db.tenant(ctx.actor.tenantId,tx=>reviewKycCase(tx,ctx,basis,input,key));}
    async kycCases(ctx:RequestContext,aid:string,cursor?:unknown){
      if(ctx.actor.credential!=='oidc'||!['compliance_reviewer','compliance_approver','payops_analyst','payops_approver'].includes(ctx.actor.role))throw new Problem(403,'forbidden','KYC reviewer permission required');
      let after:{at:string;id:string}|undefined;
      if(cursor!==undefined){try{if(typeof cursor!=='string'||cursor.length>1024)throw Error();after=JSON.parse(Buffer.from(cursor,'base64url').toString());if(!after||typeof after.at!=='string'||!Number.isFinite(Date.parse(after.at))||typeof after.id!=='string'||!/^ch_[a-f0-9]{32}$/.test(after.id))throw Error();}catch{throw new Problem(400,'invalid_case_cursor','Invalid investigation-history cursor');}}
      return this.db.tenant(ctx.actor.tenantId,async tx=>{
        const items=(await tx.execute(sql`SELECT * FROM governance.cases WHERE resource=${aid} AND reason='KYC_DUPLICATE_IDENTITY' ORDER BY created_at DESC`)).rows;
        const rows=(await tx.execute(sql`SELECT h.id,h.actor,h.action,h.at,h.at::text AS cursor_at,h.case_version,h.correlation_id,h.detail FROM governance.case_history h JOIN governance.cases c ON c.id=h.case_id AND c.tenant_id=h.tenant_id WHERE c.resource=${aid} ${after?sql`AND (h.at,h.id)<(${after.at}::timestamptz,${after.id})`:sql``} ORDER BY h.at DESC,h.id DESC LIMIT 51`)).rows;
        const page=rows.slice(0,50),last=page.at(-1);return {items,history:page,next_cursor:rows.length>50&&last?Buffer.from(JSON.stringify({at:last.cursor_at,id:last.id})).toString('base64url'):null,live_enabled:false};
      });
    }
    async resolveCase(ctx: RequestContext, caseId: string, resolution: string) {
        if (ctx.actor.credential !== 'oidc' || !['payops_approver', 'finance_approver'].includes(ctx.actor.role))
            throw new Problem(403, 'forbidden', 'Independent approver required');
        return this.db.tenant(ctx.actor.tenantId, async (tx) => {
            const row = (await tx.execute(sql `SELECT opened_by,status,reason FROM governance.cases WHERE id=${caseId} FOR UPDATE`)).rows[0];
            if (!row)
                throw notFound();
            if(String(row.reason).startsWith('KYC_'))throw new Problem(409,'bound_kyc_case_required','Use the version-bound KYC investigation workflow; generic case resolution cannot release KYC holds');
            if (row.opened_by === ctx.actor.sub)
                throw new Problem(403, 'four_eyes_required', 'A different person must decide');
            await tx.execute(sql `UPDATE governance.cases SET status='RESOLVED',resolution=${resolution},decided_by=${ctx.actor.sub} WHERE id=${caseId}`);
            return { id: caseId, status: 'RESOLVED', note: 'This records the review decision; payment evidence is unchanged' };
        });
    }
    async auditRows(tenantId: string) { return this.db.tenant(tenantId, async (db) => (await db.execute(sql `SELECT id,actor,action,resource,outcome,trace_id,code,at FROM governance.audit_log ORDER BY at DESC LIMIT 100`)).rows); }
}
