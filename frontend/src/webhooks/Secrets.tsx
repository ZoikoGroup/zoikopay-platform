import { KeyRound, Send, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Card } from "../components/Card";
import { ErrorState, TableSkeleton } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";
import { useApi } from "../hooks/useApi";
import { formatDateTime } from "../services/format";
import { SecretOnce, TestResult } from "./AddEndpoint";
import { newKey, webhooks, type Delivery, type Endpoint } from "./api";
import { Problem, useAction } from "./shared";
import { secretWords } from "./words";

/**
 * Signing secret tab (Q45 45.3). A planned roll has three steps: a next
 * secret is made and shown once while the current one keeps signing; a test
 * event signed with the next secret must be acknowledged; then the next
 * secret takes over and the old one is retired. An emergency roll replaces the
 * secret at once, needs a reason and the password again.
 */
export function SecretsTab({ merchant, endpoint, canManage, onChanged }: { merchant: string; endpoint: Endpoint; canManage: boolean; onChanged: () => void }) {
  const keys = useApi((s) => webhooks.secrets(merchant, endpoint.id, s), `wh-secrets ${merchant} ${endpoint.id}`);
  const [shown, setShown] = useState<{ secret: string; label: string }>();
  const [test, setTest] = useState<Delivery>();
  const [reason, setReason] = useState("");
  const action = useAction();
  const list = keys.data?.data ?? [];
  const next = list.find((k) => k.state === "next");
  const active = list.find((k) => k.state === "active");
  const live = endpoint.status !== "revoked";
  const done = () => { keys.refetch(); onChanged(); };

  const startRoll = () => action.run(() => webhooks.roll(merchant, endpoint.id, { mode: "planned" }, newKey()), (r) => {
    if (r.data.secret) setShown({ secret: r.data.secret, label: "Next signing secret" });
    setTest(undefined);
    done();
  });
  const sendRollTest = (id: string) => action.run(async () => {
    const t = await webhooks.sendRollTest(merchant, endpoint.id, id, newKey());
    return webhooks.delivery(merchant, t.data.delivery_id);
  }, (d) => setTest(d.data));
  const emergency = () => action.run(() => webhooks.roll(merchant, endpoint.id, { mode: "emergency", reason: reason.trim() }, newKey()), (r) => {
    if (r.data.secret) setShown({ secret: r.data.secret, label: "New signing secret" });
    setReason("");
    done();
  });

  return (
    <div className="wh-tab">
      {action.dialogs}
      <Problem error={action.error} />
      {shown && <SecretOnce secret={shown.secret} label={shown.label} onStored={() => setShown(undefined)} />}
      <Card title="Signing secrets" flush>
        {keys.error ? <ErrorState error={keys.error} onRetry={keys.refetch} /> : !keys.data ? <TableSkeleton rows={2} /> : (
          <div className="table-wrap">
            <table className="table">
              <caption className="sr-only">Signing secrets</caption>
              <thead><tr><th scope="col">Key ID</th><th scope="col">State</th><th scope="col">Created</th><th scope="col">Detail</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {list.map((k) => {
                  const w = secretWords(k.state);
                  return (
                    <tr key={k.id}>
                      <td className="mono">{k.id}</td>
                      <td><StatusBadge status={w.key} label={w.label} /></td>
                      <td>{formatDateTime(k.created_at)}</td>
                      <td className="subtle">
                        {k.state === "next" && k.expires_at && `Expires ${formatDateTime(k.expires_at)} unless confirmed`}
                        {k.state === "active" && k.activated_at && `Signing since ${formatDateTime(k.activated_at)}`}
                        {k.state === "retired" && k.retired_at && `Retired ${formatDateTime(k.retired_at)}; never signs again`}
                        {k.state === "revoked" && k.revoked_at && `Revoked ${formatDateTime(k.revoked_at)}`}
                      </td>
                      <td>{canManage && live && k.state === "retired" && (
                        <button className="btn btn-sm" disabled={action.busy} onClick={() => { void action.run(() => webhooks.revoke(merchant, endpoint.id, k.id, newKey()), done); }}>Revoke</button>
                      )}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {canManage && live && keys.data && (
        <Card title="Roll the secret" eyebrow="Planned, in three steps">
          <ol className="wh-roll">
            <li data-done={!!next}>
              <strong>Make a next secret.</strong> It is shown once. {active && <>The current secret <span className="mono">{active.id}</span> keeps signing until you switch.</>}
              {!next && <div><button className="btn btn-sm" disabled={action.busy || !!shown} onClick={() => { void startRoll(); }}><KeyRound size={14} aria-hidden="true" /> Start a roll</button></div>}
            </li>
            <li data-done={test?.status === "acknowledged"}>
              <strong>Check your server accepts it.</strong> Install the next secret next to the current one, then send a test event signed with the next secret.
              {next && <div><button className="btn btn-sm" disabled={action.busy || !!shown} onClick={() => { void sendRollTest(next.id); }}><Send size={14} aria-hidden="true" /> Send test event with the next secret</button></div>}
              {test && <TestResult delivery={test} />}
            </li>
            <li>
              <strong>Switch.</strong> The next secret signs from now on and the old one is retired.
              {next && (
                <div className="row">
                  <button className="btn btn-primary btn-sm" disabled={action.busy || test?.status !== "acknowledged"} onClick={() => { void action.run(() => webhooks.activate(merchant, endpoint.id, next.id, newKey()), () => { setTest(undefined); done(); }); }}>Switch to the next secret</button>
                  <button className="btn btn-sm" disabled={action.busy} onClick={() => { void action.run(() => webhooks.revoke(merchant, endpoint.id, next.id, newKey()), () => { setTest(undefined); done(); }); }}>Cancel the roll</button>
                </div>
              )}
            </li>
          </ol>
        </Card>
      )}

      {canManage && live && (
        <Card title="Emergency roll" eyebrow="Needs your password again">
          <div className="wh-form">
            <p className="muted"><ShieldAlert size={14} aria-hidden="true" /> Use this if the secret may be known to someone else. The new secret signs at once and the current one stops working: deliveries fail until your server has the new secret.</p>
            <label className="field">
              <span className="label">Why (required)</span>
              <textarea className="input" maxLength={200} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </label>
            <div><button className="btn btn-sm" disabled={action.busy || !reason.trim() || !!shown} onClick={() => { void emergency(); }}>Replace the secret now</button></div>
          </div>
        </Card>
      )}
    </div>
  );
}
