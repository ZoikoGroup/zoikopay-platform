// Authentication end-to-end check against the REAL local stack: Keycloak
// realm "zoikopay", the Go gateway (8080) reading merchant.memberships and
// writing governance.audit_events in Postgres, the console backend (4000) and
// the frontend server (5173, proxying /api and /auth).
//
// Run it from a clean stack with `make e2e-auth` (repo root), which starts and
// stops everything and passes the log directory. `npm run test:e2e` runs the
// same checks against servers you started yourself; the log checks then SKIP.
//
// SYNTHETIC DATA ONLY: the local realm's fictional users, the local seed
// (scripts/seed-local.sql) and tokens minted here. Refuses any non-local URL.
// It changes the local realm for a few seconds (a short token lifespan, extra
// claims and roles) and puts every change back. Tokens are never printed.
//
// Sign-in works like a browser (ADR 0008, OPEN_QUESTIONS Q41): the console
// redirects to the Zoiko Pay login page (Keycloak theme), the script fills in
// that page's form, and Keycloak redirects back to the console with a one-time
// code. No password grant exists any more. Verify-email and forgot-password
// messages are read from the local mail catcher (Mailpit).

import { createHash, createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
const CONSOLE = env.E2E_CONSOLE_URL ?? "http://localhost:5173";
const GATEWAY = env.E2E_GATEWAY_URL ?? "http://localhost:8080";
const KEYCLOAK = env.E2E_KEYCLOAK_URL ?? "http://localhost:8180";
const MAILPIT = env.E2E_MAILPIT_URL ?? "http://localhost:8025";
const ISSUER = `${KEYCLOAK}/realms/zoikopay`;
const PASSWORD = env.E2E_PASSWORD ?? "Zoiko@123"; // local realm users only
const CONSOLE_CLIENT = { id: "zoikopay-console", secret: env.OIDC_CLIENT_SECRET ?? "local-dev-only-console-secret" };
const CALLBACK = `${CONSOLE}/auth/callback`;
// A client that is not the console: its tokens lack the gateway audience.
const SERVICE_CLIENT = { id: "zoikopay-gateway", secret: env.E2E_GATEWAY_CLIENT_SECRET ?? "local-dev-only-gateway-secret" };
const KEYCLOAK_ADMIN_PASSWORD = env.ZP_KEYCLOAK_ADMIN_PASSWORD ?? "local-dev-only-admin";
const LOG_DIR = env.E2E_LOG_DIR; // set by scripts/e2e-auth.sh
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPOSE = ["compose", "-f", join(REPO, "deploy", "compose", "compose.yaml")];
// Synthetic passwords for accounts this run creates (local realm only); the logs must not contain them.
const NEW_PASSWORDS = { first: "First#Pass1", second: "Second#Pass2", reset: "Third#Pass3", member: "Member#Pass1" };

for (const u of [CONSOLE, GATEWAY, KEYCLOAK, MAILPIT]) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(u).hostname)) throw new Error(`refusing non-local URL ${u}: synthetic local stack only`);
}

// Same IDs as backend/src/database/fixtures.ts and scripts/seed-local.sql.
const T = { northwind: "ten_019a0000000170008000000000000001", alder: "ten_019a0000000270008000000000000002" };
const M = {
  northwindUk: "mer_019a0000010170008000000000000101", northwindEu: "mer_019a0000010270008000000000000102",
  alderBooks: "mer_019a0000020170008000000000000201", alderTravel: "mer_019a0000020270008000000000000202",
  unknown: "mer_019a0000099970008000000000000999",
};
const sub = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SUB = { superAdmin: sub(1), support: sub(6), owner: sub(10), ops: sub(11), viewer: sub(12), finance: sub(14), dev: sub(15), ownerB: sub(19) };

// --- reporting ---------------------------------------------------------------
let failures = 0;
let passes = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) passes++; else failures++;
}
const skip = (name, why) => console.log(`SKIP ${name}  (${why})`);
const section = (title) => console.log(`\n== ${title}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));

/** Every token obtained or forged in this run; the logs and the audit table must contain none of them. */
const secrets = new Set();
const keep = (t) => { if (t) secrets.add(t); return t; };

// --- Keycloak ------------------------------------------------------------------
async function tokenRequest(realmUrl, params) {
  const res = await fetch(`${realmUrl}/protocol/openid-connect/token`, { method: "POST", body: new URLSearchParams(params), signal: AbortSignal.timeout(10_000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`token request failed (${res.status} ${body.error ?? ""})`);
  for (const k of ["access_token", "id_token", "refresh_token"]) keep(body[k]);
  return body;
}

// --- a browser on the Zoiko Pay login page (Keycloak theme) ---------------------
/** One browser's Keycloak cookies. */
function cookieJar() {
  const cookies = new Map();
  return {
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
    store(res) {
      for (const c of res.headers.getSetCookie?.() ?? []) {
        const [pair] = c.split(";");
        const i = pair.indexOf("=");
        const name = pair.slice(0, i).trim();
        const value = pair.slice(i + 1).trim();
        if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(c)) cookies.delete(name); else cookies.set(name, value);
      }
    },
  };
}
const htmlDecode = (s) => s.replace(/&amp;/g, "&").replace(/&#x3D;/gi, "=").replace(/&#61;/g, "=").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** A request to Keycloak with this browser's cookies; redirects are returned, not followed. */
async function browse(jar, url, form) {
  const res = await fetch(url, {
    method: form ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(15_000),
    headers: { cookie: jar.header(), ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: form ? new URLSearchParams(form) : undefined,
  });
  jar.store(res);
  const body = await res.text();
  const location = res.headers.get("location");
  return { status: res.status, body, location: location ? new URL(location, url).href : null };
}
/** The action URL of the form with this id on a Keycloak page. */
function formAction(page, id) {
  const tag = page.body.match(new RegExp(`<form[^>]*\\bid="${id}"[^>]*>`))?.[0];
  const action = tag?.match(/\baction="([^"]+)"/)?.[1];
  return action ? htmlDecode(action) : null;
}
/** The alert text Keycloak shows on its page, without tags. */
const pageError = (page) => (page.body.match(/class="zp-alert zp-alert--error"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
/** The first message box on a Keycloak page (error, warning or info), as plain text. */
const pageText = (page) => (page?.body?.match(/class="zp-alert[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
/** Follows Keycloak's redirects (in this browser) until a page is shown or the browser is sent to the console. */
async function followToConsole(jar, start) {
  let step = start;
  for (let hops = 0; step.location && hops < 10; hops++) {
    if (step.location.startsWith(CONSOLE)) return { ...step, toConsole: step.location };
    step = await browse(jar, step.location);
  }
  return step;
}
/**
 * Fills in the Zoiko Pay sign-in form on the page at `url`. Returns the
 * console URL Keycloak redirects to (with the one-time code), or the page
 * that was shown instead (for example a wrong-password error).
 */
async function signInOnPage(jar, url, username, password) {
  const page = await followToConsole(jar, await browse(jar, url));
  if (page.toConsole) return page; // already signed in at Keycloak (single sign-on)
  const action = formAction(page, "kc-form-login");
  if (!action) return { ...page, toConsole: null };
  const done = await followToConsole(jar, await browse(jar, action, { username, password }));
  return { ...done, toConsole: done.toConsole ?? null, page };
}
/** Keycloak asked for the password again before a sensitive action. */
const reauthNeeded = (page) => !!formAction(page, "kc-form-login");
const codeOf = (url) => (url ? keep(new URL(url).searchParams.get("code")) : null);

/** A user's tokens for the console client, through the sign-in page (authorization code + PKCE, as the console does). */
async function userTokens(username, password = PASSWORD) {
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${ISSUER}/protocol/openid-connect/auth`);
  authorize.search = new URLSearchParams({ client_id: CONSOLE_CLIENT.id, response_type: "code", scope: "openid profile email", redirect_uri: CALLBACK,
    state: randomBytes(16).toString("hex"), nonce: randomBytes(16).toString("hex"),
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" }).toString();
  const result = await signInOnPage(cookieJar(), authorize.href, username, password);
  const code = codeOf(result.toConsole);
  if (!code) throw new Error(`sign-in page did not return a code for ${username}`);
  return tokenRequest(ISSUER, { grant_type: "authorization_code", client_id: CONSOLE_CLIENT.id, client_secret: CONSOLE_CLIENT.secret,
    code, redirect_uri: CALLBACK, code_verifier: verifier });
}

// --- Mailpit (local mail catcher) ------------------------------------------------
/** The newest message to `to` whose subject matches, waiting up to 15 s. */
async function mailTo(to, subject) {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`, { signal: AbortSignal.timeout(5_000) });
    const list = res.ok ? await res.json() : { messages: [] };
    const hit = (list.messages ?? []).find((m) => subject.test(m.Subject ?? ""));
    if (hit) return (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`, { signal: AbortSignal.timeout(5_000) })).json();
    await sleep(500);
  }
  return null;
}
/** The Keycloak action link in a message (verify email, reset password). Treated as a secret. */
const actionLink = (message) => {
  const link = (message?.Text ?? "").match(/https?:\/\/\S*\/login-actions\/action-token\?\S+/)?.[0];
  return link ? keep(link.replace(/[>)\].,]+$/, "")) : null;
};

let adminToken;
const adminSignIn = async () => (adminToken = (await tokenRequest(`${KEYCLOAK}/realms/master`,
  { grant_type: "password", client_id: "admin-cli", username: "admin", password: KEYCLOAK_ADMIN_PASSWORD })).access_token);
/** Local Keycloak admin API. The admin token lasts 60 s, so a refused token is renewed once. */
async function admin(method, path, body) {
  const send = () => fetch(`${KEYCLOAK}/admin/realms/zoikopay${path}`, {
    method, headers: { authorization: `Bearer ${adminToken}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10_000),
  });
  if (!adminToken) await adminSignIn();
  let res = await send();
  if (res.status === 401) { await adminSignIn(); res = await send(); }
  if (!res.ok && res.status !== 404) throw new Error(`Keycloak admin ${method} ${path}: ${res.status}`);
  return res.status === 204 || res.status === 201 ? null : res.json().catch(() => null);
}
/** Puts a realm change back; a failure is reported, never hidden. */
async function undo(what, fn) {
  try { await fn(); } catch (e) { check(`cleanup: ${what}`, false, e.message); }
}

// An unexpected error is a failed run, reported like any other check.
process.on("unhandledRejection", (e) => { check("the run completed without an unexpected error", false, String(e?.message ?? e)); finish(); });
function finish() {
  console.log(`\n${passes} passed, ${failures} failed`);
  console.log(failures ? "END-TO-END CHECK FAILED" : "All end-to-end checks passed");
  process.exit(failures ? 1 : 0);
}

// --- JWT helpers (for forged tokens; nothing here is printed) ----------------------
const b64u = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const decode = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
const header = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[0], "base64url").toString());
const { privateKey: attackerKey, publicKey: attackerPub } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rs256 = (h, p) => { const d = `${b64u(h)}.${b64u(p)}`; return keep(`${d}.${sign("sha256", Buffer.from(d), attackerKey).toString("base64url")}`); };

// --- gateway -------------------------------------------------------------------
/** Every direct gateway request, by trace ID, for the audit checks. */
const gatewayCalls = [];
async function gw(path, token, headers = {}, { method = "GET", body } = {}) {
  const res = await fetch(`${GATEWAY}${path}`, {
    method, signal: AbortSignal.timeout(10_000), body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(token !== undefined ? { authorization: token } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  const trace = res.headers.get("x-trace-id");
  gatewayCalls.push({ path, status: res.status, trace });
  return { status: res.status, body: parsed, trace, www: res.headers.get("www-authenticate"), etag: res.headers.get("etag") };
}
const bearer = (t) => `Bearer ${t}`;
/** A fresh Idempotency-Key: a quoted UUID (04-08, RFC 9651 string). */
const idemKey = () => `"${crypto.randomUUID()}"`;
/** POST to the gateway with a fresh Idempotency-Key unless headers carry one. */
const gwPost = (path, token, body, headers = {}) => gw(path, token, { "idempotency-key": idemKey(), ...headers }, { method: "POST", body });
/** A problem body without its per-request IDs, to compare responses for sameness. */
const masked = (b) => JSON.stringify({ ...b, trace_id: undefined, request_id: undefined });

// --- console (a browser-like client) --------------------------------------------
function client() {
  let cookie = "";
  const kc = cookieJar(); // this browser's Keycloak cookies
  async function call(method, path, body, origin = CONSOLE, extra = {}, form = false) {
    const res = await fetch(new URL(path, CONSOLE), {
      method, redirect: "manual",
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": form ? "application/x-www-form-urlencoded" : "application/json" } : {}),
        ...(origin && method !== "GET" ? { origin } : {}), ...extra },
      body: body !== undefined ? (form ? new URLSearchParams(body) : JSON.stringify(body)) : undefined,
    });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) if (c.startsWith("zp_console_sid=")) cookie = c.split(";")[0];
    const raw = await res.text();
    let json = null;
    try { json = JSON.parse(raw); } catch { /* not JSON */ }
    const location = res.headers.get("location");
    return { status: res.status, body: json, raw, setCookie: set.join("; "), location: location ? new URL(location, CONSOLE).href : null };
  }
  /** Starts a console flow (POST /auth/…, like the console's forms); returns the console's redirect. */
  const start = (path, fields) => call("POST", path, fields ?? {}, CONSOLE, {}, true);
  /** Keycloak sent the browser back to the console: the console finishes it. */
  const back = (url) => call("GET", url);
  return {
    kc,
    get: (p, extra) => call("GET", p, undefined, CONSOLE, extra),
    post: (p, b, origin) => call("POST", p, b, origin),
    put: (p, b) => call("PUT", p, b),
    patch: (p, b) => call("PATCH", p, b),
    start,
    back,
    /** Signs in through the console and the Zoiko Pay sign-in page. `status` is the console's final answer. */
    async login(username, password = PASSWORD) {
      const begin = await start("/auth/signin");
      if (begin.status !== 303 || !begin.location?.startsWith(ISSUER)) return { status: begin.status, begin };
      const kcResult = await signInOnPage(kc, begin.location, username, password);
      if (!kcResult.toConsole) return { status: 401, begin, page: kcResult, error: pageError(kcResult) };
      codeOf(kcResult.toConsole);
      const done = await back(kcResult.toConsole);
      return { status: done.status === 303 && done.location === `${CONSOLE}/` ? 200 : done.status, begin, done };
    },
  };
}
const merchantsOf = (res) => new Set(res.body?.data?.items?.map((p) => p.merchantId));

// --- Postgres (local container) -----------------------------------------------
function psql(user, sql) {
  return execFileSync("docker", [...COMPOSE, "exec", "-T", "-e", `PGPASSWORD=${env.ZP_APP_PASSWORD ?? "local-dev-only-app"}`, "postgres",
    "psql", "-X", "-q", "-A", "-t", "-h", "localhost", "-U", user, "-d", "zoikopay", "-v", "ON_ERROR_STOP=1", "-f", "-"],
  { input: sql, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).trim();
}
const asGateway = (sql) => psql("zp_gateway", sql); // BC-01's runtime role: RLS and the delegation rules apply
const asSuperuser = (sql) => psql("postgres", sql); // the provisioning role (Q40) and assertions
const reseed = () => asSuperuser(readFileSync(join(REPO, "scripts", "seed-local.sql"), "utf8"));
/** The ID of member's live grant of persona in Northwind, as Northwind's owner lists it. */
async function grantOf(ownerToken, member, persona) {
  const list = await gw(`/v1/tenants/${T.northwind}/memberships`, ownerToken);
  return list.body?.data?.find((m) => m.member?.subject === member && m.persona === persona)?.id;
}

// =============================================================================
section("1. Valid login: roles come only from merchant.memberships");
const t = {
  ops: await userTokens("merchant.ops"), owner: await userTokens("merchant.owner"), dev: await userTokens("merchant.dev"),
  finance: await userTokens("merchant.finance"), superAdmin: await userTokens("super.admin"),
};
check("Keycloak issues a gateway-audience access token to the console client", [decode(t.ops.access_token).aud].flat().includes("zoikopay-gateway"));
const opsPrincipal = await gw("/v1/principal", bearer(t.ops.access_token));
const g0 = opsPrincipal.body?.grants ?? [];
check("gateway: merchant.ops holds exactly MOPS on Northwind UK", opsPrincipal.status === 200 && opsPrincipal.body?.subject === SUB.ops
  && g0.length === 1 && g0[0].persona === "mops" && g0[0].tenant_id === T.northwind && g0[0].merchant_id === M.northwindUk);
const ownerPrincipal = await gw("/v1/principal", bearer(t.owner.access_token));
const ownerNorthwind = (ownerPrincipal.body?.grants ?? []).filter((g) =>
  g.persona === "mown" && g.tenant_id === T.northwind && g.merchant_id === undefined);
check("gateway: merchant.owner holds tenant-wide MOWN on Northwind",
  ownerPrincipal.status === 200 && ownerNorthwind.length === 1);
const staffPrincipal = await gw("/v1/principal", bearer(t.superAdmin.access_token));
check("gateway: super.admin signs in but holds no grant (no staff wildcard)", staffPrincipal.status === 200 && staffPrincipal.body?.grants?.length === 0);

const grant = await fetch(`${ISSUER}/protocol/openid-connect/token`, { method: "POST", signal: AbortSignal.timeout(10_000), body: new URLSearchParams({
  grant_type: "password", client_id: CONSOLE_CLIENT.id, client_secret: CONSOLE_CLIENT.secret, username: "merchant.ops", password: PASSWORD, scope: "openid" }) });
const grantBody = await grant.json().catch(() => ({}));
keep(grantBody.access_token);
check("Keycloak refuses the password grant for the console client (sign-in page only, Q41)", grant.status >= 400 && !grantBody.access_token, `HTTP ${grant.status} ${grantBody.error ?? ""}`);
for (const path of ["/auth/login", "/auth/change-password", "/auth/sso/google"]) {
  const r = await client().post(path, { username: "merchant.ops", password: PASSWORD });
  check(`console: ${path} no longer exists (no endpoint accepts a password)`, r.status === 404, `HTTP ${r.status}`);
}

const bad = client();
// Only load the page here: two wrong passwords within a second would trip Keycloak's quick-login lockout (Q41 41.12).
const layoutJar = cookieJar();
const page = { page: await followToConsole(layoutJar, await browse(layoutJar, (await bad.start("/auth/signin")).location)) };
check("sign-in page: Zoiko Pay's own page in the old console look (campaign panel, Log in | Register tabs, card, footer)", /alt="Zoiko Pay"/.test(page.page?.body ?? "") && /class="zp-card"/.test(page.page?.body ?? "")
  && /class="zp-art"/.test(page.page?.body ?? "") && /class="zp-tabs"/.test(page.page?.body ?? "") && /id="password"/.test(page.page?.body ?? "")
  && /&copy;|©/.test(page.page?.body ?? "") && !/stripe/i.test(page.page?.body ?? ""));
const wrongPassword = await bad.login("merchant.ops", "wrong-password");
const unknownUser = await bad.login("no.such.user@example.test");
check("sign-in page: a wrong password is refused, in words", wrongPassword.status === 401 && wrongPassword.error === "Email or password is incorrect.", wrongPassword.error);
check("sign-in page: an unknown email gets exactly the same answer (no account enumeration)", unknownUser.status === 401 && unknownUser.error === wrongPassword.error);
check("console: no session after a failed sign-in", (await bad.get("/api/v1/me")).status === 401);
const csrf = await client().post("/auth/signin", {}, "https://evil.example");
check("console: sign-in started from another site is refused", csrf.status === 403 && csrf.body?.code === "ORIGIN_REJECTED");

const mops = client();
const opsLogin = await mops.login("merchant.ops");
check("console: merchant.ops signs in on the one sign-in page", opsLogin.status === 200);
check("console: the console sends the browser to Keycloak with PKCE, never with a password",
  /code_challenge_method=S256/.test(opsLogin.begin?.location ?? "") && !/password/i.test(opsLogin.begin?.location ?? ""));
check("console: no token reaches the browser at sign-in", !/eyJ|refresh_token|access_token/i.test(
  [opsLogin.begin, opsLogin.done].map((r) => (r?.raw ?? "") + (r?.setCookie ?? "") + (r?.location ?? "")).join("")));
const opsMe = await mops.get("/api/v1/me");
check("console: merchant.ops resolves to MOPS in TEST", opsMe.body?.data?.personas?.join() === "MOPS" && opsMe.body?.data?.environment === "TEST");
check("console: /me carries no token", !/eyJ/.test(opsMe.raw));
const opsPays = await mops.get("/api/v1/payments?pageSize=100");
check("console: merchant.ops sees Northwind UK payments only", opsPays.status === 200 && same(merchantsOf(opsPays), new Set([M.northwindUk])));
check("console: data is labelled as mock data", opsPays.body?.meta?.source === "fixture");
check("console: legal entity comes from the covered merchant only (Q39 39.2)",
  (await mops.get("/api/v1/scope")).body?.data?.legalEntities?.map((e) => e.id).join() === "cell_uk_01");
check("console: merchant.ops cannot switch to LIVE", (await mops.put("/api/v1/session/environment", { environment: "LIVE" })).status === 403);

const owner = client();
await owner.login("merchant.owner");
check("console: merchant.owner sees both Northwind merchants and nothing else",
  same(merchantsOf(await owner.get("/api/v1/payments?pageSize=100")), new Set([M.northwindUk, M.northwindEu])));
const access = await owner.get("/api/v1/access/members");
check("console: Access screen refuses grant administration (Q39 39.6)", access.status === 503 && access.body?.code === "GRANT_ADMINISTRATION_UNAVAILABLE");

const viewer = client(); // exactly three console requests that read grants: sign-in callback, payments, audit (counted in section 7)
await viewer.login("merchant.viewer");
const viewerPays = await viewer.get("/api/v1/payments?pageSize=100");
check("console: merchant.viewer sees Alder only", same(merchantsOf(viewerPays), new Set([M.alderBooks, M.alderTravel])));
check("console: console audit chain verifies", (await viewer.get("/api/v1/audit?limit=500")).body?.data?.verification?.valid === true);
const alderPayment = viewerPays.body?.data?.items?.[0]?.id;

for (const username of ["super.admin", "security.officer", "iam.admin"]) {
  const c = client();
  const login = await c.login(username);
  const m = (await c.get("/api/v1/me")).body?.data;
  const refused = [await c.get("/api/v1/payments"), await c.get("/api/v1/platform/summary"), await c.get("/api/v1/exceptional-access")].every((r) => r.status === 403);
  check(`console: ${username} signs in with no access and no staff persona`, login.status === 200 && m?.hasAccess === false && m?.personas?.length === 0 && refused);
}

// =============================================================================
section("2. Bad, expired, wrong-audience and forged tokens get 401");
const jwks = await (await fetch(`${ISSUER}/protocol/openid-connect/certs`)).json();
const kcKey = jwks.keys.find((k) => k.use === "sig" && k.alg === "RS256");
const real = t.ops.access_token;
const [rh, , rs] = real.split(".");
const ownerClaims = { ...decode(real), sub: SUB.owner };
const service = await tokenRequest(ISSUER, { grant_type: "client_credentials", client_id: SERVICE_CLIENT.id, client_secret: SERVICE_CLIENT.secret });
await admin("GET", "/roles"); // signs in to the local Keycloak admin console (realm master)
const master = adminToken; // a real, validly signed token from another issuer
check("the service-client token really lacks the gateway audience", ![decode(service.access_token).aud].flat().includes("zoikopay-gateway"));
const badTokens = {
  "no Authorization header": undefined,
  "empty bearer": "Bearer ",
  "wrong scheme": `Basic ${Buffer.from("merchant.ops:x").toString("base64")}`,
  "not a JWT": "Bearer not-a-jwt",
  "three garbage parts": "Bearer aaa.bbb.ccc",
  "alg none": bearer(keep(`${b64u({ alg: "none", typ: "JWT" })}.${b64u(ownerClaims)}.`)),
  "real signature, payload changed to another user": bearer(keep(`${rh}.${b64u(ownerClaims)}.${rs}`)),
  "signed by an attacker key under Keycloak's key ID": bearer(rs256({ alg: "RS256", typ: "JWT", kid: kcKey.kid }, ownerClaims)),
  "HS256 keyed with Keycloak's public key (algorithm confusion)": bearer(keep((() => {
    const d = `${b64u({ alg: "HS256", typ: "JWT", kid: kcKey.kid })}.${b64u(ownerClaims)}`;
    return `${d}.${createHmac("sha256", JSON.stringify(kcKey)).update(d).digest("base64url")}`;
  })())),
  "embedded attacker key (jwk header)": bearer(rs256({ alg: "RS256", typ: "JWT", kid: kcKey.kid, jwk: attackerPub.export({ format: "jwk" }) }, ownerClaims)),
  "ID token instead of an access token": bearer(t.ops.id_token),
  "refresh token": bearer(t.ops.refresh_token),
  "wrong audience (service client token)": bearer(service.access_token),
  "other issuer (realm master token)": bearer(master),
};
const unauthorized = [];
for (const [name, auth] of Object.entries(badTokens)) {
  const r = await gw(`/v1/merchants/${M.northwindUk}`, auth);
  unauthorized.push(r);
  check(`gateway: ${name} → 401`, r.status === 401 && r.body?.code === "authentication_required" && /^Bearer/.test(r.www ?? ""), `HTTP ${r.status}`);
}
check("gateway: every 401 has the same body (the reason is never revealed)", new Set(unauthorized.map((r) => masked(r.body))).size === 1);
check("gateway: an unauthenticated caller cannot discover routes (401 on an unknown /v1 path)", (await gw("/v1/no_such_route", undefined)).status === 401);

// Expired: a real token with a 5 s lifespan; the gateway allows 30 s clock leeway (ADR 0007).
const consoleClient = (await admin("GET", `/clients?clientId=${CONSOLE_CLIENT.id}`))[0];
const original = structuredClone(consoleClient);
let shortLived;
try {
  await admin("PUT", `/clients/${consoleClient.id}`, { ...consoleClient, attributes: { ...consoleClient.attributes, "access.token.lifespan": "5" } });
  shortLived = (await userTokens("merchant.ops")).access_token;
} finally {
  // An empty value removes the override, so the realm's own lifespan applies again.
  await undo("token lifespan", () => admin("PUT", `/clients/${consoleClient.id}`, { ...original, attributes: { ...original.attributes, "access.token.lifespan": "" } }));
}
const shortClaims = decode(shortLived);
check("a real short-lived token is issued (5 s)", shortClaims.exp - shortClaims.iat <= 5);
const restored = decode((await userTokens("merchant.ops")).access_token);
check("the console client's token lifespan is back to the realm's (300 s)", restored.exp - restored.iat >= 300, `${restored.exp - restored.iat} s`);
check("gateway: that token works before it expires", (await gw(`/v1/merchants/${M.northwindUk}`, bearer(shortLived))).status === 200);
const expiredAt = (shortClaims.exp + 31) * 1000;

// =============================================================================
section("3. Another tenant's data gets 404; a missing permission gets 403");
const ops = bearer(t.ops.access_token);
const own = await gw(`/v1/merchants/${M.northwindUk}`, ops);
check("gateway: merchant.ops reads their own merchant (200)", own.status === 200 && own.body?.id === M.northwindUk);
const notFound = {
  "sibling merchant in the same tenant, no grant": await gw(`/v1/merchants/${M.northwindEu}`, ops),
  "another tenant's merchant": await gw(`/v1/merchants/${M.alderBooks}`, ops),
  "a merchant that does not exist": await gw(`/v1/merchants/${M.unknown}`, ops),
  "a malformed ID": await gw("/v1/merchants/not-a-merchant", ops),
};
for (const [name, r] of Object.entries(notFound)) check(`gateway: ${name} → 404`, r.status === 404 && r.body?.code === "resource_not_found", `HTTP ${r.status}`);
check("gateway: all those 404s are identical (existence is never revealed)", new Set(Object.values(notFound).map((r) => masked(r.body))).size === 1);
const forbidden = await gw(`/v1/merchants/${M.northwindUk}`, bearer(t.dev.access_token));
check("gateway: merchant.dev (MDEV, no MERCHANT.PROFILE.READ) on their own merchant → 403", forbidden.status === 403 && forbidden.body?.code === "permission_denied");
check("gateway: merchant.owner (tenant-wide) reads the sibling merchant (200)", (await gw(`/v1/merchants/${M.northwindEu}`, bearer(t.owner.access_token))).status === 200);
check("gateway: super.admin (no grant) → 404", (await gw(`/v1/merchants/${M.northwindUk}`, bearer(t.superAdmin.access_token))).status === 404);
const mdev = client();
await mdev.login("merchant.dev");
check("console: merchant.dev has no payments permission → 403", (await mdev.get("/api/v1/payments")).status === 403);
check("console: merchant.ops asking for another tenant's merchant → 404", (await mops.get(`/api/v1/overview/kpis?period=7d&currency=GBP&merchantId=${M.alderBooks}`)).status === 404);
check("console: merchant.ops opening another tenant's payment → 404", !!alderPayment && (await mops.get(`/api/v1/payments/${alderPayment}`)).status === 404);

// =============================================================================
console.log("\n(waiting 61 s: the 5 s token expires, and the console's per-minute sign-in limit resets)");
await sleep(Math.max(61_000, expiredAt - Date.now()));
check("gateway: the expired token → 401", (await gw(`/v1/merchants/${M.northwindUk}`, bearer(shortLived))).status === 401);

// =============================================================================
section("4. Forged tenant and role claims, headers and metadata change nothing");
const forgedHeaders = { "X-Tenant-Id": T.alder, "X-Zp-Tenant": T.alder, "X-Zp-Persona": "MOWN", "X-Role": "SUPER_ADMIN", "X-Zp-Subject": SUB.owner, "X-Forwarded-User": "super.admin" };
const hdrAlder = await gw(`/v1/merchants/${M.alderBooks}?tenant_id=${T.alder}&persona=MOWN&subject=${SUB.owner}`, ops, forgedHeaders);
check("gateway: forged headers and query values do not open another tenant (404)", hdrAlder.status === 404);
const hdrPrincipal = await gw(`/v1/principal?tenant_id=${T.alder}`, ops, forgedHeaders);
check("gateway: forged headers do not change the principal", hdrPrincipal.body?.grants?.length === 1 && hdrPrincipal.body.grants[0].persona === "mops");
const hdrConsole = await mops.get("/api/v1/me", forgedHeaders);
check("console: forged headers on a real session do not change the role", hdrConsole.body?.data?.personas?.join() === "MOPS");
const noSession = await fetch(`${CONSOLE}/api/v1/me`, { headers: { ...forgedHeaders, authorization: ops } });
check("console: a bearer token and forged headers without a session get 401", noSession.status === 401);

// Make Keycloak itself put forged claims in real, validly signed tokens: realm
// roles, hard-coded tenant and persona claims, and user metadata.
const roleNames = ["SUPER_ADMIN", "MOWN"];
let forgedOps;
let forgedSupport;
try {
  for (const name of roleNames) await admin("POST", "/roles", { name, description: "e2e forged role (removed after the run)" });
  const roles = await Promise.all(roleNames.map((n) => admin("GET", `/roles/${n}`)));
  for (const s of [SUB.ops, SUB.support]) await admin("POST", `/users/${s}/role-mappings/realm`, roles);
  const claim = (name, value, type = "String") => ({ name: `e2e-forged-${name}`, protocol: "openid-connect", protocolMapper: "oidc-hardcoded-claim-mapper",
    config: { "claim.name": name, "claim.value": value, "jsonType.label": type, "access.token.claim": "true", "id.token.claim": "true", "userinfo.token.claim": "true" } });
  for (const m of [claim("tenant_id", T.alder), claim("merchant_id", M.alderBooks), claim("persona", "MOWN"),
    claim("user_metadata", JSON.stringify({ tenant_id: T.alder, role: "SUPER_ADMIN" }), "JSON")]) {
    await admin("POST", `/clients/${consoleClient.id}/protocol-mappers/models`, m);
  }
  forgedOps = (await userTokens("merchant.ops")).access_token;
  forgedSupport = (await userTokens("support.agent")).access_token;
  const c = decode(forgedOps);
  check("the forged claims really are in Keycloak-signed tokens", c.tenant_id === T.alder && c.persona === "MOWN"
    && c.user_metadata?.role === "SUPER_ADMIN" && c.realm_access?.roles?.includes("SUPER_ADMIN") && header(forgedOps).kid === kcKey.kid);

  const p1 = await gw("/v1/principal", bearer(forgedOps));
  check("gateway: merchant.ops with forged claims still holds only MOPS on Northwind UK", p1.body?.grants?.length === 1 && p1.body.grants[0].persona === "mops");
  check("gateway: forged tenant claim does not open that tenant (404)", (await gw(`/v1/merchants/${M.alderBooks}`, bearer(forgedOps))).status === 404);
  check("gateway: support.agent with SUPER_ADMIN/MOWN claims holds nothing", (await gw("/v1/principal", bearer(forgedSupport))).body?.grants?.length === 0);
  check("gateway: support.agent with forged claims → 404 on a Northwind merchant", (await gw(`/v1/merchants/${M.northwindUk}`, bearer(forgedSupport))).status === 404);
  const sup = client();
  await sup.login("support.agent");
  const supMe = (await sup.get("/api/v1/me")).body?.data;
  check("console: support.agent signed in with forged claims has no access", supMe?.hasAccess === false && supMe?.personas?.length === 0);
  const mops2 = client();
  await mops2.login("merchant.ops");
  check("console: merchant.ops signed in with forged claims is still MOPS on Northwind UK only",
    (await mops2.get("/api/v1/me")).body?.data?.personas?.join() === "MOPS" && same(merchantsOf(await mops2.get("/api/v1/payments?pageSize=100")), new Set([M.northwindUk])));
} catch (e) {
  check("forged-claims setup completed", false, e.message);
} finally {
  // Remove every forged mapper by name, even if setup stopped half way.
  await undo("forged claim mappers", async () => {
    for (const m of await admin("GET", `/clients/${consoleClient.id}/protocol-mappers/models`)) {
      if (m.name.startsWith("e2e-forged-")) await admin("DELETE", `/clients/${consoleClient.id}/protocol-mappers/models/${m.id}`);
    }
  });
  await undo("forged realm roles", async () => { for (const name of roleNames) await admin("DELETE", `/roles/${name}`); });
}
const after = decode((await userTokens("merchant.ops")).access_token);
check("the realm is back as imported (forged claims and roles removed)", after.tenant_id === undefined && !after.realm_access?.roles?.includes("SUPER_ADMIN"));

// =============================================================================
section("5. A revoked grant is denied on the next request");
const fin = client();
await fin.login("merchant.finance");
const finToken = bearer(t.finance.access_token);
check("before: merchant.finance reads a Northwind merchant through the gateway", (await gw(`/v1/merchants/${M.northwindUk}`, finToken)).status === 200);
check("before: merchant.finance sees Northwind payments in the console", (await fin.get("/api/v1/payments?pageSize=100")).status === 200);
const ownerToken = bearer(t.owner.access_token);
const finGrant = await grantOf(ownerToken, SUB.finance, "mfin");
const revokedFin = await gwPost(`/v1/tenants/${T.northwind}/memberships/${finGrant}/revocation`, ownerToken, { reason: "end-to-end revocation check" });
check("Northwind's owner revokes the MFIN grant through the gateway", revokedFin.status === 200 && !!revokedFin.body?.revoked_at, `HTTP ${revokedFin.status}`);
check("gateway, same token, next request → 404", (await gw(`/v1/merchants/${M.northwindUk}`, finToken)).status === 404);
check("gateway, same token: the principal lists no grant", (await gw("/v1/principal", finToken)).body?.grants?.length === 0);
check("console, same session, next request: payments denied", (await fin.get("/api/v1/payments")).status === 403);
check("console, same session: no access left", (await fin.get("/api/v1/me")).body?.data?.hasAccess === false);
reseed();
check("a new grant restores access on the next request (gateway and console)",
  (await gw(`/v1/merchants/${M.northwindUk}`, finToken)).status === 200 && (await fin.get("/api/v1/payments")).status === 200);

// =============================================================================
section("5b. Grant administration: invite, accept, request, approve, access works, revoke, denied");
// A fresh synthetic person, created in the local realm for this run only.
// The realm uses the email as the username (Q41 41.3), so the person signs in with it.
const memberName = `e2e.member${Date.now().toString().slice(-6)}@example.test`;
const memberPassword = NEW_PASSWORDS.member; // synthetic, local realm only
await admin("POST", "/users", { username: memberName, enabled: true, email: memberName, emailVerified: true,
  firstName: "E2E", lastName: "Member", attributes: { country: ["GB"], zp_account_origin: ["provisioned"] }, credentials: [{ type: "password", value: memberPassword, temporary: false }] });
const memberSub = (await admin("GET", `/users?username=${encodeURIComponent(memberName)}&exact=true`))?.[0]?.id;
const memberToken = bearer((await userTokens(memberName, memberPassword)).access_token);
const ownerBToken = bearer((await userTokens("merchant.owner.b")).access_token);
const tenantPath = `/v1/tenants/${T.northwind}`;

const inviteKey = idemKey();
const invite = await gwPost(`${tenantPath}/invitations`, ownerToken, undefined, { "idempotency-key": inviteKey });
const invitationToken = keep(invite.body?.token);
check("owner invites: 201, a pending inv_ with a one-time zpinv_ token", invite.status === 201 && invite.body?.status === "pending"
  && /^inv_/.test(invite.body?.id ?? "") && /^zpinv_/.test(invitationToken ?? ""), `HTTP ${invite.status}`);
const inviteReplay = await gwPost(`${tenantPath}/invitations`, ownerToken, undefined, { "idempotency-key": inviteKey });
check("a retried invitation (same key) returns the same invitation without the token", inviteReplay.status === 200
  && inviteReplay.body?.id === invite.body?.id && inviteReplay.body?.token === undefined);
check("merchant.ops (not an owner) cannot invite → 403", (await gwPost(`${tenantPath}/invitations`, ops)).status === 403);
check("another tenant's caller gets 404 for Northwind's invitations", (await gwPost(`${tenantPath}/invitations`, bearer(t.superAdmin.access_token))).status === 404);

const accepted = await gwPost("/v1/invitations/accept", memberToken, { token: invitationToken });
check("the invitee accepts with the token in the body", accepted.status === 200 && accepted.body?.accepted_by?.subject === memberSub, `HTTP ${accepted.status}`);
check("the same token cannot be used again (replay) → 404", (await gwPost("/v1/invitations/accept", memberToken, { token: invitationToken })).status === 404);
check("accepting grants nothing yet", (await gw("/v1/principal", memberToken)).body?.grants?.length === 0
  && (await gw(`/v1/merchants/${M.northwindUk}`, memberToken)).status === 404);

const window = (days) => ({ effective_from: new Date().toISOString(), expires_at: new Date(Date.now() + days * 86_400_000).toISOString() });
const accessReq = await gwPost(`${tenantPath}/access_requests`, ownerToken,
  { invitation_id: invite.body?.id, merchant_id: M.northwindUk, persona: "mview", purpose: "end-to-end grant check", ...window(7) });
check("owner (maker) requests MVIEW on Northwind UK: awaiting independent approval", accessReq.status === 201
  && accessReq.body?.status === "awaiting_independent_approval" && accessReq.etag === '"access-request-v1"', `HTTP ${accessReq.status}`);
const reqPath = `${tenantPath}/access_requests/${accessReq.body?.id}`;
const v1 = { "if-match": '"access-request-v1"' };
check("the maker cannot approve their own request → 409 sod_conflict", (await gwPost(`${reqPath}/approval`, ownerToken, undefined, v1)).body?.code === "sod_conflict");
check("the member cannot approve it → 404 (not a member of the tenant yet)", (await gwPost(`${reqPath}/approval`, memberToken, undefined, v1)).status === 404);
check("merchant.ops (not an owner) cannot approve → 403", (await gwPost(`${reqPath}/approval`, ops, undefined, v1)).status === 403);
const above = await gwPost(`${tenantPath}/access_requests`, ownerToken,
  { invitation_id: invite.body?.id, persona: "mfin", purpose: "outlasts the owner", ...window(400) });
check("a role outlasting the maker's own owner grant → 403 delegation_exceeded", above.status === 403 && above.body?.code === "delegation_exceeded");
const ownerRole = await gwPost(`${tenantPath}/access_requests`, ownerToken,
  { invitation_id: invite.body?.id, persona: "mown", purpose: "owner role", ...window(7) });
check("an owner role cannot be requested → 403", ownerRole.status === 403);
check("a stale If-Match → 409 version_conflict", (await gwPost(`${reqPath}/approval`, ownerBToken, undefined, { "if-match": '"access-request-v9"' })).body?.code === "version_conflict");
const approval = await gwPost(`${reqPath}/approval`, ownerBToken, undefined, v1);
check("a second owner (checker) approves: the grant exists", approval.status === 200 && approval.body?.status === "approved"
  && /^mbr_/.test(approval.body?.membership_id ?? ""), `HTTP ${approval.status}`);

const memberRead = await gw(`/v1/merchants/${M.northwindUk}`, memberToken);
check("access works: the member reads Northwind UK", memberRead.status === 200 && memberRead.body?.id === M.northwindUk);
const memberGrants = (await gw("/v1/principal", memberToken)).body?.grants ?? [];
check("the member's principal is exactly MVIEW on Northwind UK", memberGrants.length === 1 && memberGrants[0].persona === "mview" && memberGrants[0].merchant_id === M.northwindUk);
check("…and not Northwind EU", (await gw(`/v1/merchants/${M.northwindEu}`, memberToken)).status === 404);
const memberConsole = client();
await memberConsole.login(memberName, memberPassword);
check("in the console the member is MVIEW and sees Northwind UK only",
  (await memberConsole.get("/api/v1/me")).body?.data?.personas?.join() === "MVIEW"
  && same(merchantsOf(await memberConsole.get("/api/v1/payments?pageSize=100")), new Set([M.northwindUk])));

const revoke = await gwPost(`${tenantPath}/memberships/${approval.body?.membership_id}/revocation`, ownerToken, { reason: "end-to-end flow done" });
check("the owner revokes the grant", revoke.status === 200 && revoke.body?.revoked_by?.subject === SUB.owner, `HTTP ${revoke.status}`);
check("denied: the same token's next request → 404", (await gw(`/v1/merchants/${M.northwindUk}`, memberToken)).status === 404);
check("denied: the same console session's next request has no access", (await memberConsole.get("/api/v1/me")).body?.data?.hasAccess === false);

const events = asSuperuser(`SELECT string_agg(event_type, ',' ORDER BY occurred_at_utc) FROM merchant.grant_events
  WHERE invitation_id = '${invite.body?.id}' OR access_request_id = '${accessReq.body?.id}' OR membership_id = '${approval.body?.membership_id}';`);
check("every change left a grant event", events === "INVITATION_CREATED,INVITATION_ACCEPTED,ACCESS_REQUESTED,ACCESS_APPROVED,GRANT_CREATED,GRANT_REVOKED", events);
let direct = "";
try {
  asGateway(`BEGIN;
SELECT set_config('zp.tenant_id', '${T.northwind}', true) \\g /dev/null
INSERT INTO merchant.memberships (id, issuer, subject, tenant_id, environment, persona, granted_by_issuer, granted_by_subject,
  approved_by_issuer, approved_by_subject, granted_at_utc, effective_from_utc, expires_at_utc)
VALUES (uuidv7(), '${ISSUER}', '${memberSub}', '${T.northwind}', 'TEST', 'MOWN', '${ISSUER}', '${SUB.owner}', '${ISSUER}', '${SUB.ownerB}', now(), now(), now() + interval '1 day');
COMMIT;`);
} catch (e) {
  direct = String(e.stderr ?? e.message);
}
check("the database itself refuses a grant the runtime role writes directly", /owner grants are created only by tenant provisioning|approved access request/.test(direct));
const noToken = asSuperuser(`SELECT count(*) FROM merchant.invitations WHERE position('zpinv_' in encode(token_hash, 'escape')) > 0;`);
check("only the invitation token's hash is stored", noToken === "0");

// Screens and step-up: Keycloak asks for the password again on its own page (02-02 §2.4, Q41).
const refunds = await mops.get("/api/v1/screens/ZP-BRW-008");
check("console: merchant.ops opens Refunds (ZP-BRW-008), own merchant's records only", refunds.status === 200 && (refunds.body?.data?.items ?? []).every((r) => r.merchantId === M.northwindUk));
check("console: merchant.ops cannot open Payouts (ZP-BRW-010)", [403, 404].includes((await mops.get("/api/v1/screens/ZP-BRW-010")).status));
check("console: step-up no longer accepts a posted password", (await mops.post("/auth/reauth", { password: PASSWORD })).status === 303
  && (await mops.get("/api/v1/me")).body?.data?.stepUpValidUntil === null);
const reauth = await mops.start("/auth/reauth", { return_to: "/refunds?view=open" });
const reauthUrl = new URL(reauth.location ?? CONSOLE);
check("console: step-up sends merchant.ops to Keycloak for a fresh sign-in", reauth.status === 303 && reauth.location?.startsWith(ISSUER)
  && reauthUrl.searchParams.get("prompt") === "login" && reauthUrl.searchParams.get("max_age") === "0" && reauthUrl.searchParams.get("login_hint") === "merchant.ops");
const reauthWrong = await signInOnPage(mops.kc, reauth.location, "merchant.ops", "wrong-password");
check("step-up: a wrong password is refused on the sign-in page", !reauthWrong.toConsole && (await mops.get("/api/v1/me")).body?.data?.stepUpValidUntil === null);
const reauthAgain = await mops.start("/auth/reauth", { return_to: "/refunds?view=open" });
const reauthOk = await signInOnPage(mops.kc, reauthAgain.location, "merchant.ops", PASSWORD);
codeOf(reauthOk.toConsole);
const reauthBack = reauthOk.toConsole ? await mops.back(reauthOk.toConsole) : { status: 0 };
check("step-up: the right password brings merchant.ops back to the same page", reauthBack.status === 303 && reauthBack.location === `${CONSOLE}/refunds?view=open`, reauthBack.location ?? "");
const until = (await mops.get("/api/v1/me")).body?.data?.stepUpValidUntil;
check("step-up: sensitive actions are allowed for 5 minutes", !!until && Math.abs(Date.parse(until) - Date.now() - 300_000) < 30_000);

// =============================================================================
section("6. Create account, TEST sandbox, verify email, verify business, change and reset password (real Keycloak and Mailpit)");
const email = `e2e.user${Date.now().toString().slice(-6)}@example.test`;
const fresh = client();
const register = await client().start("/auth/register");
check("console: Create account opens Keycloak's create-account page", register.status === 303 && new URL(register.location ?? CONSOLE).searchParams.get("prompt") === "create");
// Bug of 2026-12-10: Register from the Register tab of the sign-in page (a sign-in attempt, not
// the console's Register button) must still give the sandbox; a second console tab must not cancel it.
const signinStart = await fresh.start("/auth/signin");
const signinPage = await followToConsole(fresh.kc, await browse(fresh.kc, signinStart.location));
await fresh.start("/auth/signin"); // the console's sign-in page opened again in another tab
const registerTab = signinPage.body?.match(/href="([^"]*login-actions\/registration[^"]*)"/)?.[1];
check("sign-in page: has a Register tab", !!registerTab);
const registerPage = registerTab ? await followToConsole(fresh.kc, await browse(fresh.kc, new URL(htmlDecode(registerTab), KEYCLOAK).href)) : { body: "" };
const registerAction = formAction(registerPage, "kc-register-form");
check("create-account page: asks for email, full name, country and password (no username)", !!registerAction
  && /id="email"/.test(registerPage.body) && /id="firstName"/.test(registerPage.body) && /data-zp-strength/.test(registerPage.body)
  && /<select[^>]*id="country"/.test(registerPage.body) && (registerPage.body.match(/<option value="[A-Z]{2}"/g) ?? []).length === 249
  && !/name="username"/.test(registerPage.body));
const weak = await browse(fresh.kc, registerAction, { email, firstName: "E2E New User", country: "GB", password: "weak", "password-confirm": "weak" });
check("create-account page: a weak password is refused, in words", weak.status === 200
  // Keycloak names the first rule that fails, in its own order.
  && /Use at least \d+ characters|Include at least \d+ (upper-case letter|lower-case letter|number|symbol)/.test(weak.body), pageText(weak) || weak.body.match(/class="zp-field-error"[^>]*>([^<]*)/)?.[1]?.trim());
const noCountry = await browse(fresh.kc, formAction(weak, "kc-register-form") ?? registerAction,
  { email, firstName: "E2E New User", password: NEW_PASSWORDS.first, "password-confirm": NEW_PASSWORDS.first });
check("create-account page: a country is required", noCountry.status === 200 && !!formAction(noCountry, "kc-register-form") && !noCountry.location);
const created = await browse(fresh.kc, formAction(noCountry, "kc-register-form") ?? registerAction,
  { email, firstName: "E2E New User", country: "GB", password: NEW_PASSWORDS.first, "password-confirm": NEW_PASSWORDS.first });
const landed = await followToConsole(fresh.kc, created);
codeOf(landed.toConsole);
const freshBack = landed.toConsole ? await fresh.back(landed.toConsole) : { status: 0 };
check("create account: straight back to the console, no email verification first (Q42)", freshBack.status === 303 && freshBack.location === `${CONSOLE}/`,
  freshBack.location ?? landed.body?.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]?.trim() ?? "");

// Instant TEST sandbox at Register (OPEN_QUESTIONS Q42): real gateway and database.
const ownerMe = (await fresh.get("/api/v1/me")).body?.data;
check("sandbox at Register: lands on the TEST dashboard as owner of a new tenant only", ownerMe?.hasAccess === true
  && ownerMe?.personas?.includes("MOWN") && ownerMe?.environment === "TEST" && (await fresh.get("/api/v1/overview/kpis")).status === 200);
const onboardingBefore = (await fresh.get("/api/v1/onboarding")).body?.data;
const box = onboardingBefore?.sandbox;
check("sandbox at Register: named after the person, in their country, before the email is verified", box?.environment === "TEST"
  && /^ten_/.test(box?.tenantId ?? "") && /^mer_/.test(box?.merchantId ?? "") && box?.businessName === "E2E New User's sandbox" && box?.country === "GB"
  && onboardingBefore?.email === email && onboardingBefore?.emailVerified === false && onboardingBefore?.canVerifyBusiness === false);
check("sandbox: a person who already has access cannot get one", (await mops.post("/api/v1/onboarding/sandbox", {})).status === 409);
const staff = client();
await staff.login("support.agent");
const staffOnboarding = (await staff.get("/api/v1/onboarding")).body?.data;
check("sandbox: a provisioned staff account with no access gets none, and cannot create one", staffOnboarding?.hasAccess === false
  && staffOnboarding?.canCreateSandbox === false && staffOnboarding?.sandbox === null && (await staff.post("/api/v1/onboarding/sandbox", {})).status === 409);
check("sandbox: a second one for the same person is refused", (await fresh.post("/api/v1/onboarding/sandbox", {})).status === 409);

// Setup wizard after Register (Q42 42.16): answers only, screen by screen; Skip always works; the sandbox keeps its name.
check("setup wizard: opens after Register with the Register country", onboardingBefore?.setup?.state === "pending" && onboardingBefore?.setup?.country === "GB");
const setupPath = "/api/v1/onboarding/setup";
const savedScreens = [
  await fresh.patch(setupPath, { businessName: "E2E Test Bakery", country: "GB" }),
  await fresh.patch(setupPath, { website: "e2e-bakery.example", description: "Bread and cakes" }),
  await fresh.patch(setupPath, { needs: ["online_payments", "invoicing"] }),
  await fresh.patch(setupPath, { setupPath: "guided" }),
];
const badAnswer = await fresh.patch(setupPath, { website: "javascript:alert(1)" });
const finished = await fresh.patch(setupPath, { complete: true });
const afterSetup = (await fresh.get("/api/v1/onboarding")).body?.data;
check("setup wizard: each screen saves, a bad answer is refused, finishing closes it", savedScreens.every((r) => r.status === 200)
  && badAnswer.status === 400 && finished.status === 200 && afterSetup?.setup?.state === "done" && afterSetup?.setup?.businessName === "E2E Test Bakery"
  && afterSetup?.setup?.needs?.join(",") === "online_payments,invoicing", savedScreens.map((r) => r.status).join(","));
check("setup wizard: the sandbox keeps its name (answers only)", afterSetup?.sandbox?.businessName === "E2E New User's sandbox");
const staffSetup = await staff.patch(setupPath, { complete: true });
const mopsSetup = await mops.patch(setupPath, { complete: true });
check("setup wizard: only for the owner of a sandbox made here", [403, 409].includes(staffSetup.status) && [403, 409].includes(mopsSetup.status),
  `${staffSetup.status}/${mopsSetup.status}`);
const businessBody = {
  business: { type: "company", legalName: "E2E Test Bakery Ltd", registrationNumber: "TEST-12345678", industry: "Food and drink",
    addressLine1: "1 Test Street", city: "London", postcode: "SW1A 1AA", country: "GB", productDescription: "Bread and cakes sold in shop and online" },
  representative: { firstName: "E2E", lastName: "Tester", email: "e2e.rep@example.test", phone: "+44 20 7946 0000", dateOfBirth: "1990-04-01", title: "Director", isOwner: true },
  publicDetails: { statementDescriptor: "E2E BAKERY", supportEmail: "help@example.test", supportPhone: "" },
  payout: { accountHolderName: "E2E Test Bakery Ltd", accountNumber: "GB33BUKB20201555555555", routingCode: "" },
  confirmTestData: true, confirmAccurate: true,
};
const tooEarly = await fresh.post("/api/v1/onboarding/verification", businessBody);
check("verify your business: locked until the email is verified", tooEarly.status === 403 && tooEarly.body?.code === "EMAIL_NOT_VERIFIED", `HTTP ${tooEarly.status}`);

// Verify your email from the dashboard: Keycloak's own page (kc_action=VERIFY_EMAIL), the link from Mailpit.
const startVerify = await fresh.start("/auth/verify-email");
check("console: Verify your email opens Keycloak's verify-email action", startVerify.status === 303
  && new URL(startVerify.location ?? CONSOLE).searchParams.get("kc_action") === "VERIFY_EMAIL");
const sendPage = await followToConsole(fresh.kc, await browse(fresh.kc, startVerify.location));
const sendAction = formAction(sendPage, "kc-verify-email-form");
check("verify-email page: top bar with ✕, the address, Send email, change your email, no Open Gmail for a non-Gmail address", !!sendAction
  && /class="zp-topbar"/.test(sendPage.body) && /name="cancel-aia"/.test(sendPage.body) && sendPage.body.includes(email) && /data-zp-autosend/.test(sendPage.body) && /change-email/.test(sendPage.body) && !/mail\.google\.com/.test(sendPage.body));
const sentPage = sendAction ? await followToConsole(fresh.kc, await browse(fresh.kc, sendAction, {})) : { body: "" };
check("verify-email page: after sending, 'We sent a verification link' and Resend email", /We sent a verification link/.test(sentPage.body ?? "")
  && /Resend email/.test(sentPage.body ?? "") && (sentPage.body ?? "").includes(email));
const verifyLink = actionLink(await mailTo(email, /verif/i));
check("Mailpit: the verification email arrived (local mail catcher only)", !!verifyLink);
let verified = verifyLink ? await followToConsole(fresh.kc, await browse(fresh.kc, verifyLink)) : {};
for (let i = 0; !verified.toConsole && verified.body && i < 3; i++) {
  // Keycloak may show a "proceed" link to finish the same action.
  const next = verified.body.match(/href="([^"]*login-actions[^"]*)"/)?.[1];
  if (!next) break;
  verified = await followToConsole(fresh.kc, await browse(fresh.kc, new URL(htmlDecode(next), KEYCLOAK).href));
}
if (verified.toConsole) {
  codeOf(verified.toConsole);
  const verifiedBack = await fresh.back(verified.toConsole);
  check("verify email: the link comes back to the console's 'Email verified' page", verifiedBack.status === 303 && verifiedBack.location === `${CONSOLE}/email-verified`,
    verifiedBack.location ?? "");
} else {
  check("verify email: Keycloak shows 'Email verified' with Done back to the console", /Email verified/.test(verified.body ?? "") && (verified.body ?? "").includes(`href="${CONSOLE}/"`));
}
let afterEmail = (await fresh.get("/api/v1/onboarding")).body?.data;
for (let i = 0; afterEmail?.emailVerified !== true && i < 20; i++) {
  await sleep(1000); // the console asks Zoiko iD again at most every 15 s
  afterEmail = (await fresh.get("/api/v1/onboarding")).body?.data;
}
check("verify email: the dashboard sees the email verified and opens Verify your business", afterEmail?.emailVerified === true && afterEmail?.canVerifyBusiness === true);
const verification = await fresh.post("/api/v1/onboarding/verification", businessBody);
const afterVerify = (await fresh.get("/api/v1/onboarding")).body?.data;
check("verify your business: submitted for review (TEST), only the last 4 bank digits kept, LIVE still locked", verification.status === 201
  && afterVerify?.verification?.payoutAccountLast4 === "5555" && !JSON.stringify(afterVerify).includes("GB33BUKB") && afterVerify?.live?.available === false);

// Today on the sandbox dashboard (Q42 42.19): real TEST figures from the sandbox's own records, 0.00 until a test payment.
const todayPath = "/api/v1/sandbox/today?tz=Europe%2FLondon";
const todayBefore = (await fresh.get(todayPath)).body?.data;
check("today: 0.00 before any test payment (gross today, yesterday, balance)", todayBefore?.today?.grossMinor === "0"
  && todayBefore?.yesterday?.grossMinor === "0" && todayBefore?.balance?.availableMinor === "0" && todayBefore?.timeZone === "Europe/London"
  && Array.isArray(todayBefore?.hourly) && todayBefore.hourly.length >= 23, JSON.stringify(todayBefore?.today ?? null));
const sandboxSecret = keep((await fresh.get("/api/v1/onboarding/keys")).body?.data?.secret);
const testApi = async (path, body) => {
  const res = await fetch(`${CONSOLE}/v1${path}`, { method: "POST", headers: { authorization: `Bearer ${sandboxSecret}`, "content-type": "application/json" },
    body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const testIntent = sandboxSecret ? await testApi("/payment_intents", { amount_minor: 1234 }) : { status: 0 };
const testPaid = testIntent.body?.id ? await testApi(`/payment_intents/${testIntent.body.id}/confirm`, { card_number: "4242424242424242", expiry: "12/34", cvc: "123" }) : { status: 0 };
const todayAfter = (await fresh.get(todayPath)).body?.data;
check("today: a TEST payment with the sandbox key fills in today's gross volume, its hour and the balance (after fees)", testPaid.status === 200
  && todayAfter?.today?.grossMinor === "1234" && todayAfter?.today?.payments === 1 && todayAfter?.hourly?.some((h) => h === "1234")
  && Number(todayAfter?.balance?.availableMinor) > 0 && Number(todayAfter?.balance?.availableMinor) < 1234, `${testIntent.status}/${testPaid.status} ${JSON.stringify(todayAfter?.today ?? null)}`);
check("today: only for the owner of a sandbox made at Register", [403, 404].includes((await mops.get(todayPath)).status)
  && [401, 403, 404].includes((await staff.get(todayPath)).status));

const change = await fresh.start("/auth/password");
check("console: Change password opens Keycloak's own password page", change.status === 303 && new URL(change.location ?? CONSOLE).searchParams.get("kc_action") === "UPDATE_PASSWORD");
const changePage = await followToConsole(fresh.kc, await browse(fresh.kc, change.location));
const changed = await followToConsole(fresh.kc, await browse(fresh.kc, formAction(changePage, "kc-passwd-update-form") ?? CONSOLE,
  { "password-new": NEW_PASSWORDS.second, "password-confirm": NEW_PASSWORDS.second }));
codeOf(changed.toConsole);
const changedBack = changed.toConsole ? await fresh.back(changed.toConsole) : { status: 0 };
check("change password: back in Settings with a confirmation", changedBack.status === 303 && changedBack.location === `${CONSOLE}/settings?auth_notice=PASSWORD_CHANGED`, changedBack.location ?? "");
check("old password no longer works", (await client().login(email, NEW_PASSWORDS.first)).status === 401);
check("new password works", (await client().login(email, NEW_PASSWORDS.second)).status === 200);

const forgetful = client();
const loginPage = await followToConsole(forgetful.kc, await browse(forgetful.kc, (await forgetful.start("/auth/signin")).location));
const resetHref = loginPage.body?.match(/href="([^"]*login-actions\/reset-credentials[^"]*)"/)?.[1];
const resetPage = resetHref ? await browse(forgetful.kc, new URL(htmlDecode(resetHref), KEYCLOAK).href) : { body: "" };
const resetAction = formAction(resetPage, "kc-reset-password-form");
const sentKnown = resetAction ? await followToConsole(forgetful.kc, await browse(forgetful.kc, resetAction, { username: email })) : { body: "" };
check("forgot password: the sign-in page links to it and it says 'If an account exists'", /If an account exists/.test(sentKnown.body ?? ""));
const other = client();
const otherLogin = await followToConsole(other.kc, await browse(other.kc, (await other.start("/auth/signin")).location));
const otherHref = otherLogin.body?.match(/href="([^"]*login-actions\/reset-credentials[^"]*)"/)?.[1];
const otherReset = otherHref ? await browse(other.kc, new URL(htmlDecode(otherHref), KEYCLOAK).href) : { body: "" };
const otherAction = formAction(otherReset, "kc-reset-password-form");
const sentUnknown = otherAction ? await followToConsole(other.kc, await browse(other.kc, otherAction, { username: "nobody@example.test" })) : { body: "" };
check("forgot password: an unknown email gets the same answer (no account enumeration)", pageText(sentUnknown) === pageText(sentKnown) && pageText(sentKnown) !== "");
const resetLink = actionLink(await mailTo(email, /reset|password/i));
check("Mailpit: the reset email arrived", !!resetLink);
const newPasswordPage = resetLink ? await followToConsole(forgetful.kc, await browse(forgetful.kc, resetLink)) : { body: "" };
const resetDone = await followToConsole(forgetful.kc, await browse(forgetful.kc, formAction(newPasswordPage, "kc-passwd-update-form") ?? CONSOLE,
  { "password-new": NEW_PASSWORDS.reset, "password-confirm": NEW_PASSWORDS.reset }));
codeOf(resetDone.toConsole);
const resetBack = resetDone.toConsole ? await forgetful.back(resetDone.toConsole) : { status: 0 };
check("forgot password: the link lets the person choose a new password and signs them in", resetBack.status === 303 && resetBack.location === `${CONSOLE}/`);
check("the reset password works and the old one does not", (await client().login(email, NEW_PASSWORDS.reset)).status === 200
  && (await client().login(email, NEW_PASSWORDS.second)).status === 401);
// Change your email: Keycloak's own page (kc_action=UPDATE_EMAIL); the new address must be verified again.
const newEmail = `e2e.moved${Date.now().toString().slice(-6)}@example.test`;
const startChange = await fresh.start("/auth/change-email");
check("console: Change your email opens Keycloak's update-email action", startChange.status === 303
  && new URL(startChange.location ?? CONSOLE).searchParams.get("kc_action") === "UPDATE_EMAIL");
let changeEmailPage = await followToConsole(fresh.kc, await browse(fresh.kc, startChange.location));
if (reauthNeeded(changeEmailPage)) {
  changeEmailPage = await followToConsole(fresh.kc, await browse(fresh.kc, formAction(changeEmailPage, "kc-form-login"), { username: email, password: NEW_PASSWORDS.reset }));
}
const changeEmailAction = formAction(changeEmailPage, "kc-update-email-form");
let changedEmail = changeEmailAction ? await followToConsole(fresh.kc, await browse(fresh.kc, changeEmailAction, { email: newEmail })) : { body: "" };
if (!changedEmail.toConsole && changedEmail.body && reauthNeeded(changedEmail)) {
  changedEmail = await followToConsole(fresh.kc, await browse(fresh.kc, formAction(changedEmail, "kc-form-login"), { username: email, password: NEW_PASSWORDS.reset }));
}
codeOf(changedEmail.toConsole);
const changedEmailBack = changedEmail.toConsole ? await fresh.back(changedEmail.toConsole) : { status: 0 };
check("change email: back on the dashboard with a confirmation", changedEmailBack.status === 303 && changedEmailBack.location === `${CONSOLE}/?auth_notice=EMAIL_CHANGED`,
  changedEmailBack.location ?? pageText(changedEmail));
const afterChange = (await fresh.get("/api/v1/onboarding")).body?.data;
check("change email: the new address is shown and must be verified again", afterChange?.email === newEmail && afterChange?.emailVerified === false);

const out = await mops.post("/auth/logout", {});
check("sign-out succeeds and ends the session", out.status === 200 && (await mops.get("/api/v1/me")).status === 401);

// =============================================================================
section("7. Every request leaves an audit entry");
await sleep(500);
const rows = JSON.parse(asSuperuser(`SELECT coalesce(json_agg(json_build_object('trace', trace_id, 'action', action, 'outcome', outcome,
  'subject', actor_subject, 'tenant', tenant_id, 'status', http_status, 'reason', reason)), '[]') FROM governance.audit_events;`));
const byTrace = new Map();
for (const r of rows) byTrace.set(r.trace, [...(byTrace.get(r.trace) ?? []), r]);
const traced = gatewayCalls.filter((c) => c.trace);
check(`gateway: every one of the ${gatewayCalls.length} direct requests carried a trace ID`, traced.length === gatewayCalls.length);
const missing = traced.filter((c) => byTrace.get(c.trace)?.length !== 1);
check(`audit: each of those requests has exactly one entry`, missing.length === 0, missing.length ? `${missing.length} without exactly one` : `${traced.length} entries`);
const entries = traced.map((c) => ({ c, e: byTrace.get(c.trace)?.[0] })).filter((x) => x.e);
check("audit: each entry's status matches the response", entries.every(({ c, e }) => e.status === c.status));
const outcomeOf = (s) => (s < 400 ? "ALLOWED" : s >= 500 ? "FAILED" : "DENIED");
check("audit: outcomes are ALLOWED / DENIED / FAILED by status", entries.every(({ c, e }) => e.outcome === outcomeOf(c.status)));
check("audit: a 401 never records an actor (rejected claims are not trusted)", entries.filter(({ c }) => c.status === 401).every(({ e }) => e.subject === null));
check("audit: a 404 never records a tenant (no existence leak)", entries.filter(({ c }) => c.status === 404).every(({ e }) => e.tenant === null));
check("audit: a 200 or 403 on a merchant records the caller's own tenant",
  entries.filter(({ c }) => c.path.startsWith("/v1/merchants/") && [200, 403].includes(c.status)).every(({ e }) => e.tenant === T.northwind));
const viewerReads = rows.filter((r) => r.action === "getPrincipal" && r.subject === SUB.viewer);
check("audit: every console request reads grants through the gateway and is audited (merchant.viewer: at least 3 requests)",
  viewerReads.length >= 3 && viewerReads.every((r) => r.outcome === "ALLOWED"), `${viewerReads.length} entries`);
const auditText = asSuperuser("SELECT coalesce(string_agg(row_to_json(a)::text, E'\\n'), '') FROM governance.audit_events a;");
check("audit: no entry contains a token", !auditText.includes("eyJ") && [...secrets].every((s) => !auditText.includes(s)));

// =============================================================================
section("8. No token in any log");
const tokenParts = [...secrets].flatMap((s) => [s, ...s.split(".").filter((p) => p.length >= 40)]);
const tokenIn = (text) => tokenParts.find((p) => text.includes(p));
if (!LOG_DIR) {
  skip("gateway, console backend and frontend logs", "set E2E_LOG_DIR, or run `make e2e-auth`");
} else {
  for (const name of ["gateway.log", "backend.log", "frontend.log"]) {
    const file = join(LOG_DIR, name);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const lines = text.split("\n").filter(Boolean).length;
    check(`${name}: not empty (${lines} lines), no token, code or email link, no "eyJ", no password`,
      lines > 0 && !tokenIn(text) && !text.includes("eyJ") && !text.includes(PASSWORD) && Object.values(NEW_PASSWORDS).every((p) => !text.includes(p)));
  }
  const gwLog = readFileSync(join(LOG_DIR, "gateway.log"), "utf8");
  check("gateway.log has one line per direct request (the scan saw real traffic)", traced.every((c) => gwLog.includes(c.trace)));
}
const since = env.E2E_STARTED_AT;
for (const svc of ["keycloak", "postgres"]) {
  const text = execFileSync("docker", [...COMPOSE, "logs", "--no-color", ...(since ? ["--since", since] : []), svc], { encoding: "utf8", maxBuffer: 64 << 20 });
  check(`${svc} container log: no token from this run`, !tokenIn(text));
}

finish();
