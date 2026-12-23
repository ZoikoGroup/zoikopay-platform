import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostedCheckout } from './HostedCheckout';

const ID = `cs_sbx_${'c'.repeat(32)}`;
const json = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status });

const paymentRequest = {
  countryCode: 'GB',
  currencyCode: 'GBP',
  supportedNetworks: ['visa', 'masterCard'],
  merchantCapabilities: ['supports3DS'],
  total: { label: 'Alpha Merchant', amount: '40.00', type: 'final' },
};

function sessionView(applePay: Record<string, unknown>) {
  return {
    id: ID,
    tenantId: 'ten_ap',
    merchantName: 'Alpha Merchant',
    brandColor: '#0f766e',
    orderId: 'ORD-AP-1',
    subtotalMinor: 4000,
    taxMinor: 0,
    totalAmountMinor: 4000,
    currency: 'GBP',
    productDescription: 'Pro License',
    allowedPaymentMethods: ['MOCK_CARD', 'MOCK_WALLET'],
    availableMethods: [
      { id: 'MOCK_WALLET', canonicalMethod: 'apple_pay', label: 'Apple Pay', enabled: true, requiresWalletEnvelope: true, sandboxOnly: true },
      { id: 'MOCK_CARD', canonicalMethod: 'card', label: 'Card (Hosted Fields)', enabled: true, requiresHostedFields: true, sandboxOnly: true },
    ],
    walletCapabilities: { applePay },
    status: 'OPEN',
    paymentStatus: 'UNPAID',
    retryCount: 0,
    maxRetries: 3,
    expiresAt: '2026-12-31T00:00:00.000Z',
    cancelReturnUrl: 'https://alpha.example.test/cancel',
    redirectUrl: null,
    livemode: false,
    simulated: true,
  };
}

/** Stand-in for Safari's ApplePaySession that records what the page does with it. */
function installApplePaySession(canMakePayments = true) {
  const created: Array<{
    version: number;
    request: unknown;
    instance: {
      onvalidatemerchant: ((e: { validationURL: string }) => void) | null;
      onpaymentauthorized: ((e: { payment: { token: unknown } }) => void) | null;
      oncancel: (() => void) | null;
      begin: ReturnType<typeof vi.fn>;
      abort: ReturnType<typeof vi.fn>;
      completeMerchantValidation: ReturnType<typeof vi.fn>;
      completePayment: ReturnType<typeof vi.fn>;
    };
  }> = [];
  class FakeApplePaySession {
    static STATUS_SUCCESS = 0;
    static STATUS_FAILURE = 1;
    static canMakePayments = () => canMakePayments;
    onvalidatemerchant = null;
    onpaymentauthorized = null;
    oncancel = null;
    begin = vi.fn();
    abort = vi.fn();
    completeMerchantValidation = vi.fn();
    completePayment = vi.fn();
    constructor(version: number, request: unknown) {
      created.push({ version, request, instance: this });
    }
  }
  vi.stubGlobal('ApplePaySession', FakeApplePaySession);
  return created;
}

afterEach(() => vi.unstubAllGlobals());

describe('Hosted checkout Apple Pay', () => {
  it('states why Apple Pay is unavailable and offers no simulated outcome or pay button for it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith(`/hosted/${ID}`)
      ? json(sessionView({ available: false, unavailableReason: 'Apple Pay needs the Apple Pay merchant certificate and payment processor credentials.' }))
      : json({}))));
    render(<HostedCheckout sessionId={ID} />);
    expect(await screen.findByTestId('apple-pay-unavailable')).toHaveTextContent('merchant certificate and payment processor credentials');
    expect(screen.queryByLabelText('Sandbox outcome simulation')).toBeNull();
    expect(screen.queryByRole('button', { name: /Pay Now/ })).toBeNull();
    expect(screen.queryByTestId('apple-pay-button')).toBeNull();

    // Other methods keep their existing controls.
    fireEvent.click(screen.getByRole('radio', { name: /Card \(Hosted Fields\)/ }));
    expect(screen.getByLabelText('Sandbox outcome simulation')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Pay Now/ })).toBeInTheDocument();
  });

  it('asks for a supported Apple device when the browser cannot make Apple Pay payments', async () => {
    installApplePaySession(false);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (url.endsWith(`/hosted/${ID}`) ? json(sessionView({ available: true, paymentRequest })) : json({}))));
    render(<HostedCheckout sessionId={ID} />);
    expect(await screen.findByTestId('apple-pay-unavailable')).toHaveTextContent('Safari on a supported Apple device');
  });

  it('validates the merchant, tokenizes through the vault and pays with an idempotency key', async () => {
    const created = installApplePaySession(true);
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const view = sessionView({ available: true, paymentRequest });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith(`/hosted/${ID}`)) return json(view);
      if (url.endsWith('/apple-pay/merchant-session')) return json({ merchantSession: { merchantSessionIdentifier: 'SSH1' } });
      if (url.endsWith('/token-session')) {
        return json({ tokenSessionId: 'tks_1', csrfNonce: 'nonce_1', allowedOrigin: window.location.origin, vaultIntakeUrl: '/api/v1/checkout/hosted/vault/tokens' }, 201);
      }
      if (url.endsWith('/vault/tokens')) return new Response(JSON.stringify({ token_ref: 'pmt_ap_1', usage_mode: 'SINGLE_USE' }), { status: 201 });
      if (url.endsWith('/pay')) {
        return json({ session: { ...view, status: 'COMPLETE', paymentStatus: 'PAID', paymentId: 'pay_sbx_ap' }, payment: { status: 'SUCCEEDED' } });
      }
      return json({});
    }));
    render(<HostedCheckout sessionId={ID} />);
    fireEvent.click(await screen.findByTestId('apple-pay-button'));

    expect(created).toHaveLength(1);
    const ap = created[0]!;
    expect(ap.version).toBe(3);
    expect(ap.request).toEqual(paymentRequest);
    expect(ap.instance.begin).toHaveBeenCalledTimes(1);

    await act(async () => {
      ap.instance.onvalidatemerchant?.({ validationURL: 'https://apple-pay-gateway-cert.apple.com/paymentservices/startSession' });
      await new Promise(r => setTimeout(r, 0));
    });
    const ms = calls.find(c => c.url.endsWith('/apple-pay/merchant-session'))!;
    expect(JSON.parse(String(ms.init?.body))).toEqual({ validationURL: 'https://apple-pay-gateway-cert.apple.com/paymentservices/startSession' });
    expect(ap.instance.completeMerchantValidation).toHaveBeenCalledWith({ merchantSessionIdentifier: 'SSH1' });

    const pkToken = {
      paymentData: { version: 'EC_v1', data: 'ZGF0YQ==', signature: 'c2ln', header: { publicKeyHash: 'aA==', transactionId: 'AB' } },
      paymentMethod: { displayName: 'Visa 0224', network: 'Visa', type: 'debit', paymentPass: { primaryAccountIdentifier: 'x' } },
      transactionIdentifier: 'AB',
      billingContact: { givenName: 'Ada' },
    };
    await act(async () => {
      ap.instance.onpaymentauthorized?.({ payment: { token: pkToken } });
      await new Promise(r => setTimeout(r, 0));
    });
    const vault = calls.find(c => c.url.endsWith('/vault/tokens'))!;
    expect((vault.init?.headers as Record<string, string>)['X-Zoiko-Token-Nonce']).toBe('nonce_1');
    // Signed paymentData is passed unchanged; fields the vault does not accept are dropped.
    expect(JSON.parse(String(vault.init?.body))).toEqual({
      token_session_id: 'tks_1',
      tenant_id: expect.anything(),
      method_type: 'apple_pay',
      apple_pay: { paymentData: pkToken.paymentData, paymentMethod: { displayName: 'Visa 0224', network: 'Visa', type: 'debit' }, transactionIdentifier: 'AB' },
    });
    const pay = calls.find(c => c.url.endsWith('/pay'))!;
    expect((pay.init?.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^ap-/);
    expect(JSON.parse(String(pay.init?.body))).toEqual({ method: 'apple_pay', instrumentToken: 'pmt_ap_1' });
    expect(ap.instance.completePayment).toHaveBeenCalledWith(0);
    expect(await screen.findByTestId('checkout-succeeded')).toBeInTheDocument();
  });

  it('reports failure to the Apple Pay sheet when the processor does not authorize', async () => {
    const created = installApplePaySession(true);
    const view = sessionView({ available: true, paymentRequest });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith(`/hosted/${ID}`)) return json(view);
      if (url.endsWith('/token-session')) return json({ tokenSessionId: 'tks_1', csrfNonce: 'n', allowedOrigin: '', vaultIntakeUrl: '/api/v1/checkout/hosted/vault/tokens' }, 201);
      if (url.endsWith('/vault/tokens')) return new Response(JSON.stringify({ token_ref: 'pmt_ap_2' }), { status: 201 });
      if (url.endsWith('/pay')) return json({ session: { ...view, status: 'FAILED', failureReason: 'Refused' }, payment: { status: 'FAILED' } });
      return json({});
    }));
    render(<HostedCheckout sessionId={ID} />);
    fireEvent.click(await screen.findByTestId('apple-pay-button'));
    await act(async () => {
      created[0]!.instance.onpaymentauthorized?.({ payment: { token: {} } });
      await new Promise(r => setTimeout(r, 0));
    });
    expect(created[0]!.instance.completePayment).toHaveBeenCalledWith(1);
    expect(await screen.findByTestId('checkout-failed')).toHaveTextContent('Refused');
  });

  it('rejects a vault refusal without calling pay', async () => {
    const created = installApplePaySession(true);
    const payCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith(`/hosted/${ID}`)) return json(sessionView({ available: true, paymentRequest }));
      if (url.endsWith('/token-session')) return json({ tokenSessionId: 'tks_1', csrfNonce: 'n', allowedOrigin: '', vaultIntakeUrl: '/api/v1/checkout/hosted/vault/tokens' }, 201);
      if (url.endsWith('/vault/tokens')) return new Response(JSON.stringify({ title: 'Apple Pay token rejected: Apple Pay token signature is invalid.' }), { status: 422 });
      if (url.endsWith('/pay')) payCalls.push(url);
      return json({});
    }));
    render(<HostedCheckout sessionId={ID} />);
    fireEvent.click(await screen.findByTestId('apple-pay-button'));
    await act(async () => {
      created[0]!.instance.onpaymentauthorized?.({ payment: { token: {} } });
      await new Promise(r => setTimeout(r, 0));
    });
    expect(payCalls).toHaveLength(0);
    expect(created[0]!.instance.completePayment).toHaveBeenCalledWith(1);
    expect(await screen.findByText(/signature is invalid/)).toBeInTheDocument();
  });
});
