import { CheckCircle2, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Brand } from "./Brand";

/**
 * One sign-in page for everyone (ADR 0008, OPEN_QUESTIONS Q41). The console
 * only starts sign-in, step-up and password change with plain same-origin
 * POST forms; Zoiko iD's own page (the Zoiko Pay Keycloak theme) asks for the
 * email and password. No password field exists in the console.
 */

/** Logo top left, a white card centred on a soft gradient, and a footer. Same look as the Keycloak theme. */
export function AuthShell({ children, labelledBy }: { children: ReactNode; labelledBy: string }) {
  return (
    <div className="zp-auth-page">
      <header className="zp-auth-header">
        <Brand />
        <span className="zp-auth-env" title="Local test environment. No real money moves.">TEST</span>
      </header>
      <main className="zp-auth" aria-labelledby={labelledBy}>
        <div className="zp-auth-card">{children}</div>
      </main>
      <footer className="zp-auth-footer">
        <p>© {new Date().getFullYear()} Zoiko Pay</p>
        {/* Placeholders until Legal publishes the pages (Q41). */}
        <p className="zp-auth-legal">
          <a href="#privacy">Privacy</a>
          <a href="#terms">Terms</a>
        </p>
      </footer>
    </div>
  );
}

/** Reads one query parameter and removes it from the address bar, keeping everything else. */
export function takeQueryParam(name: string): string | undefined {
  const url = new URL(window.location.href);
  const value = url.searchParams.get(name) ?? undefined;
  if (value === undefined) return undefined;
  url.searchParams.delete(name);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  return value;
}

const RESULT_ERRORS: Record<string, string> = {
  STEP_UP_FAILED: "We could not confirm it was you, so nothing was changed. Try again.",
  STEP_UP_CANCELED: "Confirmation was cancelled, so nothing was changed.",
  PASSWORD_CHANGE_CANCELED: "Your password was not changed.",
  PASSWORD_CHANGE_FAILED: "Your password could not be changed. Try again.",
  SIGN_IN_EXPIRED: "That took too long, so nothing was changed. Try again.",
  SESSION_EXPIRED: "Your session expired. Sign in again.",
  EMAIL_VERIFY_FAILED: "Your email could not be verified. Try again.",
  EMAIL_CHANGE_FAILED: "Your email could not be changed. Try again.",
};
const RESULT_NOTICES: Record<string, string> = {
  PASSWORD_CHANGED: "Your password was changed.",
  EMAIL_CHANGED: "Your email was changed. Verify the new address to verify your business.",
};

type Result = { tone: "error" | "notice"; text: string };

function readResult(): Result | undefined {
  const error = new URL(window.location.href).searchParams.get("auth_error");
  if (error) return { tone: "error", text: RESULT_ERRORS[error] ?? "That could not be completed. Try again." };
  const notice = new URL(window.location.href).searchParams.get("auth_notice");
  if (notice && RESULT_NOTICES[notice]) return { tone: "notice", text: RESULT_NOTICES[notice] };
  return undefined;
}

/**
 * After step-up or password change, Zoiko iD sends the user back with a code
 * in the address (?auth_error= or ?auth_notice=). Shows it in words once and
 * removes it from the address.
 */
export function AuthResultBanner() {
  const [result, setResult] = useState(readResult);
  useEffect(() => {
    takeQueryParam("auth_error");
    takeQueryParam("auth_notice");
  }, []);
  if (!result) return null;
  return (
    <div className="banner zp-auth-result" data-tone={result.tone === "error" ? "strong" : undefined} role={result.tone === "error" ? "alert" : "status"}>
      {result.tone === "notice" && <CheckCircle2 size={16} aria-hidden="true" />}
      <span>{result.text}</span>
      <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setResult(undefined)}><X size={14} aria-hidden="true" /></button>
    </div>
  );
}

/** Opens Zoiko iD's own change-password page for the signed-in user; it returns to Settings. */
export function ChangePasswordButton() {
  return (
    <form method="post" action="/auth/password">
      <button type="submit" className="btn">Change password</button>
    </form>
  );
}
