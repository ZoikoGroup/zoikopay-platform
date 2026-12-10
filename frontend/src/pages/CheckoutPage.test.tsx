import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CheckoutPage } from './CheckoutPage';

const ID = `cs_test_${'a'.repeat(32)}`;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const open = {
  id: ID, merchant_name: 'City Show Room Ltd', description: 'Blue jacket', amount_minor: '1999', currency: 'GBP',
  status: 'open', payment_status: 'unpaid', cancel_url: 'javascript:alert(1)', test_cards: ['4242 4242 4242 4242 (succeeds)'],
};
afterEach(() => vi.unstubAllGlobals());

function fill() {
  fireEvent.change(screen.getByLabelText('Card number'), { target: { value: '4242 4242 4242 4242' } });
  fireEvent.change(screen.getByLabelText('Expiry'), { target: { value: '12/34' } });
  fireEvent.change(screen.getByLabelText('CVC'), { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: /Pay/ }));
}

describe('Hosted checkout page', () => {
  it('shows the amount, reports a decline, then pays without any console sign-in', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') return json(open);
      const calls = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST').length;
      return calls === 1
        ? json({ title: 'Your card was declined', detail: 'Declined: generic decline. Try another test card.', code: 'CARD_DECLINED' }, 402)
        : json({ status: 'complete', payment_status: 'paid', payment: 'pi_abc', redirect_url: null });
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<CheckoutPage sessionId={ID} />);

    expect(await screen.findByText('£19.99')).toBeInTheDocument();
    expect(screen.getByText('Blue jacket')).toBeInTheDocument();
    // A cancel_url that is not http(s) is never offered as a link.
    expect(screen.queryByRole('link', { name: /Cancel/ })).toBeNull();

    fill();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your card was declined');
    fill();
    expect(await screen.findByText('Payment successful ✓')).toBeInTheDocument();
    expect(fetchMock.mock.calls.every(([, i]) => i?.credentials === 'omit')).toBe(true);
    expect(fetchMock.mock.calls[1]?.[0]).toBe(`/v1/checkout/hosted/${ID}/pay`);
  });

  it('refuses a malformed link without calling the server', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<CheckoutPage sessionId="not-a-session" />);
    expect(screen.getByRole('alert')).toHaveTextContent('This payment link is not valid.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
