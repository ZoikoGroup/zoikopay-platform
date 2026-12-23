import { registrationPrincipal } from './customerAccess.js';
import { z } from 'zod';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { OnboardingService } from './service.js';
import type { VerificationEventProcessor } from './webhookProcessor.js';
import { reviewer } from './service.js';
import { AppError, errors } from '../types/errors.js';
import { entityTypes, countryPolicies, POLICY, TERMS } from './policy.js';
import { countries } from './countries.js';
import { COVERAGE_3_BASIS, COVERAGE_VERSION_3, PROVIDERS_3, providerCoverage3 } from './verificationCoverage3.js';
import { PERMITTED_INDIA_OFFICIAL_SOURCES } from './indiaVerification.js';
import { ConfigurableVerificationEngine } from './verificationEngine.js';
export function onboardingRoutes(service: OnboardingService | undefined, webhookProcessor?: VerificationEventProcessor, businessName: (p: import('../authorization/principal.js').Principal, tenant: string) => string = () => '') {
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
    // Read-only planning data: provider coverage per country. Never configuration, eligibility or a verification result.
    r.get('/providers/coverage', (req, res) => { const country = req.query.country; if (country !== undefined && (typeof country !== 'string' || !countries.some(c => c.code === country)))
        throw new AppError(400, 'VALIDATION_FAILED', 'Choose a valid country'); res.json({ data: { providers: Object.values(PROVIDERS_3).map(({ id, name, environment, status, checks, excluded, dataResidency, blockers }) => ({ id, name, environment, status, checks, excluded, dataResidency, blockers })), countries: (country ? [country] : countries.map(c => c.code)).map(c => providerCoverage3(c)), registry: { version: COVERAGE_VERSION_3, ...COVERAGE_3_BASIS } }, meta: { source: 'console' } }); });
    r.get('/official-sources', (_req, res) => { res.json({ data: { sources: PERMITTED_INDIA_OFFICIAL_SOURCES }, meta: { source: 'console' } }); });
    r.get('/countries/readiness', async (req, res) => {
        const focus = typeof req.query.country === 'string' && /^[A-Z]{2}$/.test(req.query.country) ? [req.query.country] : undefined;
        const data = service ? await service.countryReadinessSummary(focus) : new ConfigurableVerificationEngine().readinessSummary(undefined, focus);
        res.json({ data, meta: { source: 'console' } });
    });
    r.use((_req, _res, next) => { if (!service)
        return next(new AppError(503, 'INVALID_STATE', 'Onboarding database unavailable', 'Business registration is temporarily unavailable. Your account is ready; please try again later or contact support.')); next(); });
    const tenant = (req: import('express').Request) => { const t = req.query.tenant; if (typeof t !== 'string' || !/^[\w-]{1,100}$/.test(t))
        throw new AppError(400, 'VALIDATION_FAILED', 'Select an authorised tenant'); return t; };
    for (const resource of ['id', 'session', 'document', 'recordId', 'sanctionId']) r.param(resource, (_req, _res, next, value: string) => { if (!z.uuid().safeParse(value).success) return next(new AppError(400, 'VALIDATION_FAILED', 'Invalid resource identifier')); next(); });
    r.get('/security', async (req, res) => { res.json({ data: await connected().securityStatus(actor(req).sub), meta: { source: 'console' } }); });
    r.get('/application-queue', async (req, res) => { if (req.query.cursor !== undefined && typeof req.query.cursor !== 'string' || req.query.state !== undefined && typeof req.query.state !== 'string') throw new AppError(400, 'VALIDATION_FAILED', 'Invalid queue query'); res.json({ data: await connected().applicationPage(actor(req), tenant(req), req.query.cursor as string | undefined, req.query.state as string | undefined), meta: { source: 'console' } }); });
    r.get('/applications', async (req, res) => { res.json({ data: await connected().list(actor(req), tenant(req)), meta: { source: 'console' } }); });
    r.get('/registration', async (req,res) => { const p=actor(req), t=tenant(req); res.json({data:{openApplication:await connected().openRegistration(p,t), businessName:businessName(p,t)},meta:{source:'console'}}); });
    r.post('/applications', async (req, res) => { res.status(201).json({ data: await connected().command(actor(req), tenant(req), undefined, 'create', req.body, req.get('Idempotency-Key') ?? '', req.requestId, {businessName:businessName(actor(req),tenant(req))}), meta: { source: 'console' } }); });
    r.get('/applications/:id/activation', async (req, res) => { const application = await connected().get(actor(req), tenant(req), String(req.params.id)); res.json({ data: application.paymentEligibility, meta: { source: 'console' } }); });
    r.get('/applications/:id', async (req, res) => { if (!z.uuid().safeParse(req.params.id).success)
        throw errors.notFound(); res.json({ data: await connected().get(actor(req), tenant(req), String(req.params.id)), meta: { source: 'console' } }); });
    // Reviewer-only completion metrics over stored TEST applications; never a claimed success rate.
    r.get('/verification/metrics', async (req, res) => { res.json({ data: await connected().verificationMetrics(actor(req), tenant(req)), meta: { source: 'console' } }); });
    r.get('/providers', async (_req, res) => { res.json({ data: await connected().verificationAvailability(), meta: { source: 'console' } }); });
    r.post('/applications/:id/hosted', async (req, res) => { res.json({ data: await connected().hosted(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? ''), meta: { source: 'console' } }); });
    r.post('/applications/:id/hosted/:session/refresh', async (req, res) => { res.json({ data: await connected().refreshHosted(actor(req), tenant(req), String(req.params.id), String(req.params.session)), meta: { source: 'console' } }); });
    r.post('/applications/:id/official-source', async (req, res) => { res.json({ data: await connected().recordOfficialSource(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/official-source/:recordId/confirm', async (req, res) => { res.json({ data: await connected().confirmOfficialSource(actor(req), tenant(req), String(req.params.id), String(req.params.recordId), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/signed-identity', async (req, res) => { res.json({ data: await connected().submitSignedIdentity(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/consent/grant', async (req, res) => { res.json({ data: await connected().manageConsent(actor(req), tenant(req), String(req.params.id), 'grant', req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/consent/revoke', async (req, res) => { res.json({ data: await connected().manageConsent(actor(req), tenant(req), String(req.params.id), 'revoke', req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/sanctions/screen', async (req, res) => { res.json({ data: await connected().screenSanctions(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/sanctions/:sanctionId/review', async (req, res) => { res.json({ data: await connected().reviewSanctionsHit(actor(req), tenant(req), String(req.params.id), String(req.params.sanctionId), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/registry-check', async (req, res) => { res.json({ data: await connected().executeOfficialRegistryCheck(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/ownership-attest', async (req, res) => { res.json({ data: await connected().attestBeneficialOwnership(actor(req), tenant(req), String(req.params.id), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.post('/applications/:id/:action', async (req, res) => { if (!z.uuid().safeParse(req.params.id).success)
        throw errors.notFound(); res.json({ data: await connected().command(actor(req), tenant(req), String(req.params.id), String(req.params.action), req.body, req.get('Idempotency-Key') ?? '', req.requestId), meta: { source: 'console' } }); });
    r.get('/applications/:id/history', async (req, res) => { const after = Number(req.query.after ?? 0); if (!Number.isSafeInteger(after) || after < 0)
        throw new AppError(400, 'VALIDATION_FAILED', 'Invalid history cursor'); res.json({ data: await connected().history(actor(req), tenant(req), String(req.params.id), after), meta: { source: 'console' } }); });
    r.get('/applications/:id/documents/:document', async (req, res) => { res.json({ data: await connected().preview(actor(req), tenant(req), String(req.params.id), String(req.params.document)), meta: { source: 'console' } }); });
    const ensureReviewer = (req: import('express').Request) => {
        const p = actor(req), t = tenant(req);
        if (!reviewer(p) || !p.scope.tenantIds.includes(t)) throw errors.forbidden();
        if (!webhookProcessor) throw new AppError(503, 'INVALID_STATE', 'Webhook processor unavailable');
        return { p, t, processor: webhookProcessor };
    };
    r.get('/webhooks/events', async (req, res) => {
        const { t, processor } = ensureReviewer(req);
        res.json({ data: await processor.listEvents(t), meta: { source: 'console' } });
    });
    r.get('/webhooks/metrics', async (req, res) => {
        const { t, processor } = ensureReviewer(req);
        res.json({ data: await processor.metrics(t), meta: { source: 'console' } });
    });
    r.post('/webhooks/events/:id/replay', async (req, res) => {
        const { p, t, processor } = ensureReviewer(req);
        res.json({ data: await processor.replay(t, p.sub, String(req.params.id), req.get('Idempotency-Key') ?? ''), meta: { source: 'console' } });
    });
    return r;
}
