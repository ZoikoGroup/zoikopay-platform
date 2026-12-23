import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostedCheckout } from './HostedCheckout';

const ID = `cs_sbx_${'b'.repeat(32)}`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

afterEach(() => vi.unstubAllGlobals());

describe('Phase 2 Capability-Driven Checkout & Isolated Hosted Fields Bridge', () => {
  it('renders only enabled capability methods, filters spoofed postMessages, and forwards only opaque pmt_ refs', async () => {
    const payBodies: Record<string, unknown>[] = [];
    const sessionWithCaps = {
      id: ID,
      tenantId: 'ten_p2',
      merchantName: 'Alpha Merchant',
      brandColor: '#0f766e',
      orderId: 'ORD-P2-1',
      subtotalMinor: 4000,
      taxMinor: 0,
      totalAmountMinor: 4000,
      currency: 'GBP',
      productDescription: 'Pro License',
      customerReference: 'cust_1',
      allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI', 'MOCK_WALLET'],
      availableMethods: [
        { id: 'MOCK_CARD', canonicalMethod: 'card', label: 'Card (Hosted Fields)', enabled: true, requiresHostedFields: true, sandboxOnly: true },
        { id: 'MOCK_WALLET', canonicalMethod: 'apple_pay', label: 'Apple Pay (Sandbox Wallet)', enabled: true, requiresWalletEnvelope: true, sandboxOnly: true },
        { id: 'MOCK_UPI', canonicalMethod: 'upi', label: 'UPI / Instant Pay', enabled: false, reasonIfDisabled: 'UPI is available for INR currency only.', sandboxOnly: true },
      ],
      status: 'OPEN',
      paymentStatus: 'UNPAID',
      retryCount: 0,
      maxRetries: 3,
      expiresAt: '2026-12-20T00:00:00.000Z',
      cancelReturnUrl: 'https://alpha.example.test/cancel',
      redirectUrl: null,
      livemode: false,
      simulated: true,
    };

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/hosted/${ID}`)) return json(sessionWithCaps);
      if (url.endsWith('/saved-methods')) return json([]);
      if (url.endsWith('/token-session')) {
        return json({
          tokenSessionId: 'tks_0196f300000070008000000000000001',
          csrfNonce: 'nonce_expected_123',
          allowedOrigin: window.location.origin,
          vaultIntakeUrl: '/api/v1/checkout/hosted/vault/tokens',
        }, 201);
      }
      if (url.endsWith('/pay') && init?.body) {
        payBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return json({
          session: { ...sessionWithCaps, status: 'COMPLETE', paymentStatus: 'PAID', paymentId: 'pay_sbx_ok' },
        });
      }
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<HostedCheckout sessionId={ID} />);

    expect(await screen.findByText('Card (Hosted Fields)')).toBeInTheDocument();
    expect(screen.getByText('Apple Pay (Sandbox Wallet)')).toBeInTheDocument();
    // Disabled UPI radio must not be enabled in radio group; shown only as unavailable notice.
    expect(screen.queryByRole('radio', { name: /UPI/i })).toBeNull();
    expect(screen.getByTestId('ineligible-methods')).toHaveTextContent('UPI is available for INR currency only.');

    // Open isolated Hosted Fields frame.
    fireEvent.click(screen.getByRole('button', { name: /Open Isolated Hosted Fields/i }));
    expect(await screen.findByTitle('Zoiko Pay Hosted Payment Fields')).toBeInTheDocument();

    // Spoofed foreign origin or wrong nonce postMessage MUST be ignored.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: 'https://evil.attacker.test',
        data: { type: 'ZOIKO_HOSTED_TOKENIZED', sessionNonce: 'nonce_expected_123', tokenRef: 'pmt_evil' },
      }));
      window.dispatchEvent(new MessageEvent('message', {
        origin: window.location.origin,
        data: { type: 'ZOIKO_HOSTED_TOKENIZED', sessionNonce: 'wrong_nonce', tokenRef: 'pmt_bad_nonce' },
      }));
    });
    expect(screen.queryByTestId('tokenized-instrument-badge')).toBeNull();

    // Valid origin + expected sessionNonce sets ONLY opaque pmt_ ref.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        origin: window.location.origin,
        data: {
          type: 'ZOIKO_HOSTED_TOKENIZED',
          sessionNonce: 'nonce_expected_123',
          tokenRef: 'pmt_0196f300000070008000000000000099',
          summary: { methodType: 'card', brand: 'visa', last4: '4242' },
        },
      }));
    });
    expect(await screen.findByTestId('tokenized-instrument-badge')).toHaveTextContent('pmt_0196f300000070008000000000000099');

    fireEvent.click(screen.getByRole('button', { name: /Pay Now/i }));
    expect(await screen.findByTestId('checkout-succeeded')).toBeInTheDocument();
    expect(payBodies[0]).toMatchObject({
      method: 'card',
      instrumentToken: 'pmt_0196f300000070008000000000000099',
    });
  });
});
