import { describe, it, expect } from 'vitest';
import { countryTax } from '../src/onboarding/countryTax.js';
describe('HMRC UTR character-exact format', () => {
 it('accepts ten digits including leading zero, rejects prefixes and single-character alterations', () => {
  const rule = countryTax('GB').pattern;
  for (const value of ['0123456789','1234567890']) expect(rule.test(value)).toBe(true);
  for (const value of ['1231234567890','123456789','12345678901','123456789A','12345 6789','1234567890\n','１２３４５６７８９０']) expect(rule.test(value), value).toBe(false);
 });
});
