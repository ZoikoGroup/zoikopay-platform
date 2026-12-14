import { createHash } from 'node:crypto';
import type { Principal } from '../authorization/principal.js';

/** Route-local registration authority only. Never grant a directory role or financial permission. */
export function registrationPrincipal(p: Principal): Principal {
  if (p.personas.length || p.environment !== 'TEST') return p;
  const id = createHash('sha256').update('zoikopay-registration:' + p.sub).digest('hex');
  return { ...p, personas: ['MOWN'], permissions: new Set(['area.merchants']),
    scope: { kind: 'merchant', tenantIds: ['reg_' + id], legalEntityIds: ['reg_in_' + id], merchantIds: [], environments: ['TEST'] } };
}
