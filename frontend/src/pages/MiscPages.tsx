import { Link } from "react-router";
import { AuthShell } from "../components/AuthForms";
import { PageHead } from "../components/Card";
import { NoPermission } from "../components/States";
import { useSession } from "../hooks/useSession";
import { api } from "../services/api";

export async function signOut() {
  await api.logout().catch(() => null);
  window.location.assign("/");
}

/**
 * Signed in, but no grant yet: deny by default. A new account gets no access
 * until an owner invites the person or a role request is approved
 * (OPEN_QUESTIONS Q36, 36.5 and 36.10).
 */
export function NoAccessPage() {
  const { me } = useSession();
  return (
    <AuthShell labelledBy="zp-no-access-title">
      <h1 id="zp-no-access-title" className="zp-auth-title">You don't have access yet</h1>
      <p className="zp-auth-lead">
        You are signed in as <strong className="zp-auth-user">{me?.username}</strong>
      </p>
      <p>Your account works, but it is not linked to any organisation or role, so there is nothing to show yet.</p>
      <ul className="zp-auth-list">
        <li>Access starts when the owner of your organisation invites you, or</li>
        <li>when your role request is approved.</li>
      </ul>
      <p className="zp-auth-note">Then sign in again to see your workspace.</p>
      <button type="button" className="btn btn-lg zp-auth-button" onClick={signOut}>Sign out</button>
    </AuthShell>
  );
}

export function NotFoundPage() {
  return (
    <>
      <PageHead title="Page not found" description="This address does not match any console screen." />
      <Link to="/" className="btn">Back to dashboard</Link>
    </>
  );
}

export function ForbiddenRoute({ title, requiredPermission }: { title?: string; requiredPermission?: string }) {
  return (
    <>
      <PageHead
        title={title ?? "Not available"}
        description={title ? "Restricted access — additional authorization is required for this module." : undefined}
      />
      <div className="card">
        <NoPermission>
          {requiredPermission
            ? `Your role does not include ${requiredPermission} access for this module. Backend authorization and tenant scope remain enforced.`
            : undefined}
        </NoPermission>
      </div>
    </>
  );
}
