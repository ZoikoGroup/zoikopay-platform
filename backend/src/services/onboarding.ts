import type { z } from "zod";
import type { SessionUser } from "../authorization/principal.js";
import { gatewayAccessToken } from "../integrations/directory.js";
import type { CreatedSandbox } from "../integrations/sandboxes.js";
import { registerTestMerchant } from "../database/fixtures.js";
import type { SandboxKeys } from "../screens/store.js";
import { AppError, errors } from "../types/errors.js";
import type { setupBody, SETUP_NEEDS, verificationBody } from "../validators/onboarding.js";
import { auditActor, type CallContext, type Services } from "./context.js";

/**
 * Instant TEST sandbox at Register, "Verify your email" and "Verify your
 * business" (OPEN_QUESTIONS Q42, pending lead review; changed 2026-12-10).
 *
 * The sandbox itself (tenant, merchant, owner grant) is created by the Go
 * gateway and the database right after Register, before the email is
 * verified; the console only keeps, in memory, what it needs to show the
 * setup guide. "Verify your business" is a TEST form and stays locked until
 * the email is verified: it records that a submission was made and keeps a
 * short summary. No review exists (KYB is not built here), so LIVE stays
 * locked. No date of birth, identity document or full bank account is kept:
 * only the account's last 4.
 */
export interface VerificationSummary {
  status: "SUBMITTED";
  submittedAt: string;
  legalName: string;
  businessType: string;
  country: string;
  industry: string;
  statementDescriptor: string;
  payoutAccountLast4: string;
}

/**
 * The setup wizard's answers (Q42 42.16). "pending" from the moment the
 * sandbox is made until the person finishes or skips through the wizard.
 */
export interface SetupAnswers {
  state: "pending" | "done";
  businessName?: string;
  country?: string;
  website?: string;
  description?: string;
  needs: (typeof SETUP_NEEDS)[number][];
  otherNeed?: string;
  setupPath?: "guided" | "developer";
}

/** What a backend restart keeps of the onboarding state (TEST state file, development only). */
export interface OnboardingSnapshot {
  sandboxBySub: Record<string, CreatedSandbox>;
  setupBySub: Record<string, SetupAnswers>;
  verificationByTenant: Record<string, VerificationSummary>;
}

/** Catalogue metadata only: gateway membership checks still decide all access. */
export function registerSandboxMerchant(sandbox: CreatedSandbox) {
  return registerTestMerchant({ id: sandbox.merchantId, tenantId: sandbox.tenantId, legalEntityId: "cell_uk_01",
    displayName: sandbox.businessName, currencies: ["GBP"], environment: "TEST" });
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export class OnboardingStore {
  // Plain objects, not Maps, so a test can see everything that is kept.
  private readonly sandboxBySub: Record<string, CreatedSandbox> = {};
  private readonly verificationByTenant: Record<string, VerificationSummary> = {};
  private readonly setupBySub: Record<string, SetupAnswers> = {};
  /** Called after every change, e.g. to save the TEST state file. */
  onChange?: () => void;

  snapshot(): OnboardingSnapshot {
    return { sandboxBySub: this.sandboxBySub, setupBySub: this.setupBySub, verificationByTenant: this.verificationByTenant };
  }
  /** Puts saved state back after a restart; entries that do not look right are skipped. */
  restore(snap: unknown): void {
    if (!isRecord(snap)) return;
    const copy = <T>(from: unknown, into: Record<string, T>, ok: (v: Record<string, unknown>) => boolean) => {
      if (!isRecord(from)) return;
      for (const [k, v] of Object.entries(from)) if (isRecord(v) && ok(v)) into[k] = v as T;
    };
    copy(snap.sandboxBySub, this.sandboxBySub, (v) => typeof v.tenantId === "string" && typeof v.merchantId === "string" && v.environment === "TEST");
    for (const sandbox of Object.values(this.sandboxBySub)) registerSandboxMerchant(sandbox);
    copy(snap.setupBySub, this.setupBySub, () => true);
    copy(snap.verificationByTenant, this.verificationByTenant, () => true);
  }

  sandboxFor(sub: string): CreatedSandbox | undefined {
    return this.sandboxBySub[sub];
  }
  rememberSandbox(sub: string, sandbox: CreatedSandbox): void {
    registerSandboxMerchant(sandbox);
    this.sandboxBySub[sub] = sandbox;
    this.onChange?.();
  }
  setupFor(sub: string): SetupAnswers | undefined {
    return this.setupBySub[sub];
  }
  rememberSetup(sub: string, setup: SetupAnswers): void {
    this.setupBySub[sub] = setup;
    this.onChange?.();
  }
  verificationFor(tenantId: string): VerificationSummary | undefined {
    return this.verificationByTenant[tenantId];
  }
  rememberVerification(tenantId: string, v: VerificationSummary): void {
    this.verificationByTenant[tenantId] = v;
    this.onChange?.();
  }
}

/**
 * The dashboard's API keys card for the owner of a sandbox made at Register:
 * available once the email is verified. The sandbox's merchant joins the TEST
 * fixtures so its keys work with the TEST API (http://localhost:4000/v1).
 */
export async function sandboxKeys(s: Services, ctx: CallContext, user: SessionUser): Promise<SandboxKeys> {
  await recheckEmail(s, user);
  const sandbox = s.onboarding.sandboxFor(ctx.principal.sub);
  if (!sandbox) throw new AppError(404, "NOT_FOUND", "No sandbox for this account", "API keys here are for a sandbox made at Register.");
  if (user.emailVerified !== true) throw new AppError(409, "INVALID_STATE", "Verify your email first", "Your TEST API keys appear once your email is verified.");
  const merchant = registerSandboxMerchant(sandbox);
  return s.screens.sandboxKeys(merchant, new Date(s.now()).toISOString());
}

const LIVE_LOCKED = { available: false, reason: "Verify your business to go live. Business review is not available yet, so LIVE stays locked." };
/** How often the console asks Zoiko iD whether an unverified email has been verified (in another browser, say). */
export const EMAIL_RECHECK_MS = 15_000;

/**
 * Asks Zoiko iD again whether the email is verified, at most every
 * EMAIL_RECHECK_MS. Renewing the tokens brings a fresh ID token with
 * `email_verified`. A failure keeps what the session already knows.
 */
export async function recheckEmail(s: Services, user: SessionUser): Promise<void> {
  if (user.emailVerified === true) return;
  const now = s.now();
  if (user.emailCheckedAt !== undefined && now - user.emailCheckedAt < EMAIL_RECHECK_MS) return;
  user.emailCheckedAt = now;
  try {
    await gatewayAccessToken(user, s.idp, s.now, true);
  } catch {
    // Zoiko iD unreachable or the session ended: the next request handles that.
  }
}

export async function onboardingStatus(s: Services, ctx: CallContext, user: SessionUser) {
  await recheckEmail(s, user);
  const p = ctx.principal;
  const hasAccess = p.personas.length > 0;
  const sandbox = s.onboarding.sandboxFor(p.sub) ?? null;
  const emailVerified = user.emailVerified === true;
  const verification = sandbox ? s.onboarding.verificationFor(sandbox.tenantId) ?? null : null;
  return {
    hasAccess,
    canCreateSandbox: !hasAccess && !sandbox && user.selfRegistered === true,
    email: user.email ?? null,
    emailVerified,
    canVerifyBusiness: emailVerified && sandbox !== null && verification === null && p.personas.includes("MOWN"),
    sandbox,
    setup: sandbox ? s.onboarding.setupFor(p.sub) ?? null : null,
    verification,
    live: LIVE_LOCKED,
  };
}

/**
 * Asks the gateway for the caller's sandbox, named after the person and in the
 * country chosen on Register. Only for an account the person created
 * themselves (Q42 42.15). "register" / "sign-in": when they come back from
 * Zoiko iD with no access; "button": Create my sandbox (or Try again).
 */
export async function createSandbox(s: Services, ctx: CallContext, user: SessionUser, trigger: "register" | "sign-in" | "button"): Promise<CreatedSandbox> {
  const p = ctx.principal;
  const audit = (outcome: "SUCCEEDED" | "DENIED" | "FAILED", detail: Record<string, string | number | boolean>) =>
    s.audit.append({ ...auditActor(ctx), action: "onboarding.sandbox.create", outcome, detail: { ...detail, trigger } });
  if (p.personas.length > 0) {
    audit("DENIED", { reason: "already_has_access" });
    throw new AppError(409, "SANDBOX_NOT_AVAILABLE", "You already have access",
      "Instant sandboxes are for new accounts. Ask an owner of your Zoiko Pay account for what you need.");
  }
  if (user.selfRegistered !== true) {
    audit("DENIED", { reason: "not_self_registered" });
    throw new AppError(409, "SANDBOX_NOT_AVAILABLE", "No sandbox for this account",
      "Instant sandboxes are for people who create an account. Ask an owner of your Zoiko Pay account for access.");
  }
  let sandbox: CreatedSandbox;
  try {
    sandbox = await s.sandboxes.create(user, {
      businessName: `${p.displayName}'s sandbox`.slice(0, 200),
      ...(user.country ? { country: user.country } : {}),
      products: [],
    });
  } catch (err) {
    const status = err instanceof AppError ? err.status : 500;
    audit(status >= 500 ? "FAILED" : "DENIED", { reason: err instanceof AppError ? err.code : "error" });
    throw err;
  }
  s.onboarding.rememberSandbox(p.sub, sandbox);
  // The setup wizard opens over the new dashboard, with the Register country filled in.
  s.onboarding.rememberSetup(p.sub, { state: "pending", ...(sandbox.country ? { country: sandbox.country } : {}), needs: [] });
  // Names the new tenant and merchant only.
  audit("SUCCEEDED", { tenantId: sandbox.tenantId, merchantId: sandbox.merchantId, environment: "TEST" });
  return sandbox;
}

type Verification = z.infer<typeof verificationBody>;

/** Records the TEST "Verify your business" form for the caller's own sandbox, once, after the email is verified. */
export async function submitVerification(s: Services, ctx: CallContext, user: SessionUser, v: Verification): Promise<VerificationSummary> {
  const p = ctx.principal;
  const deny = (err: AppError, reason: string): never => {
    s.audit.append({ ...auditActor(ctx), action: "onboarding.verification.submit", outcome: "DENIED", detail: { reason } });
    throw err;
  };
  if (!p.personas.includes("MOWN")) return deny(errors.forbidden("Only an owner can verify the business."), "not_owner");
  const sandbox = s.onboarding.sandboxFor(p.sub);
  if (!sandbox || !p.scope.tenantIds.includes(sandbox.tenantId)) {
    return deny(new AppError(409, "VERIFICATION_NOT_AVAILABLE", "Nothing to verify here",
      "Business verification here is for a sandbox you created in this console."), "no_sandbox");
  }
  await recheckEmail(s, user);
  if (user.emailVerified !== true) {
    return deny(new AppError(403, "EMAIL_NOT_VERIFIED", "Verify your email first",
      "Select the link in the email we sent you, then verify your business."), "email_not_verified");
  }
  if (s.onboarding.verificationFor(sandbox.tenantId)) {
    return deny(new AppError(409, "VERIFICATION_NOT_AVAILABLE", "Already submitted",
      "Your business details are already waiting for review."), "already_submitted");
  }
  const account = v.payout.accountNumber.replace(/ /g, "");
  const summary: VerificationSummary = {
    status: "SUBMITTED",
    submittedAt: new Date(s.now()).toISOString(),
    legalName: v.business.legalName,
    businessType: v.business.type,
    country: v.business.country,
    industry: v.business.industry,
    statementDescriptor: v.publicDetails.statementDescriptor.toUpperCase(),
    payoutAccountLast4: account.slice(-4),
  };
  s.onboarding.rememberVerification(sandbox.tenantId, summary);
  s.audit.append({ ...auditActor(ctx), action: "onboarding.verification.submit", outcome: "SUCCEEDED",
    detail: { tenantId: sandbox.tenantId, businessType: v.business.type } });
  return summary;
}

type Setup = z.infer<typeof setupBody>;

/**
 * Saves one screen of the setup wizard for the caller's own sandbox (Q42
 * 42.16). Answers only: nothing goes to the gateway and the sandbox keeps its
 * name (decision 1A). The audit names the screen's fields, never the values.
 */
export function saveSetup(s: Services, ctx: CallContext, v: Setup): SetupAnswers {
  const p = ctx.principal;
  const fields = Object.keys(v).join(",");
  const deny = (err: AppError, reason: string): never => {
    s.audit.append({ ...auditActor(ctx), action: "onboarding.setup.save", outcome: "DENIED", detail: { reason, fields } });
    throw err;
  };
  if (!p.personas.includes("MOWN")) return deny(errors.forbidden("Only the owner of the sandbox can set it up."), "not_owner");
  const sandbox = s.onboarding.sandboxFor(p.sub);
  const current = s.onboarding.setupFor(p.sub);
  if (!sandbox || !current || !p.scope.tenantIds.includes(sandbox.tenantId)) {
    return deny(new AppError(409, "SETUP_NOT_AVAILABLE", "Nothing to set up here",
      "The setup questions are for a sandbox you created in this console."), "no_sandbox");
  }
  // Merge: a field not sent keeps its answer; an empty one clears it.
  const next: SetupAnswers = { state: v.complete ? "done" : current.state, needs: v.needs ? [...v.needs] : current.needs };
  for (const k of ["businessName", "country", "website", "description", "otherNeed"] as const) {
    const value = v[k] ?? current[k];
    if (value) next[k] = value;
  }
  const setupPath = v.setupPath ?? current.setupPath;
  if (setupPath) next.setupPath = setupPath;
  s.onboarding.rememberSetup(p.sub, next);
  s.audit.append({ ...auditActor(ctx), action: "onboarding.setup.save", outcome: "SUCCEEDED",
    detail: { tenantId: sandbox.tenantId, fields, state: next.state } });
  return next;
}
