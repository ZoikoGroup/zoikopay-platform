import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router";
import { PHONE_QUERY, useMediaQuery, useNow } from "../hooks/ui";
import { useSession } from "../hooks/useSession";
import { api } from "../services/api";
import { formatTime } from "../services/format";
import { ApiError } from "../services/http";
import type { ActionView, RecordView } from "../types/api";
import { Dialog } from "./Overlay";

/**
 * Step-up (02-02 §2.4): Zoiko iD asks for the password again on its own page
 * (ADR 0008, Q41), then brings the user back to this page. Sensitive actions
 * are then allowed for 5 minutes. The console never sees the password.
 */
export function ReauthDialog({ onClose }: { onClose: () => void }) {
  const location = useLocation();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      title="Confirm it's you"
      description="This action changes money or access. Zoiko iD will ask for your password again, then bring you back here to start the action again. The confirmation lasts 5 minutes."
      onClose={onClose}
      footer={
        <form method="post" action="/auth/reauth" className="row" style={{ gap: 8, justifyContent: "flex-end", width: "100%" }} onSubmit={() => setBusy(true)}>
          <input type="hidden" name="return_to" value={location.pathname + location.search} />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy} data-autofocus><KeyRound size={14} aria-hidden="true" /> Continue to Zoiko iD</button>
        </form>
      }
    />
  );
}

/** Confirms one action on one exact record version. The server re-checks every rule. */
export function ActionDialog({ screenId, record, action, onClose, onDone }: {
  screenId: string;
  record: RecordView;
  action: ActionView;
  onClose: () => void;
  onDone: (r: RecordView) => void;
}) {
  const { me } = useSession();
  const now = useNow(5_000);
  const phone = useMediaQuery(PHONE_QUERY);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError>();
  const [reauth, setReauth] = useState(false);
  const stepUpValid = !!me?.stepUpValidUntil && Date.parse(me.stepUpValidUntil) > now;
  const needsStepUp = action.stepUp && !stepUpValid;
  const reasonOk = !action.reasonRequired || reason.trim().length >= 10;
  const blockedOnPhone = action.stepUp && phone;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.act(screenId, record.id, action.name, { version: record.version, ...(reason.trim() ? { reason: reason.trim() } : {}) });
      onDone(r.data);
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, "UNKNOWN", "Unexpected error");
      if (err.code === "STEP_UP_REQUIRED") setReauth(true);
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (reauth) return <ReauthDialog onClose={() => setReauth(false)} />;

  return (
    <Dialog
      title={action.label}
      description={`${record.id} · version ${record.version}. ${action.source}.`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          {needsStepUp && !blockedOnPhone ? (
            <button className="btn btn-primary" onClick={() => setReauth(true)} data-autofocus><KeyRound size={14} aria-hidden="true" /> Confirm it's you to continue</button>
          ) : (
            <button className="btn btn-primary" disabled={blockedOnPhone || !confirmed || !reasonOk || busy} onClick={submit} data-autofocus>
              {busy ? "Submitting…" : action.label}
            </button>
          )}
        </>
      }
    >
      {blockedOnPhone ? (
        <div className="banner" data-tone="strong" role="alert">
          <span>Sensitive approvals are disabled at phone width because the two-person review context cannot be preserved. Use a larger screen.</span>
        </div>
      ) : (
        <>
          {action.stepUp && stepUpValid && me?.stepUpValidUntil && (
            <div className="banner" role="note"><KeyRound size={16} aria-hidden="true" /><span>Identity confirmed until {formatTime(me.stepUpValidUntil)}.</span></div>
          )}
          {action.reasonRequired && (
            <div className="field" data-invalid={reason.length > 0 && !reasonOk}>
              <label htmlFor="action-reason">Reason (required, at least 10 characters)</label>
              <textarea id="action-reason" className="textarea" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </div>
          )}
          <label className="checkbox">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
            <span>I reviewed this exact version{record.requestedByName ? `, raised by ${record.requestedByName},` : ""} and its evidence.</span>
          </label>
        </>
      )}
      {error && error.code !== "STEP_UP_REQUIRED" && (
        <div className="banner" data-tone="strong" role="alert">
          <span><strong>{error.title}.</strong> {error.detail}</span>
        </div>
      )}
    </Dialog>
  );
}
