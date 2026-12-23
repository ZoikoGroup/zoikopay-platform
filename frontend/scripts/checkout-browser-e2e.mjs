/**
 * Browser end-to-end check of the hosted checkout (Chrome via playwright-core), desktop and mobile.
 *
 * Starts its own isolated, in-memory console backend (backend/scripts/checkout-e2e-server.mts, port 4300) and its
 * own Vite server (port 5181). The running console, its database and Keycloak are never touched. Synthetic data
 * only; card outcomes on the sandbox page are SIMULATED by design (the page says so).
 *
 *   node scripts/checkout-browser-e2e.mjs [screenshotDir]
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, "..");
const backendDir = path.resolve(frontendDir, "../backend");
const BFF = "http://127.0.0.1:4300";
const WEB = "http://localhost:5181";
const shots = process.argv[2] ?? path.join(frontendDir, "test-results", "checkout-e2e");
mkdirSync(shots, { recursive: true });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
const children = [];
const stopAll = () => { for (const c of children) { try { process.kill(-c.pid); } catch { /* gone */ } } };
process.on("exit", stopAll);

function start(cmd, args, cwd, env, readyRe) {
  return new Promise((resolve, reject) => {
    const c = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    children.push(c);
    let out = "";
    const timer = setTimeout(() => reject(new Error(`${cmd} did not start: ${out.slice(-500)}`)), 90_000);
    const onData = d => {
      out += d.toString();
      const m = readyRe.exec(out);
      if (m) { clearTimeout(timer); resolve(m); }
    };
    c.stdout.on("data", onData);
    c.stderr.on("data", onData);
    c.on("exit", code => reject(new Error(`${cmd} exited ${code}: ${out.slice(-500)}`)));
  });
}

const ready = await start("npx", ["tsx", "scripts/checkout-e2e-server.mts"], backendDir,
  { E2E_BFF_PORT: "4300", E2E_WEBHOOK_PORT: "4399", E2E_PUBLIC_ORIGIN: WEB }, /(\{"ready":true.*\})\n/);
const ctx = JSON.parse(ready[1]);
await start("npx", ["vite", "--port", "5181", "--strictPort", "--host", "localhost"], frontendDir,
  { CONSOLE_BACKEND_URL: BFF }, /Local:\s+http:\/\/localhost:5181/);

let order = 0;
async function api(method, p, body, idem) {
  const res = await fetch(`${BFF}${p}`, {
    method,
    headers: { Authorization: `Bearer ${ctx.sk}`, "Content-Type": "application/json", ...(idem ? { "Idempotency-Key": idem } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function newSession({ amountMinor = 107520, taxMinor = 0, currency = "USD", extra = {} } = {}) {
  order++;
  const r = await api("POST", "/api/v1/checkout/sessions", {
    orderId: `ord_e2e_${Date.now()}_${order}`, amountMinor, taxMinor, currency,
    productDescription: "Synthetic workforce plan", customerReference: "cust_synthetic_1",
    successUrl: `${ctx.returnBase}/done`, cancelUrl: `${ctx.returnBase}/cancel`, ...extra,
  }, `e2e-session-${Date.now()}-${order}`);
  if (r.status !== 201) throw new Error(`session create ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
}
const payUrl = s => `${WEB}/pay/${s.id}`;

async function tokenizeCard(page, { number = "5555555555554444", save = false } = {}) {
  await page.locator('input[name="method"][value="card"]').check();
  await page.getByRole("button", { name: /Isolated Hosted Fields/ }).click();
  const frame = page.frameLocator('iframe[title="Zoiko Pay Hosted Payment Fields"]');
  await frame.getByLabel("Synthetic card number").fill(number);
  await frame.getByLabel("Expiration month").fill("12");
  await frame.getByLabel("Expiration year").fill("2031");
  await frame.getByLabel("Transient CVC").fill("123");
  await frame.getByLabel("Cardholder name").fill("Synthetic Buyer");
  if (save) await frame.getByText("Save payment method securely").click();
  await frame.getByRole("button", { name: "Securely Tokenize Instrument" }).click();
  return frame;
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let current;
try {
  // ---------- Desktop: decline, retry with saved method (consent), success, refunds, webhooks ----------
  const desktop = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  desktop.setDefaultTimeout(60_000);
  desktop.setDefaultNavigationTimeout(180_000);
  const page = await desktop.newPage();
  current = page;
  const s1 = await newSession({ amountMinor: 107520, taxMinor: 0, currency: "USD" });
  await page.goto(payUrl(s1), { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1 }).waitFor();
  check("order total shown from server price (USD 1,075.20)", (await page.getByRole("heading", { level: 1 }).textContent())?.includes("1,075.20"));
  check("page labels itself SANDBOX · SIMULATED", await page.getByTestId("sandbox-mode-badge").isVisible());
  await page.screenshot({ path: path.join(shots, "01-desktop-open.png"), fullPage: true });

  // A Luhn-valid card number outside the approved synthetic test ranges is refused by the vault.
  const frameBad = await tokenizeCard(page, { number: "4987654321098769" });
  await frameBad.getByRole("alert").waitFor();
  check("vault refuses a non-test card number", /synthetic test card/i.test(await frameBad.getByRole("alert").textContent() ?? ""));

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1 }).waitFor();
  const frame = await tokenizeCard(page, { save: true });
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  const badge = await page.getByTestId("tokenized-instrument-badge").textContent();
  check("card tokenized in isolated frame; parent sees only an opaque pm_/pmt_ reference", /\bpmt?_[0-9a-f]+/.test(badge ?? "") && !/5555555555554444/.test(await page.content()), badge?.trim());
  void frame;
  await page.selectOption("#hc-scenario", "FAILED");
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByTestId("checkout-failed").waitFor();
  check("decline shown with retry count", /retries used/.test(await page.getByTestId("checkout-failed").textContent() ?? ""));
  await page.screenshot({ path: path.join(shots, "02-desktop-declined.png"), fullPage: true });

  await page.reload();
  const saved = page.getByRole("region", { name: "Saved payment methods" });
  await saved.waitFor({ timeout: 10_000 }).catch(() => undefined);
  const hasSaved = await saved.isVisible().catch(() => false);
  check("consented card appears as a saved tokenized method", hasSaved);
  if (hasSaved) await saved.locator('input[type="radio"]').first().check();
  else await tokenizeCard(page);
  await page.selectOption("#hc-scenario", "SUCCEEDED");
  const retryBtn = page.getByRole("button", { name: /Retry Pay|Pay Now/ });
  // A real double click on the pay button (two clicks, ~0 ms apart).
  await retryBtn.scrollIntoViewIfNeeded();
  const box = await retryBtn.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByTestId("checkout-succeeded").waitFor();
  check("retry succeeds; success page states it is a sandbox simulation", /sandbox simulation/.test(await page.getByTestId("checkout-succeeded").textContent() ?? ""));
  await page.screenshot({ path: path.join(shots, "03-desktop-succeeded.png"), fullPage: true });
  await page.waitForURL(/\/return\/done\?/, { timeout: 15_000 });
  const ret = new URL(page.url());
  check("buyer is returned to the merchant success URL with opaque references only", ret.searchParams.get("status") === "succeeded" && ret.searchParams.get("session_id") === s1.id && ![...ret.searchParams.keys()].some(k => /card|pan|token/i.test(k)), ret.search);

  const sess = await api("GET", `/api/v1/checkout/sessions/${s1.id}`);
  const paymentId = sess.body.data?.paymentId;
  const pay = await api("GET", `/api/v1/checkout/payments/${paymentId}`);
  check("one payment record for the checkout after a double click", pay.status === 200 && pay.body.data.retryCount === 1, `status ${pay.body.data?.status}, retryCount ${pay.body.data?.retryCount}`);

  const [r1, r2] = await Promise.all([
    api("POST", `/api/v1/checkout/payments/${paymentId}/refund`, { amountMinor: 60000 }, "e2e-refund-a"),
    api("POST", `/api/v1/checkout/payments/${paymentId}/refund`, { amountMinor: 60000 }, "e2e-refund-b"),
  ]);
  const refused = r1.status === 200 ? r2 : r1;
  check("two concurrent refunds that together exceed the payment: exactly one accepted", [r1.status, r2.status].filter(s => s === 200).length === 1 && refused.status >= 400 && refused.status < 500,
    `${r1.status}, ${r2.status}: ${refused.body.title ?? ""}`);
  const replay = await api("POST", `/api/v1/checkout/payments/${paymentId}/refund`, { amountMinor: 60000 }, r1.status === 200 ? "e2e-refund-a" : "e2e-refund-b");
  const over = await api("POST", `/api/v1/checkout/payments/${paymentId}/refund`, { amountMinor: 50000 }, "e2e-refund-c");
  const rest = await api("POST", `/api/v1/checkout/payments/${paymentId}/refund`, { amountMinor: 47520 }, "e2e-refund-d");
  const after = await api("GET", `/api/v1/checkout/payments/${paymentId}`);
  check("refund replay returns the same result; over-refund refused; remainder refunded", replay.status === 200 && over.status >= 400 && over.status < 500 && rest.status === 200 && after.body.data.refundedAmountMinor === 107520 && after.body.data.status === "REFUNDED",
    `replay ${replay.status}, over ${over.status}, rest ${rest.status}, refunded ${after.body.data.refundedAmountMinor}, ${after.body.data.status}`);

  // ---------- Cancel and pending ----------
  const s2 = await newSession({ amountMinor: 800, currency: "USD" });
  await page.goto(payUrl(s2));
  await page.getByRole("button", { name: /Cancel and return/ }).click();
  await page.getByTestId("checkout-canceled").waitFor();
  check("buyer cancellation records no charge", /No charge was recorded/.test(await page.getByTestId("checkout-canceled").textContent() ?? ""));

  const s3 = await newSession({ amountMinor: 11200, currency: "USD" });
  await page.goto(payUrl(s3));
  await tokenizeCard(page);
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  await page.selectOption("#hc-scenario", "PENDING");
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByTestId("checkout-pending").waitFor();
  check("pending outcome shown; page cannot be paid again", (await page.getByRole("button", { name: /Pay Now/ }).count()) === 0);

  // ---------- Tax and INR formatting ----------
  const s4 = await newSession({ amountMinor: 8756000, taxMinor: 1576080, currency: "INR" });
  await page.goto(payUrl(s4));
  await page.getByRole("heading", { level: 1 }).waitFor();
  const summary = await page.getByRole("region", { name: "Order summary" }).textContent();
  check("INR order: subtotal + tax = total from the server", /87,560|87,560\.00/.test(summary ?? "") && /15,760\.80/.test(summary ?? "") && /1,03,320\.80|103,320\.80/.test(summary ?? ""), summary?.replace(/\s+/g, " ").slice(0, 160));
  await page.screenshot({ path: path.join(shots, "04-desktop-inr-tax.png"), fullPage: true });

  // ---------- Card network detection, test-card declines, 3-D Secure, billing address, saved-card update ----------
  const s6 = await newSession({ amountMinor: 2400, currency: "GBP", extra: { billingAddressCollection: "required" } });
  await page.goto(payUrl(s6), { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator('input[name="method"][value="card"]').check();
  await page.getByRole("button", { name: /Isolated Hosted Fields/ }).click();
  const f6 = page.frameLocator('iframe[title="Zoiko Pay Hosted Payment Fields"]');
  await f6.getByLabel("Synthetic card number").fill("3782 822463 10005");
  const net = await f6.getByTestId("card-network").textContent();
  await f6.getByLabel("Transient CVC").fill("123");
  await f6.getByLabel("Cardholder name").fill("Synthetic Buyer");
  await f6.getByRole("button", { name: "Securely Tokenize Instrument" }).click();
  await f6.getByRole("alert").waitFor();
  check("card network detected as typed; Amex needs a 4-digit CVC (checked before the vault)", /American Express/.test(net ?? "") && /4-digit/.test(await f6.getByRole("alert").textContent() ?? ""), net ?? "");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1 }).waitFor();
  await tokenizeCard(page, { number: "4000000000009995" });
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByRole("alert").filter({ hasText: /billing/i }).first().waitFor();
  check("billing address required by the merchant: payment blocked without it", true);
  await page.selectOption("#hc-country", "GB");
  await page.fill("#hc-line1", "1 Synthetic Street");
  await page.fill("#hc-city", "London");
  await page.fill("#hc-postal", "12345");
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByRole("alert").filter({ hasText: /postal code/ }).first().waitFor();
  check("UK postal code format enforced", true);
  await page.fill("#hc-postal", "SW1A 1AA");
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByTestId("checkout-failed").waitFor();
  check("test card 4000 0000 0000 9995 declines with insufficient funds (selector said succeed)", /insufficient funds/i.test(await page.getByTestId("checkout-failed").textContent() ?? ""));

  // Recovery through 3-D Secure: fail once, then authenticate.
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.selectOption("#hc-country", "GB");
  await page.fill("#hc-line1", "1 Synthetic Street");
  await page.fill("#hc-city", "London");
  await page.fill("#hc-postal", "SW1A 1AA");
  await tokenizeCard(page, { number: "4000000000003220" });
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  await page.getByRole("button", { name: /Retry Pay|Pay Now/ }).click();
  await page.getByTestId("three-ds-challenge").waitFor();
  const tdsText = await page.getByTestId("three-ds-challenge").textContent();
  check("3-D Secure card shows a challenge clearly labelled as a sandbox simulation", /sandbox simulation/.test(tdsText ?? "") && /no real authentication/.test(tdsText ?? ""));
  await page.screenshot({ path: path.join(shots, "07-desktop-3ds.png"), fullPage: true });
  await page.getByRole("button", { name: "Fail authentication" }).click();
  const tdsFailed = await page.getByTestId("checkout-failed").filter({ hasText: /3-D Secure authentication failed/ }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
  check("failed 3-D Secure is a recoverable decline", tdsFailed);
  await page.getByRole("button", { name: /Retry Pay/ }).click();
  await page.getByTestId("three-ds-challenge").waitFor();
  await page.getByRole("button", { name: "Complete authentication" }).click();
  await page.getByTestId("checkout-succeeded").waitFor();
  const s6v = (await api("GET", `/api/v1/checkout/sessions/${s6.id}`)).body.data;
  const p6 = (await api("GET", `/api/v1/checkout/payments/${s6v.paymentId}`)).body.data;
  check("authenticated retry succeeds; payment records 3DS result and billing country", p6.status === "SUCCEEDED" && p6.authentication?.result === "authenticated" && p6.billingAddress?.country === "GB" && p6.retryCount >= 2, `${p6.status}, retries ${p6.retryCount}`);

  // Saved card: update expiry from the checkout.
  const s7 = await newSession({ amountMinor: 900, currency: "USD" });
  await page.goto(payUrl(s7), { waitUntil: "domcontentloaded" });
  const savedRegion = page.getByRole("region", { name: "Saved payment methods" });
  await savedRegion.waitFor();
  await savedRegion.getByRole("button", { name: "Update" }).first().click();
  const upd = page.getByTestId("saved-card-update");
  await upd.getByLabel("New exp month").fill("07");
  await upd.getByLabel("New exp year").fill("2034");
  await upd.getByRole("button", { name: "Save expiry" }).click();
  await savedRegion.getByText(/exp 07\/2034/).waitFor();
  check("saved card expiry updated from checkout (masked card, no number re-entered)", true);

  // Wallet simulators: separately labelled from genuine Apple Pay; Google Pay is a simulator only.
  const walletLabels = await page.locator("fieldset label").filter({ hasText: /Google Pay|Apple Pay|Wallet/ }).allTextContents();
  const genuineAp = await page.locator('input[name="method"][value="apple_pay"]').count();
  check("wallet options: Apple Pay SIMULATOR and Google Pay SIMULATOR labelled as not genuine; genuine Apple Pay not offered without credentials",
    walletLabels.some(t => /Apple Pay SIMULATOR \(sandbox, not Apple Pay\)/.test(t)) && walletLabels.some(t => /Google Pay SIMULATOR \(sandbox, not Google Pay\)/.test(t)) && genuineAp === 0 && walletLabels.every(t => /simulat/i.test(t)),
    walletLabels.map(t => t.replace(/\s+/g, " ").slice(0, 50)).join(" | "));
  for (const [value, name] of [["google_pay", "Google Pay"], ["apple_pay_simulator", "Apple Pay"]]) {
    const sw = await newSession({ amountMinor: 1999, currency: "GBP" });
    await page.goto(payUrl(sw), { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.locator(`input[name="method"][value="${value}"]`).check();
    const sheet = page.getByTestId("wallet-simulator");
    await sheet.waitFor();
    const sheetText = await sheet.textContent();
    const payBtn = page.getByRole("button", { name: new RegExp(`with ${name} SIMULATOR`) });
    await payBtn.click();
    const needCard = await page.getByRole("alert").filter({ hasText: /Choose a card/ }).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    await sheet.getByLabel("Mastercard ••••4444").check();
    await page.selectOption("#hc-scenario", "FAILED");
    await payBtn.click();
    await page.getByTestId("checkout-failed").waitFor();
    await page.selectOption("#hc-scenario", "SUCCEEDED");
    await page.getByRole("button", { name: new RegExp(`with ${name} SIMULATOR`) }).click();
    await page.getByTestId("checkout-succeeded").waitFor();
    if (value === "google_pay") await page.screenshot({ path: path.join(shots, "08-desktop-google-pay-simulator.png"), fullPage: true });
    const swp = (await api("GET", `/api/v1/checkout/payments/${(await api("GET", `/api/v1/checkout/sessions/${sw.id}`)).body.data.paymentId}`)).body.data;
    check(`${name} SIMULATOR: sheet says it is not ${name}; card required; decline then success; payment recorded as simulator`,
      new RegExp(`This is not ${name}`).test(sheetText ?? "") && needCard && swp.status === "SUCCEEDED" && swp.simulated === true && swp.walletSimulator?.provider === value.replace("_simulator", "") && swp.walletSimulator?.last4 === "4444" && swp.retryCount === 1,
      `${swp.id} ${swp.status} ${JSON.stringify(swp.walletSimulator)}`);
  }

  // Sandbox authorization and capture through the merchant API.
  const s8 = await newSession({ amountMinor: 5000, currency: "USD", extra: { captureMethod: "manual" } });
  await page.goto(payUrl(s8), { waitUntil: "domcontentloaded" });
  await tokenizeCard(page);
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByTestId("checkout-succeeded").waitFor();
  const authText = await page.getByTestId("checkout-succeeded").textContent();
  const p8 = (await api("GET", `/api/v1/checkout/sessions/${s8.id}`)).body.data.paymentId;
  const cap = await api("POST", `/api/v1/checkout/payments/${p8}/capture`, { amountMinor: 4000 }, "e2e-capture-1");
  const capAgain = await api("POST", `/api/v1/checkout/payments/${p8}/capture`, { amountMinor: 4000 }, "e2e-capture-2");
  check("manual capture: page says authorized; partial capture once; second capture refused", /authorized in sandbox simulation/.test(authText ?? "") && cap.status === 200 && cap.body.data.amountMinor === 4000 && capAgain.status === 409, `${cap.status}/${capAgain.status}`);
  const bal = (await api("GET", "/api/v1/checkout/balance")).body.data;
  const usd = bal.balances.find(b => b.currency === "USD");
  const dr = bal.ledgerLines.filter(l => l.direction === "debit").reduce((a, l) => a + l.amountMinor, 0);
  const cr = bal.ledgerLines.filter(l => l.direction === "credit").reduce((a, l) => a + l.amountMinor, 0);
  check("sandbox balance: available = captured - refunded; ledger lines balance; labelled non-authoritative", usd && usd.availableMinor === usd.capturedMinor - usd.refundedMinor && dr === cr && bal.authoritative === false && bal.simulated === true, JSON.stringify(usd));

  // ---------- Webhooks ----------
  await new Promise(r => setTimeout(r, 1500));
  const hooks = await (await fetch(ctx.webhooks)).json();
  const types = hooks.map(h => h.type);
  for (const h of hooks) console.log("   webhook", JSON.stringify({ type: h.type, sig: h.signatureValid, simulated: h.simulated, livemode: h.livemode, keys: Object.keys(h.data ?? {}) }));
  check("merchant webhooks delivered and signed", hooks.length > 0 && hooks.every(h => h.signatureValid), `${hooks.length} deliveries: ${[...new Set(types)].join(", ")}`);
  check("webhooks include failed, succeeded, completed, pending and refunded events",
    ["payment.failed", "payment.succeeded", "checkout.session.completed", "payment.pending", "payment.refunded"].every(t => types.includes(t)));
  check("webhooks mark sandbox payments as simulated, never livemode", hooks.every(h => h.simulated === true && h.livemode === false));
  await desktop.close();

  // ---------- Mobile ----------
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  mobile.setDefaultTimeout(60_000);
  mobile.setDefaultNavigationTimeout(180_000);
  const m = await mobile.newPage();
  current = m;
  const s5 = await newSession({ amountMinor: 107520, currency: "USD" });
  await m.goto(payUrl(s5));
  await m.getByRole("heading", { level: 1 }).waitFor();
  await tokenizeCard(m);
  await m.getByTestId("tokenized-instrument-badge").waitFor();
  // Against the 390px device width: with isMobile the layout viewport (innerWidth) grows to fit overflowing content.
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - 390);
  check("mobile 390px: no horizontal overflow (incl. hosted fields frame)", overflow <= 0, `overflow ${overflow}px`);
  await m.screenshot({ path: path.join(shots, "05-mobile-open.png"), fullPage: true });
  await m.getByRole("button", { name: /Pay Now/ }).tap();
  await m.getByTestId("checkout-succeeded").waitFor();
  await m.screenshot({ path: path.join(shots, "06-mobile-succeeded.png"), fullPage: true });
  check("mobile payment completes", true);
  // Security: the public hosted-checkout API is rate limited per client (120 requests a minute).
  const s9 = await newSession({ amountMinor: 1250, currency: "GBP" });
  const burst = await Promise.all(Array.from({ length: 130 }, () => fetch(`${BFF}/api/v1/checkout/hosted/${s9.id}`).then(r => r.status)));
  check("hosted checkout API rate limit answers 429 under a burst", burst.includes(429), `${burst.filter(x => x === 429).length} of ${burst.length} limited`);
  for (let i = 0; i < 40; i++) {
    if ((await fetch(`${BFF}/api/v1/checkout/hosted/${s9.id}`)).status !== 429) break;
    await new Promise(r => setTimeout(r, 2000));
  }
  await m.goto(payUrl(s9));
  await m.getByRole("heading", { level: 1 }).waitFor();
  await m.locator('input[name="method"][value="google_pay"]').check();
  await m.getByTestId("wallet-simulator").getByLabel("Visa ••••4242").check();
  const mOverflow = await m.evaluate(() => document.documentElement.scrollWidth - 390);
  await m.screenshot({ path: path.join(shots, "09-mobile-google-pay-simulator.png"), fullPage: true });
  await m.getByRole("button", { name: /with Google Pay SIMULATOR/ }).tap();
  await m.getByTestId("checkout-succeeded").waitFor();
  check("mobile: Google Pay SIMULATOR payment completes without overflow", mOverflow <= 0, `overflow ${mOverflow}px`);
  await mobile.close();
} catch (err) {
  await current?.screenshot({ path: path.join(shots, "zz-failure.png"), fullPage: true }).catch(() => undefined);
  for (const f of current?.frames() ?? []) console.log("frame", f.url().slice(0, 80), (await f.locator('[role="alert"],[role="status"]').allTextContents().catch(() => [])).join(" | "));
  check("browser run completed without error", false, err instanceof Error ? err.message.split("\n")[0] : String(err));
} finally {
  await browser.close();
  stopAll();
}
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${shots}`);
process.exit(failed.length ? 1 : 0);
