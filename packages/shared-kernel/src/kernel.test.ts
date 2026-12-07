import { it, expect } from 'vitest';
import { event, id, uuid7, type RequestContext } from './index.js';
it('uses UUIDv7 identifiers and an injectable event clock', () => {
    expect(uuid7()).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    expect(id('pi')).toMatch(/^pi_[a-f0-9]{12}7[a-f0-9]{3}[89ab][a-f0-9]{15}$/);
    const ctx: RequestContext = { actor: { sub: 'demo', tenantId: 'ten_demo', role: 'merchant_admin', credential: 'oidc' }, traceId: '12345678901234567890123456789012' };
    const evidence = event('test.clock', 'pi_demo', ctx, {}, { now: () => new Date('2026-11-24T00:00:00Z') });
    expect(evidence.occurred_at).toBe('2026-11-24T00:00:00.000Z');
    expect(evidence.trace_id).toBe(ctx.traceId);
});
