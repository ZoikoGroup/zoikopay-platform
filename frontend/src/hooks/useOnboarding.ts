import { useEffect, useState } from "react";
import { api } from "../services/api";
import { useApi } from "./useApi";

const CHANGED = "zp:onboarding-changed";

/** Tells every view of the onboarding status to load it again, for example after the setup wizard is finished. */
export function onboardingChanged(): void {
  window.dispatchEvent(new Event(CHANGED));
}

/**
 * The signed-in person's sandbox, setup answers and verification state
 * (OPEN_QUESTIONS Q42). With `enabled` false nothing is loaded, so people who
 * are not a sandbox owner never ask for it.
 */
export function useOnboarding(enabled = true) {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const on = () => setVersion((v) => v + 1);
    window.addEventListener(CHANGED, on);
    return () => window.removeEventListener(CHANGED, on);
  }, []);
  return useApi(enabled ? (signal) => api.onboarding(signal) : null, `onboarding-${version}`);
}
