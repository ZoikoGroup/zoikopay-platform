import { z } from "zod";

/** Validated configuration. Every value comes from the environment. */
export interface Config {
  port: number;
  production: boolean;
  logLevel: string;
  publicOrigin: string;
  oidc: { issuer: string; clientId: string; clientSecret: string };
  sessionSecret: string;
  sso?: { enabled: boolean; aliases: Partial<Record<'microsoft' | 'google' | 'apple' | 'company', string>> };
  /** Service client for creating accounts and setting passwords. */
  accountAdmin: { clientId: string; clientSecret: string };
  goServices: { name: string; baseUrl: string }[];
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
}

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  CONSOLE_PUBLIC_ORIGIN: z.url().default("http://localhost:5173"),
  OIDC_ISSUER: z.url(),
  OIDC_CLIENT_ID: z.string().min(1),
  OIDC_CLIENT_SECRET: z.string().min(1),
  OIDC_SSO_ENABLED: z.enum(['true', 'false']).optional(),
  OIDC_SSO_MICROSOFT_ALIAS: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
  OIDC_SSO_GOOGLE_ALIAS: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
  OIDC_SSO_APPLE_ALIAS: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
  OIDC_SSO_COMPANY_ALIAS: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/).optional(),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  ACCOUNT_ADMIN_CLIENT_ID: z.string().min(1).default("zoikopay-console-admin"),
  ACCOUNT_ADMIN_CLIENT_SECRET: z.string().min(1).default("local-dev-only-account-admin-secret"),
  GO_SERVICES: z.string().default(""),
  DATA_SOURCE: z.literal("fixtures").default("fixtures"),
  /** Path of the TEST state file, or "off". Default in development: .data/test-state.json. */
  TEST_STATE_FILE: z.string().min(1).optional(),
  /** TEST only: amount (whole units, e.g. 1000 = £1,000.00) a requester may approve alone. 0 turns it off. */
  SOLO_APPROVAL_LIMIT: z.string().regex(/^\d{1,9}$/, "SOLO_APPROVAL_LIMIT must be a whole number").default("1000"),
  /** TEST only: "on" sends signed webhook events to endpoints added in the console; "off" only records them. */
  WEBHOOK_DELIVERY: z.enum(["on", "off"]).default("on"),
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
  const production = e.NODE_ENV === "production";
  if (production && (e.SESSION_SECRET.startsWith("local-dev-only") || e.ACCOUNT_ADMIN_CLIENT_SECRET.startsWith("local-dev-only"))) {
    throw new Error("SESSION_SECRET and ACCOUNT_ADMIN_CLIENT_SECRET must be replaced outside local development");
  }
  return {
    port: e.PORT,
    production,
    logLevel: e.LOG_LEVEL,
    publicOrigin: new URL(e.CONSOLE_PUBLIC_ORIGIN).origin,
    oidc: { issuer: e.OIDC_ISSUER, clientId: e.OIDC_CLIENT_ID, clientSecret: e.OIDC_CLIENT_SECRET },
    sessionSecret: e.SESSION_SECRET,
    sso: { enabled: (e.OIDC_SSO_ENABLED ?? (production ? 'false' : 'true')) === 'true', aliases: {
      ...(e.OIDC_SSO_MICROSOFT_ALIAS ? { microsoft: e.OIDC_SSO_MICROSOFT_ALIAS } : {}),
      ...(e.OIDC_SSO_GOOGLE_ALIAS ? { google: e.OIDC_SSO_GOOGLE_ALIAS } : {}),
      ...(e.OIDC_SSO_APPLE_ALIAS ? { apple: e.OIDC_SSO_APPLE_ALIAS } : {}),
      ...(e.OIDC_SSO_COMPANY_ALIAS ? { company: e.OIDC_SSO_COMPANY_ALIAS } : {}),
    } },
    accountAdmin: { clientId: e.ACCOUNT_ADMIN_CLIENT_ID, clientSecret: e.ACCOUNT_ADMIN_CLIENT_SECRET },
    goServices: parseGoServices(e.GO_SERVICES),
    dataSource: e.DATA_SOURCE,
    soloApprovalLimitMinor: production ? 0 : Number(e.SOLO_APPROVAL_LIMIT) * 100,
    webhookDelivery: !production && e.WEBHOOK_DELIVERY === "on",
    ...(!production && e.TEST_STATE_FILE !== "off" ? { testStateFile: e.TEST_STATE_FILE ?? ".data/test-state.json" } : {}),
  };
}
