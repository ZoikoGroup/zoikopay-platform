import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostedCheckout } from './HostedCheckout';

const ID = `cs_sbx_${'a'.repeat(32)}`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

const openSession = {
  id: ID,
  merchantName: 'Clumsy Apparel',
  brandColor: '#1d4ed8',
  orderId: 'CLUMSY-1001',
  subtotalMinor: 4900,
  taxMinor: 980,
  totalAmountMinor: 5880,
  currency: 'GBP',
  productDescription: 'Clumsy Canvas Backpack',
  allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI'],
  status: 'OPEN',
  paymentStatus: 'UNPAID',
  retryCount: 0,
  maxRetries: 3,
  expiresAt: '2026-12-19T12:00:00.000Z',
  cancelReturnUrl: `https://clumsy.example.test/cancel?session_id=${ID}`,
  redirectUrl: null,
  livemode: false,
  simulated: true,
};

afterEach(() => vi.unstubAllGlobals());

describe('HostedCheckout (Sandbox)', () => {
  it('renders order summary, supports failure -> retry -> success, and carries no real card fields', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') return json(openSession);
      if (url.endsWith('/pay')) {
        attempts++;
        if (attempts === 1) {
          return json({
            session: {
              ...openSession,
              status: 'FAILED',
              paymentStatus: 'FAILED',
              failureReason: 'Simulated authorization declined.',
              retryCount: 1,
            },
          });
        }
        return json({
          session: {
            ...openSession,
            status: 'COMPLETE',
            paymentStatus: 'PAID',
            paymentId: 'pay_sbx_clumsy1',
            redirectUrl: `https://clumsy.example.test/return?session_id=${ID}&order_ref=CLUMSY-1001&status=succeeded`,
          },
        });
      }
      return json(openSession);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<HostedCheckout sessionId={ID} />);

    expect(await screen.findByText('Clumsy Canvas Backpack')).toBeInTheDocument();
    expect(screen.getAllByText('£58.80').length).toBeGreaterThan(0);
    expect(screen.getByTestId('sandbox-mode-badge')).toHaveTextContent('SANDBOX');
    // Never renders real card number or CVV inputs in sandbox mode
    expect(screen.queryByRole('textbox', { name: /card number/i })).toBeNull();
    expect(screen.queryByRole('textbox', { name: /cvv|cvc/i })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Pay Now/i }));
    expect(await screen.findByTestId('checkout-failed')).toHaveTextContent('1/3 retries used');

    fireEvent.click(screen.getByRole('button', { name: /Retry Pay/i }));
    expect(await screen.findByTestId('checkout-succeeded')).toHaveTextContent('pay_sbx_clumsy1');
    expect(screen.getByRole('link', { name: /Return to Clumsy Apparel/i })).toHaveAttribute(
      'href',
      expect.stringContaining(`session_id=${ID}`),
    );
  });

  it('refuses invalid checkout session ID format immediately', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<HostedCheckout sessionId="invalid-id" />);
    expect(screen.getByRole('alert')).toHaveTextContent('invalid');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
