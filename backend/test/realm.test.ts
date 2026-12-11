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

/** Every ISO 3166-1 alpha-2 code (249). */
const ISO_COUNTRIES = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT
MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG
UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(/\s+/);

it("lists all 249 ISO 3166-1 countries", () => expect(new Set(ISO_COUNTRIES).size).toBe(249));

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

  it("lets people register with their email and go straight in; the email is verified later from the dashboard (Q42)", () => {
    expect(realm).toMatchObject({ registrationAllowed: true, registrationEmailAsUsername: true, loginWithEmailAllowed: true, duplicateEmailsAllowed: false, verifyEmail: false });
  });

  it("lets the console send people back to the dashboard from Zoiko iD's pages", () => {
    expect(client("zoikopay-console")).toMatchObject({ baseUrl: "http://localhost:5173/" });
  });

  it("offers forgot password, and no long 'remember me' sessions (Q41)", () => {
    expect(realm).toMatchObject({ resetPasswordAllowed: true, rememberMe: false });
  });

  it("locks an account for a while after repeated wrong passwords", () => {
    expect(realm.bruteForceProtected).toBe(true);
    expect(realm.permanentLockout).toBe(false);
    expect(Number(realm.failureFactor)).toBeGreaterThan(0);
  });

  it("reads the mail server from the environment and never holds a password itself", () => {
    expect(realm.smtpServer).toEqual({
      host: "${ZP_KC_SMTP_HOST}", port: "${ZP_KC_SMTP_PORT}", from: "${ZP_KC_SMTP_FROM}", fromDisplayName: "Zoiko Pay (TEST)",
      auth: "${ZP_KC_SMTP_AUTH}", starttls: "${ZP_KC_SMTP_STARTTLS}", ssl: "false",
      user: "${ZP_KC_SMTP_USER}", password: "${ZP_KC_SMTP_PASSWORD}",
    });
  });

  it("shows no single sign-on button until a provider is configured", () => {
    expect((realm.identityProviders as unknown[] | undefined) ?? []).toEqual([]);
  });

  it("asks for email, full name, country and password: no username (Q42 reverses Q41 41.6)", () => {
    const providers = (realm.components as Record<string, { providerId: string; config: Record<string, string[]> }[]>)["org.keycloak.userprofile.UserProfileProvider"]!;
    const profile = JSON.parse(providers[0]!.config["kc.user.profile.config"]![0]!) as { attributes: { name: string; displayName?: string; required?: unknown }[] };
    const names = profile.attributes.map((a) => a.name);
    expect(names).toEqual(["username", "email", "firstName", "lastName", "country", "zp_account_origin"]);
    expect(profile.attributes.find((a) => a.name === "email")?.required).toBeTruthy();
    expect(profile.attributes.find((a) => a.name === "firstName")).toMatchObject({ displayName: "${fullName}" });
    expect(profile.attributes.find((a) => a.name === "firstName")?.required).toBeTruthy();
    expect(profile.attributes.find((a) => a.name === "lastName")?.required).toBeUndefined();
    const country = profile.attributes.find((a) => a.name === "country") as { required?: unknown; validations?: { options?: { options: string[] } } };
    expect(country.required).toBeTruthy();
    expect(country.validations?.options?.options).toEqual(ISO_COUNTRIES);
  });

  it("enables the verify-email and change-email actions the console starts (Keycloak 26 ships UPDATE_EMAIL disabled)", () => {
    const actions = (realm.requiredActions ?? []) as { alias: string; enabled: boolean }[];
    for (const alias of ["VERIFY_EMAIL", "UPDATE_EMAIL", "UPDATE_PASSWORD"]) expect(actions.find((a) => a.alias === alias)?.enabled, alias).toBe(true);
  });

  it("marks provisioned accounts with an attribute only an administrator can see or set (Q42 42.15)", () => {
    const providers = (realm.components as Record<string, { config: Record<string, string[]> }[]>)["org.keycloak.userprofile.UserProfileProvider"]!;
    const profile = JSON.parse(providers[0]!.config["kc.user.profile.config"]![0]!) as { attributes: { name: string; [k: string]: unknown }[] };
    expect(profile.attributes.find((a) => a.name === "zp_account_origin")).toMatchObject({
      permissions: { view: ["admin"], edit: ["admin"] }, validations: { options: { options: ["provisioned"] } } });
    for (const u of realm.users) expect((u.attributes as Record<string, string[]>).zp_account_origin, u.username).toEqual(["provisioned"]);
    const mappers = client("zoikopay-console")!.protocolMappers as { protocolMapper: string; config: Record<string, string> }[];
    expect(mappers.find((m) => m.config["user.attribute"] === "zp_account_origin")).toMatchObject({ protocolMapper: "oidc-usermodel-attribute-mapper",
      config: { "claim.name": "zp_account_origin", "id.token.claim": "true", "access.token.claim": "false" } });
  });

  it("gives every seeded user a country, so nobody is asked to update their profile at sign-in", () => {
    for (const u of realm.users) expect((u.attributes as Record<string, string[]> | undefined)?.country?.[0], u.username).toMatch(/^[A-Z]{2}$/);
  });

  it("puts the country in the console's ID token only, never in the gateway's access token", () => {
    const mappers = client("zoikopay-console")!.protocolMappers as { protocolMapper: string; config: Record<string, string> }[];
    const country = mappers.find((m) => m.config["user.attribute"] === "country");
    expect(country).toMatchObject({ protocolMapper: "oidc-usermodel-attribute-mapper",
      config: { "claim.name": "country", "id.token.claim": "true", "access.token.claim": "false", "jsonType.label": "String" } });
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
  it("passes the SMTP settings to Keycloak, falling back to the mail catcher when they are empty", () => {
    expect(compose).toContain("ZP_KC_SMTP_HOST: ${ZP_SMTP_HOST:-mailpit}");
    expect(compose).toContain("ZP_KC_SMTP_PORT: ${ZP_SMTP_PORT:-1025}");
    expect(compose).toContain("ZP_KC_SMTP_USER: ${ZP_SMTP_USER:-}");
    expect(compose).toContain("ZP_KC_SMTP_PASSWORD: ${ZP_SMTP_PASSWORD:-}");
    expect(compose).toContain("ZP_KC_SMTP_FROM: ${ZP_SMTP_FROM:-no-reply@zoikopay.example.test}");
    expect(compose).toContain("ZP_KC_SMTP_AUTH: ${ZP_SMTP_USER:+true}");
    expect(compose).toContain("ZP_KC_SMTP_STARTTLS: ${ZP_SMTP_HOST:+true}");
    const example = readFileSync(join(repo, "deploy", "compose", ".env.example"), "utf8");
    for (const name of ["ZP_SMTP_HOST", "ZP_SMTP_PORT", "ZP_SMTP_USER", "ZP_SMTP_PASSWORD", "ZP_SMTP_FROM"]) expect(example).toMatch(new RegExp(`^# ${name}=$`, "m"));
  });

  it("keeps the end-to-end check on the mail catcher even when real SMTP is set", () => {
    const script = readFileSync(join(repo, "scripts", "e2e-auth.sh"), "utf8");
    expect(script).toMatch(/export ZP_SMTP_HOST= ZP_SMTP_PORT= ZP_SMTP_USER= ZP_SMTP_PASSWORD= ZP_SMTP_FROM=/);
  });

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
  const pages = ["template.ftl", "login.ftl", "register.ftl", "login-reset-password.ftl", "login-update-password.ftl", "login-verify-email.ftl", "update-email.ftl", "info.ftl"];

  it("has every page the flows need, plus its styles, script, logo and texts", () => {
    for (const f of [...pages, "theme.properties", "messages/messages_en.properties", "resources/css/zoikopay.css", "resources/js/zoikopay.js", "resources/img/logo.svg"]) {
      expect(existsSync(join(themeDir, f)), f).toBe(true);
    }
    expect(theme("theme.properties")).toMatch(/^parent=base$/m);
  });

  it("uses Zoiko Pay's own name and logo, a card beside the campaign panel and a footer with copyright and privacy links", () => {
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

  it("signs in on one screen (the old console look), with show/hide, remember email and forgot password", () => {
    const html = theme("login.ftl");
    expect(html).toMatch(/id="username"[^>]*autocomplete="username"/);
    expect(html).toMatch(/id="password"[^>]*autocomplete="current-password"/);
    expect(html).toContain("data-zp-toggle-password");
    expect(html).toContain('id="zp-remember-email"');
    expect(html).toContain("url.loginResetCredentialsUrl");
    expect(html).toContain("url.registrationUrl");
    expect(html).toContain("data-zp-signin");
    expect(html).not.toContain("data-zp-step");
    expect(html).toMatch(/<#if realm.password && social.providers\?\? && social.providers\?has_content>/);
  });

  it("registers with email, full name, country and a password with a strength meter, and no username", () => {
    const html = theme("register.ftl");
    expect(html).toMatch(/<select[^>]*id="country"[^>]*name="country"[^>]*autocomplete="country-name"[^>]*required/);
    const listed = [...html.matchAll(/"([A-Z]{2})"/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...ISO_COUNTRIES].sort());
    const messages = theme("messages/messages_en.properties");
    for (const code of ISO_COUNTRIES) expect(messages, code).toMatch(new RegExp(`^zpCountry_${code}=.+$`, "m"));
    expect(html).toMatch(/id="email"[^>]*autocomplete="email"/);
    expect(html).toMatch(/id="firstName"[^>]*autocomplete="name"/);
    expect(html).toMatch(/id="password"[^>]*autocomplete="new-password"/);
    expect(html).toMatch(/id="password-confirm"[^>]*autocomplete="new-password"/);
    expect(html).toContain("data-zp-strength");
    expect(html).not.toMatch(/name="username"/);
  });

  it("verify your email: the address, Open Gmail for Gmail only, Resend, change your email and ✕ back to the dashboard", () => {
    const html = theme("login-verify-email.ftl");
    expect(html).toContain('id="kc-verify-email-form"');
    expect(html).toContain("data-zp-autosend");
    expect(html).toMatch(/ends_with\("@gmail\.com"\)/);
    expect(html).toContain('href="https://mail.google.com/"');
    expect(html).toContain('msg("zpOpenGmail")');
    expect(html).toContain('msg("zpResendEmail")');
    expect(html).toContain('name="cancel-aia"');
    expect(html).toMatch(/client\.baseUrl[^"]*change-email/);
  });

  it("change your email and 'Email verified' use the Zoiko Pay look", () => {
    expect(theme("update-email.ftl")).toMatch(/id="email"[^>]*autocomplete="email"/);
    expect(theme("update-email.ftl")).toContain('name="cancel-aia"');
    const info = theme("info.ftl");
    expect(info).toContain('msg("zpDone")');
    expect(theme("messages/messages_en.properties")).toMatch(/^emailVerifiedMessageHeader=Email verified$/m);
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
