import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { money, add, subtract, serialize, MAX_MINOR } from './index.js';
describe('minor-unit money', () => {
    it('preserves exact amounts through addition and subtraction', () => {
        fc.assert(fc.property(fc.bigInt({ min: -MAX_MINOR / 2n, max: MAX_MINOR / 2n }), fc.bigInt({ min: -MAX_MINOR / 2n, max: MAX_MINOR / 2n }), (a, b) => {
            expect(subtract(add(money(a, 'USD'), money(b, 'USD')), money(b, 'USD')).minor).toBe(a);
            expect(BigInt(serialize(money(a, 'USD')).amount_minor)).toBe(a);
        }));
    });
    it('rejects floats, unsafe wire numbers, mixed currencies and overflow', () => {
        for (const value of ['1.1', '1e3', 'NaN', '', 1.5, 4900])
            expect(() => money(value as string, 'USD')).toThrow();
        expect(() => add(money('1', 'USD'), money('1', 'GBP'))).toThrow();
        expect(() => money(MAX_MINOR + 1n, 'USD')).toThrow();
        expect(() => money('1', 'XXX')).toThrow();
    });
});
