export type Currency = 'USD' | 'GBP' | 'EUR';
export interface Money {
    readonly minor: bigint;
    readonly currency: Currency;
}
export const MAX_MINOR = 999999999999999n;
export function money(minor: string | bigint, currency: string): Money {
    if (typeof minor !== 'bigint' && (typeof minor !== 'string' || !/^-?\d+$/.test(minor)))
        throw new Error('Money requires integer minor units');
    if (!['USD', 'GBP', 'EUR'].includes(currency))
        throw new Error('Unsupported currency');
    const value = BigInt(minor);
    if (value > MAX_MINOR || value < -MAX_MINOR)
        throw new Error('Amount exceeds the provisional transaction limit');
    return Object.freeze({ minor: value, currency: currency as Currency });
}
function same(a: Money, b: Money) {
    if (a.currency !== b.currency)
        throw new Error('Currencies cannot be combined');
}
export function add(a: Money, b: Money): Money { same(a, b); return money(a.minor + b.minor, a.currency); }
export function subtract(a: Money, b: Money): Money { same(a, b); return money(a.minor - b.minor, a.currency); }
export function compare(a: Money, b: Money): number { same(a, b); return a.minor === b.minor ? 0 : a.minor > b.minor ? 1 : -1; }
export function serialize(a: Money) { return { amount_minor: a.minor.toString(), currency: a.currency }; }

/** Decimal strings only; never round a floating-point financial request. */
export function majorToMinor(value:string,currency:string):string{
 if(!['USD','GBP','EUR'].includes(currency)||! /^(?:0|[1-9]\d{0,12})(?:\.\d{1,2})?$/.test(value))throw new Error('Use a supported currency amount with at most two decimal places');
 const [whole,fraction='']=value.split('.');const minor=BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'));if(minor<=0n)throw new Error('Amount must be positive');return money(minor,currency).minor.toString();
}
