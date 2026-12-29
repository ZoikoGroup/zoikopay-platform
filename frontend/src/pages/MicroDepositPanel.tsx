import { useState } from 'react';

/** Simulated TEST micro-deposits for a US or UK business bank account (backend bank/microDeposits.ts). */
export interface MicroDeposits {
    id: string;
    amounts: [number, number];
    accountLast4: string;
    attempts: number;
    lastResult?: 'WRONG' | 'CONFIRMED' | 'LOCKED';
    confirmedAt?: string;
    simulated: true;
}

const ATTEMPTS = 3;
/** Currency symbol for the bank account's country: pounds for the UK, dollars otherwise. */
export const depositSymbol = (country?: string) => country === 'GB' ? '£' : '$';
const money = (cents: number, symbol: string) => symbol + '0.' + String(cents).padStart(2, '0');
/** "0.32", ".32", "$0.32" or "£0.32" → 32 cents (pence); anything else is not a deposit amount. */
export function depositCents(value: string): number | undefined {
    const m = /^[$£]?0?\.(\d{2})$/.exec(value.trim());
    const cents = m ? Number(m[1]) : NaN;
    return cents >= 1 && cents <= 99 ? cents : undefined;
}

export function MicroDepositPanel({ deposits, busy, onConfirm, country }: { deposits: MicroDeposits; busy: boolean; onConfirm: (amounts: [number, number]) => void; country?: string }) {
    const symbol = depositSymbol(country);
    const [first, setFirst] = useState('');
    const [second, setSecond] = useState('');
    const [problem, setProblem] = useState('');
    const left = ATTEMPTS - deposits.attempts;
    if (deposits.confirmedAt) return <section className="onboarding-deposits" aria-labelledby="deposits-title"><h3 id="deposits-title">Bank account confirmed</h3><p role="status">You confirmed the deposits to your account ending {deposits.accountLast4}. These were simulated TEST deposits (DEMO / NOT GOVERNMENT VERIFIED).</p></section>;
    if (deposits.lastResult === 'LOCKED' || left <= 0) return <section className="onboarding-deposits" aria-labelledby="deposits-title"><h3 id="deposits-title">Confirm your bank account</h3><p role="alert">Too many wrong attempts. A reviewer will check your bank account instead.</p></section>;
    const submit = () => {
        const a = depositCents(first), b = depositCents(second);
        if (a === undefined || b === undefined) { setProblem('Enter both amounts like 0.32.'); return; }
        setProblem('');
        onConfirm([a, b]);
    };
    return <section className="onboarding-deposits" aria-labelledby="deposits-title">
        <h3 id="deposits-title">Confirm your bank account</h3>
        <p>We sent two small deposits to your bank account ending {deposits.accountLast4}. Enter the two amounts to prove you own the account.</p>
        <div className="banner" data-testid="simulated-statement"><strong>TEST mode: simulated bank statement</strong><br />ZOIKOPAY VERIFY {money(deposits.amounts[0], symbol)} · ZOIKOPAY VERIFY {money(deposits.amounts[1], symbol)}<br /><small>No real money is sent in TEST.</small></div>
        <div className="row">
            <label className="field"><span>First deposit</span><input value={first} inputMode="decimal" autoComplete="off" onChange={e => setFirst(e.target.value)} /><small className="subtle">Example: 0.32</small></label>
            <label className="field"><span>Second deposit</span><input value={second} inputMode="decimal" autoComplete="off" onChange={e => setSecond(e.target.value)} /><small className="subtle">Example: 0.45</small></label>
        </div>
        {(problem || deposits.lastResult === 'WRONG') && <p className="onboarding-error" role="alert">{problem || `Those amounts don't match. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`}</p>}
        <button type="button" className="btn btn-primary" disabled={busy} onClick={submit}>Confirm deposits</button>
    </section>;
}
