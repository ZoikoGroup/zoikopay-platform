import { describe, expect, it } from 'vitest';
import { ConfigurableVerificationEngine } from '../src/onboarding/verificationEngine.js';

const done = (provider: string) => ({ attempts: [{ id: 'a1', provider, startedAt: '2026-12-30T10:00:00Z', completedAt: '2026-12-30T10:00:01Z' }] });
const app = (checks: unknown[]) => ({ binding: 'b1', profile: { country: 'US', entity: 'COMPANY', people: [] }, checks }) as never;

describe('engine status line with the free built-in checks', () => {
  it('reports sanctions screening configured once ZOIKO_SANCTIONS ran for this version', () => {
    const engine = new ConfigurableVerificationEngine();
    const result = engine.evaluateApplication(app([{ kind: 'SANCTIONS', slot: 'IDENTITY:p1', state: 'PASSED', binding: 'b1', recovery: done('ZOIKO_SANCTIONS') }]));
    expect(result.sanctionsScreeningConfigured).toBe(true);
    expect(result.officialRegistryConfigured).toBe(false);
  });

  it('reports the registry configured once ZOIKO_COMPANIES_HOUSE ran for this version', () => {
    const engine = new ConfigurableVerificationEngine();
    expect(engine.evaluateApplication(app([{ kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'PENDING', binding: 'b1', recovery: done('ZOIKO_COMPANIES_HOUSE') }])).officialRegistryConfigured).toBe(true);
  });

  it('ignores checks from an older submitted version and checks that never ran', () => {
    const engine = new ConfigurableVerificationEngine();
    const result = engine.evaluateApplication(app([
      { kind: 'SANCTIONS', slot: 'IDENTITY:p1', state: 'PASSED', binding: 'old', recovery: done('ZOIKO_SANCTIONS') },
      { kind: 'BUSINESS', slot: 'BUSINESS:business', state: 'UNAVAILABLE', binding: 'b1' },
    ]));
    expect(result.sanctionsScreeningConfigured).toBe(false);
    expect(result.officialRegistryConfigured).toBe(false);
  });
});
