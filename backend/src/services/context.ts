import type { PreferenceStore } from "./preferences.js";
import type { Principal } from "../authorization/principal.js";
import type { ConsoleDataSource } from "../database/dataSource.js";
import type { MembershipDirectory } from "../integrations/directory.js";
import type { IdentityProvider } from "../integrations/oidc.js";
import type { SandboxProvisioner } from "../integrations/sandboxes.js";
import type { OnboardingStore } from "./onboarding.js";
import type { ScreenStore } from "../screens/store.js";
import type { ExceptionalAccessStore } from "./exceptional.js";
import type { AuditLog } from "./audit.js";

/** Shared dependencies every service receives. Built once in app.ts. */
export interface Services {
  data: ConsoleDataSource;
  audit: AuditLog;
  /** Who holds which role: merchant.memberships through the Go gateway (Q39). */
  directory: MembershipDirectory;
  /** Exceptional access grants (ADR 0004). */
  exceptional: ExceptionalAccessStore;
  screens: ScreenStore;
  /** Per-user settings (TEST, in memory). */
  preferences: PreferenceStore;
  /** Instant TEST sandboxes: created by the Go gateway, never here (Q42). */
  sandboxes: SandboxProvisioner;
  /** Who may retry their sandbox, and what "Verify your business" keeps (TEST, in memory; Q42). */
  onboarding: OnboardingStore;
  /** Zoiko iD: renews tokens, and with them whether the email is verified yet (Q42). */
  idp: Pick<IdentityProvider, "refresh">;
  now: () => number;
}

/** Per-call context: who is asking and for which request. */
export interface CallContext {
  principal: Principal;
  requestId: string;
}

export function auditActor(ctx: CallContext) {
  return {
    actorSub: ctx.principal.sub,
    actorUsername: ctx.principal.username,
    environment: ctx.principal.environment,
    requestId: ctx.requestId,
  };
}
