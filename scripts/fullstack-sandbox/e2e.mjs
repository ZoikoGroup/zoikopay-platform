/**
 * Full-stack SANDBOX end-to-end verification against REAL running services (no mocked service connections):
 * Keycloak (Zoiko iD stand-in) -> console frontend (15173) -> console backend (14000, PostgreSQL store) ->
 * D1 gateway (18080) / D2 execution (18081, mTLS 18481, Temporal) -> BC-04 -> mock PSP (18090) /
 * D3 vault (18085 intake, mTLS 18482) / finance (18483). Isolated Compose project "zpfst" only.
 *
 * Everything is TEST and simulated: synthetic cards (approved test ranges only), no real money, LIVE refused.
 *   bash scripts/fullstack-sandbox/up.sh && bash scripts/fullstack-sandbox/start.sh && node scripts/fullstack-sandbox/e2e.mjs [shotsDir]
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const { chromium } = await import(pathToFileURL(path.join(root, 'frontend/node_modules/playwright-core/index.mjs')).href);

const WEB = 'http://localhost:15173';
const BFF = 'http://localhost:14000';
const RECV_PORT = 14399;
const RETURN_URL = `http://127.0.0.1:${RECV_PORT}/return`;
const PASSWORD = 'Zoiko@123'; // local Keycloak fixture accounts (deploy/compose/keycloak), synthetic only
const TENANT_A = 'ten_019a0000000170008000000000000001';
const MERCHANT_A = 'mer_019a0000010170008000000000000101';
const shots = process.argv[2] ?? path.join(root, 'backend/.data/fullstack-sandbox/shots');
mkdirSync(shots, { recursive: true });
const RUN = Date.now().toString(36);

// ---------- results ----------
const results = [];
let section = '';
const check = (name, ok, detail = '') => {
  results.push({ section, name, ok: Boolean(ok), detail: String(detail).slice(0, 300) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${section}] ${name}${detail ? ` — ${String(detail).slice(0, 220)}` : ''}`);
};
const stopped = new Set();
// FST_ONLY=<regex> runs only matching sections (plus the sign-in and merchant setup they depend on).
const ONLY = process.env.FST_ONLY ? new RegExp(process.env.FST_ONLY, 'i') : undefined;
async function run(name, fn) {
  if (ONLY && !ONLY.test(name) && !/^(Preflight|Sign-in|Merchant setup)/.test(name)) return;
  section = name;
  console.log(`\n== ${name}`);
  try { await fn(); } catch (err) { check('section completed without an unexpected error', false, err?.stack?.split('\n').slice(0, 3).join(' | ') ?? err); }
  // A section that stops a service must never leave it down for the next section.
  for (const svc of [...stopped]) { console.log(`   (restoring ${svc})`); startService(svc); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 1000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn().catch(() => undefined); if (v) return v; if (Date.now() > end) return v; await sleep(step); }
}

// ---------- isolated database (read-only checks) ----------
function sql(db, query) {
  const out = execFileSync('docker', ['compose', '-p', 'zpfst', '-f', path.join(root, 'deploy/compose/compose.yaml'),
    '-f', path.join(here, 'compose.override.yaml'), 'exec', '-T', 'postgres', 'psql', '-X', '-q', '-t', '-A', '-F', '\t', '-U', 'postgres', '-d', db, '-c', query],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return out.trim() ? out.trim().split('\n').map(l => l.split('\t')) : [];
}

// ---------- service control (isolated stack only) ----------
const PORTS = { gateway: 18080, execution: 18081, finance: 18082, vault: 18085, mockpsp: 18090, bff: 14000 };
function stopService(name) {
  const pids = spawnSync('lsof', ['-tiTCP:' + PORTS[name], '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean);
  for (const p of pids) { try { process.kill(Number(p), 'SIGTERM'); } catch { /* gone */ } }
  stopped.add(name);
  for (let i = 0; i < 40; i++) {
    if (!spawnSync('lsof', ['-tiTCP:' + PORTS[name], '-sTCP:LISTEN'], { encoding: 'utf8' }).stdout.trim()) return true;
    spawnSync('sleep', ['0.25']);
  }
  return false;
}
function startService(name) {
  const r = spawnSync('bash', [path.join(here, 'start.sh'), name], { cwd: root, stdio: 'ignore', timeout: 240000 });
  if (r.status === 0) stopped.delete(name);
  return r.status === 0;
}

// ---------- webhook receiver ----------
const hooks = [];
let webhookSecret = '';
const recv = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => { body += c; });
  req.on('end', () => {
    // Only this run's endpoint: endpoints registered by earlier runs sign with their own secrets.
    if (req.url === `/hooks/${RUN}`) hooks.push({ headers: req.headers, body, at: Date.now() });
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
});
await new Promise(r => recv.listen(RECV_PORT, '127.0.0.1', r));
function verifyHook(h) {
  const sig = String(h.headers['zoikopay-signature'] ?? '');
  const m = /t=(\d+),v1=([a-f0-9]{64})/.exec(sig);
  if (!m || !webhookSecret) return false;
  return createHmac('sha256', webhookSecret).update(`${m[1]}.${h.body}`).digest('hex') === m[2];
}
const hookEvents = () => hooks.map(h => { try { return JSON.parse(h.body); } catch { return {}; } });
const hooksFor = (type, pred = () => true) => hookEvents().filter(e => e.type === type && pred(e.data ?? {}));

// The hosted checkout API is rate limited per IP (120/min); this suite runs every request from one host, so it waits
// for the window instead of failing (the limiter itself is checked by frontend/scripts/checkout-browser-e2e.mjs).
async function fetchRL(url, init) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, init);
    if (r.status !== 429 || i >= 6) return r;
    await sleep(12000);
  }
}
// ---------- merchant API (sk_test key, server to server) ----------
let sk = '';
let n = 0;
async function mapi(method, p, body, idem) {
  const headers = { Authorization: `Bearer ${sk}`, 'Content-Type': 'application/json' };
  if (idem) headers['Idempotency-Key'] = idem;
  const r = await fetchRL(WEB + p, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function newSession(extra = {}, { amountMinor = 2500, currency = 'GBP', customer = 'cust_fst_a' } = {}) {
  n++;
  const r = await mapi('POST', '/api/v1/checkout/sessions', {
    orderId: `FST-${RUN}-${n}`, amountMinor, currency, productDescription: `Full-stack order ${n}`,
    customerReference: customer, successUrl: RETURN_URL, cancelUrl: RETURN_URL, ...extra,
  }, `fst-${RUN}-session-${n}`);
  if (r.status !== 201) throw new Error(`session create ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  return r.body.data;
}
const hostedView = async id => (await (await fetchRL(`${WEB}/api/v1/checkout/hosted/${id}`)).json()).data;
const PAID = st => st === 'PAID' || st === 'SUCCEEDED';

// ---------- browser helpers ----------
const browser = await chromium.launch({ channel: 'chrome', headless: true });
async function signIn(username, { viewport = { width: 1440, height: 900 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  ctx.setDefaultTimeout(30000);
  const page = await ctx.newPage();
  await page.goto(WEB + '/');
  await page.getByLabel('Work email or username').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Log In' }).click();
  await page.waitForURL(u => u.origin === WEB, { timeout: 30000 });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const api = async (method, p, body) => {
    const r = await page.request.fetch(WEB + p, { method, headers: { Origin: WEB, 'Content-Type': 'application/json' }, ...(body ? { data: body } : {}) });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { j = t; }
    return { status: r.status(), body: j };
  };
  // The callback sets the console session asynchronously: wait until it answers, and surface a sign-in error.
  const me = await until(async () => (await api('GET', '/api/v1/me')).status === 200, 15000, 500);
  if (!me) console.log(`   (sign-in for ${username} has no session yet: ${page.url()})`);
  return { ctx, page, api };
}
async function openCheckout(ctx, id) {
  const page = await ctx.newPage();
  await page.goto(`${WEB}/pay/${id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1 }).waitFor();
  return page;
}
async function tokenize(page, { number = '5555555555554444', save = false, cvc = '123', month = '12', year = '2031' } = {}) {
  await page.locator('input[name="method"][value="card"]').check();
  await page.getByRole('button', { name: /Isolated Hosted Fields/ }).click();
  const frame = page.frameLocator('iframe[title="Zoiko Pay Hosted Payment Fields"]');
  await frame.getByLabel('Synthetic card number').fill(number);
  await frame.getByLabel('Expiration month').fill(month);
  await frame.getByLabel('Expiration year').fill(year);
  await frame.getByLabel('Transient CVC').fill(cvc);
  await frame.getByLabel('Cardholder name').fill('Synthetic Buyer');
  if (save) await frame.getByText(/Save payment method securely|authorize/i).first().click();
  await frame.getByRole('button', { name: 'Securely Tokenize Instrument' }).click();
  return frame;
}
const badgeRef = async page => {
  const t = await page.getByTestId('tokenized-instrument-badge').textContent({ timeout: 20000 }).catch(() => '');
  return /\b(pmt?_[0-9a-f]+)/.exec(t ?? '')?.[1];
};
async function payNow(page) {
  await page.getByRole('button', { name: /Pay Now|Retry Pay/ }).click();
  await until(async () => /succeeded|declined|failed|authorized|pending|processing/i.test(await page.locator('main, body').innerText()), 30000);
  await sleep(800);
}
const goIntent = pi => sql('zoikopay', `select intent_status, amount_requested_minor, captured_minor, capture_method, coalesce(payment_method_token_ref,''), coalesce(mandate_id::text,'') from payment.payment_intents where public_id='${pi}'`)[0];
const bffPayment = id => {
  const row = sql('zp_bff_sandbox', `select payload::text from onboarding.payment_transactions where id='${id}'`)[0];
  return row ? JSON.parse(row[0]) : undefined;
};

let owner;
let paidCard; // first successful card payment
let otherCard; // a second captured card payment (saved card)
try {
  // =====================================================================================================
  await run('Preflight: every real service is up and TEST-only', async () => {
    for (const [name, port] of Object.entries({ gateway: 18080, execution: 18081, finance: 18082, governance: 18083, 'outbox-relay': 18084, vault: 18085, mockpsp: 18090 })) {
      const h = await (await fetch(`http://127.0.0.1:${port}/healthz`)).json().catch(() => ({}));
      check(`${name} /healthz ok`, h.status === 'ok', JSON.stringify(h.checks ?? {}));
    }
    check('console backend live', (await fetch(`${BFF}/api/v1/health/live`)).ok);
    check('console frontend served', (await fetch(WEB + '/')).ok);
    const kc = await fetch('http://localhost:18180/realms/zoikopay/.well-known/openid-configuration');
    check('isolated Keycloak realm (18180) serves OIDC metadata', kc.ok);
    const env = sql('zoikopay', "select count(*) from payment.payment_intents where environment <> 'TEST'")[0]?.[0];
    check('no non-TEST payment intents exist in the isolated database', env === '0', `non-TEST rows=${env}`);
  });

  // =====================================================================================================
  await run('Sign-in, merchant permissions and dashboard access', async () => {
    owner = await signIn('merchant.owner');
    const me = await owner.api('GET', '/api/v1/me');
    check('merchant owner signs in through Keycloak; gateway grants read (MOWN)', me.status === 200 && me.body.data.personas.includes('MOWN'), me.body.data?.personas);
    check('session environment is TEST only', me.body.data.environment === 'TEST' && me.body.data.environments.join() === 'TEST');
    await owner.page.screenshot({ path: path.join(shots, '01-owner-dashboard.png') });
    check('dashboard renders for the owner', await owner.page.getByText(/Command Center|Dashboard/).first().isVisible());
    const ov = await owner.api('GET', '/api/v1/payment-integration/overview');
    check('owner can open the developer/payment integration area', ov.status === 200, ov.body.data?.profile?.merchantId);

    const ops = await signIn('merchant.ops');
    const meOps = await ops.api('GET', '/api/v1/me');
    check('merchant ops signs in with MOPS', meOps.body.data?.personas?.includes('MOPS'), meOps.body.data?.personas);
    const opsDev = await ops.api('GET', '/api/v1/payment-integration/overview');
    check('merchant ops may open the developer area (area.developers: MDEV, MOPS, MFIN, MOWN per 004/013)', opsDev.status === 200, opsDev.status);
    const opsFin = await ops.api('GET', '/api/v1/finance/balances?currency=GBP');
    check('merchant ops cannot open finance (area.finance) (403)', opsFin.status === 403, opsFin.status);
    await ops.ctx.close();

    const viewer = await signIn('merchant.viewer');
    const meV = await viewer.api('GET', '/api/v1/me');
    check('viewer of another tenant signs in with MVIEW', meV.body.data?.personas?.includes('MVIEW'), meV.body.data?.personas);
    const vDev = await viewer.api('GET', '/api/v1/payment-integration/overview');
    check('viewer cannot open the developer area (403)', vDev.status === 403, vDev.status);
    const vTenant = await viewer.api('GET', `/api/v1/payment-integration/overview?tenant=${TENANT_A}`);
    check('viewer cannot reach tenant A by query parameter', vTenant.status === 403, vTenant.status);
    await viewer.ctx.close();

    const nobody = await signIn('super.admin');
    const meN = await nobody.api('GET', '/api/v1/me');
    check('an account without merchant grants signs in but has no merchant access', meN.status === 200 && !meN.body.data.personas.some(p => p.startsWith('M')), meN.body.data?.personas);
    await nobody.ctx.close();

    const anon = await fetch(WEB + '/api/v1/payment-integration/overview');
    check('unauthenticated request is refused (401)', anon.status === 401, anon.status);
    const forged = await owner.page.request.fetch(WEB + '/api/v1/payment-integration/keys', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, data: {} });
    check('cross-origin write with a valid session is refused', forged.status() === 403, forged.status());

    const bad = await browser.newContext();
    const bp = await bad.newPage();
    await bp.goto(WEB + '/');
    await bp.getByLabel('Work email or username').fill('merchant.owner');
    await bp.getByLabel('Password', { exact: true }).fill('wrong-password-1');
    await bp.getByRole('button', { name: 'Log In' }).click();
    await sleep(1500);
    check('wrong password stays on the identity provider, no console session', !bp.url().startsWith(WEB) && (await bp.request.get(WEB + '/api/v1/me')).status() === 401, bp.url().slice(0, 60));
    await bad.close();
  });

  // =====================================================================================================
  await run('Merchant setup through the signed-in console API (LIVE refused)', async () => {
    const dom = await owner.api('PUT', '/api/v1/payment-integration/domains', { kycStatus: 'APPROVED', allowedDomains: ['localhost', '127.0.0.1'], allowedReturnUrls: [RETURN_URL] });
    check('owner configures domains and return URLs', dom.status === 200, dom.status);
    const live = await owner.api('POST', '/api/v1/payment-integration/keys', { label: 'live attempt', environment: 'LIVE' });
    const lc = live.body.data?.credential;
    check('a LIVE key request only creates a locked, unusable placeholder (no secret, INACTIVE_UNAPPROVED)', live.status >= 400 || (lc?.environment === 'LIVE' && lc?.status === 'INACTIVE_UNAPPROVED' && !live.body.data?.secretOnce), `${live.status} ${lc?.status ?? live.body?.title}`);
    const ov2 = await owner.api('GET', '/api/v1/payment-integration/overview');
    check('merchant profile stays LIVE-disabled', ov2.body.data?.profile?.liveEnabled === false);
    const key = await owner.api('POST', '/api/v1/payment-integration/keys', { label: `fullstack ${RUN}` });
    sk = key.body.data?.secretOnce ?? '';
    check('sandbox secret key issued once (sk_test_)', key.status === 201 && sk.startsWith('sk_test_'));
    const hook = await owner.api('POST', '/api/v1/payment-integration/webhooks', {
      url: `http://127.0.0.1:${RECV_PORT}/hooks/${RUN}`, description: 'Full-stack receiver',
      events: ['payment.succeeded', 'payment.failed', 'payment.pending', 'payment.refunded', 'payment.canceled', 'checkout.session.completed', 'mandate.created', 'mandate.revoked'],
    });
    webhookSecret = hook.body.data?.signingSecretOnce ?? '';
    check('webhook endpoint registered; signing secret shown once', hook.status === 201 && webhookSecret.length > 10, Object.keys(hook.body.data ?? {}));
    const bad = await mapi('POST', '/api/v1/checkout/sessions', { orderId: 'X', amountMinor: 100, currency: 'GBP', productDescription: 'x', customerReference: 'c', successUrl: 'https://evil.example/r', cancelUrl: RETURN_URL }, `fst-${RUN}-evil`);
    check('session with an unregistered return URL refused', bad.status === 400, bad.status);
    const noKey = await fetch(WEB + '/api/v1/checkout/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    check('merchant API without a key refused (401)', noKey.status === 401, noKey.status);
  });

  // =====================================================================================================
  await run('Card payments through Go vault + Go execution + BC-04 + mock PSP', async () => {
    const s = await newSession();
    const page = await openCheckout(owner.ctx, s.id);
    const frameBad = await tokenize(page, { number: '4987654321098769' });
    const alert = await frameBad.getByRole('alert').textContent({ timeout: 15000 }).catch(() => '');
    check('Go vault refuses a Luhn-valid card outside the synthetic test ranges', /synthetic|test card|not permitted|approved/i.test(alert ?? ''), alert);
    await page.reload(); await page.getByRole('heading', { level: 1 }).waitFor();
    await tokenize(page, { save: true });
    const pm = await badgeRef(page);
    check('card tokenized by the Go vault in the isolated frame (pm_ reference only)', /^pm_[0-9a-f]{32}$/.test(pm ?? ''), pm);
    check('parent page never contains the card number', !(await page.content()).includes('5555555555554444'));
    const vaultRow = sql('zoikopay_vault', `select status, display_summary->>'last4', display_summary->>'brand' from vault.payment_methods where public_id='${pm}'`)[0];
    check('saved method stored in the Go vault database (masked summary only)', vaultRow?.[0] === 'ACTIVE' && vaultRow?.[1] === '4444', vaultRow);
    await payNow(page);
    await page.screenshot({ path: path.join(shots, '02-card-paid.png'), fullPage: true });
    const v = await hostedView(s.id);
    check('checkout completes as paid', v.status === 'COMPLETE' && PAID(v.paymentStatus), `${v.status}/${v.paymentStatus}`);
    const p = bffPayment(v.paymentId);
    paidCard = { session: s, paymentId: v.paymentId, pi: p?.processorReference, pm };
    check('console backend recorded the Go intent (ZOIKO_GO_EXECUTION_ENGINE, pi_…)', p?.processorName === 'ZOIKO_GO_EXECUTION_ENGINE' && /^pi_/.test(p?.processorReference ?? ''), `${p?.processorName} ${p?.processorReference}`);
    const gi = goIntent(p?.processorReference);
    check('Go BC-03 intent SUCCEEDED, captured in full, paid with the vault pm_', gi?.[0] === 'SUCCEEDED' && gi?.[2] === '2500' && gi?.[4] === pm, gi);
    const ops = sql('zoikopay', `select count(*) from payment.payment_operations o join payment.payment_intents i on i.intent_id=o.intent_id where i.public_id='${p?.processorReference}'`)[0]?.[0];
    check('exactly one payment operation in BC-03 for the payment', ops === '1', ops);
    const hk = await until(async () => hooksFor('payment.succeeded', d => d.payment_id === v.paymentId).length > 0 && hooksFor('checkout.session.completed').length > 0, 15000);
    check('signed webhooks delivered for payment.succeeded and checkout.session.completed', hk);
    const signed = hooks.filter(h => h.body.includes(v.paymentId));
    check('every delivered webhook verifies with the endpoint secret (HMAC-SHA256)', signed.length > 0 && signed.every(verifyHook), `${signed.length} deliveries`);

    // Documented decline test card through the real stack.
    const s2 = await newSession();
    const p2 = await openCheckout(owner.ctx, s2.id);
    await tokenize(p2, { number: '4000000000000002' });
    await badgeRef(p2);
    await payNow(p2);
    const v2 = await hostedView(s2.id);
    check('documented decline test card 4000 0000 0000 0002 is declined end to end', v2.paymentStatus === 'FAILED', `${v2.status}/${v2.paymentStatus}`);
    const gi2 = goIntent(bffPayment(v2.paymentId)?.processorReference);
    check('Go intent for the decline test card is not SUCCEEDED', gi2 && gi2[0] !== 'SUCCEEDED', gi2);
    await p2.close();

    // Selector scenario with a real vault token.
    const s3 = await newSession();
    const p3 = await openCheckout(owner.ctx, s3.id);
    await tokenize(p3);
    await badgeRef(p3);
    await p3.selectOption('#hc-scenario', 'FAILED');
    await payNow(p3);
    const v3 = await hostedView(s3.id);
    check('sandbox outcome selector "FAILED" declines a vault card end to end', v3.paymentStatus === 'FAILED', `${v3.status}/${v3.paymentStatus}`);
    await p3.close();
    await page.close();
  });

  // =====================================================================================================
  await run('Saved cards in the Go vault: reuse, expiry update, removal', async () => {
    const s = await newSession();
    const page = await openCheckout(owner.ctx, s.id);
    const saved = page.getByRole('region', { name: 'Saved payment methods' });
    const visible = await saved.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    check('saved card from the Go vault listed on a new checkout for the same customer', visible && (await saved.innerText()).includes('4444'), visible ? (await saved.innerText()).slice(0, 80) : 'not shown');
    if (!visible) return;
    const pmId = paidCard.pm;
    const before = sql('zoikopay_vault', `select encode(sha256(s.ciphertext),'hex') from vault.payment_methods m join vault.payment_method_tokens t on t.payment_method_id=m.method_id join vault.encrypted_instruments s on s.token_id=t.token_id where m.public_id='${pmId}' order by t.created_at_utc limit 1`)[0]?.[0];
    await saved.getByRole('button', { name: /Update/ }).first().click();
    await page.getByTestId('saved-card-update').getByLabel(/New exp(iry)? month/i).fill('7');
    await page.getByTestId('saved-card-update').getByLabel(/New exp(iry)? year/i).fill('2034');
    await page.getByRole('button', { name: 'Save expiry' }).click();
    const updated = await until(async () => (await saved.innerText()).match(/07\s*\/\s*(20)?34/), 15000);
    check('expiry updated through the Go vault and shown on the checkout', updated, (await saved.innerText()).slice(0, 120));
    const row = sql('zoikopay_vault', `select display_summary->>'exp_month', display_summary->>'exp_year', status from vault.payment_methods where public_id='${pmId}'`)[0];
    check('Go vault stores the new expiry (metadata only)', row?.[0] === '7' && row?.[1] === '2034' && row?.[2] === 'ACTIVE', row);
    const after = sql('zoikopay_vault', `select encode(sha256(s.ciphertext),'hex') from vault.payment_methods m join vault.payment_method_tokens t on t.payment_method_id=m.method_id join vault.encrypted_instruments s on s.token_id=t.token_id where m.public_id='${pmId}' order by t.created_at_utc limit 1`)[0]?.[0];
    check('sealed card data unchanged by the expiry update', before && before === after, before ? 'same ciphertext digest' : 'ciphertext not found');
    const audit = sql('zoikopay_vault', "select count(*) from vault.token_audit_events where event_type='payment_method.expiry_updated'")[0]?.[0];
    check('vault audit event recorded for the expiry change', Number(audit) >= 1, audit);
    const idor = await fetch(`${WEB}/api/v1/checkout/hosted/${s.id}/saved-methods/pm_00000000000000000000000000000000/update`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: WEB }, body: JSON.stringify({ expMonth: 1, expYear: 2035 }) });
    check('updating an unknown or foreign saved card is refused', idor.status === 404 || idor.status === 400, idor.status);
    await saved.locator('input[type="radio"]').first().check();
    await payNow(page);
    const v = await hostedView(s.id);
    const gi = goIntent(bffPayment(v.paymentId)?.processorReference);
    otherCard = { paymentId: v.paymentId, pi: bffPayment(v.paymentId)?.processorReference };
    check('payment with the saved card succeeds in Go using the same pm_', PAID(v.paymentStatus) && gi?.[0] === 'SUCCEEDED' && gi?.[4] === pmId, `${v.paymentStatus} ${gi}`);
    await page.close();
  });

  // =====================================================================================================
  await run('Apple Pay and Google Pay SIMULATORS (clearly not genuine wallets)', async () => {
    for (const [method, name] of [['apple_pay_simulator', 'Apple Pay'], ['google_pay', 'Google Pay']]) {
      const s = await newSession();
      const page = await openCheckout(owner.ctx, s.id);
      const label = await page.locator(`input[name="method"][value="${method}"]`).locator('xpath=ancestor::label[1]').innerText().catch(() => '');
      check(`${name} option labelled SIMULATOR (sandbox, not ${name})`, label.includes(`SIMULATOR (sandbox, not ${name})`), label.split('\n')[0]);
      await page.locator(`input[name="method"][value="${method}"]`).check();
      const sheet = page.getByTestId('wallet-simulator');
      check(`${name} simulator sheet says it is not ${name}`, (await sheet.innerText()).includes(`This is not ${name}`));
      await sheet.getByLabel(/Visa ••••4242/).check();
      await page.getByRole('button', { name: new RegExp(`with ${name} SIMULATOR`) }).click();
      await until(async () => PAID((await hostedView(s.id)).paymentStatus), 20000, 2000);
      const v = await hostedView(s.id);
      const p = bffPayment(v.paymentId);
      check(`${name} simulator payment succeeds and is recorded as simulated`, PAID(v.paymentStatus) && p?.walletSimulator?.simulated === true && p?.walletSimulator?.provider === (method === 'google_pay' ? 'google_pay' : 'apple_pay'), JSON.stringify(p?.walletSimulator));
      check(`${name} simulator never reaches the genuine Apple Pay processor path`, p?.processorName === 'ZOIKO_GO_EXECUTION_ENGINE' && !/apple_pay_token|APPLE_PAY_TEST/i.test(JSON.stringify(p)), p?.processorName);
      await page.screenshot({ path: path.join(shots, `03-${method}.png`), fullPage: true });
      await page.close();
    }
    const genuine = await mapi('GET', '/api/v1/checkout/payments/none');
    void genuine;
    const caps = await (await fetch(`${WEB}/api/v1/checkout/hosted/${paidCard.session.id}/capabilities`)).json();
    const apple = caps.data.availableMethods.find(m => m.canonicalMethod === 'apple_pay');
    check('genuine Apple Pay stays disabled (no Apple credentials/processor configured)', apple && apple.enabled === false, apple?.reason ?? JSON.stringify(apple));
  });

  // =====================================================================================================
  let mandateId; let engineMandate;
  await run('Subscriptions: mandate at checkout, renewals through Go BC-03 with mandate_id, revoke', async () => {
    const s = await newSession({ recurring: { description: 'Full-stack plan (monthly)', interval: 'month', maxAmountMinor: 1600 } }, { amountMinor: 1600, customer: `cust_fst_sub_${RUN}` });
    const page = await openCheckout(owner.ctx, s.id);
    await tokenize(page, { save: true });
    const pm = await badgeRef(page);
    if (!pm) await page.screenshot({ path: path.join(shots, 'debug-recurring-save.png'), fullPage: true });
    check('recurring card saved in the Go vault with the server-generated consent', /^pm_/.test(pm ?? ''), pm);
    await payNow(page);
    const v = await hostedView(s.id);
    mandateId = v.mandateId;
    check('first payment succeeded and a mandate was created', PAID(v.paymentStatus) && /^mdt_sbx_/.test(mandateId ?? ''), mandateId);
    const sess = sql('zp_bff_sandbox', `select payload->'mandate'->>'engineMandateId' from onboarding.checkout_sessions where id='${s.id}'`)[0]?.[0];
    engineMandate = sess;
    const gm = sql('zoikopay', `select status, max_amount_minor, currency from payment.mandates where public_id='${sess}'`)[0];
    check('mandate registered in Go BC-03 (active, same cap and currency)', /^mdt_/.test(sess ?? '') && gm?.[0] === 'ACTIVE' && gm?.[1] === '1600' && gm?.[2] === 'GBP', `${sess} ${gm}`);
    check('mandate.created webhook delivered', await until(async () => hooksFor('mandate.created', d => d.mandate_id === mandateId || d.id === mandateId).length > 0, 10000));
    const path1 = `/api/v1/checkout/mandates/${mandateId}/charges`;
    const c1 = await mapi('POST', path1, { amountMinor: 1600, orderId: `REN-${RUN}-1` }, `fst-${RUN}-ren-1`);
    check('renewal charge (merchant-initiated) succeeds', c1.status === 201 && c1.body.data?.status === 'SUCCEEDED' && c1.body.data?.initiator === 'merchant', `${c1.status} ${c1.body.data?.status ?? c1.body.title}`);
    const gi = goIntent(c1.body.data?.processorReference);
    check('renewal is a Go intent carrying the mandate', gi?.[0] === 'SUCCEEDED' && gi?.[5] !== '' && gi?.[4] === pm, gi);
    const rep = await mapi('POST', path1, { amountMinor: 1600, orderId: `REN-${RUN}-1` }, `fst-${RUN}-ren-1`);
    check('replay with the same Idempotency-Key returns the same payment, no second Go intent', rep.status === 200 && rep.body.data?.id === c1.body.data?.id
      && sql('zoikopay', `select count(*) from payment.payment_intents where merchant_reference='REN-${RUN}-1'`)[0]?.[0] === '1', rep.status);
    const over = await mapi('POST', path1, { amountMinor: 1601, orderId: `REN-${RUN}-2` }, `fst-${RUN}-ren-2`);
    check('charge above the authorized cap refused', over.status === 400, over.status);
    const [a, b] = await Promise.all([
      mapi('POST', path1, { amountMinor: 1600, orderId: `REN-${RUN}-3` }, `fst-${RUN}-ren-3a`),
      mapi('POST', path1, { amountMinor: 1600, orderId: `REN-${RUN}-3` }, `fst-${RUN}-ren-3b`),
    ]);
    check('two concurrent renewals for one order: exactly one charged', [a.status, b.status].sort().join() === '201,409'
      && sql('zoikopay', `select count(*) from payment.payment_intents where merchant_reference='REN-${RUN}-3'`)[0]?.[0] === '1', `${a.status},${b.status}`);
    // Recovery: the execution engine is down during a renewal. Nothing is charged; the same key charges once later.
    check('execution stopped for the renewal outage', stopService('execution'));
    const down = await mapi('POST', path1, { amountMinor: 1600, orderId: `REN-${RUN}-5` }, `fst-${RUN}-ren-5`);
    const noIntent = sql('zoikopay', `select count(*) from payment.payment_intents where merchant_reference='REN-${RUN}-5'`)[0]?.[0];
    check('renewal during an execution outage refused (503) and nothing charged in Go', down.status === 503 && noIntent === '0', `${down.status} ${down.body.title ?? ''} go=${noIntent}`);
    check('execution restarted after the renewal outage', startService('execution'));
    const again = await mapi('POST', path1, { amountMinor: 1600, orderId: `REN-${RUN}-5` }, `fst-${RUN}-ren-5`);
    const oneIntent = sql('zoikopay', `select count(*), max(intent_status) from payment.payment_intents where merchant_reference='REN-${RUN}-5'`)[0];
    check('retrying the renewal with the same Idempotency-Key charges exactly once', again.status === 201 && again.body.data?.status === 'SUCCEEDED' && oneIntent?.[0] === '1' && oneIntent?.[1] === 'SUCCEEDED', `${again.status} ${again.body.data?.status ?? again.body.title} go=${oneIntent}`);

    const rv = await mapi('POST', `/api/v1/checkout/mandates/${mandateId}/revoke`);
    check('mandate revoked through the merchant API', rv.status === 200 && rv.body.data?.status === 'revoked', rv.status);
    check('Go BC-03 mandate revoked too', sql('zoikopay', `select status from payment.mandates where public_id='${engineMandate}'`)[0]?.[0] === 'REVOKED');
    const after = await mapi('POST', path1, { amountMinor: 100, orderId: `REN-${RUN}-4` }, `fst-${RUN}-ren-4`);
    check('charge after revoke refused (409) and no Go intent created', after.status === 409 && sql('zoikopay', `select count(*) from payment.payment_intents where merchant_reference='REN-${RUN}-4'`)[0]?.[0] === '0', after.status);
    check('mandate.revoked webhook delivered', await until(async () => hooksFor('mandate.revoked').length > 0, 10000));
    await page.close();

    // Declined renewals: test card 4000 0000 0000 0341 pays the first (customer-present) payment, then every
    // merchant-initiated renewal is declined by BC-04's simulator from the vault's TEST-card behaviour.
    const d = await newSession({ recurring: { description: 'Full-stack plan, declining card (monthly)', interval: 'month', maxAmountMinor: 1600 } }, { amountMinor: 1600, customer: `cust_fst_sub2_${RUN}` });
    const dp = await openCheckout(owner.ctx, d.id);
    await tokenize(dp, { save: true, number: '4000000000000341' });
    const dpm = await badgeRef(dp);
    await payNow(dp);
    const dv = await hostedView(d.id);
    check('first payment with renewal-decline test card 0341 succeeds and creates a mandate', PAID(dv.paymentStatus) && /^mdt_sbx_/.test(dv.mandateId ?? '') && /^pm_/.test(dpm ?? ''), `${dv.paymentStatus} ${dv.mandateId}`);
    const dpath = `/api/v1/checkout/mandates/${dv.mandateId}/charges`;
    const r1 = await mapi('POST', dpath, { amountMinor: 1600, orderId: `RENX-${RUN}-1` }, `fst-${RUN}-renx-1`);
    const gx = goIntent(r1.body.data?.processorReference);
    check('renewal declined in Go (BC-04 simulator, vault TEST-card behaviour), recorded FAILED', r1.status === 201 && r1.body.data?.status === 'FAILED' && gx?.[0] === 'FAILED' && gx?.[4] === dpm && gx?.[5] !== '', `${r1.status} ${r1.body.data?.status ?? r1.body.title} go=${gx}`);
    const r2 = await mapi('POST', dpath, { amountMinor: 1600, orderId: `RENX-${RUN}-1` }, `fst-${RUN}-renx-2`);
    check('retry of the declined renewal (new key, same order) is attempted and declined again', r2.status === 201 && r2.body.data?.status === 'FAILED' && sql('zoikopay', `select count(*) from payment.payment_intents where merchant_reference='RENX-${RUN}-1' and intent_status='FAILED'`)[0]?.[0] === '2', `${r2.status} ${r2.body.data?.status ?? r2.body.title}`);
    const dm = await mapi('GET', `/api/v1/checkout/mandates/${dv.mandateId}`);
    check('a declined renewal leaves the mandate active', dm.body.data?.status === 'active', dm.body.data?.status);
    check('payment.failed webhook delivered for the declined renewal', await until(async () => hooksFor('payment.failed', x => x.payment_id === r1.body.data?.id).length > 0, 10000) && hooks.filter(h => h.body.includes('payment.failed')).every(verifyHook));
    check('declined renewals post nothing to the ledger', sql('zoikopay', `select count(*) from ledger.journals where payment_intent_id='${r1.body.data?.processorReference}'`)[0]?.[0] === '0');
    await dp.close();
  });

  // =====================================================================================================
  await run('Manual capture, void and refunds against Go', async () => {
    const s = await newSession({ captureMethod: 'manual' }, { amountMinor: 1000 });
    const page = await openCheckout(owner.ctx, s.id);
    await tokenize(page);
    await badgeRef(page);
    await payNow(page);
    const v = await hostedView(s.id);
    const p = bffPayment(v.paymentId);
    const gi = goIntent(p?.processorReference);
    check('manual-capture payment is authorized, not captured, in both the console and Go', p?.status === 'AUTHORIZED' && gi?.[3] === 'MANUAL' && gi?.[2] === '0', `console=${p?.status} go=${gi}`);
    // BC-03 captures the full authorized amount only; the console must refuse a partial capture before Go is called.
    const part = await mapi('POST', `/api/v1/checkout/payments/${v.paymentId}/capture`, { amountMinor: 600 }, `fst-${RUN}-cap-0`);
    check('partial capture refused (full capture only), Go intent untouched', part.status === 400 && goIntent(p?.processorReference)?.[2] === '0', `${part.status} ${part.body.title ?? ''}`);
    const cap = await mapi('POST', `/api/v1/checkout/payments/${v.paymentId}/capture`, {}, `fst-${RUN}-cap-1`);
    const gi2 = goIntent(p?.processorReference);
    check('full capture of 1000 recorded the same in the console and Go', cap.status < 300 && cap.body.data?.capturedAmountMinor === 1000 && gi2?.[0] === 'SUCCEEDED' && gi2?.[2] === '1000', `console=${cap.status}/${cap.body.data?.capturedAmountMinor ?? cap.body.title} go=${gi2}`);
    const cap2 = await mapi('POST', `/api/v1/checkout/payments/${v.paymentId}/capture`, {}, `fst-${RUN}-cap-2`);
    check('second capture refused; Go captured once', cap2.status === 409 && goIntent(p?.processorReference)?.[2] === '1000', cap2.status);
    await page.close();

    const s2 = await newSession({ captureMethod: 'manual' }, { amountMinor: 900 });
    const p2 = await openCheckout(owner.ctx, s2.id);
    await tokenize(p2);
    await badgeRef(p2);
    await payNow(p2);
    const v2 = await hostedView(s2.id);
    const cancel = await mapi('POST', `/api/v1/checkout/payments/${v2.paymentId}/cancel`, {}, `fst-${RUN}-void-1`);
    const gv = goIntent(bffPayment(v2.paymentId)?.processorReference);
    check('void of an authorization cancels it in the console and Go', cancel.status < 300 && cancel.body.data?.status === 'CANCELED' && /CANCEL/.test(gv?.[0] ?? ''), `console=${cancel.status}/${cancel.body.data?.status ?? cancel.body.title} go=${gv}`);
    await p2.close();

    const pid = paidCard.paymentId;
    const r1 = await mapi('POST', `/api/v1/checkout/payments/${pid}/refund`, { amountMinor: 1000, reason: 'requested_by_customer' }, `fst-${RUN}-ref-1`);
    check('partial refund 1000 of 2500 succeeds', r1.status < 300 && r1.body.data?.refundedAmountMinor === 1000, `${r1.status} ${r1.body.data?.status ?? r1.body.title}`);
    const goRefunds = sql('zoikopay', `select r.status, r.amount_minor from payment.refunds r join payment.payment_intents i on i.intent_id=r.intent_id where i.public_id='${paidCard.pi}'`);
    check('refund executed in Go BC-03 (refund record against the intent)', goRefunds.length === 1 && goRefunds[0][1] === '1000', JSON.stringify(goRefunds));
    const rr = await mapi('POST', `/api/v1/checkout/payments/${pid}/refund`, { amountMinor: 1000, reason: 'requested_by_customer' }, `fst-${RUN}-ref-1`);
    check('refund replay with the same key does not refund twice', rr.body.data?.refundedAmountMinor === 1000 && sql('zoikopay', `select count(*) from payment.refunds r join payment.payment_intents i on i.intent_id=r.intent_id where i.public_id='${paidCard.pi}'`)[0]?.[0] === '1');
    const [x, y] = await Promise.all([
      mapi('POST', `/api/v1/checkout/payments/${pid}/refund`, { amountMinor: 1500, reason: 'requested_by_customer' }, `fst-${RUN}-ref-2a`),
      mapi('POST', `/api/v1/checkout/payments/${pid}/refund`, { amountMinor: 1500, reason: 'requested_by_customer' }, `fst-${RUN}-ref-2b`),
    ]);
    const total = sql('zoikopay', `select coalesce(sum(r.amount_minor),0) from payment.refunds r join payment.payment_intents i on i.intent_id=r.intent_id where i.public_id='${paidCard.pi}' and r.status <> 'FAILED'`)[0]?.[0];
    check('two concurrent refunds of the remainder: only one goes through; never over-refunded', [x.status, y.status].filter(s => s < 300).length === 1 && Number(total) <= 2500, `${x.status},${y.status} go total=${total}`);
    const over = await mapi('POST', `/api/v1/checkout/payments/${pid}/refund`, { amountMinor: 1, reason: 'requested_by_customer' }, `fst-${RUN}-ref-3`);
    check('refund beyond the captured amount refused', over.status >= 400, over.status);
    check('payment.refunded webhooks delivered and verified', await until(async () => hooksFor('payment.refunded', d => d.payment_id === pid).length >= 2, 10000) && hooks.filter(h => h.body.includes('payment.refunded')).every(verifyHook));
  });

  // =====================================================================================================
  await run('Reconciliation: BC-03 captures and refunds posted to the BC-05 ledger, matched by BC-06', async () => {
    const js = v => String(JSON.stringify(v) ?? '');
    const pays = sql('zp_bff_sandbox', `select id, coalesce(payload->>'processorReference',''), payload->>'status', amount_minor, payload->'reconciliation'->>'status', coalesce(payload->>'refundedAmountMinor','0'), payload->>'currency' from onboarding.payment_transactions where merchant_id='${MERCHANT_A}' and payload->>'processorName'='ZOIKO_GO_EXECUTION_ENGINE'`);
    const captured = st => st === 'SUCCEEDED' || st === 'PARTIALLY_REFUNDED' || st === 'REFUNDED';
    const mism = pays.filter(([, pi, st, amt]) => {
      const g = pi ? goIntent(pi) : undefined;
      if (captured(st)) return !g || g[0] !== 'SUCCEEDED' || g[2] !== amt;
      return Boolean(g) && g[2] !== '0'; // not captured in the console: never captured in Go either
    });
    check('every console payment agrees with Go BC-03 (captured amount, or nothing captured)', pays.length > 0 && mism.length === 0, `${pays.length} payments, mismatches ${js(mism).slice(0, 200)}`);
    check('succeeded payments carry a MATCHED processor reconciliation record', pays.filter(r => r[2] === 'SUCCEEDED').every(r => r[4] === 'MATCHED'));

    // The outbox relay delivers BC-03 capture/refund confirmations to the BC-05 inbox (mTLS + service assertion).
    const capJ = pi => sql('zoikopay', `select count(*), coalesce(sum(e.amount_minor),0) from ledger.journals j join ledger.entries e using (journal_id) where j.payment_intent_id='${pi}' and j.source_event_type like '%capture.confirmed%' and e.account_category='MERCHANT_CLEARING'`)[0];
    const posted = await until(async () => capJ(paidCard.pi)?.[0] === '1', 20000);
    check('capture of a Go card payment posted to the ledger once (relay -> BC-05 inbox)', Boolean(posted) && capJ(paidCard.pi)?.[1] === '2500', js(capJ(paidCard.pi)));
    const refJ = sql('zoikopay', `select count(*), coalesce(sum(e.amount_minor),0) from ledger.journals j join ledger.entries e using (journal_id) where j.payment_intent_id='${paidCard.pi}' and j.source_event_type like '%refund.confirmed%' and e.account_category='MERCHANT_CLEARING'`)[0];
    const goRef = sql('zoikopay', `select count(*), coalesce(sum(r.amount_minor),0) from payment.refunds r join payment.payment_intents i on i.intent_id=r.intent_id where i.public_id='${paidCard.pi}' and r.status='SUCCEEDED'`)[0];
    check('every Go refund of the payment posted to the ledger exactly once (same count and amount)', js(refJ) === js(goRef), `ledger=${js(refJ)} go=${js(goRef)}`);
    const missing = sql('zoikopay', `select count(*) from payment.payment_intents i where i.merchant_id is not null and captured_minor > 0 and not exists (select 1 from ledger.journals j where j.payment_intent_id=i.public_id and j.source_event_type like '%capture.confirmed%')`)[0]?.[0];
    check('no captured Go payment is missing from the ledger', await until(async () => sql('zoikopay', `select count(*) from payment.payment_intents i where captured_minor > 0 and not exists (select 1 from ledger.journals j where j.payment_intent_id=i.public_id and j.source_event_type like '%capture.confirmed%')`)[0]?.[0] === '0', 20000), missing);
    const ledgerTot = sql('zoikopay', `select coalesce(sum(case when j.source_event_type like '%capture%' then e.amount_minor else -e.amount_minor end),0) from ledger.journals j join ledger.entries e using (journal_id) where j.merchant_id='${MERCHANT_A}' and e.currency='GBP' and e.account_category='MERCHANT_CLEARING' and j.source_event_type like 'com.zoiko.pay.payment.%'`)[0]?.[0];
    // Per currency: other journeys (e.g. the ZoikoTime kit) also pay this merchant in INR and USD.
    const consoleNet = cur => pays.filter(r => captured(r[2]) && r[6] === cur).reduce((n, r) => n + Number(r[3]) - Number(r[5]), 0);
    const consoleTot = consoleNet('GBP');
    const ledgerByCur = Object.fromEntries(sql('zoikopay', `select e.currency, sum(case when j.source_event_type like '%capture%' then e.amount_minor else -e.amount_minor end) from ledger.journals j join ledger.entries e using (journal_id) where j.merchant_id='${MERCHANT_A}' and e.account_category='MERCHANT_CLEARING' and j.source_event_type like 'com.zoiko.pay.payment.%' group by 1`).map(([c, v]) => [c, Number(v)]));
    const curs = [...new Set([...pays.filter(r => captured(r[2])).map(r => r[6]), ...Object.keys(ledgerByCur)])];
    const perCur = curs.map(c => `${c}:ledger=${ledgerByCur[c] ?? 0},console=${consoleNet(c)}`);
    check('ledger net (captures - refunds) equals the console payments net for the merchant, in every currency', Number(ledgerTot) === consoleTot && curs.every(c => (ledgerByCur[c] ?? 0) === consoleNet(c)), perCur.join(' '));
    const dupJ = sql('zoikopay', `select count(*) from (select economic_effect_id from ledger.journals group by 1 having count(*) > 1) d`)[0]?.[0];
    check('no economic effect posted twice (redeliveries replay)', dupJ === '0', dupJ);
    const bal = await mapi('GET', '/api/v1/checkout/balance');
    const gbp = (bal.body.data?.balances ?? []).find(b => b.currency === 'GBP');
    check('console balance projection (non-authoritative) agrees with the ledger', bal.status === 200 && bal.body.data?.authoritative === false && gbp && gbp.capturedMinor - gbp.refundedMinor === Number(ledgerTot), `projection=${js(gbp)} ledger=${ledgerTot}`);

    const fin = await signIn('merchant.finance');
    const stmt = await fin.api('POST', '/api/v1/finance/recon/statements', {
      sourceFormat: 'SIMULATED_ACQUIRER', acquirerName: 'Mock PSP (TEST)', statementRef: `FST-STMT-${RUN}`, currency: 'GBP',
      rawContent: `external_ref,payment_intent_id,entry_type,amount_minor,currency\nACQ-${RUN}-1,${paidCard.pi},CREDIT,2500,GBP\nACQ-${RUN}-2,${otherCard.pi},CREDIT,2499,GBP\nACQ-${RUN}-3,pi_${'0'.repeat(31)}9,CREDIT,700,GBP`,
    });
    const summary = stmt.body.data?.statement ?? stmt.body.data;
    check('acquirer statement imported into Go finance reconciliation', stmt.status === 201, `${stmt.status} ${js(summary).slice(0, 200)}`);
    check('statement line for a Go-captured card payment MATCHED against its ledger journal', Number(summary?.matchedCount) === 1, `matched=${summary?.matchedCount}`);
    const kinds = (summary?.exceptions ?? []).map(e => e.exceptionKind ?? e.kind ?? e.exception_kind);
    check('amount difference and unknown payment raised as exceptions (AMOUNT_MISMATCH, MISSING_IN_LEDGER)', Number(summary?.exceptionCount) === 2 && js(kinds).includes('AMOUNT_MISMATCH') && js(kinds).includes('MISSING_IN_LEDGER'), js(kinds));
    const dup = await fin.api('POST', '/api/v1/finance/recon/statements', {
      sourceFormat: 'SIMULATED_ACQUIRER', acquirerName: 'Mock PSP (TEST)', statementRef: `FST-STMT-${RUN}-dup`, currency: 'GBP',
      rawContent: `ACQ-${RUN}-9,${paidCard.pi},CREDIT,2500,GBP\nACQ-${RUN}-9,${paidCard.pi},CREDIT,2500,GBP`,
    });
    check('duplicate statement lines are detected', /DUPLICATE_STATEMENT_LINE/.test(js(dup.body.data ?? {})), dup.status);
    const exc = (summary?.exceptions ?? []).find(e => /MISSING_IN_LEDGER/.test(js(e)));
    if (exc?.exceptionId) {
      const res = await fin.api('POST', `/api/v1/finance/recon/exceptions/${exc.exceptionId}/resolve`, { postAdjustment: true, note: 'Full-stack TEST: adjust to acquirer statement' });
      check('finance resolves an exception with an adjustment journal in the Go ledger', res.status === 200 && /RESOLVED/.test(js(res.body.data ?? {})), `${res.status} ${js(res.body.data ?? res.body).slice(0, 160)}`);
    }
    const bal2 = await fin.api('GET', '/api/v1/finance/balances?currency=GBP');
    check('finance balances answered by the Go ledger', bal2.status === 200, js(bal2.body.data ?? bal2.body).slice(0, 200));
    await fin.ctx.close();
  });

  // =====================================================================================================
  await run('Concurrency on one checkout', async () => {
    const s = await newSession();
    const page = await openCheckout(owner.ctx, s.id);
    await tokenize(page);
    const pm = await badgeRef(page);
    const results5 = await Promise.all(Array.from({ length: 5 }, () => fetch(`${WEB}/api/v1/checkout/hosted/${s.id}/pay`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: WEB }, body: JSON.stringify({ method: 'card', instrumentToken: pm }),
    }).then(r => r.status)));
    const ok = results5.filter(x => x === 200).length;
    const intents = sql('zoikopay', `select count(*) from payment.payment_intents where merchant_reference='${s.orderId}' and intent_status='SUCCEEDED'`)[0]?.[0];
    check('five simultaneous pays on one checkout: one succeeds, one Go charge', ok === 1 && intents === '1', `statuses ${results5.join(',')} go succeeded=${intents}`);
    await page.close();
  });

  // =====================================================================================================
  await run('Persistence across a console-backend restart', async () => {
    const before = { payment: (await mapi('GET', `/api/v1/checkout/payments/${paidCard.paymentId}`)).body.data, mandate: (await mapi('GET', `/api/v1/checkout/mandates/${mandateId}`)).body.data };
    check('console backend stopped', stopService('bff'));
    check('console backend restarted', startService('bff'));
    const p = await mapi('GET', `/api/v1/checkout/payments/${paidCard.paymentId}`);
    check('payment rehydrated from PostgreSQL after restart (status and refunds)', p.status === 200 && p.body.data?.status === before.payment?.status && p.body.data?.refundedAmountMinor === before.payment?.refundedAmountMinor, `${p.status} ${p.body.data?.status} refunded=${p.body.data?.refundedAmountMinor}`);
    const m = await mapi('GET', `/api/v1/checkout/mandates/${mandateId}`);
    check('revoked mandate still revoked after restart', m.body.data?.status === 'revoked', m.body.data?.status);
    const s = await newSession();
    const page = await openCheckout(owner.ctx, s.id);
    const saved = page.getByRole('region', { name: 'Saved payment methods' });
    check('saved card still available after restart (Go vault is persistent)', await saved.waitFor({ timeout: 15000 }).then(() => true).catch(() => false));
    // Console sessions are in memory (development); the open dashboard gets a new one through Zoiko iD single sign-on.
    await owner.page.reload();
    const meAfter = await until(async () => (await owner.api('GET', '/api/v1/me')).status === 200, 20000);
    check('signed-in owner regains a console session after the restart via single sign-on (no password)', meAfter);
    await page.close();
  });

  // =====================================================================================================
  await run('Failure recovery: execution, vault and gateway outages', async () => {
    // Execution down: the checkout must not report success; the buyer is not charged twice after recovery.
    const s = await newSession();
    const page = await openCheckout(owner.ctx, s.id);
    await tokenize(page);
    await badgeRef(page);
    check('execution stopped', stopService('execution'));
    await page.getByRole('button', { name: /Pay Now/ }).click();
    await sleep(4000);
    const v = await hostedView(s.id);
    check('payment during an execution outage is not reported as succeeded', !PAID(v.paymentStatus), `${v.status}/${v.paymentStatus}`);
    const down = bffPayment(v.paymentId);
    check('outage recorded as a retryable decline (engine never reached, nothing charged)', down?.status === 'FAILED' && down?.failureCode === 'processor_unavailable' && !down?.outcomeUnknown, `${down?.status}/${down?.failureCode}`);
    await page.screenshot({ path: path.join(shots, '04-execution-down.png'), fullPage: true });
    check('execution restarted', startService('execution'));
    await page.reload(); await page.getByRole('heading', { level: 1 }).waitFor();
    await tokenize(page);
    await badgeRef(page);
    await payNow(page);
    await until(async () => PAID((await hostedView(s.id)).paymentStatus), 20000, 2000);
    const vr = await hostedView(s.id);
    const goPaid = sql('zoikopay', `select count(*) from payment.payment_intents where public_id='${bffPayment(vr.paymentId)?.processorReference}' and intent_status='SUCCEEDED'`)[0]?.[0];
    check('the same checkout is paid once after execution recovers', PAID(vr.paymentStatus) && goPaid === '1', `${vr.status}/${vr.paymentStatus} go=${goPaid}`);
    const s2 = await newSession();
    const p2 = await openCheckout(owner.ctx, s2.id);
    await tokenize(p2);
    await badgeRef(p2);
    await payNow(p2);
    const rv2 = await hostedView(s2.id);
    check('payments succeed again after execution recovers', PAID(rv2.paymentStatus), `${rv2.status}/${rv2.paymentStatus}`);
    await page.close(); await p2.close();

    // Vault down: tokenization fails visibly, nothing is charged; works again after restart.
    const s3 = await newSession();
    const p3 = await openCheckout(owner.ctx, s3.id);
    check('vault stopped', stopService('vault'));
    await p3.locator('input[name="method"][value="card"]').check();
    await p3.getByRole('button', { name: /Isolated Hosted Fields/ }).click();
    const err3 = await until(async () => p3.getByRole('alert').first().textContent({ timeout: 500 }), 20000);
    check('card entry during a vault outage shows an error and no card form or token', Boolean(err3) && (await p3.locator('iframe[title="Zoiko Pay Hosted Payment Fields"]').count()) === 0 && !(await p3.getByTestId('tokenized-instrument-badge').isVisible().catch(() => false)), err3);
    const v3 = await hostedView(s3.id);
    check('nothing is charged during the vault outage', !v3.paymentId, v3.paymentStatus);
    check('vault restarted', startService('vault'));
    await p3.reload(); await p3.getByRole('heading', { level: 1 }).waitFor();
    await tokenize(p3);
    const ref3 = await badgeRef(p3);
    if (!ref3) await p3.screenshot({ path: path.join(shots, 'debug-vault-recovery.png'), fullPage: true });
    check('tokenization works again after the vault recovers', /^pmt?_/.test(ref3 ?? ''), ref3);
    await p3.close();

    // Gateway down: sign-in fails closed (no console session), recovers after restart.
    check('gateway stopped', stopService('gateway'));
    const c = await browser.newContext();
    const gp = await c.newPage();
    await gp.goto(WEB + '/');
    await gp.getByLabel('Work email or username').fill('merchant.owner');
    await gp.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await gp.getByRole('button', { name: 'Log In' }).click();
    await sleep(4000);
    check('sign-in during a gateway outage fails closed (no session, error shown)', (await gp.request.get(WEB + '/api/v1/me')).status() === 401, gp.url().slice(0, 80));
    await c.close();
    check('gateway restarted', startService('gateway'));
    const again = await signIn('merchant.owner');
    check('sign-in works again after the gateway recovers', (await again.api('GET', '/api/v1/me')).status === 200);
    await again.ctx.close();

    // PostgreSQL restart (isolated zpfst container; volumes kept): no service may exit, and payments work again.
    const bffPid = execFileSync('lsof', ['-tiTCP:' + new URL(BFF).port, '-sTCP:LISTEN']).toString().trim().split('\n')[0];
    const pgRestart = spawnSync('docker', ['restart', 'zpfst-postgres-1'], { stdio: 'ignore' });
    check('isolated PostgreSQL restarted', pgRestart.status === 0);
    const pgBack = await until(async () => spawnSync('docker', ['exec', 'zpfst-postgres-1', 'pg_isready', '-q']).status === 0, 60000);
    check('PostgreSQL ready again', pgBack);
    await sleep(5000);
    let bffAlive = true; try { process.kill(Number(bffPid), 0); } catch { bffAlive = false; }
    check('console backend survives the database restart (dropped pooled connections are replaced, not fatal)', bffAlive, `pid ${bffPid}`);
    const healthy = await until(async () => {
      const r = await Promise.all([18080, 18081, 18082, 18083, 18084, 18085, 18090].map(port => fetch(`http://127.0.0.1:${port}/healthz`).then(x => x.ok).catch(() => false)));
      return r.every(Boolean);
    }, 60000, 2000);
    check('every Go service is healthy again after the database restart', healthy);
    const s4 = await newSession();
    const p4 = await openCheckout(owner.ctx, s4.id);
    await tokenize(p4);
    await badgeRef(p4);
    await payNow(p4);
    await until(async () => PAID((await hostedView(s4.id)).paymentStatus), 20000, 2000);
    const v4 = await hostedView(s4.id);
    check('a card payment succeeds end to end after the database restart', PAID(v4.paymentStatus), `${v4.status}/${v4.paymentStatus}`);
    await p4.close();
  });

  // =====================================================================================================
  await run('Dashboard shows the TEST activity; no layout overflow', async () => {
    const page = owner.page;
    await page.goto(WEB + '/');
    await page.waitForLoadState('networkidle').catch(() => undefined);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('dashboard has no horizontal overflow at 1440px', overflow <= 0, `${overflow}px`);
    await page.screenshot({ path: path.join(shots, '05-dashboard-after.png') });
    const ov = await owner.api('GET', '/api/v1/payment-integration/overview');
    check('developer overview lists the full-stack payments', (ov.body.data?.payments ?? []).length >= 5, (ov.body.data?.payments ?? []).length);
  });
} finally {
  await browser.close().catch(() => undefined);
  recv.close();
  const passed = results.filter(r => r.ok).length;
  writeFileSync(path.join(shots, 'results.json'), JSON.stringify({ run: RUN, at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  console.log(`\n${passed}/${results.length} checks passed. Results: ${path.join(shots, 'results.json')}`);
  process.exitCode = passed === results.length ? 0 : 1;
}
