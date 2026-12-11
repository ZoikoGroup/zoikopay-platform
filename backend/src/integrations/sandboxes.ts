import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "../authorization/principal.js";
import { AppError, errors } from "../types/errors.js";
import { gatewayAccessToken } from "./directory.js";
import type { IdentityProvider } from "./oidc.js";

/**
 * Instant TEST sandboxes (OPEN_QUESTIONS Q42, pending lead review).
 *
 * The console never creates tenants or grants: it asks the Go gateway's
 * POST /v1/test_sandboxes with the signed-in person's own access token. The
 * gateway and the database decide everything (TEST only, verified email, one
 * per person, daily cap, expiring owner grant). The new owner grant is then
 * read back like any other, from GET /v1/principal (Q39).
 */
export interface SandboxAnswers {
  businessName: string;
  country?: string;
  website?: string;
  description?: string;
  products: string[];
  setupPath?: "guided" | "developer";
}

export interface CreatedSandbox {
  tenantId: string;
  merchantId: string;
  environment: "TEST";
  businessName: string;
  country?: string;
  website?: string;
  description?: string;
  products: string[];
  setupPath?: "guided" | "developer";
  createdAt: string;
  grantExpiresAt: string;
}

export interface SandboxProvisioner {
  /** Throws AppError: 403, 409, 429, 400 for the gateway's refusals; 503 when it cannot be reached. */
  create(user: SessionUser, answers: SandboxAnswers): Promise<CreatedSandbox>;
}

const PRODUCTS = ["payments", "billing", "payouts", "platform", "other"] as const;

/** POST /v1/test_sandboxes 201, api/openapi/public.v1.yaml. Anything else is refused. */
const sandboxBody = z.strictObject({
  object: z.literal("test_sandbox"),
  tenant_id: z.string().regex(/^ten_[0-9a-f]{32}$/),
  merchant_id: z.string().regex(/^mer_[0-9a-f]{32}$/),
  membership_id: z.string().regex(/^mbr_[0-9a-f]{32}$/),
  environment: z.literal("test"),
  business_name: z.string().min(1).max(200),
  country: z.string().optional(),
  website: z.string().optional(),
  description: z.string().optional(),
  products: z.array(z.enum(PRODUCTS)).max(5),
  setup_path: z.enum(["guided", "developer"]).optional(),
  created_at: z.iso.datetime({ offset: true }),
  grant_expires_at: z.iso.datetime({ offset: true }),
});

const DEFAULT_TIMEOUT_MS = 5_000;

const unavailable = (why: string) => new AppError(503, "SANDBOX_UNAVAILABLE", "Your sandbox could not be created right now",
  "Nothing was created. Try again shortly.", undefined, why);

export interface GatewaySandboxesOptions {
  baseUrl: string;
  idp: Pick<IdentityProvider, "refresh">;
  now?: () => number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class GatewaySandboxes implements SandboxProvisioner {
  private readonly now: () => number;
  private readonly fetch: typeof fetch;
  private readonly url: string;
  private readonly timeoutMs: number;

  constructor(private readonly o: GatewaySandboxesOptions) {
    this.now = o.now ?? Date.now;
    this.fetch = o.fetch ?? fetch;
    this.timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.url = `${o.baseUrl.replace(/\/$/, "")}/v1/test_sandboxes`;
  }

  async create(user: SessionUser, a: SandboxAnswers): Promise<CreatedSandbox> {
    const body = JSON.stringify({
      business_name: a.businessName,
      ...(a.country ? { country: a.country } : {}),
      ...(a.website ? { website: a.website } : {}),
      ...(a.description ? { description: a.description } : {}),
      products: a.products,
      ...(a.setupPath ? { setup_path: a.setupPath } : {}),
    });
    // One key per attempt: a network retry inside this call replays, never duplicates (04-08).
    const key = `"${randomUUID()}"`;
    let token = await gatewayAccessToken(user, this.o.idp, this.now);
    let res = await this.call(token, key, body);
    if (res.status === 401) {
      token = await gatewayAccessToken(user, this.o.idp, this.now, true);
      res = await this.call(token, key, body);
      if (res.status === 401) throw errors.sessionExpired();
    }
    switch (res.status) {
      case 201: break;
      case 400: case 422:
        throw new AppError(400, "VALIDATION_FAILED", "Check your answers", "Zoiko Pay could not accept one of your answers.");
      case 403:
        throw new AppError(403, "SANDBOX_NOT_AVAILABLE", "A sandbox cannot be created for this account",
          "Verify your email address first. Sandboxes exist only in TEST.");
      case 409:
        throw new AppError(409, "SANDBOX_NOT_AVAILABLE", "You already have a sandbox or access",
          "Each person gets one TEST sandbox, and only before they have access to a Zoiko Pay account.");
      case 429:
        throw new AppError(429, "RATE_LIMITED", "Too many sandboxes today", "Try again later.");
      default:
        throw unavailable(`gateway answered ${res.status}`);
    }
    const parsed = sandboxBody.safeParse(await res.json().catch(() => undefined));
    if (!parsed.success) throw unavailable("gateway answer does not match the TestSandbox schema");
    const s = parsed.data;
    return {
      tenantId: s.tenant_id, merchantId: s.merchant_id, environment: "TEST", businessName: s.business_name,
      ...(s.country ? { country: s.country } : {}), ...(s.website ? { website: s.website } : {}),
      ...(s.description ? { description: s.description } : {}), products: s.products,
      ...(s.setup_path ? { setupPath: s.setup_path } : {}), createdAt: s.created_at, grantExpiresAt: s.grant_expires_at,
    };
  }

  private async call(token: string, key: string, body: string): Promise<Response> {
    try {
      return await this.fetch(this.url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json", "idempotency-key": key },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw unavailable("gateway unreachable");
    }
  }
}
