import { registrationPrincipal } from './customerAccess.js';
import { z } from 'zod';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { OnboardingService } from './service.js';
import { reviewer } from './service.js';
import { AppError, errors } from '../types/errors.js';
import { entityTypes, countryPolicies, POLICY, TERMS } from './policy.js';
export function onboardingRoutes(service: OnboardingService | undefined, businessName: (p: import('../authorization/principal.js').Principal, tenant: string) => string = () => '') {
    const r = Router();
    const actor = (req: import('express').Request) => { if (!req.principal)
        throw errors.unauthenticated(); return req.principal; };
    const connected = () => { if (!service)
        throw new AppError(503, 'INVALID_STATE', 'Onboarding database unavailable'); return service; };
    r.use(rateLimit({ windowMs: 60000, limit: 100 }));
    r.use((req, _res, next) => { if (req.principal) req.principal = registrationPrincipal(req.principal); if (!req.principal)
        return next(errors.unauthenticated()); if (!req.principal.permissions.has('area.merchants'))
        return next(errors.forbidden()); if (req.principal.environment !== 'TEST')
        return next(errors.liveUnavailable()); next(); });
    r.get('/options', (req, res) => { const p = actor(req); res.json({ data: { policy: POLICY, terms: TERMS, countries: countryPolicies, unsupportedCountries: 'Other countries require approved requirements and provider support.', entityTypes, tenantIds: p.scope.tenantIds, reviewer: reviewer(p), databaseConfigured: Boolean(service), extras: [{ id: 'fraud', status: 'UNAVAILABLE', reason: 'No approved paid fraud plans or pricing configured.' }, { id: 'tax', status: 'UNAVAILABLE', reason: 'No tax calculation service configured.' }, { id: 'climate', status: 'UNAVAILABLE', reason: 'No contribution service configured.' }] }, meta: { source: 'console' } }); });
    r.use((_req, _res, next) => { if (!service)
        return next(new AppError(503, 'INVALID_STATE', 'Onboarding database unavailable', 'Business registration is temporarily unavailable. Your account is ready; please try again later or contact support.')); next(); });
    const tenant = (req: import('express').Request) => { const t = req.query.tenant; if (typeof t !== 'string' || !/^[\w-]{1,100}$/.test(t))
        throw new AppError(400, 'VALIDATION_FAILED', 'Select an authorised tenant'); return t; };
    for (const resource of ['id', 'session', 'document']) r.param(resource, (_req, _res, next, value: string) => { if (!z.uuid().safeParse(value).success) return next(new AppError(400, 'VALIDATION_FAILED', 'Invalid resource identifier')); next(); });
    r.get('/security', async (req, res) => { res.json({ data: await connected().securityStatus(actor(req).sub), meta: { source: 'console' } }); });
    r.get('/application-queue', async (req, res) => { if (req.query.cursor !== undefined && typeof req.query.cursor !== 'string' || req.query.state !== undefined && typeof req.query.state !== 'string') throw new AppError(400, 'VALIDATION_FAILED', 'Invalid queue query'); res.json({ data: await connected().applicationPage(actor(req), tenant(req), req.query.cursor as string | undefined, req.query.state as string | undefined), meta: { source: 'console' } }); });
    r.get('/applications', async (req, res) => { res.json({ data: await connected().list(actor(req), tenant(req)), meta: { source: 'console' } }); });
    r.get('/registration', async (req,res) => { const p=actor(req), t=tenant(req); res.json({data:{openApplication:await connected().openRegistration(p,t), businessName:businessName(p,t)},meta:{source:'console'}}); });
    r.post('/applications', async (req, res) => { res.status(201).json({ data: await connected().command(actor(req), tenant(req), undefined, 'create', req.body, req.get('Idempotency-Key') ?? '', req.requestId, {businessName:businessName(actor(req),tenant(req))}), meta: { source: 'console' } }); });
    r.get('/applications/:id/activation', async (req, res) => { const application = await connected().get(actor(req), tenant(req), String(req.params.id)); res.json({ data: application.paymentEligibility, meta: { source: 'console' } }); });
    r.get('/applications/:id', async (req, res) => { if (!z.uuid().safeParse(req.params.id).success)
        throw errors.notFound(); res.json({ data: await connected().get(actor(req), tenant(req), String(req.params.id)), meta: { source: 'console' } }); });
    r.get('/providers', async (_req, res) => { res.json({ data: await connected().verificationAvailability(), meta: { source: 'console' } }); });
    r.post('/applications/:id/hosted', async (req, res) => { res.json({ data: await connected().hosted(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? ''), meta: { source: 'console' } }); });
    r.post('/applications/:id/hosted/:session/refresh', async (req, res) => { res.json({ data: await connected().refreshHosted(actor(req), tenant(req), String(req.params.id), String(req.params.session)), meta: { source: 'console' } }); });
    r.post('/applications/:id/:action', async (req, res) => { if (!z.uuid().safeParse(req.params.id).success)
        throw errors.notFound(); res.json({ data: await connected().command(actor(req), tenant(req), String(req.params.id), String(req.params.action), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.get('/applications/:id/history', async (req, res) => { const after = Number(req.query.after ?? 0); if (!Number.isSafeInteger(after) || after < 0)
        throw new AppError(400, 'VALIDATION_FAILED', 'Invalid history cursor'); res.json({ data: await connected().history(actor(req), tenant(req), String(req.params.id), after), meta: { source: 'console' } }); });
    r.get('/applications/:id/documents/:document', async (req, res) => { res.json({ data: await connected().preview(actor(req), tenant(req), String(req.params.id), String(req.params.document)), meta: { source: 'console' } }); });
    return r;
}
