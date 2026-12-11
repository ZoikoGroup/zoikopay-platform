import { ArrowLeft } from "lucide-react";
import { useEffect, useId, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Brand } from "./Brand";

/**
 * One look for every setup screen (the setup wizard after Register and the
 * questions behind each "Verify your business" card; Q42): a large white
 * panel over the blurred dashboard, the Zoiko Pay logo top left, a thin
 * progress bar top right, one narrow centred column with one or two fields,
 * a heading whose first sentence is bold and the rest grey, and Back bottom
 * left, Skip and Continue bottom right.
 */
export interface SetupPanelProps {
  /** The bold first sentence of the heading. */
  title: string;
  /** Grey text after it, in the same heading. */
  lead?: string;
  /** 0 to 1. */
  progress: number;
  progressLabel: string;
  children?: ReactNode;
  problems?: string[];
  onBack?: () => void;
  onSkip?: () => void;
  /** Continue submits the panel's form, so Enter in a field continues too. */
  onContinue?: () => void;
  continueLabel?: string;
  busy?: boolean;
  /** Replaces Skip and Continue, for example on the last screen. */
  actions?: ReactNode;
  /** A wider column for cards and pictures. */
  wide?: boolean;
  /** Changes with each screen, so focus moves to the new heading. */
  screenKey?: string;
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function SetupPanel(p: SetupPanelProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const sheet = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const screen = p.screenKey ?? p.title;

  // A new screen: read its heading first.
  useEffect(() => {
    heading.current?.focus();
  }, [screen]);

  // The dashboard behind does not scroll while the panel is open.
  useEffect(() => {
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = before;
    };
  }, []);

  // Keyboard focus stays inside the panel.
  const keepFocus = (e: KeyboardEvent) => {
    if (e.key !== "Tab" || !sheet.current) return;
    const items = [...sheet.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === heading.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!p.busy) p.onContinue?.();
  };
  const percent = Math.round(Math.min(1, Math.max(0, p.progress)) * 100);

  return (
    <div className="zp-setup-overlay">
      <section ref={sheet} className="zp-setup-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={keepFocus}>
        <header className="zp-setup-top">
          <Brand />
          <div className="zp-setup-progress" role="progressbar" aria-label={p.progressLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <span style={{ width: `${percent}%` }} />
          </div>
        </header>
        <form className="zp-setup-col" data-wide={p.wide === true} onSubmit={submit} noValidate>
          <h1 id={titleId} ref={heading} tabIndex={-1} className="zp-setup-title">
            <strong>{p.title}</strong>
            {p.lead && <> <span className="zp-setup-lead">{p.lead}</span></>}
          </h1>
          {p.problems && p.problems.length > 0 && (
            <div className="zp-setup-alert" role="alert"><ul>{p.problems.map((x) => <li key={x}>{x}</li>)}</ul></div>
          )}
          <div className="zp-setup-fields">{p.children}</div>
          <footer className="zp-setup-foot">
            {p.onBack
              ? <button type="button" className="btn btn-ghost zp-setup-back" onClick={p.onBack} disabled={p.busy}><ArrowLeft size={15} aria-hidden="true" />Back</button>
              : <span />}
            <div className="zp-setup-foot-right">
              {p.actions ?? (
                <>
                  {p.onSkip && <button type="button" className="btn btn-ghost" onClick={p.onSkip} disabled={p.busy}>Skip</button>}
                  {p.onContinue && <button type="submit" className="btn btn-primary" disabled={p.busy}>{p.busy ? "Saving…" : p.continueLabel ?? "Continue"}</button>}
                </>
              )}
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}
