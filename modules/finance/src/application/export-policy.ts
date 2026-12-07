import {sql,hash,Problem,type Database,type RequestContext} from '@zoiko/shared-kernel';
export async function financeControlLock(tx:Database,tenant:string):Promise<void> {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${BigInt('0x'+hash(tenant+':finance-control').slice(0,15)).toString()}::bigint)`);
}
export function businessDate(value:string):string {
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||Number.isNaN(Date.parse(value))||!new Date(value).toISOString().startsWith(value))throw new Problem(400,'invalid_business_date','Provide a real UTC business_date in YYYY-MM-DD format');
    return value;
}
export async function assertExportEligible(tx:Database,ctx:RequestContext,ids:string[],date:string):Promise<void> {
    businessDate(date);
    if((await tx.execute(sql`SELECT 1 WHERE finance.has_execution_hold(${ctx.actor.tenantId})`)).rows.length)throw new Problem(409,"execution_evidence_hold","Unresolved payment evidence prevents export");
    const blocker=(await tx.execute(sql`SELECT id FROM finance.recon_exceptions WHERE blocking AND status<>'RESOLVED' LIMIT 1`)).rows[0];
    if(blocker)throw new Problem(409,'reconciliation_blocked','Resolve blocking reconciliation exceptions before export');
    if(!ids.length)throw new Problem(409,'nothing_to_export','No journals selected');
    for(const id of ids) {
        const row=(await tx.execute(sql`SELECT (posted_at AT TIME ZONE 'UTC')::date::text AS business_date,finance.journal_export_ready(id,${ctx.actor.tenantId}) AS ready FROM finance.journals WHERE id=${id}`)).rows[0];
        if(!row||row.business_date!==date||!row.ready)throw new Problem(409,'journal_not_reconciled','Every selected journal must belong to the business date and have verified bank reconciliation');
    }
}
