import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthResultBanner, ChangePasswordButton } from "../components/AuthForms";
import { me, withSession } from "../test/fixtures";
import { LoginPage } from "./LoginPage";
import { NoAccessPage } from "./MiscPages";

/**
 * One sign-in page for everyone (OPEN_QUESTIONS Q41): the console starts the
 * sign-in and Zoiko iD's own page (the Zoiko Pay Keycloak theme) asks for the
 * email and password. The console never shows a password field.
 */
let submitted: HTMLFormElement[] = [];
beforeEach(() => {
  submitted = [];
  vi.spyOn(HTMLFormElement.prototype, "requestSubmit").mockImplementation(function (this: HTMLFormElement) { submitted.push(this); });
});
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState({}, "", "/"); });

const formOf = (button: HTMLElement) => button.closest("form")!;

describe("LoginPage (console side of the one sign-in page)", () => {
  it("has no password field: passwords are typed only on Zoiko iD's page", () => {
    window.history.replaceState({}, "", "/?auth_error=SIGN_IN_CANCELED");
    const { container } = render(<LoginPage />);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.querySelector('input[name="username"], input[name="password"]')).toBeNull();
  });

  it("starts sign-in and create account with same-origin POST forms", () => {
    window.history.replaceState({}, "", "/?auth_error=SIGN_IN_CANCELED");
    render(<LoginPage />);
    const signIn = formOf(screen.getByRole("button", { name: "Continue to sign in" }));
    expect(signIn).toHaveAttribute("method", "post");
    expect(signIn).toHaveAttribute("action", "/auth/signin");
    const create = formOf(screen.getByRole("button", { name: "Create account" }));
    expect(create).toHaveAttribute("method", "post");
    expect(create).toHaveAttribute("action", "/auth/register");
  });

  it("goes straight on to the sign-in page when there is nothing to explain", () => {
    render(<LoginPage />);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toHaveAttribute("action", "/auth/signin");
    expect(screen.getByRole("status")).toHaveTextContent(/Taking you to sign in/);
  });

  it("explains why sign-in stopped, does not redirect again, and clears the code from the address", () => {
    window.history.replaceState({}, "", "/?auth_error=SIGN_IN_CANCELED");
    render(<LoginPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(submitted).toHaveLength(0);
    expect(window.location.search).toBe("");
  });

  it.each([
    ["SIGN_IN_EXPIRED", /took too long/],
    ["SIGN_IN_FAILED", /could not be verified/],
    ["SOMETHING_ELSE", /could not be completed/],
  ])("explains %s in words", (code, text) => {
    window.history.replaceState({}, "", `/?auth_error=${code}`);
    render(<LoginPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(text);
    expect(submitted).toHaveLength(0);
  });

  it("retries a temporary sign-in outage once without changing other explanations", () => {
    window.history.replaceState({}, "", "/?auth_error=SIGN_IN_UNAVAILABLE");
    render(<LoginPage />);
    expect(screen.getByRole("alert")).toHaveTextContent(/temporarily unavailable/);
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toHaveAttribute("action", "/auth/signin");
  });

  it("says when the session expired instead of redirecting at once", () => {
    render(<LoginPage reason="SESSION_EXPIRED" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Your session expired. Sign in again.");
    expect(submitted).toHaveLength(0);
  });

  it("uses Zoiko Pay's logo, a centred card and a footer with copyright and privacy links", () => {
    render(<LoginPage reason="SESSION_EXPIRED" />);
    expect(screen.getByRole("img", { name: "Zoiko Pay" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveClass("zp-auth");
    const footer = screen.getByRole("contentinfo");
    expect(footer).toHaveTextContent(`© ${new Date().getFullYear()} Zoiko Pay`);
    expect(screen.getByRole("link", { name: "Privacy" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Terms" })).toBeInTheDocument();
  });
});

describe("NoAccessPage", () => {
  it("tells a new account it has no access yet, and how access is given (Q36 36.5, 36.10)", () => {
    render(withSession(<NoAccessPage />, me([], { hasAccess: false, personas: [], username: "new.person@example.test" })));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("You don't have access yet");
    expect(screen.getByText("new.person@example.test")).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent(/owner of your organisation invites you/);
    expect(screen.getByRole("main")).toHaveTextContent(/role request is approved/);
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
  });
});

describe("AuthResultBanner", () => {
  it("reports a failed step-up as an alert and clears the code from the address", () => {
    window.history.replaceState({}, "", "/payouts?view=queue&auth_error=STEP_UP_FAILED");
    render(<AuthResultBanner />);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not confirm it was you/);
    expect(window.location.pathname + window.location.search).toBe("/payouts?view=queue");
  });

  it("confirms a changed password politely, and can be dismissed", () => {
    window.history.replaceState({}, "", "/settings?auth_notice=PASSWORD_CHANGED");
    render(<AuthResultBanner />);
    expect(screen.getByRole("status")).toHaveTextContent("Your password was changed.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows nothing when there is nothing to report", () => {
    const { container } = render(<AuthResultBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ChangePasswordButton", () => {
  it("opens Zoiko iD's own password page and comes back to Settings", () => {
    render(<ChangePasswordButton />);
    const form = formOf(screen.getByRole("button", { name: "Change password" }));
    expect(form).toHaveAttribute("method", "post");
    expect(form).toHaveAttribute("action", "/auth/password");
    expect(form.querySelector('input[type="password"]')).toBeNull();
  });
});
