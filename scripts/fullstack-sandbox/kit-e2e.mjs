/**
 * ZoikoTime TEST kit journey against the isolated full-stack SANDBOX (scripts/fullstack-sandbox): the kit's own browser
 * test (examples/zoikotime-kit/scripts/journey-e2e.mjs) in external mode, so its subscriptions, renewals, refunds,
 * upgrades and cancellations run through the console backend with PostgreSQL, the Go vault, Go execution (BC-03/BC-04,
 * mock PSP) and the Go ledger. Synthetic data only; every payment is SIMULATED; LIVE stays refused.
 *
 *   node scripts/fullstack-sandbox/kit-e2e.mjs [screenshotDir]
 *
 * Setup through the signed-in console (merchant.owner, tenant A): the kit's return URLs are added to the merchant's
 * allowed return URLs, a sandbox key is issued, and a webhook endpoint for the kit is registered.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const { chromium } = await import(pathToFileURL(path.join(root, 'frontend/node_modules/playwright-core/index.mjs')).href);

const WEB = 'http://localhost:15173';
const BFF = 'http://127.0.0.1:14000';
const KIT = 'http://127.0.0.1:4500';
const RETURN_URL = 'http://127.0.0.1:14399/return';
const RUN = Date.now().toString(36);

const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(WEB + '/');
await page.getByLabel('Work email or username').fill('merchant.owner');
await page.getByLabel('Password', { exact: true }).fill('Zoiko@123');
await page.getByRole('button', { name: 'Log In' }).click();
await page.waitForURL(u => u.origin === WEB, { timeout: 30000 });
const api = async (method, p, body) => {
  const r = await page.request.fetch(WEB + p, { method, headers: { Origin: WEB, 'Content-Type': 'application/json' }, ...(body ? { data: body } : {}) });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};
for (let i = 0; i < 30 && (await api('GET', '/api/v1/me')).status !== 200; i++) await new Promise(r => setTimeout(r, 500));

const dom = await api('PUT', '/api/v1/payment-integration/domains', {
  kycStatus: 'APPROVED', allowedDomains: ['localhost', '127.0.0.1'],
  allowedReturnUrls: [RETURN_URL, `${KIT}/billing/return`, `${KIT}/billing/cancel`],
});
const key = await api('POST', '/api/v1/payment-integration/keys', { label: `zoikotime kit ${RUN}` });
const hook = await api('POST', '/api/v1/payment-integration/webhooks', {
  url: `${KIT}/webhooks/zoikopay`, description: `ZoikoTime TEST kit ${RUN}`,
  events: ['payment.succeeded', 'payment.failed', 'payment.pending', 'payment.refunded', 'checkout.session.completed',
    'checkout.session.expired', 'mandate.created', 'mandate.revoked'],
});
const merchant = (await api('GET', '/api/v1/payment-integration/overview')).body.data?.profile?.displayName;
await browser.close();
if (dom.status !== 200 || key.status !== 201 || hook.status !== 201 || !merchant) {
  console.error(`kit setup failed: domains=${dom.status} key=${key.status} webhook=${hook.status} merchant=${merchant}`);
  process.exit(1);
}
console.log(`kit setup: return URLs, key and webhook registered for "${merchant}"`);

const child = spawn(process.execPath, [path.join(root, 'examples/zoikotime-kit/scripts/journey-e2e.mjs'), ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env,
    KIT_E2E_ZP_BFF: BFF, KIT_E2E_ZP_WEB: WEB, KIT_E2E_ZP_SK: key.body.data.secretOnce,
    KIT_E2E_ZP_WEBHOOK_SECRET: hook.body.data.signingSecretOnce, KIT_E2E_ZP_MERCHANT: merchant,
  },
});
child.on('exit', code => process.exit(code ?? 1));
