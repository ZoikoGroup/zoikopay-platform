import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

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

const LOGIN = (username = "", start = "") => `
<form id="kc-form-login" action="/login-actions/authenticate" method="post" data-zp-steps ${start ? `data-zp-start="${start}"` : ""}>
  <div data-zp-step="email">
    <label for="username">Email</label>
    <input id="username" name="username" type="text" autocomplete="username" value="${username}">
    <p data-zp-email-error id="zp-email-error" role="alert" hidden></p>
    <label for="zp-remember-email"><input id="zp-remember-email" type="checkbox"> Remember my email</label>
    <button type="button" data-zp-next>Continue</button>
  </div>
  <div data-zp-step="password">
    <p>Signing in as <strong data-zp-email-display></strong> <button type="button" data-zp-back>Use a different email</button></p>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password">
    <button type="button" data-zp-toggle-password="password" aria-label="Show password">Show</button>
    <button type="submit" id="kc-login">Sign in</button>
  </div>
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
const step = (name: string) => document.querySelector<HTMLElement>(`[data-zp-step="${name}"]`)!;
const type = (id: string, value: string) => fireEvent.input(document.getElementById(id)!, { target: { value } });

describe("sign in: email first, then password", () => {
  it("starts with the email step and hides the password step", () => {
    mount(LOGIN());
    expect(step("email").hidden).toBe(false);
    expect(step("password").hidden).toBe(true);
  });

  it("asks for an email before moving on, and says so in words", () => {
    mount(LOGIN());
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter your email or username.");
    expect(document.getElementById("username")).toHaveAttribute("aria-invalid", "true");
    expect(step("password").hidden).toBe(true);
  });

  it("moves to the password step, shows the email and focuses the password", () => {
    mount(LOGIN());
    type("username", "  merchant.ops@example.test ");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(step("email").hidden).toBe(true);
    expect(step("password").hidden).toBe(false);
    expect(document.querySelector("[data-zp-email-display]")).toHaveTextContent("merchant.ops@example.test");
    expect(document.activeElement).toBe(document.getElementById("password"));
  });

  it("moves on with Enter in the email field instead of submitting an empty password", () => {
    mount(LOGIN());
    type("username", "merchant.ops");
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    document.getElementById("username")!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(step("password").hidden).toBe(false);
  });

  it("goes back to change the email", () => {
    mount(LOGIN());
    type("username", "merchant.ops");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Use a different email" }));
    expect(step("email").hidden).toBe(false);
    expect(document.activeElement).toBe(document.getElementById("username"));
  });

  it("opens on the password step after a wrong password, with the email kept", () => {
    mount(LOGIN("merchant.ops", "password"));
    expect(step("password").hidden).toBe(false);
    expect(document.querySelector("[data-zp-email-display]")).toHaveTextContent("merchant.ops");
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

  it("fills a remembered email and starts on the password step", () => {
    localStorage.setItem("zp.remembered-email", "merchant.ops");
    mount(LOGIN());
    expect(document.getElementById("username")).toHaveValue("merchant.ops");
    expect(document.getElementById("zp-remember-email")).toBeChecked();
    expect(step("password").hidden).toBe(false);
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
    mount(LOGIN("merchant.ops", "password"));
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
    mount(LOGIN("merchant.ops", "password"));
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
