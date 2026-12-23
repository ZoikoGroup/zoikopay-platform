/** Ownership structure and personal identity are independent requirements. TEST only. */
import type { Application } from './service.js';
type Person = Application['profile']['people'][number];
export function beneficiaryTypes(p: Person) {
    const types = new Set<'representative' | 'director' | 'shareholder' | 'ubo'>();
    if (p.roles.includes('REPRESENTATIVE')) types.add('representative');
    if (p.roles.includes('DIRECTOR')) types.add('director');
    if (p.ownership > 0) types.add('shareholder');
    if (p.roles.includes('OWNER') || p.roles.includes('CONTROLLER') || p.ownership >= 25 || p.owns25Percent === true) types.add('ubo');
    return [...types];
}
export function ownershipPeople(a: Application) {
    return a.profile.people.filter(p => beneficiaryTypes(p).length > 0 || p.roles.some(r => ['PARTNER', 'TRUSTEE', 'SETTLOR', 'BENEFICIARY'].includes(r)));
}
function identityVerified(a: Application, p: Person) {
    return a.checks.some(c => c.kind === 'IDENTITY' && c.slot.split(':')[1] === p.id && c.binding === a.binding && c.state === 'PASSED' && c.source === 'PROVIDER_SANDBOX' && c.reference && a.hostedSessions?.some(s => ['SUMSUB', 'VERIFF'].includes(s.provider) && s.subject === p.id && s.binding === a.binding && s.state === 'COMPLETED' && s.applicantId === c.reference));
}
/** Sumsub's existing company/beneficiary link remains a structure source, never an identity substitute. */
function linkedStructure(a: Application, people: Person[]) {
    const business = a.hostedSessions?.find(s => s.provider === 'SUMSUB' && s.subject === 'business' && s.binding === a.binding && s.state === 'COMPLETED' && s.applicantId);
    return Boolean(business) && people.every(p => a.hostedSessions?.some(s => s.provider === 'SUMSUB' && s.subject === p.id && s.binding === a.binding && s.linked?.applicantId === s.applicantId && Boolean(s.applicantId)));
}
export function ownershipSatisfied(a: Application): boolean {
    if (!a.binding) return false;
    const people = ownershipPeople(a);
    const business = a.checks.some(c => c.kind === 'BUSINESS' && c.binding === a.binding && c.state === 'PASSED' && c.source === 'PROVIDER_SANDBOX' && c.reference);
    const structure = a.checks.some(c => c.kind === 'OWNERSHIP' && c.binding === a.binding && c.structure?.binding === a.binding && c.structure.provider === 'TRULIOO' && Boolean(c.structure.reference) && people.every(p => c.structure?.confirmed.includes(p.id)));
    return business && people.length > 0 && (structure || linkedStructure(a, people)) && people.every(p => identityVerified(a, p));
}
export function evaluateOwnership(a: Application) {
    const ok = ownershipSatisfied(a);
    for (const c of a.checks) if (c.kind === 'OWNERSHIP' && c.binding === a.binding && c.state !== 'FAILED' && (c.structure || c.source === 'PROVIDER_SANDBOX')) {
        c.state = ok ? 'PASSED' : 'PENDING';
        c.reason = ok ? 'ownership_structure_and_identities_verified' : 'awaiting_ownership_structure_or_identities';
        c.source = 'PROVIDER_SANDBOX';
        c.reference = c.structure?.reference ?? a.hostedSessions?.find(s => s.provider === 'SUMSUB' && s.subject === 'business' && s.binding === a.binding && s.state === 'COMPLETED')?.applicantId;
    }
}
