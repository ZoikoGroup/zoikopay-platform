import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Worker, NativeConnection } from '@temporalio/worker';
import { Client, Connection, WorkflowExecutionAlreadyStartedError } from '@temporalio/client';
import { TenantDatabase, assertRuntimeDatabase } from '@zoiko/shared-kernel';
import { ControlService, KycService, loadSandboxKycKey, loadCashfreeSandboxConfig } from '@zoiko/control';
import { ExecutionService, SimAdapter } from '@zoiko/execution';
import { FinanceService } from '@zoiko/finance';
import { GovernanceService } from '@zoiko/governance';
if (process.env.NODE_ENV === 'production'||(process.env.PILOT_MODE&&process.env.PILOT_MODE!=='sandbox'))
    throw new Error('Sandbox worker cannot run in production');
const controlDb = new TenantDatabase('control', process.env.PILOT_CONTROL_URL ?? 'postgres://zp_control:local-dev-only-control@localhost:55433/zoikopay_pilot');
const executionDb = new TenantDatabase('execution', process.env.PILOT_EXECUTION_URL ?? 'postgres://zp_execution_ts:local-dev-only-execution@localhost:55433/zoikopay_pilot');
const governanceDb = new TenantDatabase('governance', process.env.PILOT_GOVERNANCE_URL ?? 'postgres://zp_governance_ts:local-dev-only-governance@localhost:55433/zoikopay_pilot');
const financeDb = new TenantDatabase('finance', process.env.PILOT_FINANCE_URL ?? 'postgres://zp_finance_ts:local-dev-only-finance@localhost:55433/zoikopay_pilot');
await Promise.all([controlDb, executionDb, governanceDb, financeDb].map(assertRuntimeDatabase));
const control:ControlService = new ControlService(controlDb, { dataKey: process.env.PILOT_DATA_KEY ?? '0'.repeat(64), allowedOrigins: ['http://127.0.0.1:4200', 'http://localhost:4200', 'http://host.docker.internal:4200'] },undefined,(tenant,e)=>execution.notificationEligibility(tenant,e));
const kycKeys=await loadSandboxKycKey(process.env.PILOT_KYC_DATA_KEY??process.env.PILOT_DATA_KEY,process.env.PILOT_KYC_DATA_KEY_FILE);
const kyc=new KycService(controlDb,{...kycKeys,cashfree:loadCashfreeSandboxConfig(process.env.PILOT_CASHFREE_SANDBOX_CONFIG_FILE)});
const execution:ExecutionService = new ExecutionService(executionDb, { provider: new SimAdapter(process.env.PILOT_SIMULATOR_ENDPOINT ?? 'http://127.0.0.1:4101', process.env.PILOT_SIM_SECRET ?? 'local-dev-only-sim'), authorize: (ctx, input) => control.canExecute(ctx, input) });
const finance = new FinanceService(financeDb,undefined,undefined,ctx=>execution.financialHold(ctx)), governance = new GovernanceService(governanceDb);
const address = process.env.PILOT_TEMPORAL_ADDRESS ?? '127.0.0.1:7243', namespace = 'zoikopay-pilot', taskQueue = 'sandbox-payment-operations';
const connection = await Connection.connect({ address });
const client = new Client({ connection, namespace });
const native = await NativeConnection.connect({ address });
const worker = await Worker.create({ connection: native, namespace, taskQueue, workflowsPath: fileURLToPath(new URL('./workflows.js', import.meta.url)), activities: { escalate: (tenant: string, op: string) => execution.escalate(tenant, op), execute: (tenant: string, op: string) => execution.process(tenant, op), inquire: (tenant: string, op: string) => execution.inquire(tenant, op) } });
let stopping = false;let lastBudgetPurge=0;
async function sweep() {
    const purge=Date.now()-lastBudgetPurge>60000;
    for (const tenant of await control.processingTenants()) {
        if(purge)await control.purgeRequestBudgets(tenant);
        await execution.processInbox(tenant);
        await execution.expireCheckouts(tenant);
        for (const operation of await execution.pending(tenant))
            try {
                await execution.scheduled(tenant,operation);
                await client.workflow.start('PaymentOperationWorkflow', { args: [{ tenant, operation }], taskQueue, workflowId: operation, workflowIdReusePolicy: 'ALLOW_DUPLICATE' });
            }
            catch (error) {
                if (!(error instanceof WorkflowExecutionAlreadyStartedError))
                    throw error;
            }
        const deliver = async (e: import('@zoiko/shared-kernel').DomainEvent) => { await governance.acceptEvent(e); await finance.acceptEvent(e); await control.queueEvent(e); };
        await execution.relay(tenant, deliver);
        await control.relay(tenant, deliver);
        await control.deliverWebhooks(tenant);
    }
    if(purge){await control.purgeRequestBudgets('ten_security');lastBudgetPurge=Date.now();}
}
const kycLoop=(async()=>{while(!stopping){try{for(const tenant of await control.processingTenants()){try{await kyc.process(tenant);}catch{console.error('Sandbox KYC tenant work deferred');}}}catch{console.error('Sandbox KYC sweep deferred');}await new Promise(resolve=>setTimeout(resolve,500));}})();
const loop = (async () => { while (!stopping) {
    try {
        await sweep();
        await writeFile('/tmp/zoiko-worker-ready', String(Date.now()));
    }
    catch {
        console.error('Sandbox worker sweep deferred');
    }
    await new Promise(resolve => setTimeout(resolve, 500));
} })();
for (const signal of ['SIGTERM', 'SIGINT'] as const)
    process.once(signal, () => { stopping = true; worker.shutdown(); });
console.info('Sandbox Temporal worker ready');
try {
    await worker.run();
}
finally {
    stopping = true;
    await Promise.all([loop,kycLoop]);
    await native.close();
    await connection.close();
    await Promise.all([controlDb, executionDb, governanceDb, financeDb].map(db => db.close()));
}
