import { pino } from "pino";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { KeycloakProvider } from "./integrations/oidc.js";
import { loadGovernance } from "./onboarding/verificationGate.js";
import { installPgPoolErrorGuard } from "./database/poolErrorGuard.js";

const config = loadConfig();
const log = pino({ level: config.logLevel, base: { service: "zoiko-pay-console-backend" } });
installPgPoolErrorGuard(log);

if (!config.production) {
  log.warn("development mode: in-memory sessions, audit log and fixtures; not for production use");
}

// An invalid governance file stops startup: compliance settings are never silently replaced by guesses.
const governance = config.production ? undefined : await loadGovernance(process.env.ONBOARDING_GOVERNANCE_FILE);
const { app, health, verification, sanctions, addressCheck, microDeposits, companiesHouse, cashfree, trulioo, veriff, webhookProcessor, paymentIntegration } = createApp({ config, log, idp: new KeycloakProvider(config), governance });
if (!config.production) {
  const defaultTenants = [
    'ten_019a0000000170008000000000000001',
    'ten_019a0000000270008000000000000002',
    ...(process.env.SANDBOX_PAYMENT_TENANTS ?? '').split(',').map(s => s.trim()).filter(Boolean),
  ];
  await paymentIntegration.hydrateTenants(defaultTenants).catch(err => {
    log.warn({ err }, 'payment integration sandbox DB hydration skipped');
  });
}
health.start();
verification?.startRecovery();
cashfree?.startRecovery();
trulioo?.startRecovery();
veriff?.startRecovery();
if (process.env.ONBOARDING_WEBHOOK_AUTO_RECOVERY !== 'false') webhookProcessor?.startRecovery();
void sanctions?.start().catch((err: unknown) => log.error({ err }, "sanctions screening did not start"));
addressCheck?.start();
companiesHouse?.start();
microDeposits?.start();

const server = app.listen(config.port, () => {
  log.info({ port: config.port, publicOrigin: config.publicOrigin, dataSource: config.dataSource }, "console backend listening");
});

function shutdown(signal: string) {
  log.info({ signal }, "shutting down");
  health.stop();
  verification?.stopRecovery();
  void sanctions?.stop();
  addressCheck?.stop();
  companiesHouse?.stop();
  microDeposits?.stop();
  cashfree?.stopRecovery();
  trulioo?.stopRecovery();
  veriff?.stopRecovery();
  webhookProcessor?.stopRecovery();
  const forceTimer = setTimeout(() => process.exit(1), 10_000).unref();
  void (async () => {
    try {
      await webhookProcessor?.close();
    } catch (err) {
      log.warn({ err }, "webhook shutdown drain error");
    }
    server.close((err) => {
      clearTimeout(forceTimer);
      if (err) {
        log.error({ err }, "shutdown error");
        process.exit(1);
      }
      log.info("stopped");
      process.exit(0);
    });
  })();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
