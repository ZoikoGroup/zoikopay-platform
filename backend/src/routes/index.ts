import type { AccountAdmin } from '../integrations/accounts.js';
import { passkeyRoutes, PasskeyStore } from '../security/passkeys.js';
import { securityEnrollmentController } from '../controllers/securityEnrollmentController.js';
import { onboardingRoutes } from '../onboarding/routes.js';
import { paymentIntegrationDashboardRoutes } from '../payments/routes.js';
import { financeDashboardRoutes } from '../payments/financeRoutes.js';
import type { FinanceLedgerService } from '../payments/financeClient.js';
import type { PaymentIntegrationService } from '../payments/store.js';
import { AppError } from '../types/errors.js';
import type { OnboardingService } from '../onboarding/service.js';
import type { VerificationEventProcessor } from '../onboarding/webhookProcessor.js';
import type { Config } from "../config.js";
import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { apiController } from "../controllers/apiController.js";
import { authController } from "../controllers/authController.js";
import { onboardingController } from "../controllers/onboardingController.js";
import type { IdentityProvider } from "../integrations/oidc.js";
import { authenticate, requireAny } from "../middleware/auth.js";
import { screeningRoutes } from '../onboarding/sanctions/routes.js';
import type { ScreeningAlerts } from '../onboarding/sanctions/alerts.js';
import type { Services } from "../services/context.js";
import type { HealthMonitor } from "../services/health.js";
import { SandboxService } from "../services/sandbox.js";
import { NotificationService } from "../services/shell.js";
import { webhookRoutes } from "../webhooks/routes.js";
import type { WebhooksBackend } from "../webhooks/backend.js";

const limiterProblem = {
  title: "Too many requests", status: 429, code: "RATE_LIMITED", detail: "Slow down and retry shortly.",
};

/**
 * One sign-in page for everyone (ADR 0008, Q41). These routes only redirect to
 * Zoiko iD and back; passwords are typed on Zoiko iD's page, never here.
 * Password guessing is limited by Zoiko iD's brute-force protection; these
 * limits stop the console being used to flood it with attempts.
 */
export function authRoutes(s: Services, idp: IdentityProvider, config: Config, accounts: AccountAdmin): Router {
  const r = Router();
  r.use('/passkeys',passkeyRoutes(config,s,config.passkeyDatabaseUrl?new PasskeyStore(config.passkeyDatabaseUrl):undefined,idp));
  const enrollment = securityEnrollmentController(config,idp,accounts,s);
  r.post('/security/enroll',rateLimit({windowMs:60000,limit:10}),enrollment.start);
  r.get('/security/callback',enrollment.callback);
  const c = authController(s, idp, config);
  const limit = () => rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-8", legacyHeaders: false,
    handler: (_req, res) => { res.status(429).type("application/problem+json").json(limiterProblem); } });
  r.use(["/signin", "/register", "/reauth", "/password", "/verify-email", "/change-email"], limit());
  r.use("/callback", limit());
  // Step-up posts a plain HTML form (return_to) so the browser follows the redirect.
  r.use(express.urlencoded({ extended: false, limit: "2kb", parameterLimit: 5 }));
  r.post("/signin", c.signIn);
  r.post("/register", c.register);
  r.post("/reauth", c.reauth);
  r.post("/password", c.changePassword);
  r.post("/verify-email", c.verifyEmail);
  r.post("/change-email", c.changeEmail);
  r.get("/callback", c.callback);
  r.post("/logout", c.logout);
  return r;
}

/**
 * Every route below /api/v1 except /health/live requires a session, and each
 * route declares the permission it needs. Services then apply object-level
 * scope checks; the route guard alone is never the whole decision.
 */
export function apiRoutes(s: Services, health: HealthMonitor, onboarding?: OnboardingService, legacyKycExercises = false, webhookProcessor?: VerificationEventProcessor, paymentIntegration?: PaymentIntegrationService, financeLedger?: FinanceLedgerService, screening?: ScreeningAlerts, webhooks?: WebhooksBackend): Router {
  const r = Router();
  const c = apiController(s, health, new NotificationService(), new SandboxService());
  const can = (...p: Parameters<typeof requireAny>[1][]) => requireAny(s, ...p);

  r.use(rateLimit({ windowMs: 60_000, limit: 600, standardHeaders: "draft-8", legacyHeaders: false,
    handler: (_req, res) => { res.status(429).type("application/problem+json").json(limiterProblem); } }));

  r.get("/health/live", (_req, res) => { res.json({ data: { status: "ok" } }); });

  r.use(authenticate(s));
  r.use('/screens/ZP-BRW-002', (req, _res, next) => {
    if (!legacyKycExercises && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next(new AppError(409, 'INVALID_STATE', 'Fixture KYB commands are retired', 'Use the persisted onboarding workflow. Historical TEST approvals are not verification.'));
    next();
  });
  r.get("/me", c.me);
  r.get("/scope", can("overview.view"), c.scope);
  r.put("/session/environment", c.setEnvironment);

  r.get("/overview/kpis", can("overview.view"), c.kpis);
  r.get("/overview/activity", can("metrics.counts.view"), c.activity);
  r.get("/overview/recent-activity", can("overview.view"), c.recentActivity);

  r.get("/payments", can("payments.read"), c.payments);
  r.get("/payments/:id", can("payments.read"), c.payment);

  r.get("/system/health", can("health.view"), c.systemHealth);
  r.get("/platform/summary", can("area.platform"), c.platformSummary);

  // Console screens ZP-BRW-001 … 014: each screen checks its own area
  // permission, record scope and action rules in ScreenStore.
  r.get("/screens/:screen", c.screen);
  r.get("/screens/:screen/records/:id", c.screenRecord);
  r.post("/screens/:screen/records", c.screenCreate);
  r.post("/screens/:screen/records/:id/actions/:action", c.screenAction);
  r.post("/sandbox/payment-intents", can("area.payment_operations"), c.sandboxIntent);
  r.post("/sandbox/payment-intents/:id/confirm", can("area.payment_operations"), c.sandboxConfirm);

  r.get("/reports/balance-summary", can("area.finance"), c.balanceReport);
  r.get("/sandbox/guide", can("overview.view"), c.guide);
  r.get("/search", can("overview.view"), c.search);
  r.get("/notifications", c.notifications);
  // Per-user settings and setup-guide progress (TEST, in memory; the caller's own only).
  r.get("/preferences", c.preferences);
  r.put("/preferences/:section", c.setPreferences);
  r.get("/setup-progress", c.setupProgress);
  r.post("/notifications/:id/read", c.markNotificationRead);

  // Instant TEST sandbox (OPEN_QUESTIONS Q42): made at Register; this route is
  // the Try again after that failed. Open to any signed-in person (a new
  // account has no permissions yet); the service refuses anyone who has access
  // or did not register here. The gateway and database enforce TEST only, one
  // per person and the daily cap. Every attempt counts against a per-person limit.
  const o = onboardingController(s);
  r.get("/onboarding", o.status);
  r.get("/onboarding/keys", o.keys);
  r.get("/sandbox/today", can("overview.view"), o.today);
  r.post("/onboarding/sandbox", rateLimit({ windowMs: 10 * 60_000, limit: 10, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (req) => `sandbox:${req.session.user?.sub ?? "none"}`,
    handler: (_req, res) => { res.status(429).type("application/problem+json").json(limiterProblem); } }), o.createSandbox);
  r.patch("/onboarding/setup", can("overview.view"), o.saveSetup);
  r.post("/onboarding/verification", can("overview.view"), o.submitVerification);
  r.get("/audit", can("area.audits"), c.audit);

  // Merchant webhooks (Q45 phase 3): TEST fixtures until ADR 0009. The Developer Hub
  // webhook screen (ZP-BRW-013) and its console sender are unchanged until then.
  if (webhooks) r.use(webhookRoutes(s, webhooks));

  // Access: role and delegation administration (02-02 ZP-PER-WF-002). Refused
  // after the area check until Go has grant administration (Q39).
  r.get("/access/members", can("area.access"), c.accessMembers);
  r.get("/access/members/:sub", can("area.access"), c.accessMember);
  r.get("/access/options", can("area.access"), c.accessOptions);
  r.post("/access/requests", can("area.access"), c.accessRequest);
  r.post("/access/grants/:id/actions/:action", can("area.access"), c.accessAction);

  // Exceptional access (ADR 0004): requests, decisions, and the read-only window.
  r.get("/exceptional-access", can("area.exceptional"), c.xaList);
  r.get("/exceptional-access/options", can("area.exceptional"), c.xaOptions);
  r.post("/exceptional-access", can("area.exceptional"), c.xaRequest);
  r.get("/exceptional-access/:id", can("area.exceptional"), c.xaGet);
  r.post("/exceptional-access/:id/actions/:action", can("area.exceptional"), c.xaAction);
  r.get("/exceptional-access/:id/payments", can("area.exceptional"), c.xaPayments);
  r.get("/exceptional-access/:id/payments/:paymentId", can("area.exceptional"), c.xaPayment);
  // Sanctions screening alerts for reviewers (Q44); before /onboarding so its routes come first.
  r.use('/onboarding/screening', screeningRoutes(screening));
  r.use('/onboarding', onboardingRoutes(onboarding, webhookProcessor, (p,tenant) => { const sandbox=s.onboarding.sandboxFor(p.sub); if (sandbox?.tenantId===tenant) return sandbox.businessName; return s.data.merchants('TEST').find(m=>m.tenantId===tenant && p.scope.tenantIds.includes(tenant) && (p.scope.merchantIds==='*' || p.scope.merchantIds.includes(m.id)))?.displayName ?? ''; }));
  if (paymentIntegration) r.use('/payment-integration', paymentIntegrationDashboardRoutes(paymentIntegration, s.data));
  if (financeLedger) r.use('/finance', financeDashboardRoutes(financeLedger, s.data));
  return r;
}
