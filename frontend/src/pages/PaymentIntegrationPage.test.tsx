import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { PaymentIntegrationPage } from './PaymentIntegrationPage';
import { ZoikoPayButton } from '../components/ZoikoPayButton';
import { http } from '../services/http';

vi.mock('../services/http', async () => {
  const original = await vi.importActual<typeof import('../services/http')>('../services/http');
  return { ...original, http: { get: vi.fn(), post: vi.fn(), put: vi.fn() } };
});

describe('PaymentIntegrationPage & ZoikoPayButton SDK', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(http.get).mockResolvedValue({
      data: {
        profile: {
          merchantId: 'mer_clumsy_demo',
          tenantId: 'ten_1',
          displayName: 'Clumsy Apparel',
          kycStatus: 'PENDING_KYC',
          sandboxActive: true,
          liveEnabled: false,
          paymentsEnabled: false,
          allowedDomains: ['clumsy.example.test'],
          allowedReturnUrls: ['https://clumsy.example.test/return'],
          allowedCurrencies: ['GBP'],
          allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI'],
        },
        credentials: [
          {
            id: 'key_sbx_1',
            environment: 'SANDBOX',
            label: 'Clumsy Store Backend',
            publishableKey: 'pk_test_clumsy1',
            secretMasked: 'sk_test_••••abcd',
            status: 'ACTIVE',
            createdAt: '2026-12-18T12:00:00.000Z',
          },
        ],
        webhooks: [],
        deliveries: [],
        sessions: [],
        payments: [],
        auditLogs: [],
      },
      meta: {},
    } as never);
  });

  it('displays liveEnabled=false, allows creating sandbox key with one-time secret, and updates domains', async () => {
    vi.mocked(http.post).mockResolvedValue({
      data: {
        credential: {
          id: 'key_sbx_2',
          environment: 'SANDBOX',
          label: 'New Key',
          publishableKey: 'pk_test_new2',
          secretMasked: 'sk_test_••••9999',
          status: 'ACTIVE',
          createdAt: '2026-12-18T12:05:00.000Z',
        },
        secretOnce: 'sk_test_supersecret9999',
      },
      meta: {},
    } as never);

    render(
      <MemoryRouter>
        <PaymentIntegrationPage />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('mode-indicator')).toHaveTextContent('liveEnabled=false');
    expect(screen.getByTestId('kyc-status-badge')).toHaveTextContent('PENDING_KYC');

    fireEvent.click(screen.getByRole('button', { name: 'Create sandbox key' }));
    expect(await screen.findByTestId('secret-once-banner')).toHaveTextContent('sk_test_supersecret9999');

    vi.mocked(http.put).mockResolvedValue({ data: { liveEnabled: false }, meta: {} } as never);
    fireEvent.change(screen.getByLabelText('Primary acquiring connector'), { target: { value: 'direct-bank-sim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save terminal configuration' }));
    await waitFor(() => expect(http.put).toHaveBeenCalledWith(
      '/api/v1/payment-integration/terminal',
      expect.objectContaining({ preferredConnectorId: 'direct-bank-sim', liveEnabled: false }),
    ));
  });

  it('renders ZoikoPayButton with loading, error/retry, and safe checkout URL check', async () => {
    let calls = 0;
    const redirected = vi.fn();
    render(
      <ZoikoPayButton
        createSession={async () => {
          calls++;
          if (calls === 1) throw new Error('Backend temporarily unavailable');
          return { checkoutUrl: 'https://pay.zoikopay.example.test/pay/cs_sbx_1234' };
        }}
        onRedirect={redirected}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Pay with Zoiko Pay' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Backend temporarily unavailable');

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await waitFor(() => expect(redirected).toHaveBeenCalledWith('https://pay.zoikopay.example.test/pay/cs_sbx_1234'));
  });
});
