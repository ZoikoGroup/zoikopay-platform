import type { AuthorizationTransaction } from "../integrations/oidc.js";
import type { Principal, SessionUser } from "../authorization/principal.js";

declare module "express-session" {
  interface SessionData {
    user?: SessionUser;
    /** The one sign-in attempt in progress (PKCE verifier, state, nonce). Never sent to the browser. */
    oidc?: AuthorizationTransaction;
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
