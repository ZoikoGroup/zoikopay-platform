import { KeycloakAccountAdmin, type AccountAdmin } from './integrations/accounts.js';
import { PasskeyStore, passkeyScope } from './security/passkeys.js';
import { rateLimit } from 'express-rate-limit';
import { VerificationRuntime } from './onboarding/verificationRuntime.js';
import { CashfreeRuntime } from './onboarding/cashfree.js';
import { TruliooRuntime } from './onboarding/trulioo.js';
import { VeriffRuntime } from './onboarding/veriff.js';
import { VerificationOrchestrator } from './onboarding/verificationOrchestrator.js';
import { createMockVerificationSuite, isMockVerificationEnabled, type MockSimulationController } from './onboarding/mockSimulation.js';
import { loadTrustedSigningIssuers, type TrustedSigningIssuer } from './onboarding/indiaVerification.js';
import { ConfigurableVerificationEngine } from './onboarding/verificationEngine.js';
import type { ProviderId3 } from './onboarding/verificationCoverage3.js';
import { DEFAULT_GOVERNANCE, type Governance } from './onboarding/verificationGate.js';
import { AppError } from './types/errors.js';
import { PgRepository, loadOnboardingKey } from './onboarding/repository.js';
import { OnboardingService } from './onboarding/service.js';
import { SanctionsRuntime } from './onboarding/sanctions/runtime.js';
import { ScreeningAlerts } from './onboarding/sanctions/alerts.js';
import { AddressCheckRuntime } from './onboarding/address/census.js';
import { MicroDepositRuntime } from './onboarding/bank/microDeposits.js';
import { CompaniesHouseAdapter, CompaniesHouseRuntime, COMPANIES_HOUSE_URL } from './onboarding/companiesHouse.js';
import { privateCredential } from './onboarding/providerSecurity.js';
import { MemoryWebhookStore, PgWebhookStore, VerificationEventProcessor } from './onboarding/webhookProcessor.js';
import { kycWebhookRoutes } from './onboarding/webhookRoutes.js';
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
import { PgPaymentStore } from "./payments/pgStore.js";
import { createGoExecutionClientFromEnv, GoApplePayExecution } from "./payments/goEngine.js";
import { loadApplePayConfig } from "./payments/applepay/config.js";
import { createGoFinanceClientFromEnv, FinanceLedgerService } from "./payments/financeClient.js";
import { checkoutPublicRoutes } from "./payments/routes.js";
import { PaymentIntegrationService } from "./payments/store.js";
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
  cashfree?: CashfreeRuntime;
  trulioo?: TruliooRuntime;
  veriff?: VeriffRuntime;
  webhookProcessor?: VerificationEventProcessor;
  /** Compliance-reviewed governance loaded by server.ts from ONBOARDING_GOVERNANCE_FILE. */
  governance?: Governance;
  /** Explicit fixture-test harness only; never enabled by server.ts or environment. */
  legacyKycExercises?: boolean;
  /** Isolated TEST-only mock simulation controller (never enabled in production). */
  mockSimulation?: MockSimulationController;
  /** Optional trusted public-key registry for consent-based digitally signed India identity evidence. */
  trustedSigningIssuers?: ReadonlyMap<string, TrustedSigningIssuer>;
  /** Configurable verification engine supporting authorized providers, registries, and sanctions screening. */
  verificationEngine?: ConfigurableVerificationEngine;
  /** Merchant Website Payment Integration service (SANDBOX ONLY). */
  paymentIntegration?: PaymentIntegrationService;
  /** Financial Subledger, Settlement & Reconciliation service (Phase 3). */
  financeLedger?: FinanceLedgerService;
}

export function createApp(deps: AppDeps): { app: Express; services: Services; health: HealthMonitor; verification?: VerificationRuntime; sanctions?: SanctionsRuntime; addressCheck?: AddressCheckRuntime; microDeposits?: MicroDepositRuntime; companiesHouse?: CompaniesHouseRuntime; cashfree?: CashfreeRuntime; trulioo?: TruliooRuntime; veriff?: VeriffRuntime; webhookProcessor?: VerificationEventProcessor; mockSimulation?: MockSimulationController; paymentIntegration: PaymentIntegrationService; financeLedger: FinanceLedgerService } {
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
  // Restrictions, EDD levels and manual-review policies. Defaults: KP/IR blocked, MM EDD, every manual policy disabled.
  const governance = deps.governance ?? DEFAULT_GOVERNANCE;
  const mockMode = !config.production && isMockVerificationEnabled(process.env, config.production);
  const mockSuite = mockMode && repository && !deps.verification && !deps.cashfree && !deps.trulioo
    ? createMockVerificationSuite(repository, { now, governance })
    : undefined;
  const verification = !config.production ? deps.verification ?? mockSuite?.sumsub ?? (repository ? new VerificationRuntime(repository, process.env.ONBOARDING_SUMSUB_CONFIG_FILE, undefined, undefined, governance) : undefined) : undefined;
  const cashfree = !config.production ? deps.cashfree ?? mockSuite?.cashfree ?? (repository ? new CashfreeRuntime(repository, process.env.ONBOARDING_CASHFREE_CONFIG_FILE, undefined, undefined, governance) : undefined) : undefined;
  // Registry v3 providers. Each stays NOT_CONFIGURED until its sandbox configuration file is supplied and approved.
  const trulioo = !config.production ? deps.trulioo ?? mockSuite?.trulioo ?? (repository ? new TruliooRuntime(repository, process.env.ONBOARDING_TRULIOO_CONFIG_FILE, undefined, undefined, governance) : undefined) : undefined;
  // Read lazily at call time, after the orchestrator below exists.
  const providerOrder = async (): Promise<(p: ProviderId3) => boolean> => orchestrator.configured();
  const veriff = !config.production ? deps.veriff ?? (repository ? new VeriffRuntime(repository, process.env.ONBOARDING_VERIFF_CONFIG_FILE, undefined, undefined, governance, providerOrder) : undefined) : undefined;
  const orchestrator = new VerificationOrchestrator({ SUMSUB: verification, CASHFREE_SECUREID: cashfree, TRULIOO: trulioo, VERIFF: veriff });
  verification?.useOrder(providerOrder);
  const webhookProcessor = deps.webhookProcessor ?? (repository ? new VerificationEventProcessor({
    repo: repository,
    store: process.env.ONBOARDING_DATABASE_URL ? new PgWebhookStore(process.env.ONBOARDING_DATABASE_URL) : new MemoryWebhookStore(),
    sumsub: verification,
    trulioo,
    cashfree,
    webhookConfig: mockSuite?.webhookConfig,
    governance,
  }) : undefined);
  const trustedIssuers = deps.trustedSigningIssuers ?? loadTrustedSigningIssuers(process.env.ONBOARDING_TRUSTED_SIGNING_KEYS_FILE);
  const engine = deps.verificationEngine ?? new ConfigurableVerificationEngine({ governance });
  // Self-hosted SANCTIONS screening against the official lists (Q44): TEST only, opt-in.
  const sanctions = !config.production && repository && process.env.ONBOARDING_DATABASE_URL && process.env.ONBOARDING_SANCTIONS_SCREENING === 'enabled'
    ? new SanctionsRuntime({ databaseUrl: process.env.ONBOARDING_DATABASE_URL, repo: repository, tenants: () => services.data.merchants('TEST').map(m => m.tenantId), sumsubConfigFile: process.env.ONBOARDING_SUMSUB_CONFIG_FILE, log, governance })
    : undefined;
  // Free TEST address check for US applications against the US Census geocoder: TEST only, opt-in.
  const addressCheck = !config.production && repository && process.env.ONBOARDING_ADDRESS_CHECK === 'enabled'
    ? new AddressCheckRuntime(repository, () => services.data.merchants('TEST').map(m => m.tenantId), log, governance)
    : undefined;
  // Simulated TEST micro-deposits for US bank accounts: TEST only, opt-in, never real money.
  const microDeposits = !config.production && repository && process.env.ONBOARDING_MICRODEPOSITS === 'enabled'
    ? new MicroDepositRuntime(repository, () => services.data.merchants('TEST').map(m => m.tenantId), log, governance)
    : undefined;
  // Free TEST business and ownership check for UK companies against Companies House: TEST only, opt-in (private key file).
  const companiesHouseKey = process.env.ONBOARDING_COMPANIES_HOUSE_KEY_FILE;
  const companiesHouse = !config.production && repository && companiesHouseKey
    ? new CompaniesHouseRuntime(repository, () => services.data.merchants('TEST').map(m => m.tenantId), new CompaniesHouseAdapter(() => privateCredential(companiesHouseKey), fetch, Date.now, process.env.ONBOARDING_COMPANIES_HOUSE_URL || COMPANIES_HOUSE_URL), log, governance)
    : undefined;
  const onboarding = deps.onboarding ?? (repository
    ? new OnboardingService(repository, async sub => {
      if(passkeys && (await passkeys.list(passkeyScope(config,sub,'TEST'))).length) return {methods:['webauthn-passwordless'],confirmed:true,accountUrl:config.oidc.issuer+'/account/'};
      if (!deps.idp.authorizationRequest || !deps.idp.authorizationCallback) throw new AppError(503, 'IDENTITY_PROVIDER_UNAVAILABLE', 'Secure hosted sign-in is not configured', 'Confirm a hosted sign-in path supporting enrolled factors before account-security setup; password-only login must not be used for enrollment.');
      const methods = await accounts.securityMethods?.(sub) ?? [];
      return { methods, confirmed: methods.some(m => ['otp', 'webauthn', 'webauthn-passwordless'].includes(m)), accountUrl: config.oidc.issuer + '/account/' };
    }, undefined, verification, cashfree, governance, undefined, Boolean(mockSuite || deps.mockSimulation), trustedIssuers, engine) : undefined);
  const screening = sanctions && onboarding ? new ScreeningAlerts(sanctions.records, sanctions.lists, onboarding, () => sanctions.dispatcher.refused, sanctions.screener.threshold) : undefined;
  if (onboarding instanceof OnboardingService) onboarding.useProviders({ veriff, orchestrator });
  const pgPaymentStore = !config.production && process.env.ONBOARDING_DATABASE_URL
    ? new PgPaymentStore(process.env.ONBOARDING_DATABASE_URL, onboardingKey ? Buffer.from(onboardingKey, 'hex') : undefined)
    : undefined;
  const goEngine = !config.production ? createGoExecutionClientFromEnv(process.env) : undefined;
  const paymentIntegration = deps.paymentIntegration ?? (() => {
    // Apple Pay stays disabled (with stated reasons) until the merchant certificate exists, the Go execution engine
    // and vault are configured, and the engine reports a registered Apple Pay processor. The BFF never calls a
    // processor itself (ADR 0003): BC-04 in cmd/execution does.
    const apple = loadApplePayConfig(process.env, config.production);
    return new PaymentIntegrationService({
      publicOrigin: config.publicOrigin,
      now,
      pgStore: pgPaymentStore,
      ...(goEngine ? { goEngine } : {}),
      applePay: {
        ...(apple.config ? { config: apple.config } : {}),
        ...(goEngine ? { execution: new GoApplePayExecution(goEngine) } : {}),
        ...(apple.domainAssociation ? { domainAssociation: apple.domainAssociation } : {}),
        missing: [...apple.missing],
      },
    });
  })();
  // Apple Pay outcomes, captures, cancels and refunds settle in the Go engine (processor webhooks reach BC-04);
  // poll it for open Apple Pay payments. The timer is unref'd so it never holds the process open.
  if (goEngine && !deps.paymentIntegration) paymentIntegration.startApplePayStatusSync();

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
    redact: [
      "req.headers.cookie",
      "req.headers.authorization",
      "req.headers.referer",
      'req.headers["x-zoiko-token-nonce"]',
      'res.headers["set-cookie"]',
      'res.headers.location',
      "req.body.card",
      "req.body.pan",
      "req.body.cvv",
      "req.body.cvc",
      "req.body.card_number",
    ],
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
  if (!config.production) app.post('/api/v1/onboarding/providers/cashfree/callback', rateLimit({ windowMs: 60000, limit: 120 }), express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    if (!cashfree) throw new AppError(503, 'INVALID_STATE', 'Provider sandbox unavailable');
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'VALIDATION_FAILED', 'Raw JSON callback required');
    await cashfree.callback(req.body, { 'x-webhook-signature': req.get('x-webhook-signature') ?? '', 'x-webhook-timestamp': req.get('x-webhook-timestamp') ?? '' });
    res.status(202).json({ accepted: true });
  });
  if (!config.production) app.post('/api/v1/onboarding/providers/veriff/callback', rateLimit({ windowMs: 60000, limit: 120 }), express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
    if (!veriff) throw new AppError(503, 'INVALID_STATE', 'Provider sandbox unavailable');
    if (!Buffer.isBuffer(req.body)) throw new AppError(400, 'VALIDATION_FAILED', 'Raw JSON callback required');
    await veriff.callback(req.body, { 'x-auth-client': req.get('x-auth-client') ?? '', 'x-hmac-signature': req.get('x-hmac-signature') ?? '' });
    res.status(202).json({ accepted: true });
  });
  // Incoming KYC/KYB webhooks preserve exact raw bytes for HMAC verification before JSON parsing or browser-origin checks.
  app.use('/api/webhooks/kyc', kycWebhookRoutes(webhookProcessor));
  app.use("/api/v1/onboarding", express.json({ limit: "3mb" }));
  app.use(express.json({ limit: "32kb" }));
  // Apple Pay domain association verification (active only in sandbox when explicit token configured).
  app.get('/.well-known/apple-developer-merchantid-domain-association', (_req, res) => {
    const token = paymentIntegration.applePayDomainAssociation();
    if (!token || config.production) {
      res.status(404).json({ code: 'NOT_CONFIGURED', title: 'Apple Pay domain association is not active.' });
      return;
    }
    res.type('text/plain').send(token);
  });
  // Isolated Hosted Fields embed CSP enforcement (origin-pinned frame-ancestors).
  app.use('/embed/hosted-fields', (req, res, next) => {
    const parentOrigin = typeof req.query.origin === 'string' && /^https?:\/\/[^/\s]+$/i.test(req.query.origin)
      ? req.query.origin
      : "'self'";
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ${process.env.ZP_VAULT_PUBLIC_URL ?? ''}; frame-ancestors 'self' ${parentOrigin}; base-uri 'none'; form-action 'none';`,
    );
    next();
  });
  // TEST API for merchants' servers (sk_test_ keys, no session, no browser origin). Never in production.
  if (!config.production) app.use("/v1", publicApiRoutes(services, config.publicOrigin));
  app.use("/api/v1/checkout", config.production
    ? (_req, res) => { res.status(404).json({ code: "NOT_FOUND", title: "Sandbox checkout is disabled in production" }); }
    : checkoutPublicRoutes(paymentIntegration));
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

  const financeLedger = deps.financeLedger ?? new FinanceLedgerService(createGoFinanceClientFromEnv());
  app.use("/auth", authRoutes(services, deps.idp, config, accounts));
  const webhooks = webhooksBackendFor(config, deps.idp, now);
  app.use("/api/v1", apiRoutes(services, health, onboarding, deps.legacyKycExercises === true, webhookProcessor, paymentIntegration, financeLedger, screening, webhooks));
  app.use(notFoundRoute);
  app.use(errorHandler(log));

  return { app, services, health, verification, sanctions, addressCheck, microDeposits, companiesHouse, cashfree, trulioo, veriff, webhookProcessor, paymentIntegration, financeLedger, ...(mockSuite || deps.mockSimulation ? { mockSimulation: mockSuite?.controller ?? deps.mockSimulation } : {}) };
}
