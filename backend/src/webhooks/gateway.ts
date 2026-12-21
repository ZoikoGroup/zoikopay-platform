import { AppError, errors } from "../types/errors.js";
import { gatewayAccessToken } from "../integrations/directory.js";
import type { IdentityProvider } from "../integrations/oidc.js";
import type { Caller, WebhookRequest, WebhookResult, WebhooksBackend } from "./backend.js";

/**
 * Merchant webhooks through the Go gateway (Q45 phase 3), with the signed-in
 * person's own access token: the gateway and governance (D4) decide again who
 * may do what. The routes exist only after ADR 0009 (commit 12); until then
 * the gateway answers 404 for every one of them, so this mode is for commit 17.
 *
 * The request is forwarded as the contract defines it; nothing is stored
 * here. A signing secret in a create or roll answer passes through once and
 * is never logged.
 */
export interface GatewayWebhooksOptions {
  baseUrl: string;
  idp: Pick<IdentityProvider, "refresh">;
  now?: () => number;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_DETAIL = 300;

const unavailable = (why: string) => new AppError(503, "INTERNAL", "Webhooks are not reachable right now",
  "Nothing was changed. Try again shortly.", undefined, why);

export class GatewayWebhooks implements WebhooksBackend {
  readonly mode = "gateway" as const;
  private readonly now: () => number;
  private readonly fetch: typeof fetch;
  private readonly base: string;
  private readonly timeoutMs: number;

  constructor(private readonly o: GatewayWebhooksOptions) {
    this.now = o.now ?? Date.now;
    this.fetch = o.fetch ?? fetch;
    this.base = `${o.baseUrl.replace(/\/$/, "")}/v1`;
    this.timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async handle(caller: Caller, req: WebhookRequest): Promise<WebhookResult> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) if (v !== undefined) q.set(k, String(v));
    const url = `${this.base}${req.path}${q.size ? `?${q}` : ""}`;
    let token = await gatewayAccessToken(caller.user, this.o.idp, this.now);
    let res = await this.call(url, req, token);
    if (res.status === 401) {
      token = await gatewayAccessToken(caller.user, this.o.idp, this.now, true);
      res = await this.call(url, req, token);
      if (res.status === 401) throw errors.sessionExpired();
    }
    const body: unknown = await res.json().catch(() => undefined);
    if (res.ok) {
      if (!body || typeof body !== "object") throw unavailable("gateway answer is not a JSON object");
      const tag = res.headers.get("etag");
      return { status: res.status, body, ...(tag ? { etag: tag } : {}) };
    }
    throw problem(res.status, body);
  }

  private async call(url: string, req: WebhookRequest, token: string): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
    if (req.body !== undefined) headers["content-type"] = "application/json";
    if (req.idempotencyKey) headers["idempotency-key"] = req.idempotencyKey;
    if (req.ifMatch) headers["if-match"] = req.ifMatch;
    try {
      return await this.fetch(url, {
        method: req.method, headers, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs),
        ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      });
    } catch {
      throw unavailable("gateway unreachable");
    }
  }
}

/** An RFC 9457 problem from the Go API as a console error. Its detail is public text (never a secret or URL). */
function problem(status: number, body: unknown): AppError {
  const raw = (body as { detail?: unknown } | undefined)?.detail;
  const detail = typeof raw === "string" ? raw.slice(0, MAX_DETAIL) : undefined;
  switch (status) {
    case 400: case 422: return new AppError(status, "VALIDATION_FAILED", "Check the request", detail);
    case 403: return errors.forbidden(detail);
    case 404: return new AppError(404, "NOT_FOUND", "Not found", detail ?? "No such webhook record for this merchant.");
    case 409: return new AppError(409, "INVALID_STATE", "Not possible right now", detail);
    case 428: return new AppError(428, "STALE_VERSION", "Read the endpoint first", detail);
    default: return unavailable(`gateway answered ${status}`);
  }
}
