import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The local Zoiko iD stand-in (Keycloak realm `zoikopay`) and its Zoiko Pay
 * login theme: one sign-in page for everyone (OPEN_QUESTIONS Q41, ADR 0008).
 */
const repo = join(import.meta.dirname, "..", "..");
const compose = readFileSync(join(repo, "deploy", "compose", "compose.yaml"), "utf8");
const realm = JSON.parse(readFileSync(join(repo, "deploy", "compose", "keycloak", "zoikopay-realm.json"), "utf8")) as Record<string, unknown> & {
  clients: { clientId: string; [k: string]: unknown }[];
  users: { username: string; [k: string]: unknown }[];
};
const themeDir = join(repo, "deploy", "compose", "keycloak", "themes", "zoikopay", "login");
const theme = (file: string) => readFileSync(join(themeDir, file), "utf8");
const client = (id: string) => realm.clients.find((c) => c.clientId === id);

describe("realm: one sign-in client", () => {
  it("has the console client and the gateway resource only; the account-admin service account is gone", () => {
    expect(realm.clients.map((c) => c.clientId).sort()).toEqual(["zoikopay-console", "zoikopay-gateway"]);
    expect(realm.users.some((u) => u.username.startsWith("service-account-"))).toBe(false);
  });

  it("signs in only with the authorization-code flow and PKCE: no password grant, no implicit flow", () => {
    const c = client("zoikopay-console")!;
    expect(c).toMatchObject({ standardFlowEnabled: true, directAccessGrantsEnabled: false, implicitFlowEnabled: false, publicClient: false });
    expect(c.redirectUris).toEqual(["http://localhost:5173/auth/callback"]);
    expect((c.attributes as Record<string, string>)["pkce.code.challenge.method"]).toBe("S256");
  });

  it("keeps the gateway audience on console tokens only (ADR 0007, Q36 36.18)", () => {
    const mappers = client("zoikopay-console")!.protocolMappers as { config: Record<string, string> }[];
    expect(mappers.some((m) => m.config["included.client.audience"] === "zoikopay-gateway")).toBe(true);
    expect(client("zoikopay-gateway")).toMatchObject({ standardFlowEnabled: false, directAccessGrantsEnabled: false });
  });
});

describe("realm: sign-in, create account, verify email, forgot password", () => {
  it("uses the Zoiko Pay login theme", () => {
    expect(realm.loginTheme).toBe("zoikopay");
  });

  it("lets people create an account with their email and verify it", () => {
    expect(realm).toMatchObject({ registrationAllowed: true, registrationEmailAsUsername: true, loginWithEmailAllowed: true, duplicateEmailsAllowed: false, verifyEmail: true });
  });

  it("offers forgot password, and no long 'remember me' sessions (Q41)", () => {
    expect(realm).toMatchObject({ resetPasswordAllowed: true, rememberMe: false });
  });

  it("locks an account for a while after repeated wrong passwords", () => {
    expect(realm.bruteForceProtected).toBe(true);
    expect(realm.permanentLockout).toBe(false);
    expect(Number(realm.failureFactor)).toBeGreaterThan(0);
  });

  it("sends email only to the local mail catcher", () => {
    expect(realm.smtpServer).toMatchObject({ host: "mailpit", port: "1025" });
  });

  it("shows no single sign-on button until a provider is configured", () => {
    expect((realm.identityProviders as unknown[] | undefined) ?? []).toEqual([]);
  });

  it("asks for email, full name and password only: no username, no country", () => {
    const providers = (realm.components as Record<string, { providerId: string; config: Record<string, string[]> }[]>)["org.keycloak.userprofile.UserProfileProvider"]!;
    const profile = JSON.parse(providers[0]!.config["kc.user.profile.config"]![0]!) as { attributes: { name: string; displayName?: string; required?: unknown }[] };
    const names = profile.attributes.map((a) => a.name);
    expect(names).toEqual(["username", "email", "firstName", "lastName"]);
    expect(profile.attributes.find((a) => a.name === "email")?.required).toBeTruthy();
    expect(profile.attributes.find((a) => a.name === "firstName")).toMatchObject({ displayName: "${fullName}" });
    expect(profile.attributes.find((a) => a.name === "firstName")?.required).toBeTruthy();
    expect(profile.attributes.find((a) => a.name === "lastName")?.required).toBeUndefined();
    expect(JSON.stringify(profile).toLowerCase()).not.toContain("country");
  });

  it("keeps the password policy the console showed before", () => {
    expect(realm.passwordPolicy).toBe("length(8) and upperCase(1) and lowerCase(1) and digits(1) and specialChars(1) and notUsername()");
  });

  it("records sign-in events in Keycloak (identity-provider side)", () => {
    expect(realm.eventsEnabled).toBe(true);
    expect(realm.enabledEventTypes).toEqual(expect.arrayContaining(["LOGIN", "LOGIN_ERROR", "REGISTER", "VERIFY_EMAIL", "SEND_RESET_PASSWORD", "UPDATE_PASSWORD", "LOGOUT"]));
  });
});

describe("local stack", () => {
  it("runs a mail catcher that sends nothing outside the machine", () => {
    expect(compose).toMatch(/mailpit:\s*\n\s*image: axllent\/mailpit:v1\.27\.10/);
    expect(compose).toMatch(/\$\{ZP_MAILPIT_PORT:-8025\}:8025/);
    expect(compose).not.toMatch(/:1025"/); // SMTP is not published to the host
  });

  it("mounts the Zoiko Pay theme into Keycloak read-only", () => {
    expect(compose).toContain("./keycloak/themes/zoikopay:/opt/keycloak/themes/zoikopay:ro");
  });
});

describe("Zoiko Pay login theme", () => {
  const pages = ["template.ftl", "login.ftl", "register.ftl", "login-reset-password.ftl", "login-update-password.ftl", "login-verify-email.ftl"];

  it("has every page the flows need, plus its styles, script, logo and texts", () => {
    for (const f of [...pages, "theme.properties", "messages/messages_en.properties", "resources/css/zoikopay.css", "resources/js/zoikopay.js", "resources/img/logo.svg"]) {
      expect(existsSync(join(themeDir, f)), f).toBe(true);
    }
    expect(theme("theme.properties")).toMatch(/^parent=base$/m);
  });

  it("uses Zoiko Pay's own name and logo, a centred card and a footer with copyright and privacy links", () => {
    const t = theme("template.ftl");
    expect(t).toMatch(/<html[^>]* lang="/);
    expect(t).toContain('alt="Zoiko Pay"');
    expect(t).toMatch(/class="zp-card"/);
    expect(t).toMatch(/&copy;|©/);
    expect(t).toMatch(/msg\("privacyLink"\)/);
    expect(t).toMatch(/msg\("termsLink"\)/);
  });

  it("never copies another company's name or wording", () => {
    const all = readdirSync(themeDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile() && !d.name.endsWith(".svg"))
      .map((d) => readFileSync(join(d.parentPath, d.name), "utf8")).join("\n");
    expect(all.toLowerCase()).not.toContain("stripe");
  });

  it("labels every field and sets autocomplete for password managers (WCAG 2.2 AA, 02-02 §2.4)", () => {
    for (const page of pages.filter((p) => p !== "template.ftl")) {
      const html = theme(page);
      for (const [, id] of html.matchAll(/<input[^>]*\bid="([^"]+)"[^>]*>/g)) {
        const input = html.match(new RegExp(`<input[^>]*\\bid="${id}"[^>]*>`))![0];
        if (/type="(hidden|submit)"/.test(input)) continue;
        expect(html, `${page}: label for ${id}`).toMatch(new RegExp(`<label[^>]*for="${id}"`));
        if (!/type="checkbox"/.test(input)) expect(input, `${page}: autocomplete on ${id}`).toMatch(/autocomplete="/);
      }
      expect(html, `${page}: no paste blocking`).not.toMatch(/onpaste|oncopy/i);
    }
  });

  it("signs in with email first, then password, with show/hide, remember email and forgot password", () => {
    const html = theme("login.ftl");
    expect(html).toMatch(/id="username"[^>]*autocomplete="username"/);
    expect(html).toMatch(/id="password"[^>]*autocomplete="current-password"/);
    expect(html).toContain("data-zp-toggle-password");
    expect(html).toContain('id="zp-remember-email"');
    expect(html).toContain("url.loginResetCredentialsUrl");
    expect(html).toContain("url.registrationUrl");
    expect(html).toContain("data-zp-step");
    expect(html).toMatch(/<#if realm.password && social.providers\?\? && social.providers\?has_content>/);
  });

  it("creates an account with email, full name and a password with a strength meter, and no username or country", () => {
    const html = theme("register.ftl");
    expect(html).toMatch(/id="email"[^>]*autocomplete="email"/);
    expect(html).toMatch(/id="firstName"[^>]*autocomplete="name"/);
    expect(html).toMatch(/id="password"[^>]*autocomplete="new-password"/);
    expect(html).toMatch(/id="password-confirm"[^>]*autocomplete="new-password"/);
    expect(html).toContain("data-zp-strength");
    expect(html).not.toMatch(/name="username"/);
    expect(html.toLowerCase()).not.toContain("country");
  });

  it("explains errors in words without saying whether an account exists", () => {
    const messages = theme("messages/messages_en.properties");
    expect(messages).toMatch(/^invalidUserMessage=Email or password is incorrect\.$/m);
    expect(messages).toMatch(/^invalidPasswordMessage=Email or password is incorrect\.$/m);
    expect(messages).toMatch(/^emailSentMessage=.*If an account exists/m);
  });

  it("never stores a password or token in the browser", () => {
    const js = theme("resources/js/zoikopay.js");
    expect(js).not.toMatch(/localStorage\.setItem\([^)]*password/i);
    expect(js).not.toMatch(/sessionStorage|document\.cookie|console\.log/);
  });
});
