import { z } from "zod";

/** Validated configuration. Every value comes from the environment. */
export interface Config {
  port: number;
  production: boolean;
  passkeyDatabaseUrl?: string;
  accountAdmin?: {clientId:string;clientSecret:string};
  securityEnrollmentProductionEnabled?: boolean;
  logLevel: string;
  publicOrigin: string;
  oidc: { issuer: string; clientId: string; clientSecret: string };
  sessionSecret: string;
  goServices: { name: string; baseUrl: string }[];
  /** Go gateway (D1) base URL. Roles come from its GET /v1/principal (OPEN_QUESTIONS Q39). */
  gatewayUrl: string;
  dataSource: "fixtures";
  /**
   * TEST records made in the console (onboarded merchants, payments, payouts…)
   * are saved to this JSON file and loaded again at startup. Unset: memory only.
   * Never used in production.
   */
  testStateFile?: string;
  /**
   * TEST only, Stripe-like: the person who requested a money record (refund,
   * payout, top-up, transfer) may finish it alone when its amount is at most
   * this many minor units. Larger amounts still need a second person. 0: off.
   * Always 0 in production.
   */
  soloApprovalLimitMinor: number;
  /**
   * TEST only, Stripe-like: events are really POSTed (signed) to webhook
   * endpoints added in the console that have a signing secret. Always false in production.
   */
  webhookDelivery: boolean;
  /** Merchant webhook screens (Q45 phase 3): TEST fixtures shaped like the OpenAPI contract,
   *  the Go API through the gateway (needs ADR 0009), or off. */
  webhooksBackend: "fixture" | "gateway" | "off";
}

const schema = z.object({
  SECURITY_ENROLLMENT_PRODUCTION_ENABLED: z.enum(['true','false']).default('false'),
  OIDC_SECURITY_CLIENT_ID: z.string().min(1).optional(),
  OIDC_SECURITY_CLIENT_SECRET: z.string().min(1).optional(),
  PASSKEY_DATABASE_URL: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CONSOLE_PUBLIC_ORIGIN: z.url().default("http://localhost:5173"),
  OIDC_ISSUER: z.url(),
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_CLIENT_SECRET: z.string().min(1),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  GO_SERVICES: z.string().default(""),
  GATEWAY_URL: z.url().optional(),
  DATA_SOURCE: z.literal("fixtures").default("fixtures"),
  /** Path of the TEST state file, or "off". Default in development: .data/test-state.json. */
  TEST_STATE_FILE: z.string().min(1).optional(),
  /** TEST only: amount (whole units, e.g. 1000 = £1,000.00) a requester may approve alone. 0 turns it off. */
  SOLO_APPROVAL_LIMIT: z.string().regex(/^\d{1,9}$/, "SOLO_APPROVAL_LIMIT must be a whole number").default("1000"),
  /** TEST only: "on" sends signed webhook events to endpoints added in the console; "off" only records them. */
  WEBHOOK_DELIVERY: z.enum(["on", "off"]).default("on"),
  /** Merchant webhook screens (Q45 phase 3). Default: "fixture" in development, "off" in production. */
  WEBHOOKS_BACKEND: z.enum(["fixture", "gateway", "off"]).optional(),
});

export function parseGoServices(raw: string): { name: string; baseUrl: string }[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const eq = entry.indexOf("=");
      const name = entry.slice(0, eq).trim();
      const baseUrl = entry.slice(eq + 1).trim();
      const url = new URL(baseUrl); // throws on malformed input
      if (eq <= 0 || !/^[a-z][a-z0-9-]*$/.test(name) || !["http:", "https:"].includes(url.protocol)) {
        throw new Error(`GO_SERVICES entry "${entry}" must be name=http(s)://host:port`);
      }
      return { name, baseUrl: baseUrl.replace(/\/$/, "") };
    });
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  if (Boolean(e.OIDC_SECURITY_CLIENT_ID) !== Boolean(e.OIDC_SECURITY_CLIENT_SECRET)) throw new Error('Both security credential-reader credentials are required');
  const production = e.NODE_ENV === "production";
  if (production && (e.SESSION_SECRET.startsWith("local-dev-only") || e.OIDC_CLIENT_SECRET.startsWith("local-dev-only"))) {
    throw new Error("SESSION_SECRET and OIDC_CLIENT_SECRET must be replaced outside local development");
  }
  // The console sends each user's access token to the gateway, so outside
  // local development the URL must be given explicitly and be HTTPS.
  const gatewayUrl = e.GATEWAY_URL ?? (production ? undefined : "http://localhost:8080");
  if (!gatewayUrl || (production && new URL(gatewayUrl).protocol !== "https:")) {
    throw new Error("GATEWAY_URL must be set to the gateway's https:// address outside local development");
  }
  if (production && e.WEBHOOKS_BACKEND === "fixture") throw new Error("WEBHOOKS_BACKEND=fixture is TEST only");
  return {
    ...(e.OIDC_SECURITY_CLIENT_ID && e.OIDC_SECURITY_CLIENT_SECRET ? {accountAdmin:{clientId:e.OIDC_SECURITY_CLIENT_ID,clientSecret:e.OIDC_SECURITY_CLIENT_SECRET}} : {}),
    port: e.PORT,
    production,
    passkeyDatabaseUrl: e.PASSKEY_DATABASE_URL,
    securityEnrollmentProductionEnabled: e.SECURITY_ENROLLMENT_PRODUCTION_ENABLED === 'true',
    logLevel: e.LOG_LEVEL,
    publicOrigin: new URL(e.CONSOLE_PUBLIC_ORIGIN).origin,
    oidc: { issuer: e.OIDC_ISSUER, clientId: e.OIDC_CLIENT_ID, clientSecret: e.OIDC_CLIENT_SECRET },
    sessionSecret: e.SESSION_SECRET,
    goServices: parseGoServices(e.GO_SERVICES),
    gatewayUrl: gatewayUrl.replace(/\/$/, ""),
    dataSource: e.DATA_SOURCE,
    soloApprovalLimitMinor: production ? 0 : Number(e.SOLO_APPROVAL_LIMIT) * 100,
    webhookDelivery: !production && e.WEBHOOK_DELIVERY === "on",
    webhooksBackend: e.WEBHOOKS_BACKEND ?? (production ? "off" : "fixture"),
    ...(!production && e.TEST_STATE_FILE !== "off" ? { testStateFile: e.TEST_STATE_FILE ?? ".data/test-state.json" } : {}),
  };
}
