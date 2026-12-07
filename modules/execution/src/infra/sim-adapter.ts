import {simulatorDescriptor,type ProviderHealth,type ProviderAdapter,type ProviderRequest,type ProviderObservation } from '@zoiko/contracts';
export class SimAdapter implements ProviderAdapter {
    readonly descriptor=simulatorDescriptor;
    readonly safeIdempotentReplay=true;
    async lookup(tenant:string,ref:string):Promise<{state:"FOUND";observation:ProviderObservation}|{state:"NOT_FOUND"}|{state:"UNAVAILABLE"}>{
      try{const response=await fetch(`${this.url}/effects/${encodeURIComponent(ref)}`,{headers:{"X-Sim-Secret":this.secret,"X-Tenant-Id":tenant},signal:AbortSignal.timeout(3000)});
       if(response.status===404)return {state:"NOT_FOUND"};if(!response.ok)return {state:"UNAVAILABLE"};return {state:"FOUND",observation:parseObservation(await response.json(),ref)};
      }catch{return {state:"UNAVAILABLE"};}
    }
    async health():Promise<ProviderHealth> {
        const start=Date.now();let healthy=false;
        try{const response=await fetch(this.url+'/healthz',{signal:AbortSignal.timeout(3000)});const body=await response.json() as {status?:string;mode?:string};healthy=response.ok&&body.status==='ok'&&body.mode==='sandbox';}catch{/* Explicitly unavailable, never healthy on an error. */}
        return {provider_id:this.descriptor.id,version:this.descriptor.version,environment:this.descriptor.environment,status:healthy?'HEALTHY':'UNAVAILABLE',latency_ms:Date.now()-start};
    }
    constructor(private readonly url: string, private readonly secret: string) { }
    async execute(tenantId: string, input: ProviderRequest): Promise<ProviderObservation> {
        try {
            const response = await fetch(`${this.url}/effects`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sim-Secret': this.secret, 'X-Tenant-Id': tenantId }, body: JSON.stringify(input), signal: AbortSignal.timeout(3000) });
            if (response.status !== 200)
                return {attempt_ref:input.attempt_ref,amount_minor:input.amount_minor,currency:input.currency,outcome:'UNKNOWN'};
            return parseObservation(await response.json(), input.attempt_ref);
        }
        catch {
            return {attempt_ref:input.attempt_ref,amount_minor:input.amount_minor,currency:input.currency,outcome:'UNKNOWN'};
        }
    }
    async authenticate(tenantId: string, attemptRef: string): Promise<ProviderObservation> {
        const response = await fetch(`${this.url}/effects/${encodeURIComponent(attemptRef)}/authenticate`, { method: 'POST', headers: { 'X-Sim-Secret': this.secret, 'X-Tenant-Id': tenantId }, signal: AbortSignal.timeout(3000) });
        if (!response.ok)
            throw new Error('Simulator authentication failed');
        return parseObservation(await response.json(), attemptRef);
    }
    async inquire(tenantId: string, attemptRef: string): Promise<ProviderObservation | null> {
        try {
            const response = await fetch(`${this.url}/effects/${encodeURIComponent(attemptRef)}`, { headers: { 'X-Sim-Secret': this.secret, 'X-Tenant-Id': tenantId }, signal: AbortSignal.timeout(3000) });
            if (!response.ok)
                return null;
            return parseObservation(await response.json(), attemptRef);
        }
        catch {
            return null;
        }
    }
}
function parseObservation(value: unknown, ref: string): ProviderObservation {
    const v = value as ProviderObservation;
    if (!v || v.attempt_ref !== ref || !['SUCCEEDED', 'FAILED', 'UNKNOWN', 'REQUIRES_CUSTOMER_ACTION'].includes(v.outcome) || typeof v.amount_minor !== 'string' || !/^\d{1,15}$/.test(v.amount_minor) || v.currency !== 'USD')
        throw new Error('Invalid provider evidence');
    return { attempt_ref: v.attempt_ref, outcome: v.outcome, amount_minor: v.amount_minor, currency: v.currency };
}
