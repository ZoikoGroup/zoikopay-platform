/** Documented CompanyOwnershipHierarchy mapping. No raw owner data is persisted. */
import { z } from 'zod';
import { compareName } from './matching.js';
import type { StructureResult } from './verificationEvidence.js';
export const declaredOwner = z.object({ id: z.uuid(), name: z.string().min(1).max(150), ownership: z.number().min(0).max(100) }).strict();
const graph = z.object({
    Ownerships: z.array(z.object({ UniqueId: z.string().min(1), FullName: z.string().min(1), BusinessEntityType: z.string(), BeneficiaryType: z.string(), DirectOwnershipPercentage: z.number().min(0).max(100).optional(), IndirectOwnershipPercentage: z.number().min(0).max(100).optional() }).passthrough()).min(1).max(200),
    OwnershipSummary: z.object({ UnknownsCount: z.literal(0), TotalAllocatedOwnershipPercentage: z.literal(100) }).passthrough(),
}).passthrough();
export function matchOwnership(raw: unknown, declared: z.infer<typeof declaredOwner>[], businessName: string): StructureResult {
    const review = (reason: string): StructureResult => ({ outcome: 'REVIEW', reason, confirmed: [] });
    const fail = (reason: string): StructureResult => ({ outcome: 'FAILED', reason, confirmed: [] });
    const parsed = graph.safeParse(raw);
    if (!parsed.success || !declared.length) return review('ownership_structure_incomplete');
    const nodes = parsed.data.Ownerships;
    const roots = nodes.filter(n => n.BeneficiaryType === 'Root Business');
    if (roots.length !== 1 || compareName(businessName, roots[0]?.FullName).status !== 'MATCH') return fail('ownership_business_name_mismatch');
    const owners = nodes.filter(n => n.BusinessEntityType === 'Individual' && n.BeneficiaryType === 'Beneficial Owner');
    if (!owners.length || nodes.some(n => !['Business', 'Individual'].includes(n.BusinessEntityType)) || new Set(nodes.map(n => n.UniqueId)).size !== nodes.length) return review('ownership_structure_incomplete');
    const confirmed: string[] = [];
    for (const owner of owners) {
        const matches = declared.filter(p => compareName(p.name, owner.FullName).status === 'MATCH');
        const p = matches[0];
        if (matches.length !== 1 || !p || confirmed.includes(p.id)) return fail('ownership_declared_owner_mismatch');
        const percentage = (owner.DirectOwnershipPercentage ?? 0) + (owner.IndirectOwnershipPercentage ?? 0);
        if (percentage <= 0 || percentage > 100 || p.ownership !== percentage) return fail('ownership_percentage_mismatch');
        confirmed.push(p.id);
    }
    if (declared.some(p => !confirmed.includes(p.id))) return fail('ownership_declared_owner_mismatch');
    return { outcome: 'CONFIRMED', reason: 'ownership_structure_matched', confirmed };
}
