import { useState } from "react";
import { ReauthDialog } from "../components/ActionDialogs";
import { ApiError } from "../services/http";

export function asApiError(e: unknown): ApiError {
  return e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Unexpected error");
}

/** A refused action in words. The console's problem text never holds a secret or a URL. */
export function Problem({ error }: { error?: ApiError }) {
  if (!error) return null;
  return <div className="banner" data-tone="strong" role="alert"><span><strong>{error.title}.</strong> {error.detail}</span></div>;
}

/**
 * Runs one user action: busy while it runs, its problem shown, and Zoiko iD's
 * "confirm it's you" when the console asks for step-up (STEP_UP_REQUIRED).
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [reauth, setReauth] = useState(false);
  const run = async <T,>(fn: () => Promise<T>, done?: (out: T) => void): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      done?.(await fn());
    } catch (e) {
      const err = asApiError(e);
      if (err.code === "STEP_UP_REQUIRED") setReauth(true);
      else setError(err);
    } finally {
      setBusy(false);
    }
  };
  const dialogs = reauth ? <ReauthDialog onClose={() => setReauth(false)} /> : null;
  return { busy, error, run, dialogs, clear: () => setError(undefined) };
}
