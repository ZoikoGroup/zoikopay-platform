/**
 * Clumsy Merchant Storefront Reference Demo (SANDBOX MODE ONLY).
 *
 * Demonstrates the complete merchant-side integration:
 * 1. Stores orders in Clumsy's local order store.
 * 2. Exposes `POST /clumsy/orders/:orderId/pay` which calls Zoiko Pay `POST /api/v1/checkout/sessions`
 *    with Clumsy's sandbox secret key (`Authorization: Bearer sk_test_...`) and an `Idempotency-Key`.
 * 3. Receives signed outgoing webhooks (`POST /clumsy/webhooks/zoikopay`), verifies HMAC signature +
 *    timestamp tolerance + replay protection, and updates order status.
 * 4. Implements `GET /clumsy/orders/:orderId/return` querying Zoiko Pay `GET /api/v1/checkout/sessions/:id`
 *    server-to-server rather than trusting redirect query params alone.
 */
import express, { type Express } from 'express';
import { randomUUID } from 'node:crypto';
import {
  verifyMerchantWebhook,
  WEBHOOK_EVENT_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WebhookReplayGuard,
} from './merchantWebhooks.js';

export interface ClumsyOrder {
  orderId: string;
  productDescription: string;
  amountMinor: number;
  taxMinor: number;
  currency: 'GBP' | 'USD' | 'EUR' | 'INR';
  customerReference: string;
  customerEmail: string;
  status: 'UNPAID' | 'AWAITING_CHECKOUT' | 'PAYMENT_PENDING' | 'PAID' | 'FAILED';
  checkoutSessionId?: string;
  paymentId?: string;
  updatedAt: string;
}

export interface ClumsyAppConfig {
  zoikoApiBaseUrl: string;
  secretKey: string;
  webhookSecrets: () => string[];
  clumsyOrigin: string;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export function createClumsyDemoApp(cfg: ClumsyAppConfig): {
  app: Express;
  orders: Map<string, ClumsyOrder>;
  webhookEventsReceived: string[];
} {
  const app = express();
  const orders = new Map<string, ClumsyOrder>();
  const webhookEventsReceived: string[] = [];
  const replayGuard = new WebhookReplayGuard();
  const now = cfg.now ?? Date.now;
  const doFetch = cfg.fetchImpl ?? fetch;

  app.post('/clumsy/webhooks/zoikopay', express.raw({ type: 'application/json', limit: '128kb' }), (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const sig = req.get(WEBHOOK_SIGNATURE_HEADER) ?? '';
    const eventId = req.get(WEBHOOK_EVENT_ID_HEADER) ?? '';

    const check = verifyMerchantWebhook({
      signatureHeader: sig,
      rawBody,
      secrets: cfg.webhookSecrets(),
      nowSeconds: Math.floor(now() / 1000),
      eventId,
      replayGuard,
    });
    if (!check.valid) {
      res.status(401).json({ error: check.reason ?? 'invalid_signature' });
      return;
    }

    const evt = JSON.parse(rawBody) as { id: string; type: string; data: { order_id?: string; session_id?: string; payment_id?: string } };
    webhookEventsReceived.push(evt.type);

    const orderId = evt.data.order_id;
    const order = orderId ? orders.get(orderId) : undefined;
    if (order) {
      order.checkoutSessionId = evt.data.session_id ?? order.checkoutSessionId;
      order.paymentId = evt.data.payment_id ?? order.paymentId;
      order.updatedAt = new Date(now()).toISOString();
      if (evt.type === 'payment.succeeded' || evt.type === 'checkout.session.completed') {
        order.status = 'PAID';
      } else if (evt.type === 'payment.pending') {
        order.status = 'PAYMENT_PENDING';
      } else if (evt.type === 'payment.failed') {
        order.status = 'FAILED';
      }
    }
    res.status(200).json({ received: true, eventId: evt.id });
  });

  app.use(express.json());

  app.post('/clumsy/orders', (req, res) => {
    const b = req.body as Partial<ClumsyOrder>;
    const orderId = b.orderId || `CLUMSY-${randomUUID().slice(0, 8).toUpperCase()}`;
    const order: ClumsyOrder = {
      orderId,
      productDescription: b.productDescription || 'Clumsy Canvas Backpack (Sandbox)',
      amountMinor: Number(b.amountMinor ?? 4900),
      taxMinor: Number(b.taxMinor ?? 980),
      currency: b.currency ?? 'GBP',
      customerReference: b.customerReference || `clumsy_cust_${orderId.toLowerCase()}`,
      customerEmail: b.customerEmail || 'buyer@clumsy.example.test',
      status: 'UNPAID',
      updatedAt: new Date(now()).toISOString(),
    };
    orders.set(orderId, order);
    res.status(201).json({ order });
  });

  app.post('/clumsy/orders/:orderId/pay', async (req, res) => {
    const order = orders.get(String(req.params.orderId));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }

    const idempotencyKey = `clumsy_${order.orderId}_${Date.now()}`;
    const response = await doFetch(`${cfg.zoikoApiBaseUrl}/api/v1/checkout/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.secretKey}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        orderId: order.orderId,
        amountMinor: order.amountMinor,
        taxMinor: order.taxMinor,
        currency: order.currency,
        productDescription: order.productDescription,
        customerReference: order.customerReference,
        customerEmail: order.customerEmail,
        successUrl: `${cfg.clumsyOrigin}/clumsy/orders/${order.orderId}/return`,
        cancelUrl: `${cfg.clumsyOrigin}/clumsy/orders/${order.orderId}/cancel`,
        pendingUrl: `${cfg.clumsyOrigin}/clumsy/orders/${order.orderId}/return`,
      }),
    });
    const json = (await response.json()) as { data?: { id: string; checkoutUrl: string }; title?: string; detail?: string };
    if (!response.ok || !json.data) {
      res.status(response.status).json({ error: json.detail ?? json.title ?? 'Checkout creation failed' });
      return;
    }
    order.status = 'AWAITING_CHECKOUT';
    order.checkoutSessionId = json.data.id;
    order.updatedAt = new Date(now()).toISOString();
    res.json({ sessionId: json.data.id, checkoutUrl: json.data.checkoutUrl });
  });

  app.get('/clumsy/orders/:orderId/return', async (req, res) => {
    const order = orders.get(String(req.params.orderId));
    if (!order || !order.checkoutSessionId) {
      res.status(404).json({ error: 'Order or checkout session not found' });
      return;
    }
    const authRes = await doFetch(`${cfg.zoikoApiBaseUrl}/api/v1/checkout/sessions/${order.checkoutSessionId}`, {
      headers: { Authorization: `Bearer ${cfg.secretKey}` },
    });
    const json = (await authRes.json()) as { data?: { status: string; paymentStatus: string; paymentId?: string } };
    if (!authRes.ok || !json.data) {
      res.status(502).json({ error: 'Could not verify authoritative session state with Zoiko Pay' });
      return;
    }
    if (json.data.paymentStatus === 'PAID') {
      order.status = 'PAID';
      order.paymentId = json.data.paymentId;
    } else if (json.data.paymentStatus === 'PENDING') {
      order.status = 'PAYMENT_PENDING';
      order.paymentId = json.data.paymentId;
    } else if (json.data.paymentStatus === 'FAILED') {
      order.status = 'FAILED';
    }
    order.updatedAt = new Date(now()).toISOString();
    res.json({ order, authoritativeSession: json.data });
  });

  app.get('/clumsy/orders/:orderId', (req, res) => {
    const order = orders.get(String(req.params.orderId));
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    res.json({ order });
  });

  return { app, orders, webhookEventsReceived };
}
