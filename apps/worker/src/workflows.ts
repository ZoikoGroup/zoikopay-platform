import { proxyActivities, sleep } from '@temporalio/workflow';
interface Activities {
    escalate(tenant: string, operation: string): Promise<void>;
    execute(tenant: string, operation: string): Promise<string>;
    inquire(tenant: string, operation: string): Promise<string>;
}
const activity = proxyActivities<Activities>({ startToCloseTimeout: '15 seconds', retry: { initialInterval: '1 second', maximumInterval: '5 seconds', maximumAttempts: 5 } });
/** Retries never create a new provider instruction: activities reuse the persisted attempt. */
export async function PaymentOperationWorkflow(input: {
    tenant: string;
    operation: string;
}) {
    let result:string;try{result=await activity.execute(input.tenant,input.operation);}catch{return RecoveryWorkflow(input);}
    if (result === 'SUCCEEDED' || result === 'FAILED')
        return result;
    return RecoveryWorkflow(input);
}
export async function RecoveryWorkflow(input: {
    tenant: string;
    operation: string;
}) {
    // Explicit sandbox polling policy; unresolved operations remain UNKNOWN after this window.
    for (let attempt = 0; attempt < 30; attempt++) {
        await sleep('1 second');
        let result:string;try{result=await activity.execute(input.tenant,input.operation);}catch{result=await activity.inquire(input.tenant,input.operation);}
        if (result === 'SUCCEEDED' || result === 'FAILED')
            return result;
    }
    await activity.escalate(input.tenant, input.operation);
    return 'UNKNOWN';
}
