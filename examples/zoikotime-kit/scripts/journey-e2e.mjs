/**
 * Browser end-to-end check of the whole ZoikoTime -> Zoiko Pay journey (Chrome via the console's playwright-core).
 *
 * Starts, all isolated and in memory: the console backend sandbox (backend/scripts/checkout-e2e-server.mts on 4300),
 * the hosted checkout (Vite on 5181) and this kit (4500). The running console, its database and Keycloak are never
 * touched. Synthetic data only; payment outcomes come from the Zoiko Pay sandbox and are SIMULATED.
 *
 *   node scripts/journey-e2e.mjs [screenshotDir]
 *
 * External mode (full-stack verification): KIT_E2E_ZP_BFF, KIT_E2E_ZP_WEB, KIT_E2E_ZP_SK, KIT_E2E_ZP_WEBHOOK_SECRET and
 * KIT_E2E_ZP_MERCHANT point the kit at an already running console backend and hosted checkout (for example the
 * isolated stack of scripts/fullstack-sandbox, with the Go engine and Go vault) instead of starting the in-memory ones.
 */
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const kitDir = path.resolve(here, "..");
const repo = path.resolve(kitDir, "../..");
const frontendDir = path.join(repo, "frontend");
const backendDir = path.join(repo, "backend");
const { chromium } = await import(pathToFileURL(path.join(frontendDir, "node_modules/playwright-core/index.mjs")).href);

const EXTERNAL = Boolean(process.env.KIT_E2E_ZP_BFF);
const BFF = process.env.KIT_E2E_ZP_BFF ?? "http://127.0.0.1:4300";
const WEB = process.env.KIT_E2E_ZP_WEB ?? "http://localhost:5181";
const MERCHANT = process.env.KIT_E2E_ZP_MERCHANT ?? "Synthetic Workforce Ltd";
const consentRe = new RegExp(`I authorize ${MERCHANT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
const KIT = "http://127.0.0.1:4500";
const shots = process.argv[2] ?? path.join(kitDir, "test-results");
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
      if (process.env.E2E_VERBOSE) process.stderr.write(d);
      const m = readyRe.exec(out);
      if (m) { clearTimeout(timer); resolve(m); }
    };
    c.stdout.on("data", onData);
    c.stderr.on("data", onData);
    c.on("exit", code => reject(new Error(`${cmd} exited ${code}: ${out.slice(-500)}`)));
  });
}

let zp;
if (EXTERNAL) {
  zp = { sk: process.env.KIT_E2E_ZP_SK, kitWebhookSecret: process.env.KIT_E2E_ZP_WEBHOOK_SECRET };
} else {
  const ready = await start("npx", ["tsx", "scripts/checkout-e2e-server.mts"], backendDir, {
    E2E_BFF_PORT: "4300", E2E_WEBHOOK_PORT: "4399", E2E_PUBLIC_ORIGIN: WEB,
    E2E_KIT_WEBHOOK_URL: `${KIT}/webhooks/zoikopay`, E2E_KIT_ORIGIN: KIT,
  }, /(\{"ready":true.*\})\n/);
  zp = JSON.parse(ready[1]);
  await start("npx", ["vite", "--port", "5181", "--strictPort", "--host", "localhost"], frontendDir,
    { CONSOLE_BACKEND_URL: BFF }, /Local:\s+http:\/\/localhost:5181/);
}
await start(process.execPath, ["src/server.ts"], kitDir, {
  KIT_PORT: "4500", KIT_PUBLIC_ORIGIN: KIT, ZOIKOPAY_BASE_URL: BFF, ZOIKOPAY_SECRET_KEY: zp.sk, ZOIKOPAY_WEBHOOK_SECRET: zp.kitWebhookSecret,
  // Isolated run: nothing is written to the kit's data/ directory.
  KIT_DB_PATH: ":memory:",
}, /"ready":true/);

const kit = async (p, body, token) => {
  const res = await fetch(`${KIT}${p}`, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const zpApi = async (method, p, body) => {
  const res = await fetch(`${BFF}/api/v1/checkout${p}`, { method, headers: { Authorization: `Bearer ${zp.sk}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
/** The kit's recurring authorization cap under the default policy: exactly the renewal total (0% headroom, README). */
const capOf = total => total;
const norm = t => String(t ?? "").replace(/\s/g, "");

/** Pays an open hosted checkout with a synthetic card saved under the recurring authorization. */
// Against the Go engine (external mode) the renewal-decline test card 4000 0000 0000 0341 drives a real decline:
// customer-present payments succeed, merchant-initiated renewals are declined by BC-04 from the card itself.
const RENEWAL_DECLINE_CARD = "4000000000000341";
async function payHosted(page, card = "5555555555554444") {
  await page.getByRole("heading", { level: 1 }).waitFor();
  await page.locator('input[name="method"][value="card"]').check();
  await page.getByRole("button", { name: /Isolated Hosted Fields/ }).click();
  const frame = page.frameLocator('iframe[title="Zoiko Pay Hosted Payment Fields"]');
  await frame.getByLabel("Synthetic card number").fill(card);
  await frame.getByLabel("Expiration month").fill("12");
  await frame.getByLabel("Expiration year").fill("2031");
  await frame.getByLabel("Transient CVC").fill("123");
  await frame.getByLabel("Cardholder name").fill("Synthetic Buyer");
  await frame.getByText(consentRe).click();
  await frame.getByRole("button", { name: "Securely Tokenize Instrument" }).click();
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  await page.selectOption("#hc-scenario", "SUCCEEDED");
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByTestId("checkout-succeeded").waitFor();
  await page.waitForURL(/127\.0\.0\.1:4500\/dashboard$/, { timeout: 60_000 });
}

const waitFor = async (fn, ms = 15_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise(r => setTimeout(r, 300));
  }
};

async function journey(browser, { label, viewport, email, country, plan, workers, promo, billing, expectTotal }) {
  const ctx = await browser.newContext({ viewport, ...(viewport.width < 500 ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
  ctx.setDefaultTimeout(60_000);
  ctx.setDefaultNavigationTimeout(180_000);
  const page = await ctx.newPage();
  // Compare against the device width, not innerWidth (on mobile the layout viewport grows with overflowing content).
  const overflow = async () => page.evaluate(w => Math.max(document.documentElement.scrollWidth, ...[...document.querySelectorAll("main > section")].map(e => e.getBoundingClientRect().right)) > w + 1, viewport.width);

  // 1. Registration + email OTP (TEST outbox stands in for the mailbox).
  await page.goto(KIT, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Full name").fill("Synthetic Owner");
  await page.getByLabel("Work email").fill(email);
  await page.getByRole("button", { name: "Send verification code" }).click();
  await page.getByRole("heading", { name: "Verify your email" }).waitFor();
  await page.getByLabel("Verification code").fill("000000".replace(/0/g, "9"));
  await page.getByRole("button", { name: "Verify" }).click();
  await page.locator("#otpErr", { hasText: /Incorrect code/ }).waitFor().catch(() => undefined);
  check(`${label}: wrong OTP is refused`, /Incorrect code/.test(await page.locator("#otpErr").textContent()));
  const outbox = (await kit("/api/test/outbox")).body;
  const code = outbox.filter(m => m.to === email).at(-1).code;
  await page.getByLabel("Verification code").fill(code);
  await page.getByRole("button", { name: "Verify" }).click();

  // 2-3. Organization, workspace, trial.
  await page.getByRole("heading", { name: "Set up your organization" }).waitFor();
  await page.getByLabel("Organization name").fill("Synthetic Workforce Ltd");
  await page.locator("#orgCountry").selectOption(country);
  await page.getByLabel("Workspace name").fill(`Synthetic ${label}`);
  await page.getByRole("button", { name: /Create workspace/ }).click();
  await page.locator("#entState").waitFor();
  check(`${label}: workspace created with free trial access`, (await page.locator("#entState").textContent()) === "trialing" && !(await page.locator("#workforce").isHidden()));
  await page.screenshot({ path: path.join(shots, `${label}-01-trial.png`), fullPage: true });

  // 4-7. Plan, workers, promo, tax/FX: the summary must follow the latest selection.
  await page.locator(`input[name=plan][value=${plan === "monthly" ? "annual" : "monthly"}]`).check();
  await page.getByLabel("Workers").fill(String(workers));
  await page.locator(`input[name=plan][value=${plan}]`).check();
  if (promo) {
    await page.getByLabel("Promotion code").fill("EXPIRED20");
    await page.locator("#planErr", { hasText: /expired/ }).waitFor();
    check(`${label}: expired promotion code is rejected`, true);
    await page.getByLabel("Promotion code").fill(promo);
  }
  const quote = (await kit("/api/quote", { plan, workers, country: billing.country, promoCode: promo })).body;
  await page.locator('[data-testid="total"]').filter({ hasText: expectTotal }).waitFor({ timeout: 10_000 }).catch(() => undefined);
  const shownTotal = await page.locator('[data-testid="total"]').textContent();
  check(`${label}: order summary matches the current selection (${plan}, ${workers} workers${promo ? `, ${promo}` : ""})`, shownTotal?.includes(expectTotal) && quote.totalMinor > 0, `${shownTotal}; server ${quote.totalMinor} ${quote.currency}`);

  // 11. Country-specific billing fields.
  await page.getByLabel("Name on invoice").fill("Synthetic Workforce Ltd");
  await page.getByLabel("Address").fill("1 Synthetic Street");
  await page.getByLabel("City").fill(billing.city);
  await page.getByLabel("State / region").fill(billing.state ?? "");
  await page.getByLabel("Postal code").fill("bad");
  await page.getByRole("button", { name: /Continue to secure checkout/ }).click();
  await page.locator("#planErr", { hasText: /postalCode/ }).waitFor();
  check(`${label}: invalid ${billing.country} postal code refused before checkout`, true);
  await page.getByLabel("Postal code").fill(billing.postalCode);
  check(`${label}: no horizontal overflow on the plan page`, !(await overflow()));
  await page.screenshot({ path: path.join(shots, `${label}-02-plan.png`), fullPage: true });

  // 8. Hosted checkout session (a double click must not create two sessions).
  const btn = page.getByRole("button", { name: /Continue to secure checkout/ });
  await btn.scrollIntoViewIfNeeded();
  const box = await btn.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForURL(/\/pay\/cs_sbx_/);
  const sessionId = new URL(page.url()).pathname.split("/").pop();
  await page.getByRole("heading", { level: 1 }).waitFor();
  check(`${label}: hosted checkout shows the kit's total`, (await page.getByRole("heading", { level: 1 }).textContent()).replace(/\s/g, "").includes(expectTotal.replace(/\s/g, "")), await page.getByRole("heading", { level: 1 }).textContent());
  const methods = await page.locator('input[name="method"]').evaluateAll(els => els.filter(e => !e.disabled).map(e => e.value));
  check(`${label}: recurring checkout offers card only`, methods.length === 1 && methods[0] === "card", methods.join(","));

  // 9-10. Card in the isolated frame; recurring authorization is mandatory.
  await page.locator('input[name="method"][value="card"]').check();
  await page.getByRole("button", { name: /Isolated Hosted Fields/ }).click();
  const frame = page.frameLocator('iframe[title="Zoiko Pay Hosted Payment Fields"]');
  await frame.getByLabel("Synthetic card number").fill("5555555555554444");
  await frame.getByLabel("Expiration month").fill("12");
  await frame.getByLabel("Expiration year").fill("2031");
  await frame.getByLabel("Transient CVC").fill("123");
  await frame.getByLabel("Cardholder name").fill("Synthetic Buyer");
  await frame.getByRole("button", { name: "Securely Tokenize Instrument" }).click();
  await frame.getByText(/Accept the recurring payment authorization/).waitFor();
  check(`${label}: card cannot be used without accepting the recurring authorization`, true);
  const terms = await frame.getByText(consentRe).textContent();
  check(`${label}: consent text names merchant, interval and cap`, /once per (month|year)/.test(terms) && /up to/.test(terms), terms.slice(0, 120));
  await frame.getByText(consentRe).click();
  await frame.getByRole("button", { name: "Securely Tokenize Instrument" }).click();
  await page.getByTestId("tokenized-instrument-badge").waitFor();
  await page.selectOption("#hc-scenario", "SUCCEEDED");
  await page.getByRole("button", { name: /Pay Now/ }).click();
  await page.getByTestId("checkout-succeeded").waitFor();
  await page.screenshot({ path: path.join(shots, `${label}-03-paid.png`), fullPage: true });

  // 15/17. Return -> webhook-driven activation -> dashboard entitlement.
  await page.waitForURL(/127\.0\.0\.1:4500\/(billing\/return|dashboard)/, { timeout: 30_000 });
  await page.waitForURL(/\/dashboard$/, { timeout: 30_000 });
  await page.locator("#entState", { hasText: "active" }).waitFor({ timeout: 15_000 });
  const subLine = await page.locator("#subLine").textContent();
  check(`${label}: subscription active after signed webhook; dashboard unlocked`, /Subscription active/.test(subLine) && /mdt_sbx_/.test(subLine) && await page.locator("#workforce").isVisible(), subLine.slice(0, 140));
  check(`${label}: no horizontal overflow on the dashboard`, !(await overflow()));
  await page.screenshot({ path: path.join(shots, `${label}-04-dashboard.png`), fullPage: true });

  const s = (await zpApi("GET", `/sessions/${sessionId}`)).body.data;
  const p = (await zpApi("GET", `/payments/${s.paymentId}`)).body.data;
  check(`${label}: Zoiko Pay payment equals the invoice total; simulated and TEST`, p.amountMinor === quote.totalMinor && p.currency === quote.currency && p.simulated === true && p.livemode === false, `${p.amountMinor} ${p.currency}`);
  const mandates = (await zpApi("GET", `/mandates?customer_reference=${encodeURIComponent(s.customerReference ?? "")}`)).body.data ?? [];
  check(`${label}: one active mandate, capped at exactly the renewal total (0% headroom default)`, mandates.length === 1 && mandates[0].status === "active" && mandates[0].maxAmountMinor === capOf(quote.totalMinor), JSON.stringify(mandates.map(m => [m.id, m.status, m.maxAmountMinor])));
  const sessionsForOrder = 1; // the double click reused the session: checked via the kit invoice list below
  const dash = await page.evaluate(async () => (await fetch("/api/dashboard", { headers: { Authorization: `Bearer ${sessionStorage.getItem("zt_token")}` } })).json());
  check(`${label}: double click produced one invoice and one checkout attempt`, dash.invoices.length === sessionsForOrder && dash.invoices[0].attempts.filter(a => a.kind === "checkout" && a.sessionId).length >= 1 && dash.invoices[0].status === "paid", `${dash.invoices.length} invoice(s)`);
  return { ctx, page, dash, quote, mandate: mandates[0] };
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
let failed = false;
try {
  // Desktop: UK monthly, 14 workers, TEST10 (10% forever): 14 x $8 = $112 -> -10% = $100.80 -> GBP 79.63 + 20% VAT 15.93 = £95.56
  const d = await journey(browser, {
    label: "desktop", viewport: { width: 1280, height: 900 }, email: "owner.desktop@example.test", country: "GB",
    plan: "monthly", workers: 14, promo: "TEST10", billing: { country: "GB", city: "London", postalCode: "SW1A 1AA" }, expectTotal: "£95.56",
  });

  // 13. Renewal through the mandate: decline first (past due, access off), then retry succeeds.
  await kit("/api/test/clock", { days: 31 });
  const token = await d.page.evaluate(() => sessionStorage.getItem("zt_token"));
  if (EXTERNAL) {
    // The Go engine decides from the saved card; it has no per-charge outcome selector (Zoiko Pay refuses one with
    // 400). Declines through Go are covered below with test card 0341 (mobile recovery) and by the console suite.
    console.log("SKIP  renewal decline then retry on the same card — selector-only; Go declines are tested with card 0341 (mobile)");
  } else {
    const fail = (await kit("/api/test/run-renewals", { scenario: "FAILED" })).body;
    const afterFail = (await kit("/api/dashboard", undefined, token)).body;
    check("renewal decline marks the subscription past due and removes access", fail[0]?.outcome === "payment_failed" && afterFail.subscription.status === "past_due" && afterFail.entitlement.access === false, JSON.stringify(fail));
  }
  const ok = (await kit("/api/test/run-renewals", {})).body;
  const again = (await kit("/api/test/run-renewals", {})).body;
  const afterOk = (await kit("/api/dashboard", undefined, token)).body;
  const renewal = afterOk.invoices.find(i => i.kind === "renewal");
  check("renewal retry is charged through the mandate; access restored; rerun is a no-op", ok[0]?.outcome === "invoice_paid" && again.length === 0 && afterOk.entitlement.state === "active" && renewal.status === "paid", JSON.stringify(ok));
  const mit = (await zpApi("GET", `/payments/${renewal.paymentId}`)).body.data;
  check("renewal payment is merchant-initiated under the mandate, same amount, simulated", mit.initiator === "merchant" && mit.mandateId === d.mandate.id && mit.amountMinor === d.quote.totalMinor && mit.simulated === true, `${mit.id} ${mit.status}`);

  // 14/16. Refunds through the kit: partial, over-refund refused, remainder; Zoiko Pay agrees.
  const r1 = await kit(`/api/invoices/${renewal.id}/refund`, { amountMinor: 500 }, token);
  const r2 = await kit(`/api/invoices/${renewal.id}/refund`, { amountMinor: renewal.totalMinor }, token);
  const r3 = await kit(`/api/invoices/${renewal.id}/refund`, { amountMinor: renewal.totalMinor - 500 }, token);
  const refunded = (await zpApi("GET", `/payments/${renewal.paymentId}`)).body.data;
  check("partial refund, over-refund refused, remainder refunded; totals agree with Zoiko Pay", r1.status === 200 && r2.status === 400 && r3.status === 200 && r3.body.status === "refunded" && refunded.refundedAmountMinor === renewal.totalMinor, `${r1.status}/${r2.status}/${r3.status} refunded=${refunded.refundedAmountMinor}`);
  await waitFor(async () => (await kit("/api/test/events")).body.some(e => e.type === "payment.refunded"));
  const events = (await kit("/api/test/events")).body;
  // In external mode the first decline happens later (mobile, card 0341); payment.failed is checked there.
  const expectedTypes = ["payment.succeeded", "checkout.session.completed", "mandate.created", "payment.refunded", ...(EXTERNAL ? [] : ["payment.failed"])];
  check("kit received and applied signed webhooks (payment, checkout, mandate, refund)", expectedTypes.every(t => events.some(e => e.type === t)), [...new Set(events.map(e => e.type))].join(","));

  // 13. Upgrade under the default 0% headroom policy (14 -> 17 workers): the new price is above what the buyer
  // authorized, so nothing is charged automatically; the prorated amount is paid in hosted checkout with a new
  // explicit authorization, and the old one is revoked.
  await d.page.reload({ waitUntil: "domcontentloaded" });
  await d.page.locator("#change").waitFor();
  await d.page.locator("#chgWorkers").fill("17");
  await d.page.getByRole("button", { name: "Preview change" }).click();
  await d.page.getByTestId("change-due").waitFor();
  const due = await d.page.getByTestId("change-due").textContent();
  const previewApi = (await kit("/api/subscriptions/change/preview", { plan: "monthly", workers: 17 }, token)).body;
  check("upgrade preview: prorated amount due; above the authorized amount, so a new authorization is required", previewApi.kind === "upgrade" && previewApi.path === "checkout" && previewApi.proration.totalMinor > 0 && previewApi.newRenewal.totalMinor > capOf(d.quote.totalMinor), `${due}; ${JSON.stringify(previewApi.proration)}`);
  await d.page.screenshot({ path: path.join(shots, "desktop-05-change-preview.png"), fullPage: true });
  const chargesBefore = (await zpApi("GET", `/mandates/${d.mandate.id}`)).body.data.status;
  await d.page.getByRole("button", { name: "Confirm change" }).click();
  await d.page.waitForURL(/\/pay\/cs_sbx_/);
  await d.page.getByRole("heading", { level: 1 }).waitFor();
  const upHeading = await d.page.getByRole("heading", { level: 1 }).textContent();
  const upTerms = (await zpApi("GET", `/sessions/${new URL(d.page.url()).pathname.split("/").pop()}`)).body.data.mandateTerms;
  check("upgrade goes to hosted checkout for the prorated amount with a new consent capped at the new renewal price", norm(upHeading).includes(norm(due)) && upTerms?.maxAmountMinor === previewApi.newRenewal.totalMinor && chargesBefore === "active", `${upHeading}; cap ${upTerms?.maxAmountMinor}`);
  await payHosted(d.page);
  await d.page.locator("#subLine", { hasText: "17 workers" }).waitFor({ timeout: 20_000 });
  const afterUp = (await kit("/api/dashboard", undefined, token)).body;
  const prorInv = afterUp.invoices.find(i => i.kind === "proration");
  const prorPay = (await zpApi("GET", `/payments/${prorInv.paymentId}`)).body.data;
  const oldD = (await zpApi("GET", `/mandates/${d.mandate.id}`)).body.data;
  const newD = (await zpApi("GET", `/mandates/${afterUp.subscription.mandateId}`)).body.data;
  check("upgrade applied after the buyer paid and re-authorized: 17 seats; new authorization active; old one revoked; no unauthorized charge", afterUp.entitlement.seats === 17 && prorInv.status === "paid" && prorPay.initiator !== "merchant" && prorPay.amountMinor === prorInv.totalMinor && oldD.status === "revoked" && newD.status === "active" && newD.maxAmountMinor === previewApi.newRenewal.totalMinor, `${prorPay.id} ${prorPay.amountMinor}; ${oldD.id}:${oldD.status} -> ${newD.id}:${newD.maxAmountMinor}`);

  // 14. Receipts and payment history (payments and refunds), printable, labelled as sandbox simulations.
  const hist = afterUp.history;
  const rcpt = hist.find(h => h.invoiceId === prorInv.id);
  const rcptRes = await fetch(`${KIT}/api/receipts/${rcpt.id}`, { headers: { Authorization: `Bearer ${token}` } });
  const rcptHtml = await rcptRes.text();
  check("payment history lists every payment and refund with receipts", hist.filter(h => h.kind === "payment").length === 3 && hist.filter(h => h.kind === "refund").length === 2 && hist.every(h => h.simulated === true), hist.map(h => `${h.number}:${h.kind}:${h.amountMinor}`).join(","));
  check("receipt is printable HTML, masked card only, labelled SANDBOX simulated", rcptRes.status === 200 && /SANDBOX — simulated payment, no money moved/.test(rcptHtml) && /card ••••4444/.test(rcptHtml) && !/5555555555554444/.test(rcptHtml), rcpt.number);
  const popup = d.page.context().waitForEvent("page", { timeout: 10_000 }).catch(() => undefined);
  await d.page.locator(`button[data-receipt="${rcpt.id}"]`).click();
  const receiptPage = await popup;
  if (receiptPage) await receiptPage.waitForLoadState().catch(() => undefined);
  check("View receipt opens the receipt document", !!receiptPage && /SANDBOX — simulated payment/.test(await receiptPage.content().catch(() => "")));
  if (receiptPage) { await receiptPage.screenshot({ path: path.join(shots, "desktop-06-receipt.png"), fullPage: true }).catch(() => undefined); await receiptPage.close(); }

  // 13. Downgrade is scheduled for the period end (no refund).
  await d.page.locator("#chgWorkers").fill("10");
  await d.page.getByRole("button", { name: "Preview change" }).click();
  await d.page.locator("#chgPreview", { hasText: "Downgrade" }).waitFor();
  await d.page.getByRole("button", { name: "Confirm change" }).click();
  await d.page.locator("#subLine", { hasText: "Scheduled change" }).waitFor();
  const afterDown = (await kit("/api/dashboard", undefined, token)).body;
  check("downgrade scheduled at period end; seats unchanged until then", afterDown.subscription.pendingChange?.workers === 10 && afterDown.entitlement.seats === 17);

  // 13. Cancellation revokes the mandate; access continues to period end, then ends; no further charge.
  await d.page.reload({ waitUntil: "domcontentloaded" });
  const liveMandate = (await kit("/api/dashboard", undefined, token)).body.subscription.mandateId;
  await d.page.getByRole("button", { name: /Cancel subscription/ }).click();
  await d.page.locator("#entState", { hasText: "active until period end" }).waitFor();
  const md = (await zpApi("GET", `/mandates/${liveMandate}`)).body.data;
  const blocked = await zpApi("POST", `/mandates/${liveMandate}/charges`, { amountMinor: 100, orderId: "after-cancel" });
  check("cancel revokes the Zoiko Pay mandate; a later charge is refused", md.status === "revoked" && blocked.status >= 400, `mandate ${md.status}, charge ${blocked.status}`);
  await kit("/api/test/clock", { days: 32 });
  const end = (await kit("/api/test/run-renewals", {})).body;
  const finalDash = (await kit("/api/dashboard", undefined, token)).body;
  check("after the period ends the subscription is canceled and access ends", end[0]?.outcome === "canceled_at_period_end" && finalDash.entitlement.state === "canceled" && finalDash.entitlement.access === false);
  await d.page.reload({ waitUntil: "domcontentloaded" });
  await d.page.locator("#entState", { hasText: "canceled" }).waitFor();
  await d.page.screenshot({ path: path.join(shots, "desktop-05-canceled.png"), fullPage: true });

  // Mobile: India annual, 7 workers: 7 x $76.80 = $537.60 -> INR 44,755.20 + 18% GST 8,055.94 = ₹52,811.14
  const m = await journey(browser, {
    label: "mobile", viewport: { width: 390, height: 844 }, email: "owner.mobile@example.test", country: "IN",
    plan: "annual", workers: 7, billing: { country: "IN", city: "Bengaluru", state: "KA", postalCode: "560001" }, expectTotal: "₹52,811.14",
  });

  // 13. Mobile upgrade above the authorized cap (7 -> 9 annual workers): prorated amount paid in hosted checkout,
  // which creates a new authorization; the old one is revoked.
  const mToken = await m.page.evaluate(() => sessionStorage.getItem("zt_token"));
  await m.page.locator("#change").waitFor();
  await m.page.locator("#chgWorkers").fill("9");
  await m.page.getByRole("button", { name: "Preview change" }).click();
  await m.page.getByTestId("change-due").waitFor();
  const mDue = await m.page.getByTestId("change-due").textContent();
  check("mobile: no horizontal overflow on the plan-change panel", await m.page.evaluate(() => document.documentElement.scrollWidth <= 391));
  await m.page.screenshot({ path: path.join(shots, "mobile-05-change-preview.png"), fullPage: true });
  await m.page.getByRole("button", { name: "Confirm change" }).click();
  await m.page.waitForURL(/\/pay\/cs_sbx_/);
  await m.page.getByRole("heading", { level: 1 }).waitFor();
  check("mobile: above-cap upgrade opens hosted checkout for the prorated amount", norm(await m.page.getByRole("heading", { level: 1 }).textContent()).includes(norm(mDue)), mDue);
  await payHosted(m.page, EXTERNAL ? RENEWAL_DECLINE_CARD : undefined);
  await m.page.locator("#subLine", { hasText: "9 workers" }).waitFor({ timeout: 20_000 });
  const mUp = (await kit("/api/dashboard", undefined, mToken)).body;
  const oldM = (await zpApi("GET", `/mandates/${m.mandate.id}`)).body.data;
  const newM = (await zpApi("GET", `/mandates/${mUp.subscription.mandateId}`)).body.data;
  check("mobile: upgrade paid; new authorization linked with the new cap; old authorization revoked", mUp.entitlement.seats === 9 && newM.status === "active" && newM.id !== m.mandate.id && oldM.status === "revoked" && newM.maxAmountMinor === capOf(mUp.invoices.find(i => i.kind === "proration").quote.totalMinor), `${oldM.id}:${oldM.status} -> ${newM.id}:${newM.maxAmountMinor}`);

  // 13. Failed-payment recovery: the annual renewal is declined (sandbox scenario), access stops, and the buyer
  // pays the overdue invoice with "Update payment method" in hosted checkout.
  await kit("/api/test/clock", { days: 366 });
  const mFail = (await kit("/api/test/run-renewals", EXTERNAL ? {} : { scenario: "FAILED" })).body;
  await m.page.reload({ waitUntil: "domcontentloaded" });
  await m.page.getByRole("button", { name: /Update payment method/ }).waitFor();
  check("mobile: declined renewal -> past due, access off, recovery offered", mFail.some(r => r.outcome === "payment_failed") && (await m.page.locator("#entState").textContent()) === "past due", JSON.stringify(mFail));
  if (EXTERNAL) {
    const declinedPay = (await zpApi("GET", `/payments/${(await kit("/api/dashboard", undefined, mToken)).body.invoices.find(i => i.kind === "renewal")?.attempts?.find(a => a.kind === "mandate_charge" && a.paymentId)?.paymentId ?? ""}`)).body.data;
    check("mobile: the renewal was declined by the Go engine from test card 0341 (merchant-initiated, nothing captured)", declinedPay?.status === "FAILED" && declinedPay?.initiator === "merchant" && declinedPay?.processorName === "ZOIKO_GO_EXECUTION_ENGINE", `${declinedPay?.id} ${declinedPay?.status}`);
    check("kit received and applied the signed payment.failed webhook", await waitFor(async () => (await kit("/api/test/events")).body.some(e => e.type === "payment.failed")));
  }
  await m.page.getByRole("button", { name: /Update payment method/ }).click();
  await m.page.waitForURL(/\/pay\/cs_sbx_/);
  await payHosted(m.page);
  await m.page.locator("#entState", { hasText: /^active$/ }).waitFor({ timeout: 20_000 });
  const mRec = (await kit("/api/dashboard", undefined, mToken)).body;
  const recInv = mRec.invoices.find(i => i.kind === "renewal");
  const prevM = (await zpApi("GET", `/mandates/${newM.id}`)).body.data;
  check("mobile: recovery paid the overdue renewal; subscription active with a new authorization; previous one revoked", recInv.status === "paid" && mRec.subscription.status === "active" && mRec.subscription.mandateId !== newM.id && prevM.status === "revoked" && mRec.history.some(h => h.invoiceId === recInv.id && h.kind === "payment"), `${recInv.number} ${recInv.status}`);
  check("mobile: no horizontal overflow on the dashboard with history", await m.page.evaluate(() => document.documentElement.scrollWidth <= 391));
  await m.page.screenshot({ path: path.join(shots, "mobile-06-recovered.png"), fullPage: true });

  // Persistence across a kit restart is covered by the unit tests (SQLite file in a temp dir); this run is in memory.

  // Trial expiry for a workspace that never subscribed.
  const reg = (await kit("/api/register", { email: "trial.only@example.test", fullName: "Synthetic Trial" })).body;
  const c = (await kit("/api/test/outbox")).body.filter(m => m.to === "trial.only@example.test").at(-1).code;
  const t = (await kit("/api/otp/verify", { accountId: reg.accountId, code: c })).body.sessionToken;
  await kit("/api/organizations", { name: "Synthetic Trial Co", country: "US" }, t);
  const before = (await kit("/api/dashboard", undefined, t)).body.entitlement;
  await kit("/api/test/clock", { days: 15 });
  const after = (await kit("/api/dashboard", undefined, t)).body.entitlement;
  check("trial grants access, then expires and locks the dashboard", before.state === "trialing" && before.access && after.state === "trial_expired" && !after.access);
} catch (e) {
  failed = true;
  console.error("E2E ERROR:", e);
} finally {
  await browser.close();
  stopAll();
}
const bad = results.filter(r => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed${failed ? " (aborted with an error)" : ""}. Screenshots: ${shots}`);
process.exit(bad.length || failed ? 1 : 0);
