import { RefreshCw, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { AuthShell } from "../components/AuthForms";
import { api } from "../services/api";
import { ApiError } from "../services/http";
import { NoAccessPage, signOut } from "./MiscPages";

/**
 * Signed in with no access yet (OPEN_QUESTIONS Q42). A person who created
 * their own account gets a TEST sandbox straight away; when that could not be
 * done, or they have none yet, they can create it here (one per person).
 * Everyone else (provisioned staff, invited people) keeps "You don't have
 * access yet": deny by default.
 */
const WHY: Record<string, string> = {
  RATE_LIMITED: "Too many sandboxes were created today. Try again later.",
  SANDBOX_UNAVAILABLE: "Zoiko Pay could not be reached just now. Try again in a moment.",
  SANDBOX_NOT_AVAILABLE: "A sandbox cannot be created for this account.",
};
const DEFAULT_WHY = "Something went wrong while we set up your TEST sandbox. Try again.";

export function SandboxGate({ onCreated }: { onCreated: () => void }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [state, setState] = useState<"loading" | "retry" | "no-access">("loading");
  const error = params.get("sandbox_error");
  const [why, setWhy] = useState<string | undefined>(() => (error ? WHY[error] ?? DEFAULT_WHY : undefined));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    api.onboarding(ctrl.signal)
      .then((r) => setState(r.data.canCreateSandbox ? "retry" : "no-access"))
      .catch((e: unknown) => { if ((e as Error).name !== "AbortError") setState("no-access"); });
    return () => ctrl.abort();
  }, []);

  const retry = async () => {
    setBusy(true);
    try {
      await api.createSandbox();
      void navigate("/", { replace: true });
      onCreated();
    } catch (err) {
      setWhy(err instanceof ApiError ? WHY[err.code] ?? err.detail ?? DEFAULT_WHY : DEFAULT_WHY);
      setBusy(false);
    }
  };

  if (state === "loading") return <div className="state" role="status">Loading…</div>;
  if (state === "no-access") return <NoAccessPage />;
  return (
    <AuthShell labelledBy="zp-sandbox-retry-title">
      <h1 id="zp-sandbox-retry-title" className="zp-auth-title">{why ? "We couldn't create your sandbox yet" : "Create your TEST sandbox"}</h1>
      {why && <p className="zp-auth-lead" role="status">{why}</p>}
      <p>Your account is ready. Your TEST sandbox is a safe place to try Zoiko Pay: no real money moves. You get one sandbox, with you as its owner.</p>
      <button type="button" className="btn btn-primary btn-lg zp-auth-button" onClick={() => void retry()} disabled={busy}>
        {why ? <RefreshCw size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
        {busy ? "Creating your sandbox…" : why ? "Try again" : "Create my sandbox"}
      </button>
      <button type="button" className="btn btn-lg zp-auth-button" onClick={() => void signOut()}>Sign out</button>
    </AuthShell>
  );
}
