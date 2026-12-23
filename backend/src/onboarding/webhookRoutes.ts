import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { AppError } from '../types/errors.js';
import type { WebhookProvider } from './webhookConfig.js';
import type { VerificationEventProcessor } from './webhookProcessor.js';

function headerMap(req: express.Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') out[k.toLowerCase()] = v;
    else if (Array.isArray(v) && typeof v[0] === 'string') out[k.toLowerCase()] = v[0];
  }
  return out;
}

/**
 * Incoming KYC/KYB provider webhooks:
 * - POST /api/webhooks/kyc/sumsub
 * - POST /api/webhooks/kyc/trulioo
 * - POST /api/webhooks/kyc/cashfree
 * Preserves exact raw request bytes for cryptographic signature verification before JSON parsing.
 */
export function kycWebhookRoutes(processor: VerificationEventProcessor | undefined): Router {
  const r = Router();
  const limiter = rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false });

  const mount = (path: string, provider: WebhookProvider) => {
    r.post(path, limiter, express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
      if (!processor) throw new AppError(503, 'INVALID_STATE', `${provider} webhook processor unavailable`);
      if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'VALIDATION_FAILED', 'Raw JSON webhook payload required');
      const result = await processor.receive(provider, req.body, headerMap(req));
      res.status(202).json(result);
    });
  };

  mount('/sumsub', 'SUMSUB');
  mount('/trulioo', 'TRULIOO');
  mount('/cashfree', 'CASHFREE_SECUREID');

  return r;
}
