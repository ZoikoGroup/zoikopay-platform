import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MicroDepositPanel, depositCents, type MicroDeposits } from './MicroDepositPanel';

const deposits = (o: Partial<MicroDeposits> = {}): MicroDeposits => ({ id: 'd1', amounts: [32, 5], accountLast4: '6789', attempts: 0, simulated: true, ...o });

describe('micro-deposit panel', () => {
    it('reads amounts like 0.32 as cents', () => {
        expect(depositCents('0.32')).toBe(32);
        expect(depositCents('.05')).toBe(5);
        expect(depositCents('$0.45')).toBe(45);
        expect(depositCents('£0.45')).toBe(45);
        for (const bad of ['32', '0.3', '1.00', '0.00', 'abc', '']) expect(depositCents(bad)).toBeUndefined();
    });

    it('shows UK deposits in pounds', () => {
        render(<MicroDepositPanel deposits={deposits()} country="GB" busy={false} onConfirm={vi.fn()} />);
        expect(screen.getByTestId('simulated-statement')).toHaveTextContent('£0.32');
        expect(screen.getByTestId('simulated-statement')).not.toHaveTextContent('$');
    });

    it('shows the simulated statement and sends the typed amounts', () => {
        const onConfirm = vi.fn();
        render(<MicroDepositPanel deposits={deposits()} busy={false} onConfirm={onConfirm} />);
        expect(screen.getByText(/account ending 6789/)).toBeVisible();
        expect(screen.getByTestId('simulated-statement')).toHaveTextContent('$0.32');
        expect(screen.getByTestId('simulated-statement')).toHaveTextContent('$0.05');
        fireEvent.click(screen.getByRole('button', { name: 'Confirm deposits' }));
        expect(screen.getByRole('alert')).toHaveTextContent('Enter both amounts like 0.32.');
        expect(onConfirm).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText(/First deposit/), { target: { value: '0.05' } });
        fireEvent.change(screen.getByLabelText(/Second deposit/), { target: { value: '0.32' } });
        fireEvent.click(screen.getByRole('button', { name: 'Confirm deposits' }));
        expect(onConfirm).toHaveBeenCalledWith([5, 32]);
    });

    it('says how many attempts are left, then locks, then confirms', () => {
        const { rerender } = render(<MicroDepositPanel deposits={deposits({ attempts: 1, lastResult: 'WRONG' })} busy={false} onConfirm={vi.fn()} />);
        expect(screen.getByRole('alert')).toHaveTextContent("Those amounts don't match. 2 attempts left.");
        rerender(<MicroDepositPanel deposits={deposits({ attempts: 3, lastResult: 'LOCKED' })} busy={false} onConfirm={vi.fn()} />);
        expect(screen.getByRole('alert')).toHaveTextContent('Too many wrong attempts');
        expect(screen.queryByRole('button', { name: 'Confirm deposits' })).toBeNull();
        rerender(<MicroDepositPanel deposits={deposits({ attempts: 1, lastResult: 'CONFIRMED', confirmedAt: '2026-12-28T10:00:00Z' })} busy={false} onConfirm={vi.fn()} />);
        expect(screen.getByRole('heading', { name: 'Bank account confirmed' })).toBeVisible();
        expect(screen.getByRole('status')).toHaveTextContent('DEMO / NOT GOVERNMENT VERIFIED');
    });
});
