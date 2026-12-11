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

export const SESSION_COOKIE = "zp_console_sid";
export const SESSION_IDLE_MS = 30 * 60 * 1000;

export interface AppDeps {
  config: Config;
  log: Logger;
  idp: IdentityProvider;
  sessionStore?: Store;
  data?: ConsoleDataSource;
  directory?: MembershipDirectory;
  sandboxes?: SandboxProvisioner;
  now?: () => number;
  health?: HealthMonitor;
}

export function createApp(deps: AppDeps): { app: Express; services: Services; health: HealthMonitor } {
  const { config, log } = deps;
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

  const app = express();
  app.disable("x-powered-by");
  // Behind the frontend server's proxy (Vite in development).
  app.set("trust proxy", "loopback");

  app.use(requestContext);
  app.use(pinoHttp({
    logger: log,
    // The callback carries the one-time code and state: log the path only.
    serializers: { req: (request) => typeof request.url === 'string' && request.url.startsWith('/auth/callback')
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

  app.use("/auth", authRoutes(services, deps.idp, config));
  app.use("/api/v1", apiRoutes(services, health));
  app.use(notFoundRoute);
  app.use(errorHandler(log));

  return { app, services, health };
}
