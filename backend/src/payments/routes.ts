/**
 * Express routers for Merchant Website Payment Integration (SANDBOX MODE ONLY).
 *
 * 1. `checkoutPublicRoutes(service)`:
 *    Mounted under `/api/v1/checkout` BEFORE session/CSRF checks (TEST/sandbox only; 404 in production).
 *    - API-key authenticated endpoints for merchant servers (`Authorization: Bearer sk_test_...`):
 *      - `POST /api/v1/checkout/sessions`
 *      - `GET  /api/v1/checkout/sessions/:id`
 *      - `GET  /api/v1/checkout/payments/:id`
 *      - `POST /api/v1/checkout/payments/:id/refund`   (optional `Idempotency-Key`)
 *      - `POST /api/v1/checkout/payments/:id/capture`  (Apple Pay manual capture; 202, outcome by processor webhook)
 *      - `POST /api/v1/checkout/payments/:id/cancel`   (Apple Pay void of an authorization; 202)
 *    - Hosted buyer endpoints (keyless, bound strictly to the unguessable cs_sbx_ session ID):
 *      - `GET  /api/v1/checkout/hosted/:id`
 *      - `POST /api/v1/checkout/hosted/:id/pay`        (optional `Idempotency-Key`)
 *      - `POST /api/v1/checkout/hosted/:id/cancel`
 *      - `POST /api/v1/checkout/hosted/:id/apple-pay/merchant-session` (Apple merchant validation; Origin required)
 *
 * 2. `paymentIntegrationDashboardRoutes(service)`:
 *    Mounted under `/api/v1/payment-integration` inside authenticated `/api/v1` (requires session + area.developers).
 *    Manages KYC-linked profiles, API keys (create/rotate/revoke/live-locked), allowed domains & return URLs,
 *    webhook endpoints & secret rotation, delivery logs & retries, checkout sessions, transactions, and audit logs.
 */
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { ConsoleDataSource } from '../database/dataSource.js';
import { AppError, errors } from '../types/errors.js';
import type { PaymentIntegrationService } from './store.js';

const SESSION_ID = /^cs_sbx_[a-f0-9]{32}$/;
const MANDATE_ID = /^mdt_sbx_[0-9a-f]{24}$/;
const PAYMENT_ID = /^pay_sbx_[A-Za-z0-9]{8,40}$/;

function bearerFrom(req: Request): string {
  const h = req.get('authorization') ?? '';
  const bearer = /^Bearer\s+(\S+)$/i.exec(h);
  if (bearer?.[1]) return bearer[1];
  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h);
  if (basic?.[1]) return Buffer.from(basic[1], 'base64').toString('utf8').split(':')[0] ?? '';
  return '';
}

export function checkoutPublicRoutes(service: PaymentIntegrationService): Router {
  const r = Router();
  r.use(rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).type('application/problem+json').json({
        title: 'Too many requests',
        status: 429,
        code: 'RATE_LIMITED',
        detail: 'Rate limit exceeded for sandbox checkout.',
      });
    },
  }));

  // Hosted buyer checkout endpoints (ungoverned by browser session; scoped strictly to one cs_sbx_ session ID)
  r.get('/hosted/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const view = await service.resolveHostedSessionView(id);
    res.json({ data: view, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/hosted/:id/capabilities', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const view = await service.resolveHostedSessionView(id);
    res.json({
      data: {
        sessionId: view.id,
        currency: view.currency,
        availableMethods: view.availableMethods,
        walletCapabilities: view.walletCapabilities,
      },
      meta: { mode: 'SANDBOX', livemode: false },
    });
  });

  r.post('/hosted/:id/token-session', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const bodyObj = (req.body ?? {}) as Record<string, unknown>;
    const reqOrigin = req.get('origin') ?? (typeof bodyObj.frameOrigin === 'string' ? bodyObj.frameOrigin : '');
    if (!reqOrigin) {
      throw new AppError(403, 'FORBIDDEN', 'Origin header or verified frameOrigin required.');
    }
    const ts = await service.createHostedTokenSession(id, reqOrigin);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.status(201).json({ data: ts, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/hosted/vault/tokens', async (req, res) => {
    const origin = req.get('origin') ?? '';
    const nonce = req.get('x-zoiko-token-nonce') ?? '';
    const tenantHeader = req.get('x-zoiko-tenant-id') ?? '';
    const body = (req.body ?? {}) as Record<string, unknown>;
    const tenantId = tenantHeader || (typeof body.tenant_id === 'string' ? body.tenant_id : '');
    const tokenSessionId = typeof body.token_session_id === 'string' ? body.token_session_id : '';
    if (!origin || !nonce || !tenantId || !tokenSessionId) {
      throw new AppError(403, 'FORBIDDEN', 'Origin, X-Zoiko-Token-Nonce, tenant, and token_session_id are required.');
    }
    const out = await service.tokenizeHostedInput({
      tokenSessionId,
      tenantId,
      requestOrigin: origin,
      csrfNonce: nonce,
      methodType: body.method_type as 'card' | 'apple_pay' | 'google_pay' | 'upi' | 'bank_transfer' | 'wallet' | 'subscription',
      card: body.card as never,
      upi: body.upi as never,
      bank_transfer: body.bank_transfer as never,
      apple_pay: body.apple_pay as never,
      google_pay: body.google_pay as never,
      save_for_future: Boolean(body.save_for_future),
      consent_purpose: typeof body.consent_purpose === 'string' ? body.consent_purpose : undefined,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.status(201).json(out);
  });

  r.get('/hosted/:id/saved-methods', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const list = await service.listHostedSavedMethods(id);
    res.json({ data: list, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/hosted/:id/saved-methods/:pmId/update', async (req, res) => {
    const id = String(req.params.id);
    const pmId = String(req.params.pmId);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const updated = await service.updateHostedSavedMethod(id, pmId, (req.body ?? {}) as Record<string, unknown>);
    res.json({ data: updated, meta: { mode: 'SANDBOX', livemode: false } });
  });

  // Simulated 3-D Secure challenge result (sandbox stand-in for the issuer; never a real authentication).
  r.post('/hosted/:id/3ds/:challengeId', async (req, res) => {
    const id = String(req.params.id);
    const challengeId = String(req.params.challengeId);
    if (!SESSION_ID.test(id) || !/^tds_sbx_[0-9a-f]{24}$/.test(challengeId)) throw errors.notFound('Checkout session');
    const out = await service.completeThreeDsChallenge(id, challengeId, (req.body ?? {}) as Record<string, unknown>);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: out, meta: { mode: 'SANDBOX', livemode: false, simulated: true } });
  });

  r.post('/hosted/:id/saved-methods/:pmId/revoke', async (req, res) => {
    const id = String(req.params.id);
    const pmId = String(req.params.pmId);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    await service.revokeHostedSavedMethod(id, pmId);
    res.json({ data: { id: pmId, status: 'REVOKED' }, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/hosted/:id/pay', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const idem = req.get('Idempotency-Key') || undefined;
    const out = await service.payHostedSession(id, (req.body ?? {}) as Record<string, unknown>, idem);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: out, meta: { mode: 'SANDBOX', livemode: false } });
  });

  // Apple Pay merchant validation: the browser forwards the validationURL from onvalidatemerchant.
  r.post('/hosted/:id/apple-pay/merchant-session', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const origin = req.get('origin') ?? '';
    if (!origin) throw new AppError(403, 'FORBIDDEN', 'Origin header required for Apple Pay merchant validation.');
    const body = (req.body ?? {}) as Record<string, unknown>;
    const merchantSession = await service.createApplePayMerchantSession(id, origin, body.validationURL);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { merchantSession }, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/hosted/:id/cancel', async (req, res) => {
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const out = await service.cancelHostedSession(id);
    res.json({ data: out, meta: { mode: 'SANDBOX', livemode: false } });
  });

  // Merchant server-to-server endpoints authenticated by sk_test_ secret key
  const serverAuth = (req: Request) => service.authenticateSecretKey(bearerFrom(req));

  r.post('/sessions', async (req, res) => {
    const auth = serverAuth(req);
    const idem = req.get('Idempotency-Key') ?? '';
    const { session, idempotentReplay } = await service.createCheckoutSession(auth, idem, (req.body ?? {}) as Record<string, unknown>);
    res.status(idempotentReplay ? 200 : 201).json({
      data: session,
      meta: { mode: 'SANDBOX', livemode: false, idempotentReplay },
    });
  });

  r.get('/sessions/:id', (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!SESSION_ID.test(id)) throw errors.notFound('Checkout session');
    const session = service.getMerchantSession(auth.profile.tenantId, auth.profile.merchantId, id);
    res.json({ data: session, meta: { mode: 'SANDBOX', livemode: false } });
  });

  // Sandbox balance and derived ledger lines (TEST projection; not the BC-05 ledger, no money moved).
  r.get('/balance', (req, res) => {
    const auth = serverAuth(req);
    res.json({ data: service.sandboxBalance(auth.profile.tenantId, auth.profile.merchantId), meta: { mode: 'SANDBOX', livemode: false, simulated: true } });
  });

  r.get('/payments/:id', (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!PAYMENT_ID.test(id)) throw errors.notFound('Payment');
    const payment = service.getMerchantPayment(auth.profile.tenantId, auth.profile.merchantId, id);
    res.json({ data: payment, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/payments/:id/refund', async (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!PAYMENT_ID.test(id)) throw errors.notFound('Payment');
    const payment = await service.refundPayment(
      auth.profile.tenantId,
      auth.profile.merchantId,
      id,
      `api_key:${auth.credential.id}`,
      (req.body ?? {}) as Record<string, unknown>,
      req.get('Idempotency-Key') || undefined,
    );
    res.json({ data: payment, meta: { mode: 'SANDBOX', livemode: false } });
  });

  // Separate capture / cancel (void) of a manually captured payment: TEST processor payments (202, outcome by
  // webhook) or simulated sandbox authorizations from captureMethod 'manual' checkouts (200, settled at once).
  r.post('/payments/:id/capture', async (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!PAYMENT_ID.test(id)) throw errors.notFound('Payment');
    const payment = await service.capturePayment(auth.profile.tenantId, auth.profile.merchantId, id, `api_key:${auth.credential.id}`,
      (req.body ?? {}) as Record<string, unknown>, req.get('Idempotency-Key') || undefined);
    res.status(payment.simulated ? 200 : 202).json({ data: payment, meta: { mode: 'SANDBOX', livemode: false, simulated: payment.simulated } });
  });

  r.post('/payments/:id/cancel', async (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!PAYMENT_ID.test(id)) throw errors.notFound('Payment');
    const payment = await service.cancelPayment(auth.profile.tenantId, auth.profile.merchantId, id, `api_key:${auth.credential.id}`,
      req.get('Idempotency-Key') || undefined);
    res.status(payment.simulated ? 200 : 202).json({ data: payment, meta: { mode: 'SANDBOX', livemode: false, simulated: payment.simulated } });
  });

  // Recurring mandates (TEST): created when a buyer pays a recurring checkout with consent; charged by the merchant.
  r.get('/mandates', (req, res) => {
    const auth = serverAuth(req);
    const customer = typeof req.query.customer_reference === 'string' ? req.query.customer_reference : undefined;
    res.json({ data: service.listMandates(auth.profile.tenantId, auth.profile.merchantId, customer), meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/mandates/:id', (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!MANDATE_ID.test(id)) throw errors.notFound('Mandate');
    res.json({ data: service.getMandate(auth.profile.tenantId, auth.profile.merchantId, id), meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/mandates/:id/revoke', async (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!MANDATE_ID.test(id)) throw errors.notFound('Mandate');
    const mandate = await service.revokeMandate(auth.profile.tenantId, auth.profile.merchantId, id, `api_key:${auth.credential.id}`);
    res.json({ data: mandate, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/mandates/:id/charges', async (req, res) => {
    const auth = serverAuth(req);
    const id = String(req.params.id);
    if (!MANDATE_ID.test(id)) throw errors.notFound('Mandate');
    const { payment, idempotentReplay } = await service.chargeMandate(auth, id, (req.body ?? {}) as Record<string, unknown>, req.get('Idempotency-Key') || undefined);
    res.status(idempotentReplay ? 200 : 201).json({ data: payment, meta: { mode: 'SANDBOX', livemode: false, simulated: payment.simulated, idempotentReplay } });
  });

  return r;
}

export function paymentIntegrationDashboardRoutes(service: PaymentIntegrationService, data?: ConsoleDataSource): Router {
  const r = Router();

  r.use((req, _res, next) => {
    const p = req.principal;
    if (!p) return next(errors.unauthenticated());
    if (p.environment !== 'TEST') return next(errors.liveUnavailable());
    if (!p.permissions.has('area.developers')) return next(errors.forbidden());
    next();
  });

  const scoped = (req: Request) => {
    const p = req.principal;
    if (!p) throw errors.unauthenticated();
    const tenantId = typeof req.query.tenant === 'string' && p.scope.tenantIds.includes(req.query.tenant)
      ? req.query.tenant
      : p.scope.tenantIds[0];
    const tenantMerchants = tenantId && data ? data.merchants('TEST').filter(m => m.tenantId === tenantId) : [];
    const requestedMerchant = typeof req.query.merchant === 'string' ? req.query.merchant : undefined;
    const merchantAllowed = (mId: string) =>
      p.scope.kind === 'internal' || p.scope.merchantIds === '*' || p.scope.merchantIds.includes(mId);

    let merchantId: string | undefined;
    if (requestedMerchant && merchantAllowed(requestedMerchant)) {
      merchantId = requestedMerchant;
    } else if (Array.isArray(p.scope.merchantIds)) {
      merchantId = p.scope.merchantIds[0];
    } else if (p.scope.merchantIds === '*') {
      merchantId = tenantMerchants[0]?.id ?? (tenantId ? `mer_${tenantId.replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase()}` : undefined);
    }

    if (!tenantId || !merchantId || merchantId === '*') {
      throw new AppError(403, 'FORBIDDEN', 'Merchant and tenant scope required.');
    }
    const matchedMerchant = tenantMerchants.find(m => m.id === merchantId);
    const legalEntityId = matchedMerchant?.legalEntityId ?? p.scope.legalEntityIds[0] ?? 'cell_uk_01';
    const defaultDisplayName = matchedMerchant?.displayName ?? (p.displayName || 'Sandbox Merchant');
    return { p, tenantId, merchantId, legalEntityId, defaultDisplayName };
  };

  r.get('/overview', async (req, res) => {
    const { tenantId, merchantId, legalEntityId, defaultDisplayName } = scoped(req);
    await service.hydrateTenants([tenantId]);
    const profile = service.ensureDefaultProfile({
      tenantId,
      merchantId,
      legalEntityId,
      displayName: defaultDisplayName,
      kycStatus: 'PENDING_KYC',
    });
    const terminal = await service.getTerminalConfig(tenantId, merchantId, legalEntityId);
    res.json({
      data: {
        profile,
        terminal,
        credentials: service.listCredentials(tenantId, merchantId),
        webhooks: service.listWebhooks(tenantId, merchantId),
        deliveries: service.listDeliveries(tenantId, merchantId),
        sessions: service.listSessions(tenantId, merchantId),
        payments: service.listPayments(tenantId, merchantId),
        auditLogs: service.listAuditLogs(tenantId, merchantId),
      },
      meta: { mode: 'SANDBOX', livemode: false },
    });
  });

  r.post('/merchants/register', async (req, res) => {
    const { p, tenantId, legalEntityId } = scoped(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (
      typeof body.merchantId === 'string' &&
      p.scope.kind === 'merchant' &&
      p.scope.merchantIds !== '*' &&
      !p.scope.merchantIds.includes(body.merchantId)
    ) {
      throw errors.forbidden('Cannot register a merchant outside your authorized scope.');
    }
    const profile = await service.registerMerchant(tenantId, legalEntityId, p.sub, body);
    res.status(201).json({ data: profile, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.put('/domains', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const schema = z.object({
      allowedDomains: z.array(z.string().min(3).max(160)).min(1).max(20),
      allowedReturnUrls: z.array(z.url().max(500)).min(1).max(30),
      kycStatus: z.enum(['APPROVED', 'PENDING_KYC', 'NOT_APPROVED']).optional(),
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid domain/return URL configuration.');
    const profile = await service.updateDomainsAndReturnUrls(tenantId, merchantId, p.sub, parsed.data);
    res.json({ data: profile, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/keys', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const schema = z.object({
      label: z.string().trim().min(2).max(80).default('Sandbox key'),
      environment: z.enum(['SANDBOX', 'LIVE']).default('SANDBOX'),
    }).strict();
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) throw new AppError(400, 'VALIDATION_FAILED', 'Invalid key request.');
    const created = await service.createCredential(tenantId, merchantId, p.sub, parsed.data.label, parsed.data.environment);
    res.status(201).json({ data: created, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/keys/:keyId/rotate', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const rotated = await service.rotateCredential(tenantId, merchantId, String(req.params.keyId), p.sub);
    res.json({ data: rotated, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/keys/:keyId/revoke', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const revoked = await service.revokeCredential(tenantId, merchantId, String(req.params.keyId), p.sub);
    res.json({ data: revoked, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/webhooks', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const created = await service.addWebhookEndpoint(tenantId, merchantId, p.sub, (req.body ?? {}) as Record<string, unknown>);
    res.status(201).json({ data: created, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/webhooks/:endpointId/rotate-secret', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const rotated = await service.rotateWebhookSecret(tenantId, merchantId, String(req.params.endpointId), p.sub);
    res.json({ data: rotated, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/webhooks/:endpointId/toggle', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const enabled = (req.body as { enabled?: unknown })?.enabled === true;
    const ep = await service.toggleWebhookEndpoint(tenantId, merchantId, String(req.params.endpointId), enabled, p.sub);
    res.json({ data: ep, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/deliveries/:deliveryId/retry', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const log = await service.retryDelivery(tenantId, merchantId, String(req.params.deliveryId), p.sub);
    res.json({ data: log, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/terminal', async (req, res) => {
    const { tenantId, merchantId, legalEntityId } = scoped(req);
    const terminal = await service.getTerminalConfig(tenantId, merchantId, legalEntityId);
    res.json({ data: terminal, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.put('/terminal', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const updated = await service.updateTerminalConfig(tenantId, merchantId, p.sub, (req.body ?? {}) as Record<string, unknown>);
    res.json({ data: updated, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/payment-methods', async (req, res) => {
    const { tenantId, merchantId } = scoped(req);
    const customerRef = typeof req.query.customerReference === 'string' ? req.query.customerReference.trim() : '';
    if (!customerRef) {
      throw new AppError(400, 'VALIDATION_FAILED', 'customerReference query parameter is required.');
    }
    const list = await service.listMerchantSavedMethods(tenantId, merchantId, customerRef);
    res.json({ data: list, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.post('/payment-methods/:pmId/revoke', async (req, res) => {
    const { p, tenantId, merchantId } = scoped(req);
    const pmId = String(req.params.pmId);
    await service.revokeMerchantSavedMethod(tenantId, merchantId, pmId, p.sub);
    res.json({ data: { id: pmId, status: 'REVOKED' }, meta: { mode: 'SANDBOX', livemode: false } });
  });

  r.get('/apple-pay/domain-status', (req, res) => {
    const { merchantId } = scoped(req);
    const status = service.applePayStatus();
    res.json({
      data: {
        merchantId,
        ...status,
        sandboxTokenConfigured: status.domainAssociationConfigured,
      },
      meta: { mode: 'SANDBOX', livemode: false },
    });
  });

  return r;
}
