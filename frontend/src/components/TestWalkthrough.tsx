import { CircleCheck, Circle, RefreshCw } from "lucide-react";
import { Link } from "react-router";
import { Card } from "./Card";
import { ErrorState, Skeleton } from "./States";
import { useApi } from "../hooks/useApi";
import { useSession } from "../hooks/useSession";
import { api } from "../services/api";

/**
 * Dashboard → Test walkthrough: every Stripe-style area in order, with the
 * demo login that does each step. The server ticks a step once the console
 * holds a record someone made for it, so progress shows for every login.
 */
export function TestWalkthrough({ onClose }: { onClose?: () => void }) {
  const { me, can } = useSession();
  const res = useApi((s) => api.guide(s), "test-guide");
  const steps = res.data?.steps ?? [];
  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done);
  return (
    <Card className="test-walkthrough" title="Test walkthrough" eyebrow={res.data ? `${done} of ${steps.length} done · TEST` : "TEST"}
      actions={<>
        <button className="btn btn-sm" onClick={res.refetch}><RefreshCw size={13} aria-hidden="true" /> Refresh</button>
        {onClose && <button className="btn btn-sm" onClick={onClose}>Back to Dashboard</button>}
      </>}
      footer={res.data && <span className="subtle" style={{ fontSize: "var(--fs-xs)" }}>{res.data.notice}</span>}>
      {res.error ? <ErrorState error={res.error} onRetry={res.refetch} /> : !res.data ? <Skeleton height={240} /> : (
        <>
          <div className="walkthrough-bar" role="progressbar" aria-label="Walkthrough progress" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
            <span style={{ width: `${steps.length ? (done / steps.length) * 100 : 0}%` }} />
          </div>
          <ol className="walkthrough-steps">
            {steps.map((s, i) => {
              const mine = can(s.permission);
              return (
                <li key={s.key} data-done={s.done} data-next={s === next}>
                  <span className="walkthrough-icon" aria-hidden="true">{s.done ? <CircleCheck size={20} /> : <Circle size={20} />}</span>
                  <div>
                    <strong>{i + 1}. {s.title}</strong>{s.done && <span className="sr-only"> (done)</span>}
                    <small>{s.text}</small>
                    <small className="subtle">Sign in as <code>{s.login}</code>{me?.username === s.login ? " (you)" : ""}</small>
                  </div>
                  {mine ? <Link className={"btn btn-sm" + (s === next ? " btn-primary" : "")} to={s.to}>Open</Link>
                    : <span className="subtle walkthrough-other">Other login</span>}
                </li>
              );
            })}
          </ol>
          {!next && <p className="cc-panel-note">All done. Everything now works end to end with test data. See Reports → Balance Summary for the money.</p>}
        </>
      )}
    </Card>
  );
}
