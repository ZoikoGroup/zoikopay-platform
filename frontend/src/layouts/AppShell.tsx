import "../styles/onboarding.css";
import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation } from "react-router";
import { AuthResultBanner } from "../components/AuthForms";
import { SetupGuidePanel } from "../components/SetupGuidePanel";
import { SetupWizard } from "../components/SetupWizard";
import { useSession } from "../hooks/useSession";
import { useMediaQuery } from "../hooks/ui";
import { Sidebar } from "../navigation/Sidebar";
import { Header, ScopeBar } from "./Header";
import { DeveloperBar, SandboxBanner } from "./ShellExtras";

const COLLAPSE_KEY = "zp.console.sidebarCollapsed";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

export function AppShell() {
  const [collapsedPref, setCollapsedPref] = useState(readCollapsed);
  const tablet = useMediaQuery("(max-width: 1024px) and (min-width: 721px)");
  const phone = useMediaQuery("(max-width: 720px)");
  const { pathname, search } = useLocation();
  const { me } = useSession();
  const onboardingDialog = useRef<HTMLDialogElement>(null);
  // The phone drawer belongs to the page it was opened on, so navigating closes it.
  const [openedOn, setOpenedOn] = useState<string | null>(null);
  const mobileOpen = openedOn === pathname;
  const setMobileOpen = (open: boolean) => setOpenedOn(open ? pathname : null);
  const collapsed = tablet ? true : phone ? false : collapsedPref;

  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [pathname]);

  const toggle = () => {
    setCollapsedPref((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      } catch {
        // convenience only
      }
      return !c;
    });
  };

  const onboarding = pathname === '/merchants' && (new URLSearchParams(search).get('screen') ?? 'ZP-BRW-002') === 'ZP-BRW-002' && me?.personas.includes('MOWN');
  useEffect(() => {
    if (!onboarding) return;
    const dialog = onboardingDialog.current;
    const previousOverflow = document.body.style.overflow;
    dialog?.showModal();
    const focusHeading = () => {
      const heading = dialog?.querySelector<HTMLElement>('h1, h2');
      if (!heading) return false;
      heading.tabIndex = -1;
      heading.focus();
      return true;
    };
    const observer = new MutationObserver(() => { if (focusHeading()) observer.disconnect(); });
    if (!focusHeading() && dialog) observer.observe(dialog, { childList: true, subtree: true });
    document.body.style.overflow = "hidden";
    return () => {
      observer.disconnect();
      dialog?.close();
      document.body.style.overflow = previousOverflow;
    };
  }, [onboarding]);
  return (
    <div className="shell" data-collapsed={collapsed} data-mobile-open={mobileOpen} data-command-center={pathname === "/"}>
      <a className="skip-link" href="#main">Skip to content</a>
      <Sidebar collapsed={collapsed} onToggle={toggle} onNavigate={() => setMobileOpen(false)} />
      {phone && mobileOpen && <div className="mobile-scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
      <div className="shell-main">
        <SandboxBanner />
        <Header onOpenMenu={() => setMobileOpen(true)} />
        <ScopeBar />
        <main id="main" className="content" tabIndex={-1}>
          <AuthResultBanner />
          {!onboarding && <Outlet />}
        </main>
        <DeveloperBar />
      </div>
      {/* Setup guide at the bottom right, and the setup wizard over the dashboard after Register (Q42). */}
      {!onboarding && <><SetupGuidePanel /><SetupWizard /></>}
      {onboarding && <dialog ref={onboardingDialog} autoFocus tabIndex={-1} className="onboarding-dialog" aria-label="Business onboarding" onCancel={event => event.preventDefault()}>
        <div className="merchant-registration"><Outlet /></div>
      </dialog>}
    </div>
  );
}
