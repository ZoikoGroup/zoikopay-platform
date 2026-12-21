import { KeycloakAccountAdmin, type AccountAdmin } from './integrations/accounts.js';
import { PasskeyStore, passkeyScope } from './security/passkeys.js';
import { rateLimit } from 'express-rate-limit';
import { VerificationRuntime } from './onboarding/verificationRuntime.js';
import { AppError } from './types/errors.js';
import { PgRepository, loadOnboardingKey } from './onboarding/repository.js';
import { OnboardingService } from './onboarding/service.js';
import { SanctionsRuntime } from './onboarding/sanctions/runtime.js';
import { ScreeningAlerts } from './onboarding/sanctions/alerts.js';
import { PreferenceStore } from "./services/preferences.js";
import express, { type Express } from "express";
import session, { MemoryStore, type Store } from "express-session";
import helmet from "helmet";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import type { Config } from "./config.js";
import { FixtureDataSource, type ConsoleDataSource } from "./database/dataSource.js";
import { generateFixtures } from "./database/fixtures.js";
import { ScreenStore } from "./screens/store.js";
import { GatewayDirectory, type MembershipDirectory } from "./integrations/directory.js";
import { GatewaySandboxes, type SandboxProvisioner } from "./integrations/sandboxes.js";
import { OnboardingStore } from "./services/onboarding.js";
import { persistTestState } from "./services/testState.js";
import { ExceptionalAccessStore } from "./services/exceptional.js";
import type { IdentityProvider } from "./integrations/oidc.js";
import { errorHandler, notFoundRoute, originCheck, requestContext } from "./middleware/http.js";
import { apiRoutes, authRoutes } from "./routes/index.js";
import { publicApiRoutes } from "./routes/publicApi.js";
import { AuditLog } from "./services/audit.js";
import type { Services } from "./services/context.js";
import { HealthMonitor } from "./services/health.js";
import { webhooksBackendFor } from "./webhooks/backend.js";

export const SESSION_COOKIE = "zp_console_sid";
export const SESSION_IDLE_MS = 30 * 60 * 1000;

export interface AppDeps {
  config: Config;
  log: Logger;
  idp: IdentityProvider;
  accounts?: AccountAdmin;
  sessionStore?: Store;
  data?: ConsoleDataSource;
  directory?: MembershipDirectory;
  sandboxes?: SandboxProvisioner;
  now?: () => number;
  health?: HealthMonitor;
  onboarding?: OnboardingService;
  verification?: VerificationRuntime;
  /** Explicit fixture-test harness only; never enabled by server.ts or environment. */
  legacyKycExercises?: boolean;
}

export function createApp(deps: AppDeps): { app: Express; services: Services; health: HealthMonitor; verification?: VerificationRuntime; sanctions?: SanctionsRuntime } {
  const { config, log } = deps;
  const accounts = deps.accounts ?? new KeycloakAccountAdmin(config);
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const data = deps.data ?? new FixtureDataSource(startedAt);
  const services: Services = {
    data,
    // Same seed and start time as the data source, so screens and dashboard agree.
    screens: new ScreenStore(generateFixtures(startedAt), startedAt, config.soloApprovalLimitMinor),
    audit: new AuditLog(() => new Date(now())),
    // Roles come only from merchant.memberships through the Go gateway (Q39).
    directory: deps.directory ?? new GatewayDirectory({ baseUrl: config.gatewayUrl, issuer: config.oidc.issuer, idp: deps.idp, data, now }),
    exceptional: new ExceptionalAccessStore(now),
    preferences: new PreferenceStore(),
    // Instant TEST sandboxes are made by the Go gateway with the user's own token (Q42).
    sandboxes: deps.sandboxes ?? new GatewaySandboxes({ baseUrl: config.gatewayUrl, idp: deps.idp, now }),
    onboarding: new OnboardingStore(),
    idp: deps.idp,
    now,
  };
  if (config.testStateFile && !config.production) persistTestState(config.testStateFile, services.screens, services.data, now, log, services.onboarding);
  const health = deps.health ?? new HealthMonitor(config.goServices, config.oidc.issuer, log);

  const passkeys = config.passkeyDatabaseUrl ? new PasskeyStore(config.passkeyDatabaseUrl) : undefined;
  const onboardingKey = !config.production ? loadOnboardingKey(process.env) : undefined;
  const repository = !config.production && process.env.ONBOARDING_DATABASE_URL && onboardingKey ? new PgRepository(process.env.ONBOARDING_DATABASE_URL, onboardingKey) : undefined;
  const verification = !config.production ? deps.verification ?? (repository ? new VerificationRuntime(repository, process.env.ONBOARDING_SUMSUB_CONFIG_FILE) : undefined) : undefined;
  // Self-hosted SANCTIONS screening against the official lists (Q44): TEST only, opt-in.
  const sanctions = !config.production && repository && process.env.ONBOARDING_DATABASE_URL && process.env.ONBOARDING_SANCTIONS_SCREENING === 'enabled'
    ? new SanctionsRuntime({ databaseUrl: process.env.ONBOARDING_DATABASE_URL, repo: repository, tenants: () => services.data.merchants('TEST').map(m => m.tenantId), sumsubConfigFile: process.env.ONBOARDING_SUMSUB_CONFIG_FILE, log })
    : undefined;
  const onboarding = deps.onboarding ?? (repository
    ? new OnboardingService(repository, async sub => {
      if(passkeys && (await passkeys.list(passkeyScope(config,sub,'TEST'))).length) return {methods:['webauthn-passwordless'],confirmed:true,accountUrl:config.oidc.issuer+'/account/'};
      if (!deps.idp.authorizationRequest || !deps.idp.authorizationCallback) throw new AppError(503, 'IDENTITY_PROVIDER_UNAVAILABLE', 'Secure hosted sign-in is not configured', 'Confirm a hosted sign-in path supporting enrolled factors before account-security setup; password-only login must not be used for enrollment.');
      const methods = await accounts.securityMethods?.(sub) ?? [];
      return { methods, confirmed: methods.some(m => ['otp', 'webauthn', 'webauthn-passwordless'].includes(m)), accountUrl: config.oidc.issuer + '/account/' };
    }, undefined, verification) : undefined);
  const screening = sanctions && onboarding ? new ScreeningAlerts(sanctions.records, sanctions.lists, onboarding, () => sanctions.dispatcher.refused, sanctions.screener.threshold) : undefined;

  const app = express();
  app.disable("x-powered-by");
  // Behind the frontend server's proxy (Vite in development).
  app.set("trust proxy", "loopback");

  app.use(requestContext);
  app.use(pinoHttp({
    logger: log,
    // The callback carries the one-time code and state: log the path only.
    serializers: { req: (request) => typeof request.url === 'string' && /^\/auth\/(security\/)?callback/.test(request.url)
      ? { ...request, url: '/auth/callback', query: undefined } : request },
    genReqId: (req) => (req as express.Request).requestId,
    redact: ["req.headers.cookie", "req.headers.authorization", "req.headers.referer", 'res.headers["set-cookie"]', 'res.headers.location'],
    customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info"),
  }));
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: "same-origin" },
    referrerPolicy: { policy: "no-referrer" },
    strictTransportSecurity: config.production,
  }));
  app.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  // Provider callbacks use exact raw bytes and cryptographic authentication, never browser sessions.
  if (!config.production) app.post('/api/v1/onboarding/providers/sumsub/callback', rateLimit({ windowMs: 60000, limit: 120 }), express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    if (!verification) throw new AppError(503, 'INVALID_STATE', 'Provider sandbox unavailable');
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'VALIDATION_FAILED', 'Raw JSON callback required');
    await verification.callback(req.body, { 'x-payload-digest': req.get('x-payload-digest') ?? '', 'x-payload-digest-alg': req.get('x-payload-digest-alg') ?? '' });
    res.status(202).json({ accepted: true });
  });
  app.use("/api/v1/onboarding", express.json({ limit: "3mb" }));
  app.use(express.json({ limit: "32kb" }));
  // TEST API for merchants' servers (sk_test_ keys, no session, no browser origin). Never in production.
  if (!config.production) app.use("/v1", publicApiRoutes(services, config.publicOrigin));
  app.use(session({
    name: SESSION_COOKIE,
    secret: config.sessionSecret,
    store: deps.sessionStore ?? new MemoryStore(),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { httpOnly: true, sameSite: "lax", secure: config.production, maxAge: SESSION_IDLE_MS, path: "/" },
  }));
  app.use(originCheck(config.publicOrigin));

  app.use("/auth", authRoutes(services, deps.idp, config, accounts));
  const webhooks = webhooksBackendFor(config, deps.idp, now);
  app.use("/api/v1", apiRoutes(services, health, onboarding, deps.legacyKycExercises === true, screening, webhooks));
  app.use(notFoundRoute);
  app.use(errorHandler(log));

  return { app, services, health, verification, sanctions };
}
