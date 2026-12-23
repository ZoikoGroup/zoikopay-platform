/**
 * Isolated console backend for the hosted-checkout browser check (frontend/scripts/checkout-browser-e2e.mjs).
 *
 * In-memory only: it never touches the local database, Keycloak or the running console. One synthetic TEST
 * merchant, a sandbox API key and a webhook endpoint pointing at a local receiver are created at start-up and
 * printed as one JSON line on stdout. Synthetic data only; sandbox card outcomes are simulated by design.
 *
 *   tsx scripts/checkout-e2e-server.mts   (env: E2E_BFF_PORT, E2E_WEBHOOK_PORT, E2E_PUBLIC_ORIGIN)
 */
import { createServer } from 'node:http';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { verifyMerchantWebhook } from '../src/payments/merchantWebhooks.js';
import { MockSandboxProcessor } from '../src/payments/processor.js';
import { PaymentIntegrationService } from '../src/payments/store.js';
import { IsolatedLocalVaultStore } from '../src/payments/vaultClient.js';
import { HealthMonitor } from '../src/services/health.js';
import { FakeAccounts, FakeIdp, testConfig } from '../test/helpers.js';
import { TestDirectory } from '../test/memberships.js';

const bffPort = Number(process.env.E2E_BFF_PORT ?? 4300);
const hookPort = Number(process.env.E2E_WEBHOOK_PORT ?? 4399);
const publicOrigin = process.env.E2E_PUBLIC_ORIGIN ?? 'http://localhost:5181';
// Optional second client (the ZoikoTime TEST integration kit): its webhook URL and return-URL origin.
const kitWebhookUrl = process.env.E2E_KIT_WEBHOOK_URL;
const kitOrigin = process.env.E2E_KIT_ORIGIN;

// Merchant webhook receiver: records every delivery with its signature check result.
const received: Array<{ type: string; signatureValid: boolean; simulated: unknown; livemode: unknown; data: unknown }> = [];
let signingSecret = '';
createServer((req, res) => {
  if (req.method === 'GET' && req.url?.startsWith('/return/')) {
    // Stands in for the merchant's success / cancel page.
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Merchant return</title><h1>Merchant return page</h1>');
    return;
  }
  if (req.method === 'GET' && req.url === '/received') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(received));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/hooks') {
    res.writeHead(404);
    res.end();
    return;
  }
  const chunks: Buffer[] = [];
  req.on('data', c => chunks.push(c as Buffer));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const check = verifyMerchantWebhook({
      signatureHeader: String(req.headers['zoikopay-signature'] ?? ''),
      rawBody: raw,
      secrets: [signingSecret],
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    const body = JSON.parse(raw || '{}') as { type?: string; data?: Record<string, unknown> };
    received.push({ type: body.type ?? '', signatureValid: check.valid, simulated: body.data?.simulated, livemode: body.data?.livemode, data: body.data });
    res.writeHead(200);
    res.end('ok');
  });
}).listen(hookPort, '127.0.0.1');

const vault = new IsolatedLocalVaultStore('/api/v1/checkout/hosted/vault/tokens');
const paymentIntegration = new PaymentIntegrationService({
  publicOrigin,
  processor: new MockSandboxProcessor(),
  vault,
  allowLoopback: true,
  applePay: { missing: ['Apple Pay is not configured in this isolated check.'] },
});
const config = { ...testConfig, publicOrigin };
const { app } = createApp({
  config,
  log: pino({ level: 'silent' }),
  idp: new FakeIdp(() => Date.now()),
  accounts: new FakeAccounts(),
  directory: new TestDirectory(),
  health: new HealthMonitor([], config.oidc.issuer, pino({ level: 'silent' })),
  paymentIntegration,
});

const tenantId = 'ten_e2e_synthetic';
const profile = await paymentIntegration.registerMerchant(tenantId, 'le_uk', 'op_e2e', {
  displayName: 'Synthetic Workforce Ltd',
  kycStatus: 'APPROVED',
  allowedDomains: ['localhost', '127.0.0.1'],
  allowedReturnUrls: [
    `http://127.0.0.1:${hookPort}/return/done`, `http://127.0.0.1:${hookPort}/return/cancel`,
    ...(kitOrigin ? [`${kitOrigin}/billing/return`, `${kitOrigin}/billing/cancel`] : []),
  ],
  allowedCurrencies: ['GBP', 'USD', 'INR', 'EUR'],
  allowedPaymentMethods: ['MOCK_CARD', 'MOCK_UPI', 'MOCK_NETBANKING', 'MOCK_WALLET', 'MOCK_SUBSCRIPTION'],
});
const cred = await paymentIntegration.createCredential(profile.tenantId, profile.merchantId, 'op_e2e', 'e2e', 'SANDBOX');
const hook = await paymentIntegration.addWebhookEndpoint(profile.tenantId, profile.merchantId, 'op_e2e', {
  url: `http://127.0.0.1:${hookPort}/hooks`,
  description: 'e2e receiver',
  events: ['payment.succeeded', 'payment.failed', 'payment.pending', 'payment.refunded', 'checkout.session.completed', 'checkout.session.expired'],
});
signingSecret = hook.signingSecretOnce;
const kitHook = kitWebhookUrl
  ? await paymentIntegration.addWebhookEndpoint(profile.tenantId, profile.merchantId, 'op_e2e', {
    url: kitWebhookUrl,
    description: 'ZoikoTime TEST kit',
    events: ['payment.succeeded', 'payment.failed', 'payment.pending', 'payment.refunded', 'checkout.session.completed',
      'checkout.session.expired', 'mandate.created', 'mandate.revoked'],
  })
  : undefined;

app.listen(bffPort, '127.0.0.1', () => {
  process.stdout.write(`${JSON.stringify({ ready: true, sk: cred.secretOnce, tenantId: profile.tenantId, merchantId: profile.merchantId, webhooks: `http://127.0.0.1:${hookPort}/received`, returnBase: `http://127.0.0.1:${hookPort}/return`, kitWebhookSecret: kitHook?.signingSecretOnce })}\n`);
});
