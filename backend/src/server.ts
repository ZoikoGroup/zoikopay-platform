import {fileURLToPath} from "node:url";
import {loadConsoleBridgeKey} from "./services/consoleBridge.js";
import { resolve } from "node:path";
import { LocalSessionStore } from "./services/localSessions.js";
import { pino } from "pino";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { KeycloakProvider } from "./integrations/oidc.js";

const config = loadConfig();
if(!config.production&&config.workspaceMode==='sandbox-engine'&&config.engine)config.engine.consoleBridgeKey=await loadConsoleBridgeKey(fileURLToPath(new URL('../../.sandbox/console-session.key',import.meta.url)));
const log = pino({ level: config.logLevel, base: { service: "zoiko-pay-console-backend" } });

if (!config.production) {
  log.warn(config.workspaceMode === "sandbox-engine" ? "development mode: actual sandbox records via separate verified identity; encrypted local console sessions; in-memory audit; not for production use" : "development mode: in-memory sessions, audit log and fixtures; not for production use");
}

const sessionStore = !config.production && config.workspaceMode === "sandbox-engine"
  ? new LocalSessionStore(resolve(".sandbox/console-sessions"), config.sessionSecret) : undefined;
const { app, health } = createApp({ config, log, idp: new KeycloakProvider(config), sessionStore });
health.start();

const server = app.listen(config.port, () => {
  log.info({ port: config.port, publicOrigin: config.publicOrigin, dataSource: config.workspaceMode === "sandbox-engine" ? "sandbox-service" : config.dataSource }, "console backend listening");
});

function shutdown(signal: string) {
  log.info({ signal }, "shutting down");
  health.stop();
  server.close((err) => {
    if (err) {
      log.error({ err }, "shutdown error");
      process.exit(1);
    }
    log.info("stopped");
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
