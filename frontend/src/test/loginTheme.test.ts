import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The script of the Zoiko Pay login theme (Keycloak, deploy/compose/keycloak/
 * themes/zoikopay). It only improves the page: every form still works
 * without it, and it never stores a password or token.
 */
const script = readFileSync(join(__dirname, "../../../deploy/compose/keycloak/themes/zoikopay/login/resources/js/zoikopay.js"), "utf8");
type ZoikoPayLogin = { init: (root: ParentNode) => void };
const login = () => (window as unknown as { ZoikoPayLogin: ZoikoPayLogin }).ZoikoPayLogin;

beforeAll(() => { new Function(script).call(window); });
beforeEach(() => { localStorage.clear(); });
afterEach(() => { document.body.innerHTML = ""; });

const LOGIN = (username = "") => `
<form id="kc-form-login" action="/login-actions/authenticate" method="post" data-zp-signin>
  <label for="username">Work email or username</label>
  <input id="username" name="username" type="text" autocomplete="username" value="${username}">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="current-password">
  <button type="button" data-zp-toggle-password="password" aria-label="Show password">Show</button>
  <div data-zp-remember hidden><input id="zp-remember-email" type="checkbox"><label for="zp-remember-email">Remember email</label></div>
  <a href="/reset">Forgot password?</a>
  <button type="submit" id="kc-login">Log In</button>
</form>`;

const REGISTER = `
<form id="kc-register-form" action="/login-actions/registration" method="post">
  <label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="new-password" aria-describedby="zp-strength">
  <button type="button" data-zp-toggle-password="password" aria-label="Show password">Show</button>
  <div id="zp-strength" data-zp-strength="password">
    <div data-zp-strength-bar></div>
    <p data-zp-strength-text aria-live="polite"></p>
    <ul>
      <li data-zp-rule="length">At least 8 characters</li>
      <li data-zp-rule="upper">An upper-case letter</li>
      <li data-zp-rule="lower">A lower-case letter</li>
      <li data-zp-rule="digit">A number</li>
      <li data-zp-rule="symbol">A symbol</li>
    </ul>
  </div>
  <label for="password-confirm">Confirm password</label>
  <input id="password-confirm" name="password-confirm" type="password" autocomplete="new-password" data-zp-match="password">
  <p data-zp-match-message aria-live="polite"></p>
  <button type="submit">Create account</button>
</form>`;

function mount(html: string) {
  document.body.innerHTML = html;
  login().init(document);
}
const type = (id: string, value: string) => fireEvent.input(document.getElementById(id)!, { target: { value } });

describe("sign in: one screen, like the old console page", () => {
  it("shows the email and the password together", () => {
    mount(LOGIN());
    expect(document.getElementById("username")).toBeVisible();
    expect(document.getElementById("password")).toBeVisible();
    expect(screen.getByRole("button", { name: "Log In" })).toBeVisible();
  });

  it("shows Remember email only when the script runs (it needs browser storage)", () => {
    document.body.innerHTML = LOGIN();
    expect(document.querySelector<HTMLElement>("[data-zp-remember]")!.hidden).toBe(true);
    login().init(document);
    expect(document.querySelector<HTMLElement>("[data-zp-remember]")!.hidden).toBe(false);
  });

  it("keeps the email Keycloak sent back after a wrong password", () => {
    localStorage.setItem("zp.remembered-email", "someone.else@example.test");
    mount(LOGIN("merchant.ops"));
    expect(document.getElementById("username")).toHaveValue("merchant.ops");
  });
});

describe("remember my email", () => {
  it("remembers only the email, never the password", () => {
    mount(LOGIN());
    type("username", "merchant.ops");
    fireEvent.click(document.getElementById("zp-remember-email")!);
    type("password", "Secret#Pass1");
    fireEvent.submit(document.getElementById("kc-form-login")!);
    expect(localStorage.getItem("zp.remembered-email")).toBe("merchant.ops");
    expect(JSON.stringify({ ...localStorage })).not.toContain("Secret#Pass1");
  });

  it("forgets the email when the box is not ticked", () => {
    localStorage.setItem("zp.remembered-email", "old@example.test");
    mount(LOGIN());
    fireEvent.click(document.getElementById("zp-remember-email")!); // was ticked from storage: untick
    fireEvent.submit(document.getElementById("kc-form-login")!);
    expect(localStorage.getItem("zp.remembered-email")).toBeNull();
  });

  it("fills a remembered email and puts the cursor in the password", () => {
    localStorage.setItem("zp.remembered-email", "merchant.ops");
    mount(LOGIN());
    expect(document.getElementById("username")).toHaveValue("merchant.ops");
    expect(document.getElementById("zp-remember-email")).toBeChecked();
    expect(document.activeElement).toBe(document.getElementById("password"));
  });

  it("still signs in when browser storage is blocked", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    Object.defineProperty(window, "localStorage", { configurable: true, get: () => { throw new Error("blocked"); } });
    try {
      expect(() => mount(LOGIN())).not.toThrow();
      type("username", "merchant.ops");
      expect(() => fireEvent.submit(document.getElementById("kc-form-login")!)).not.toThrow();
    } finally {
      Object.defineProperty(window, "localStorage", original);
    }
  });
});

describe("show or hide the password", () => {
  it("switches between hidden and visible text and says which state it is in", () => {
    mount(LOGIN("merchant.ops"));
    const input = document.getElementById("password")!;
    const toggle = screen.getByRole("button", { name: "Show password" });
    fireEvent.click(toggle);
    expect(input).toHaveAttribute("type", "text");
    expect(toggle).toHaveAccessibleName("Hide password");
    fireEvent.click(toggle);
    expect(input).toHaveAttribute("type", "password");
    expect(toggle).toHaveAccessibleName("Show password");
  });

  it("hides the password again before the form is sent, so the browser does not keep it as text", () => {
    mount(LOGIN("merchant.ops"));
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    fireEvent.submit(document.getElementById("kc-form-login")!);
    expect(document.getElementById("password")).toHaveAttribute("type", "password");
  });
});

describe("create account: password strength", () => {
  it("rates the password as you type and ticks each rule", () => {
    mount(REGISTER);
    const text = () => document.querySelector("[data-zp-strength-text]")!.textContent;
    const ok = (rule: string) => document.querySelector(`[data-zp-rule="${rule}"]`)!.getAttribute("data-ok");
    type("password", "abc");
    expect(text()).toBe("Password strength: weak");
    expect(ok("lower")).toBe("true");
    expect(ok("upper")).toBe("false");
    type("password", "Abcdefg1");
    expect(text()).toBe("Password strength: fair");
    type("password", "Abcdefg1!");
    expect(text()).toBe("Password strength: good");
    type("password", "Longer#Passphrase24");
    expect(text()).toBe("Password strength: strong");
    expect(document.querySelector("[data-zp-strength]")).toHaveAttribute("data-level", "4");
  });

  it("says whether the two passwords match", () => {
    mount(REGISTER);
    type("password", "Abcdefg1!");
    type("password-confirm", "Abcdefg1?");
    expect(document.querySelector("[data-zp-match-message]")).toHaveTextContent("The passwords do not match.");
    type("password-confirm", "Abcdefg1!");
    expect(document.querySelector("[data-zp-match-message]")).toHaveTextContent("The passwords match.");
  });

  it("prevents sending the form twice", () => {
    mount(REGISTER);
    const form = document.getElementById("kc-register-form")!;
    fireEvent.submit(form);
    expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
    expect(form).toHaveAttribute("aria-busy", "true");
  });
});

/**
 * The pages themselves (FreeMarker): the look of the console sign-in page on
 * main before the Keycloak move (commit 7d73486), kept on today's flow.
 */
describe("sign-in pages look like the old console sign-in page", () => {
  const dir = join(__dirname, "../../../deploy/compose/keycloak/themes/zoikopay/login");
  const file = (name: string) => readFileSync(join(dir, name), "utf8");
  const messages = Object.fromEntries(file("messages/messages_en.properties").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const css = file("resources/css/zoikopay.css");
  const template = file("template.ftl");

  it("splits the screen: navy campaign panel with the office photo, card on the right", () => {
    expect(template).toMatch(/class="zp-art"/);
    expect(template).toMatch(/img\/logo-light\.svg/);
    expect(template).toMatch(/class="zp-card"/);
    expect(css).toMatch(/url\(["']?\.\.\/img\/login-office\.png/);
    expect(() => readFileSync(join(dir, "resources/img/login-office.png"))).not.toThrow();
  });

  it("has the old hero, four features and the payment evidence card", () => {
    expect(messages.zpHeroLine1).toBe("Payments you can prove,");
    expect(messages.zpHeroLine2).toBe("from checkout to bank.");
    for (const key of ["zpFeatureOrchestration", "zpFeatureReconciliation", "zpFeatureLedger", "zpFeatureJurisdiction"]) expect(template).toContain(`"${key}"`);
    expect(messages.zpFeatureReconciliation).toBe("Four-Way Reconciliation");
    expect(messages.zpEvidenceTitle).toBe("Payment Evidence");
    for (const key of ["zpStepAuthorized", "zpStepCaptured", "zpStepSettled", "zpStepReconciled"]) expect(template).toContain(`"${key}"`);
  });

  it("has Log in | Register tabs and no Change password tab", () => {
    expect(template).toMatch(/class="zp-tabs"/);
    expect(messages.zpTabLogin).toBe("Log in");
    expect(messages.zpTabRegister).toBe("Register");
    expect(template).not.toMatch(/change.?password/i);
    expect(file("login.ftl")).toMatch(/tabs="login"/);
    expect(file("register.ftl")).toMatch(/tabs="register"/);
  });

  it("uses the old sign-in wording", () => {
    expect(messages.zpSignInTitle).toBe("Welcome back!");
    expect(messages.zpSignInLead).toBe("Sign in to your Zoiko Pay workspace.");
    expect(messages.zpRememberEmail).toBe("Remember email");
    expect(messages.doForgotPassword).toBe("Forgot password?");
    expect(messages.doLogIn).toBe("Log In");
    expect(messages.noAccount).toBe("New to Zoiko Pay?");
    expect(messages.doRegister).toBe("Register");
    expect(messages.zpProtected).toBe("Protected sign-in \\u00b7 Access is verified for your role");
    expect(messages.zpSandboxNote).toBe("Sandbox workspace \\u00b7 Payment data after sign-in is TEST data.");
    expect(template).toContain('msg("zpFooterOps")');
  });

  it("keeps the sign-in form on one screen (no email-first step)", () => {
    expect(file("login.ftl")).not.toMatch(/data-zp-step/);
    expect(file("login.ftl")).toMatch(/data-zp-signin/);
  });

  it("hides the features and the evidence card on phones", () => {
    expect(css).toMatch(/@media \(max-width: 760px\)[\s\S]*\.zp-features[\s\S]*display: none/);
  });

  it("names no other payment company", () => {
    for (const name of ["template.ftl", "login.ftl", "register.ftl", "messages/messages_en.properties", "resources/css/zoikopay.css"]) expect(file(name)).not.toMatch(/stripe/i);
  });
});

describe("verify your email: sends the email as soon as the page opens", () => {
  it("presses the page's own Send button once, so the person sees 'we sent a link'", () => {
    document.body.innerHTML = `<form id="kc-verify-email-form" action="/login-actions/required-action" method="post" data-zp-autosend>
      <button type="submit">Send email</button></form>`;
    const form = document.getElementById("kc-verify-email-form") as HTMLFormElement;
    const sent = vi.fn((e: Event) => e.preventDefault());
    form.addEventListener("submit", sent);
    login().init(document);
    login().init(document);
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("does nothing once the email was sent (Resend is the person's choice)", () => {
    document.body.innerHTML = `<form id="kc-verify-email-form" action="/login-actions/required-action" method="post">
      <button type="submit">Resend email</button></form>`;
    const sent = vi.fn((e: Event) => e.preventDefault());
    document.getElementById("kc-verify-email-form")!.addEventListener("submit", sent);
    login().init(document);
    expect(sent).not.toHaveBeenCalled();
  });
});

/**
 * Verify your email, Change your email and "Email verified" (Q42, 2026-12-11):
 * a small top bar (✕ and the title), a centred heading, one sentence, and the
 * two buttons side by side. Zoiko Pay's own logo, colours and words.
 */
describe("email pages: compact layout with a top bar", () => {
  const dir = join(__dirname, "../../../deploy/compose/keycloak/themes/zoikopay/login");
  const file = (name: string) => readFileSync(join(dir, name), "utf8");
  const messages = Object.fromEntries(file("messages/messages_en.properties").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const template = file("template.ftl");
  const css = file("resources/css/zoikopay.css");
  const verify = file("login-verify-email.ftl");

  it("the template has a compact layout: top bar with ✕ and the title, then one centred column", () => {
    expect(template).toMatch(/layout="split"/);
    expect(template).toMatch(/<#if layout = "compact">/);
    expect(template).toMatch(/class="zp-topbar"/);
    expect(template).toMatch(/<#nested "close">/);
    expect(template).toMatch(/class="zp-topbar-title"/);
    expect(template).toMatch(/class="zp-compact"/);
    expect(css).toMatch(/\.zp-topbar\s*\{/);
    expect(css).toMatch(/\.zp-compact\s*\{/);
    expect(css).toMatch(/\.zp-actions--row\s*\{[^}]*flex-direction: row/);
  });

  it("Verify your email: ✕ leaves the action, one sentence with the address in bold and change your email as a link", () => {
    expect(verify).toMatch(/registrationLayout[^>]*layout="compact"/);
    expect(verify).toMatch(/<#elseif section = "close">[\s\S]*name="cancel-aia" value="true"[\s\S]*aria-label="\$\{msg\("zpClose"\)\}"/);
    expect(verify).toMatch(/<p class="zp-sentence">[^\n]*<strong class="zp-address">\$\{address\}<\/strong>[^\n]*<a class="zp-link" href="\$\{\(client\.baseUrl\)!'\/'\}change-email">\$\{msg\("zpChangeYourEmail"\)\}<\/a>/);
    expect(messages.zpClose).toBe("Close");
    expect(messages.zpChangeYourEmail).toBe("change your email");
    expect(messages.zpVerifySentence).toMatch(/^Select the link/);
  });

  it("Verify your email: Open Gmail filled and Resend email outlined, side by side", () => {
    expect(verify).toMatch(/class="zp-actions zp-actions--row"/);
    expect(verify).toMatch(/zp-button zp-button--primary" href="https:\/\/mail\.google\.com\/"/);
    expect(verify).toMatch(/<#if gmail>zp-button--secondary<#else>zp-button--primary<\/#if>/);
    // The ✕ replaces "Back to the dashboard"; the email is still sent once on load.
    expect(verify).not.toContain("zpBackToDashboard");
    expect(verify).toContain("data-zp-autosend");
  });

  it("Change your email and Email verified use the same layout", () => {
    for (const name of ["update-email.ftl", "info.ftl"]) {
      expect(file(name), name).toMatch(/registrationLayout[^>]*layout="compact"/);
      expect(file(name), name).toMatch(/<#elseif section = "close">/);
    }
    expect(file("update-email.ftl")).toMatch(/name="cancel-aia" value="true"[^>]*aria-label="\$\{msg\("zpClose"\)\}"/);
  });

  it("names no other payment company", () => {
    for (const name of ["login-verify-email.ftl", "update-email.ftl", "info.ftl"]) expect(file(name)).not.toMatch(/stripe/i);
  });
});
