/** /api/v1/onboarding/screening (Q44). Reviewers only; TEST only; mounted after authentication. */
import { Router, type Request } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError, errors } from '../../types/errors.js';
import type { ScreeningAlerts } from './alerts.js';

const STATUSES = ['OPEN', 'CLEARED', 'CONFIRMED'] as const;

export function screeningRoutes(alerts: ScreeningAlerts | undefined) {
    const r = Router();
    r.use(rateLimit({ windowMs: 60000, limit: 100 }));
    r.use((req, _res, next) => {
        if (!req.principal) return next(errors.unauthenticated());
        if (!req.principal.permissions.has('area.merchants')) return next(errors.forbidden());
        if (req.principal.environment !== 'TEST') return next(errors.liveUnavailable());
        if (!alerts) return next(new AppError(503, 'INVALID_STATE', 'Sanctions screening is not enabled'));
        next();
    });
    const actor = (req: Request) => { if (!req.principal) throw errors.unauthenticated(); return req.principal; };
    const service = () => { if (!alerts) throw new AppError(503, 'INVALID_STATE', 'Sanctions screening is not enabled'); return alerts; };
    const tenant = (req: Request) => {
        const t = req.query.tenant;
        if (typeof t !== 'string' || !/^[\w-]{1,100}$/.test(t)) throw new AppError(400, 'VALIDATION_FAILED', 'Select an authorised tenant');
        return t;
    };
    r.param('id', (_req, _res, next, value: string) => { if (!z.uuid().safeParse(value).success) return next(errors.notFound('Alert')); next(); });

    r.get('/status', (req, res) => { res.json({ data: service().status(actor(req)), meta: { source: 'console' } }); });
    r.get('/alerts', async (req, res) => {
        const status = req.query.status;
        if (status !== undefined && !STATUSES.includes(status as typeof STATUSES[number])) throw new AppError(400, 'VALIDATION_FAILED', 'Unknown alert status');
        res.json({ data: await service().list(actor(req), tenant(req), status as typeof STATUSES[number] | undefined), meta: { source: 'console' } });
    });
    r.get('/alerts/:id', async (req, res) => { res.json({ data: await service().get(actor(req), tenant(req), String(req.params.id)), meta: { source: 'console' } }); });
    r.post('/alerts/:id/decision', async (req, res) => {
        res.json({ data: await service().decide(actor(req), tenant(req), String(req.params.id), (req.body ?? {}) as Record<string, unknown>), meta: { source: 'console' } });
    });
    return r;
}
