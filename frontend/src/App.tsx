import { lazy, Suspense, useEffect, useState } from "react";
import { BrowserRouter, createBrowserRouter, Navigate, RouterProvider, type RouteObject } from "react-router";
import { ErrorState } from "./components/States";
import { useSession } from "./hooks/useSession";
import { AppShell } from "./layouts/AppShell";
import { isVisible, NAV, type NavItem, visibleNav } from "./navigation/navConfig";
import { LoginPage } from "./pages/LoginPage";
import { ForbiddenRoute, NotFoundPage } from "./pages/MiscPages";
import { ChangeEmailPage, EmailVerifiedPage } from "./pages/EmailPages";
import { SandboxGate } from "./pages/SandboxGate";
import { VerifyBusinessPage } from "./pages/VerifyBusinessPage";
import { OverviewPage } from "./pages/OverviewPage";
import { UNAUTHENTICATED_EVENT } from "./services/http";
import { PlatformPage } from "./pages/PlatformPage";
import { PaymentIntegrationPage } from "./pages/PaymentIntegrationPage";

const AreaPage = lazy(() => import("./pages/AreaPage").then((module) => ({ default: module.AreaPage })));

/**
 * Shows an area only to roles that may see it; the server decides who that is.
 * A role without Overview (Super Admin, whose default dashboard is the Super
 * Admin page, 03-05 §10.1) lands on its first permitted area instead.
 */
function Area({ item }: { item: NavItem }) {
  const { me } = useSession();
  if (me && item.key === "overview" && !isVisible(item, me)) {
    const home = visibleNav(me)[0];
    if (home) return <Navigate to={home.path} replace />;
  }
  if (!me || !isVisible(item, me)) return <ForbiddenRoute title={item.label} requiredPermission={item.permission} />;
  return item.key === "overview" ? <OverviewPage /> : <Suspense fallback={<div className="state" role="status">Loading workspace…</div>}><AreaPage key={item.key} item={item} /></Suspense>;
}

function SuperAdminArea() {
  const { me } = useSession();
  if (!me?.permissions.includes("area.platform")) return <ForbiddenRoute title="Super Admin" requiredPermission="area.platform" />;
  return <PlatformPage />;
}

function PaymentIntegrationArea() {
  const { me } = useSession();
  if (!me?.permissions.includes("area.developers")) return <ForbiddenRoute title="Payment Integration" requiredPermission="area.developers" />;
  return <PaymentIntegrationPage />;
}

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <AppShell />,
    children: [
      ...NAV.filter((item) => item.key !== "platform").map((item) => (item.path === "/" ? { index: true, element: <Area item={item} /> } : { path: item.path.slice(1), element: <Area item={item} /> })),
      { path: "platform", element: <SuperAdminArea /> },
      { path: "integrations", element: <PaymentIntegrationArea /> },
      // "Verify your business" for the sandbox made at Register, and the email pages around
      // Zoiko iD's own verify and change-email pages (Q42). The server checks who may submit.
      { path: "verify", element: <VerifyBusinessPage /> },
      { path: "email-verified", element: <EmailVerifiedPage /> },
      { path: "change-email", element: <ChangeEmailPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

const router = createBrowserRouter(routes);

/**
 * Signed out: the console side of the one sign-in page (ADR 0008, Q41).
 * Signed in: the workspace the person's role allows. With no access yet:
 * Try again for someone whose TEST sandbox could not be made at Register
 * (Q42), or "no access yet" for someone waiting for an invitation.
 */
export function App() {
  const { status, me, error, refresh } = useSession();
  const [reason, setReason] = useState<string>();
  useEffect(() => {
    const on = (e: Event) => setReason((e as CustomEvent<string>).detail);
    window.addEventListener(UNAUTHENTICATED_EVENT, on);
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, on);
  }, []);

  if (status === "loading") {
    return <div style={{ minHeight: "100%", display: "grid", placeItems: "center" }} role="status" aria-label="Loading console"><div className="skeleton" style={{ width: 160, height: 6 }} /></div>;
  }
  if (status === "signed-out") return <LoginPage reason={reason} />;
  if (status === "error" && error) {
    return <main style={{ minHeight: "100%", display: "grid", placeItems: "center" }}><div className="card" style={{ width: "min(520px, 100%)" }}><ErrorState error={error} onRetry={refresh} /></div></main>;
  }
  if (!me?.hasAccess) return <BrowserRouter><SandboxGate onCreated={refresh} /></BrowserRouter>;
  return <RouterProvider router={router} />;
}
