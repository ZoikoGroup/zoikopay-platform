import { ArrowRight, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AuthShell, takeQueryParam } from "../components/AuthForms";

/**
 * The console side of the one sign-in page (ADR 0008, OPEN_QUESTIONS Q41).
 *
 * Everyone, merchants and Zoiko staff alike, signs in on Zoiko iD's page (the
 * Zoiko Pay Keycloak theme): this page only starts it. With nothing to explain
 * it goes straight on; after a failed or cancelled attempt it says why and
 * waits, so there is never a redirect loop. What a person sees after signing in
 * depends only on their role, never on the page they used.
 */
const MESSAGES: Record<string, string> = {
  SIGN_IN_CANCELED: "Sign-in was cancelled.",
  SIGN_IN_EXPIRED: "Sign-in took too long. Start again.",
  SIGN_IN_FAILED: "Your sign-in could not be verified. Start again.",
  SIGN_IN_UNAVAILABLE: "Sign-in is temporarily unavailable. Try again in a few minutes.",
  SESSION_EXPIRED: "Your session expired. Sign in again.",
  RATE_LIMITED: "Too many attempts. Wait a minute and try again.",
};
const FALLBACK = "Sign-in could not be completed. Start again.";

/** Coming back with the browser's Back button must not bounce the user forward again. */
function cameBack(): boolean {
  const nav = typeof performance.getEntriesByType === "function" ? performance.getEntriesByType("navigation")[0] : undefined;
  return (nav as PerformanceNavigationTiming | undefined)?.type === "back_forward";
}

export function LoginPage({ reason }: { reason?: string }) {
  const [{ message, retryUnavailable }] = useState(() => {
    const code = takeQueryParam("auth_error");
    if (code) return { message: MESSAGES[code] ?? FALLBACK, retryUnavailable: code === "SIGN_IN_UNAVAILABLE" };
    if (reason === "SESSION_EXPIRED") return { message: MESSAGES.SESSION_EXPIRED, retryUnavailable: false };
    return { message: undefined, retryUnavailable: false };
  });
  const [auto] = useState(() => (!message || retryUnavailable) && !cameBack());
  const form = useRef<HTMLFormElement>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!auto || started.current) return;
    started.current = true;
    form.current?.requestSubmit();
  }, [auto]);

  return (
    <AuthShell labelledBy="zp-auth-title">
      <h1 id="zp-auth-title" className="zp-auth-title">Sign in to Zoiko Pay</h1>
      <p className="zp-auth-lead">One sign-in for merchants and Zoiko teams. Your role decides what you see.</p>
      {message && <div className="zp-auth-alert" role="alert">{message}</div>}
      {auto && (
        <p className="zp-auth-status" role="status">
          <LoaderCircle size={16} className="spin" aria-hidden="true" /> Taking you to sign in…
        </p>
      )}
      <form ref={form} method="post" action="/auth/signin">
        <button type="submit" className="btn btn-primary btn-lg zp-auth-button">
          Continue to sign in <ArrowRight size={16} aria-hidden="true" />
        </button>
      </form>
      <div className="zp-auth-divider"><span>New to Zoiko Pay?</span></div>
      <form method="post" action="/auth/register">
        <button type="submit" className="btn btn-lg zp-auth-button">Create account</button>
      </form>
      <p className="zp-auth-note">A new account has no access until the owner of your organisation invites you or a role request is approved.</p>
    </AuthShell>
  );
}
