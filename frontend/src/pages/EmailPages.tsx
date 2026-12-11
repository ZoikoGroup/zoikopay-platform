import { CircleCheck, Mail, X } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { Skeleton } from "../components/States";
import { useApi } from "../hooks/useApi";
import { api } from "../services/api";

/**
 * "Email verified" and "Change your email" (OPEN_QUESTIONS Q42). The email
 * itself is verified and changed on Zoiko iD's own pages; these are where
 * the console sends people to and from them. Same look as Zoiko iD's email
 * pages (decision 7A): a small top bar with ✕ and the title, then a centred
 * heading, one sentence and the buttons side by side.
 */
function EmailScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="zp-email-wrap">
      <header className="zp-email-top">
        <Link to="/" className="zp-email-close" aria-label="Close"><X size={18} aria-hidden="true" /></Link>
        <span>{title}</span>
      </header>
      <section className="zp-email-page" aria-labelledby="zp-email-title">{children}</section>
    </div>
  );
}

export function EmailVerifiedPage() {
  const status = useApi((signal) => api.onboarding(signal), "onboarding-email");
  const o = status.data;
  if (!o) return <div className="zp-email-wrap"><Skeleton height={160} /></div>;
  if (!o.emailVerified) {
    return (
      <EmailScreen title="Verify your email">
        <Mail size={36} aria-hidden="true" className="zp-email-icon" />
        <h1 id="zp-email-title">Verify your email</h1>
        <p>Your email is not verified yet. Select the link in the email we sent to <strong>{o.email}</strong>.</p>
        <div className="zp-email-actions">
          <form method="post" action="/auth/verify-email"><button type="submit" className="btn btn-primary">Verify your email</button></form>
          <Link className="btn" to="/">Back to the dashboard</Link>
        </div>
      </EmailScreen>
    );
  }
  return (
    <EmailScreen title="Email verified">
      <CircleCheck size={40} aria-hidden="true" className="zp-email-icon" data-ok="true" />
      <h1 id="zp-email-title">Email verified</h1>
      <p>Thanks for verifying <strong>{o.email}</strong></p>
      <p className="subtle">You can now verify your business in your TEST sandbox.</p>
      <div className="zp-email-actions">
        <Link className="btn btn-primary" to="/">Done</Link>
      </div>
    </EmailScreen>
  );
}

export function ChangeEmailPage() {
  return (
    <EmailScreen title="Change your email">
      <Mail size={36} aria-hidden="true" className="zp-email-icon" />
      <h1 id="zp-email-title">Change your email</h1>
      <p>You will enter the new address on the Zoiko Pay sign-in page. We then ask you to verify it before you verify your business.</p>
      <div className="zp-email-actions">
        <form method="post" action="/auth/change-email"><button type="submit" className="btn btn-primary">Continue</button></form>
        <Link className="btn" to="/">Cancel</Link>
      </div>
    </EmailScreen>
  );
}
