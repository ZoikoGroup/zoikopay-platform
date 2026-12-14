import type { Config } from "../config.js";
import { AppError } from "../types/errors.js";
/** Enrolled-factor inspection and sandbox account administration. */
export interface AccountAdmin { securityMethods?(sub:string):Promise<string[]>; createAccount?(i:{username:string;firstName:string;lastName:string;email:string;password:string}):Promise<void>; setPassword?(username:string,password:string):Promise<void> }
export class KeycloakAccountAdmin implements AccountAdmin {
 private token?: {value:string;expiresAt:number};
 constructor(private readonly cfg:Config) {}
 private adminBase():string {return this.cfg.oidc.issuer.replace("/realms/","/admin/realms/");}
  private async accessToken(): Promise<string> {
    if (!this.cfg.accountAdmin || (this.cfg.production && !this.cfg.oidc.issuer.startsWith('https://'))) throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Account security reader is not configured');
    if (this.token && this.token.expiresAt > Date.now() + 10_000) return this.token.value;
    const res = await fetch(`${this.cfg.oidc.issuer}/protocol/openid-connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: this.cfg.accountAdmin.clientId, client_secret: this.cfg.accountAdmin.clientSecret }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (!res?.ok) throw new AppError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "Account service unavailable", "Could not reach the identity provider.");
    const body = (await res.json()) as { access_token: string; expires_in: number };
    if (typeof body.access_token !== 'string' || !body.access_token || !Number.isFinite(body.expires_in) || body.expires_in <= 0) throw new AppError(503,'IDENTITY_PROVIDER_UNAVAILABLE','Invalid security token response');
    this.token = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async call(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(`${this.adminBase()}${path}`, {
      method,
      headers: { authorization: `Bearer ${await this.accessToken()}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    if (!res) throw new AppError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "Account service unavailable");
    return res;
  }

  async securityMethods(sub: string): Promise<string[]> {
    const res = await this.call('GET', `/users/${encodeURIComponent(sub)}/credentials`);
    if (!res.ok) throw new AppError(503, 'IDENTITY_PROVIDER_UNAVAILABLE', 'Account security could not be confirmed');
    const value: unknown = await res.json();
    if (!Array.isArray(value)) throw new AppError(503, 'IDENTITY_PROVIDER_UNAVAILABLE', 'Invalid account security response');
    return [...new Set(value.flatMap((x: unknown) => {
      const type = x && typeof x === 'object' && 'type' in x ? String(x.type) : '';
      return ['otp', 'webauthn', 'webauthn-passwordless', 'recovery-authn-codes'].includes(type) ? [type] : [];
    }))];
  }

  private async policyError(res: Response): Promise<AppError> {
    const body = (await res.json().catch(() => ({}))) as { error?: string; errorMessage?: string; error_description?: string };
    const msg = body.errorMessage ?? body.error_description ?? body.error ?? "";
    if (/password/i.test(msg)) {
      return new AppError(400, "WEAK_PASSWORD", "Password does not meet the policy",
        "Use at least 8 characters with an upper-case letter, a lower-case letter, a digit and a symbol, and not your username.");
    }
    return new AppError(400, "VALIDATION_FAILED", "The identity provider refused the request", msg || undefined);
  }

  async createAccount(i: { username: string; firstName: string; lastName: string; email: string; password: string }): Promise<void> {
    if (this.cfg.production) throw new AppError(403,"FORBIDDEN","Sandbox account administration only");
    const res = await this.call("POST", "/users", {
      username: i.username, email: i.email, firstName: i.firstName, lastName: i.lastName, enabled: true, emailVerified: false,
      credentials: [{ type: "password", value: i.password, temporary: false }],
    });
    if (res.status === 201) return;
    if (res.status === 409) throw new AppError(409, "USERNAME_TAKEN", "That username or email is not available");
    throw await this.policyError(res);
  }

  async setPassword(username: string, password: string): Promise<void> {
    if (this.cfg.production) throw new AppError(403,"FORBIDDEN","Sandbox account administration only");
    const find = await this.call("GET", `/users?exact=true&username=${encodeURIComponent(username)}`);
    const users = find.ok ? ((await find.json()) as { id: string }[]) : [];
    const id = users[0]?.id;
    if (!id) throw new AppError(401, "INVALID_CREDENTIALS", "Invalid username or password");
    const res = await this.call("PUT", `/users/${id}/reset-password`, { type: "password", value: password, temporary: false });
    if (res.status === 204) return;
    throw await this.policyError(res);
  }
}
