import type { ProviderObservation } from '@zoiko/contracts';
export type IntentStatus = 'REQUIRES_PAYMENT_METHOD' | 'REQUIRES_CONFIRMATION' | 'PROCESSING' | 'REQUIRES_CUSTOMER_ACTION' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';
export type Outcome = 'PENDING' | 'UNKNOWN' | 'SUCCEEDED' | 'FAILED';
export function reduceEvidence(current: {
    status: IntentStatus;
    outcome: Outcome;
    kind: 'CHARGE' | 'REFUND';
    amount_minor: string;
    currency: string;
}, e: ProviderObservation) {
    if (e.amount_minor !== current.amount_minor || e.currency !== current.currency)
        return { status: current.status, outcome: current.outcome, conflict: true, changed: false };
    if (['SUCCEEDED', 'FAILED'].includes(current.outcome))
        return { status: current.status, outcome: current.outcome, conflict: ['SUCCEEDED','FAILED'].includes(e.outcome) && e.outcome !== current.outcome, changed: false };
    if (e.outcome === 'UNKNOWN')
        return { status: current.kind === 'CHARGE' ? 'PROCESSING' as const : current.status, outcome: 'UNKNOWN' as const, conflict: false, changed: current.outcome !== 'UNKNOWN' };
    if (e.outcome === 'REQUIRES_CUSTOMER_ACTION')
        return { status: current.kind === 'CHARGE' ? 'REQUIRES_CUSTOMER_ACTION' as const : current.status, outcome: 'UNKNOWN' as const, conflict: false, changed: true };
    return { status: current.kind === 'REFUND' ? current.status : e.outcome === 'SUCCEEDED' ? 'SUCCEEDED' as const : 'FAILED' as const, outcome: e.outcome, conflict: false, changed: true };
}
