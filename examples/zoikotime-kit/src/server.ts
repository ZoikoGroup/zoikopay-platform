/**
 * ZoikoTime TEST kit HTTP server (node:http, no dependencies).
 *
 *   ZOIKOPAY_BASE_URL=http://127.0.0.1:4000 ZOIKOPAY_SECRET_KEY=sk_test_... ZOIKOPAY_WEBHOOK_SECRET=whsec_sbx_... \
 *   KIT_PORT=4500 KIT_PUBLIC_ORIGIN=http://127.0.0.1:4500 [KIT_DB_PATH=./data/kit.sqlite] node src/server.ts
 */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { KitError, ZoikoTimeBilling } from './billing.ts';
import { PLANS, TEST_FX_AS_OF, TEST_TAX_RULES } from './pricing.ts';
import { ZoikoPayClient, ZoikoPayError, type ZoikoPayApi } from './zoikopay.ts';

const PAGE = fileURLToPath(new URL('../public/index.html', import.meta.url));
const MAX_BODY = 64 * 1024;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new KitError(413, 'too_large', 'Request body too large.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

export function createKitServer(billing: ZoikoTimeBilling, opts: { testControls: boolean }) {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://kit.local');
    const path = url.pathname;
    try {
      if (req.method === 'GET' && (path === '/' || path === '/billing/return' || path === '/billing/cancel' || path === '/dashboard')) {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
        });
        res.end(await readFile(PAGE));
        return;
      }
      if (req.method === 'POST' && path === '/webhooks/zoikopay') {
        const raw = await readBody(req);
        const out = await billing.handleWebhook(String(req.headers['zoikopay-signature'] ?? ''), raw);
        send(res, out.status, { received: out.status === 200, outcome: out.outcome });
        return;
      }
      if (req.method === 'GET' && path === '/api/catalog') {
        send(res, 200, { plans: Object.values(PLANS), tax: TEST_TAX_RULES, fxAsOf: TEST_FX_AS_OF, mode: 'TEST' });
        return;
      }
      const raw = req.method === 'POST' ? await readBody(req) : '';
      let body: Record<string, unknown> = {};
      if (raw) {
        try { body = JSON.parse(raw) as Record<string, unknown>; } catch { throw new KitError(400, 'invalid_json', 'Malformed JSON.'); }
      }
      const token = (req.headers.authorization ?? '').replace(/^Bearer /, '') || undefined;

      if (req.method === 'POST' && path === '/api/register') return send(res, 201, billing.register(body));
      if (req.method === 'POST' && path === '/api/otp/verify') return send(res, 200, billing.verifyOtp(String(body.accountId ?? ''), body.code));
      if (req.method === 'POST' && path === '/api/otp/resend') { billing.resendOtp(String(body.accountId ?? '')); return send(res, 200, { otpSent: true }); }
      if (req.method === 'POST' && path === '/api/quote') return send(res, 200, billing.quoteFor(body));

      if (opts.testControls && path.startsWith('/api/test/')) {
        if (req.method === 'GET' && path === '/api/test/outbox') return send(res, 200, billing.outbox);
        if (req.method === 'POST' && path === '/api/test/clock') return send(res, 200, { now: billing.advanceClock(Number(body.days)) });
        if (req.method === 'POST' && path === '/api/test/run-renewals') {
          return send(res, 200, await billing.runRenewals({ scenario: typeof body.scenario === 'string' ? body.scenario : undefined }));
        }
        if (req.method === 'POST' && path === '/api/test/reconcile') return send(res, 200, await billing.reconcileOpenInvoices());
        if (req.method === 'GET' && path === '/api/test/events') return send(res, 200, billing.events);
      }

      const acc = billing.authenticate(token);
      if (req.method === 'POST' && path === '/api/organizations') return send(res, 201, billing.createOrganization(acc, body));
      if (req.method === 'GET' && path === '/api/dashboard') return send(res, 200, billing.dashboard(acc));
      if (req.method === 'POST' && path === '/api/subscriptions/checkout') return send(res, 200, await billing.startCheckout(acc, body));
      if (req.method === 'POST' && path === '/api/subscriptions/cancel') return send(res, 200, await billing.cancel(acc, body));
      if (req.method === 'POST' && path === '/api/subscriptions/change/preview') return send(res, 200, billing.previewChange(acc, body));
      if (req.method === 'POST' && path === '/api/subscriptions/change') {
        const scenario = opts.testControls && typeof body.scenario === 'string' ? body.scenario : undefined;
        return send(res, 200, await billing.changePlan(acc, { plan: body.plan, workers: body.workers, scenario }));
      }
      if (req.method === 'POST' && path === '/api/subscriptions/recover') return send(res, 200, await billing.recoverPayment(acc));
      const receipt = /^\/api\/receipts\/((?:rcpt|rfnd)_[A-Za-z0-9]{8,40})$/.exec(path);
      if (req.method === 'GET' && receipt) {
        if (url.searchParams.get('format') === 'json') return send(res, 200, billing.receiptFor(acc, receipt[1]).receipt);
        // Build first: a missing receipt must become a 404, not a half-sent page.
        const html = billing.receiptHtml(acc, receipt[1]);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        });
        res.end(html);
        return;
      }
      const refund = /^\/api\/invoices\/(inv_[A-Za-z0-9]{8,40})\/refund$/.exec(path);
      if (req.method === 'POST' && refund) return send(res, 200, await billing.refundInvoice(acc, refund[1], body.amountMinor));
      send(res, 404, { code: 'not_found', message: 'Not found.' });
    } catch (e) {
      if (res.headersSent) { process.stderr.write(`kit error after headers: ${(e as Error).message}\n`); res.destroy(); return; }
      if (e instanceof KitError) return send(res, e.status, { code: e.code, message: e.message });
      if (e instanceof ZoikoPayError) return send(res, e.status >= 500 ? 502 : e.status, { code: `zoikopay_${e.code.toLowerCase()}`, message: e.message });
      process.stderr.write(`kit error: ${(e as Error).stack ?? e}\n`);
      send(res, 500, { code: 'internal', message: 'Unexpected error.' });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.KIT_PORT ?? 4500);
  const origin = process.env.KIT_PUBLIC_ORIGIN ?? `http://127.0.0.1:${port}`;
  const zp: ZoikoPayApi = new ZoikoPayClient(process.env.ZOIKOPAY_BASE_URL ?? 'http://127.0.0.1:4000', process.env.ZOIKOPAY_SECRET_KEY ?? '');
  // Persistent by default (git-ignored data/); KIT_DB_PATH=:memory: keeps nothing.
  const dbPath = process.env.KIT_DB_PATH ?? fileURLToPath(new URL('../data/kit.sqlite', import.meta.url));
  const billing = new ZoikoTimeBilling({
    zoikoPay: zp, webhookSecret: process.env.ZOIKOPAY_WEBHOOK_SECRET ?? '', publicOrigin: origin, dbPath,
    ...(process.env.KIT_CAP_HEADROOM_BPS ? { capHeadroomBps: Number(process.env.KIT_CAP_HEADROOM_BPS) } : {}),
  });
  createKitServer(billing, { testControls: process.env.KIT_TEST_CONTROLS !== '0' }).listen(port, '127.0.0.1', () => {
    process.stdout.write(`${JSON.stringify({ ready: true, url: origin, mode: 'TEST', db: dbPath })}\n`);
  });
}
