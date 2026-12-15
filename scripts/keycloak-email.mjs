#!/usr/bin/env node
// Puts the local Keycloak's zoikopay realm on the email settings in
// deploy/compose/.env, through Keycloak's admin API, so accounts are kept
// (recreating the container would delete them).
//
//   node scripts/keycloak-email.mjs          set the realm's email from .env
//   node scripts/keycloak-email.mjs --test   also send a test verification email
//
// ZP_SMTP_HOST set in .env: that server (for example Gmail). Not set: the local
// mail catcher (Mailpit), as deploy/compose/compose.yaml does. The same rules as
// compose.yaml. Reads .env itself, so values a calling shell cleared (make
// e2e-auth) don't matter. Never prints the SMTP password.
//
// --test makes a short-lived account in the zoikopay realm with the sender's own
// address, asks Keycloak to send it the verification email, then deletes the
// account (so the link in that email does not work).
//
// LOCAL DEVELOPMENT ONLY.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = join(root, "deploy", "compose", ".env");
const REALM = "zoikopay";

/** KEY=VALUE lines; comments and blank lines skipped; one pair of surrounding quotes removed. */
function readEnv(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

const env = readEnv(envFile);
const val = (k) => (env[k] ?? "").trim();
const keycloak = `http://localhost:${val("ZP_KEYCLOAK_PORT") || "8180"}`;

// The same defaults as compose.yaml's keycloak service.
const host = val("ZP_SMTP_HOST");
const user = val("ZP_SMTP_USER");
const smtp = {
  host: host || "mailpit",
  port: val("ZP_SMTP_PORT") || "1025",
  from: val("ZP_SMTP_FROM") || "no-reply@zoikopay.example.test",
  fromDisplayName: "Zoiko Pay (TEST)",
  auth: user ? "true" : "false",
  starttls: host ? "true" : "false",
  ssl: "false",
  user,
  password: val("ZP_SMTP_PASSWORD"),
};
const mask = (email) => email.replace(/^(.).*?(@.*)$/, "$1***$2");

async function adminToken() {
  const tries = [...new Set([val("ZP_KEYCLOAK_ADMIN_PASSWORD"), "local-dev-only-admin"].filter(Boolean))];
  for (const password of tries) {
    const res = await fetch(`${keycloak}/realms/master/protocol/openid-connect/token`, {
      method: "POST", signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "admin", password }),
    }).catch(() => null);
    if (res?.ok) return (await res.json()).access_token;
  }
  throw new Error(`could not sign in to Keycloak's admin API at ${keycloak} (is the stack up?)`);
}

async function admin(token, method, path, body) {
  const res = await fetch(`${keycloak}/admin/realms/${REALM}${path}`, {
    method, signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  // A create answers 201 with the new resource in Location (no body).
  if (res.status === 201) return { location: res.headers.get("location") ?? "" };
  return res.status === 204 || res.headers.get("content-length") === "0" ? null : res.json().catch(() => null);
}

const token = await adminToken();
// A partial update: only the email settings change.
await admin(token, "PUT", "", { smtpServer: smtp });
const now = (await admin(token, "GET", "")).smtpServer ?? {};
console.log(`Keycloak realm ${REALM}: email via ${now.host}:${now.port} from ${mask(now.from ?? "")}, `
  + `auth ${now.auth || "false"}, starttls ${now.starttls || "false"}, password ${smtp.password ? "set" : "not set"}`
  + ` (${host ? "from deploy/compose/.env" : "Mailpit: no ZP_SMTP_HOST in deploy/compose/.env"})`);

if (process.argv.includes("--test")) {
  const to = smtp.from;
  // The realm uses the email as the username, so the account is found by the id Keycloak returns, not by name.
  // If an account with this address already exists, Keycloak refuses (409) and nothing is created.
  const made = await admin(token, "POST", "/users", { username: to, email: to, enabled: true, emailVerified: false, firstName: "Email check",
    attributes: { zp_account_origin: ["provisioned"] } });
  const id = made?.location?.split("/").pop();
  if (!id) throw new Error("the test account was not created");
  try {
    await admin(token, "PUT", `/users/${id}/send-verify-email`);
    console.log(`Test verification email sent to ${mask(to)} via ${smtp.host}. Its link won't work: the test account is removed now.`);
  } finally {
    await admin(token, "DELETE", `/users/${id}`);
  }
}
