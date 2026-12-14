import type { AuthorizationTransaction } from "../integrations/oidc.js";
import type { Principal, SessionUser } from "../authorization/principal.js";

declare module "express-session" {
  interface SessionData {
    user?: SessionUser;
    passkeyVerifiedAt?: number;
    passkeyCeremony?: {id:string;kind:'register'|'authenticate'};
    securityEnrollment?: AuthorizationTransaction & {applicationId?:string;sub:string;method:'passkey'|'security_key'|'authenticator'|'recovery'};
    /**
     * Sign-in attempts in progress (PKCE verifier, state, nonce), newest last,
     * at most a few: a second tab must not cancel a Register in progress.
     * Never sent to the browser.
     */
    oidcAttempts?: AuthorizationTransaction[];
  }
}

declare global {
  namespace Express {
    interface Request {
      requestId: string;
      principal?: Principal;
    }
  }
}

export {};
