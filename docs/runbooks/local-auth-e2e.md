# Runbook: local stack and the authentication end-to-end check

How to set up the local stack from scratch, sign in to the console, and run
`make e2e-auth`, the end-to-end check of authentication and authorization
against real Keycloak, Postgres and the Go gateway.

**Local and synthetic only.** Everything here uses the local Docker stack, the
fictional users of the local Keycloak realm and the synthetic seed. No real
person, merchant, money or provider is involved. The passwords and secrets in
this repository are local development values; never reuse them anywhere else.

## 1. Prerequisites (once)

- Docker Desktop (running), Go 1.26, Node.js 22 or later, GNU make, curl.
- On Windows, run `make` and the scripts from **Git Bash**.
- Install the console dependencies:

  ```sh
  (cd backend && npm ci)
  (cd frontend && npm ci)
  ```

## 2. Settings: the env files

All settings are local development values for synthetic data. Each real
`.env` file is gitignored and stays on your machine; a committed
`.env.example` next to it lists the same settings with placeholder values.
Never put a real credential in either.

| File | Committed? | Used by | Needed? |
|---|---|---|---|
| `backend/.env.example` → `backend/.env` | template yes, `.env` no | console backend (`npm run dev`) | **Yes**: copy it before starting the backend |
| `deploy/compose/.env.example` → `deploy/compose/.env` | template yes, `.env` no | Docker stack, `make` targets, `scripts/local-env.sh` | Optional: only to change ports or local passwords |
| `frontend/.env.example` → `frontend/.env` | template yes, `.env` no | frontend dev server | Optional: only if the backend is not on `localhost:4000` |

```sh
cp backend/.env.example backend/.env
cp deploy/compose/.env.example deploy/compose/.env   # optional
cp frontend/.env.example frontend/.env               # optional
```

The Go services have no `.env` file. `scripts/local-env.sh` sets their
settings when you run `make run-<service>` (and `make e2e-auth`): it builds the
database addresses from the compose ports and passwords, and sets the access
token checks, `ZP_ENVIRONMENT=TEST` and the grant administration lifetimes. The
gateway refuses to start without `ZP_ENVIRONMENT`, `ZP_INVITATION_TTL`,
`ZP_ACCESS_REQUEST_TTL`, `ZP_SANDBOX_GRANT_TTL` (owner grant of a new TEST
sandbox; local 2160h) and `ZP_SANDBOX_DAILY_LIMIT` (sandboxes per 24 hours;
local 200, OPEN_QUESTIONS Q42); to change them, set them in `deploy/compose/.env`
(they are listed there, commented out).

Changing a value in `deploy/compose/.env`:

- Docker and `scripts/local-env.sh` read the file, but the `Makefile` does not:
  `make migrate` and `make e2e-auth` use the same defaults as the template. If
  you change `ZP_PG_PORT`, `ZP_MIGRATOR_PASSWORD` or `ZP_APP_PASSWORD`, export
  the same value in your shell before running `make`.
- Postgres and Keycloak take their passwords only when their data is created,
  so recreate the stack afterwards (`make nuke && make up`; this deletes local data).

The client secret in `backend/.env` (`OIDC_CLIENT_SECRET`) must match the
`zoikopay-console` client in `deploy/compose/keycloak/zoikopay-realm.json`; the
template's value already does. It is the only Keycloak client the console uses
(ADR 0008). If an older `backend/.env` still has `ACCOUNT_ADMIN_*` or
`OIDC_SSO_*` lines, delete them; they are ignored.

`make e2e-auth` reads `backend/.env.example`, never your `backend/.env`, so it
always runs with the committed local values.

### Real email from Keycloak (optional, for example Gmail)

By default Keycloak sends every email (verify email, forgot password) to
Mailpit at http://localhost:8025, and nothing leaves your machine. To send real
email instead, type these settings into your git-ignored `deploy/compose/.env`
yourself (names only here; never commit a value, never paste the password in a
chat, ticket or log):

| Setting | Meaning | Gmail |
|---|---|---|
| `ZP_SMTP_HOST` | SMTP server | `smtp.gmail.com` |
| `ZP_SMTP_PORT` | Port (STARTTLS is used when the host is set) | `587` |
| `ZP_SMTP_USER` | SMTP login | the sender Gmail address |
| `ZP_SMTP_PASSWORD` | SMTP password | a Google **App Password** (needs 2-Step Verification), not the account password |
| `ZP_SMTP_FROM` | Sender address | the same Gmail address |

`deploy/compose/compose.yaml` passes them to Keycloak as `ZP_KC_SMTP_*`, and
the realm file reads only `${ZP_KC_SMTP_*}` placeholders, so the password
is never written to a committed file. Leave them empty to go back to Mailpit.
Go services never receive them (`scripts/local-env.sh` removes them).

Keycloak reads the settings when it imports the realm, so recreate it after a
change:

```sh
docker compose -f deploy/compose/compose.yaml up -d --force-recreate keycloak
```

This re-imports the realm and **deletes accounts you registered locally**
(seeded users come back). To change only the email settings and keep accounts,
run `make keycloak-email` instead: it sets the realm's email from `.env` through
Keycloak's admin API (`make keycloak-email-test` also sends a test verification
email to the sender address). Keycloak's container keeps the settings it was
created with: whenever they differ from `.env`, the next `make up` recreates it
and deletes accounts you registered. `make e2e-auth` always clears these
settings for its run and reads the emails from Mailpit; when it finishes, pass
or fail, it recreates Keycloak with the settings in `.env` (Gmail if `ZP_SMTP_*`
are set, Mailpit if not), while it holds only that run's test accounts, so a
later `make up` leaves it alone (OPEN_QUESTIONS Q42 42.14, 42.L7).

## 3. Start the local stack

From the repository root:

```sh
make up            # Postgres, Keycloak (with the Zoiko Pay sign-in theme), Mailpit, Temporal, MinIO, Grafana
make migrate       # applies db/migrations as zp_migrator
make seed-local    # synthetic tenants, merchants and grants for the merchant users
```

`make seed-local` gives grants only to the merchant users: two Northwind owners
(`merchant.owner` and `merchant.owner.b`, so grant administration has an
independent checker) and the merchant operations, finance, developer and viewer
users. Platform staff (super.admin, ops.agent, iam.admin, …) get no grant, so
they sign in with no access (OPEN_QUESTIONS Q39 39.3). It runs as the database
superuser, which stands in for tenant provisioning: only provisioning may
create owner grants (Q40 40.6). Re-running it is safe; it also replaces expired
or revoked seed grants.

## 4. Run the gateway and the console

Three terminals, from the repository root:

```sh
make run-gateway                  # Go gateway on http://localhost:8080
(cd backend && npm run dev)       # console backend on :4000 (reads backend/.env)
(cd frontend && npm run dev)      # console on http://localhost:5173
```

For the backend, copy `backend/.env.example` to `backend/.env` first. The
`.env` file is gitignored and must stay that way.

Open http://localhost:5173. The console sends you to the one sign-in page
(Keycloak with the Zoiko Pay theme, http://localhost:8180). Type a local realm
user's email or username, for example `merchant.owner`, `merchant.ops` or
`merchant.viewer`, then the password. The password is the local realm password
your team uses; it is set in `deploy/compose/keycloak/zoikopay-realm.json`.

**Register** on that page asks for email, full name, country and password,
then opens the TEST dashboard straight away with the person's own TEST sandbox
("<Full name>'s sandbox", OPEN_QUESTIONS Q42). A setup wizard opens over it
(business, website, needs, how to set up, first steps); every screen has
**Skip**, and the answers are kept by the console only (Q42 42.16). The Setup
guide at the bottom right starts with **Verify your email**: it opens Keycloak's verify page and sends a link (to
Mailpit at http://localhost:8025, unless you set real email above). **Verify
your business**, at the top right of the sandbox strip, opens once the email is
verified. **Forgot password?** sends its link the same way. Which page you
register from does not matter: Keycloak marks every account an administrator
creates as `provisioned` (the seeded users included), and any other account
with no access gets its sandbox at sign-in, or a **Create my sandbox** button
(Q42 42.15).

What you should see:

- `merchant.owner`: both Northwind merchants.
- `merchant.ops`: Northwind UK only.
- `merchant.viewer`: Alder only.
- `super.admin` and other staff: the "no access" page.

## 5. Run the end-to-end check

```sh
make e2e-auth
```

It **deletes all local stack data** (`make nuke`), starts the stack clean,
migrates, seeds, starts its own gateway, console backend and frontend, runs
the checks, then stops those three servers. It takes about 3 minutes, mostly
one 61-second wait for a short-lived token to expire.

Before you run it:

- Stop any gateway, console backend or frontend you started yourself.
  Ports 8080, 4000 and 5173 must be free.
- Accept that accounts you created in the local realm, and local database
  rows, will be gone.

Each check prints `PASS`, `FAIL` or `SKIP`, then a total. The exit code is 0
only if every check passed. Server logs are kept in the directory printed at
the end (`gateway.log`, `backend.log`, `frontend.log`, `seed.log`).

What it checks:

| Area | Checks |
|---|---|
| Sign-in page | The console redirects to the Zoiko Pay sign-in page (PKCE, no password in the console); the password grant and the old `/auth/login` routes are gone; a wrong password and an unknown email get the same words |
| Valid login | Real Keycloak tokens from the sign-in page; the gateway's `GET /v1/principal` and the console show only the grants in `merchant.memberships`; staff get nothing |
| Bad tokens | Missing, empty, wrong scheme, garbage, `alg: none`, tampered payload, attacker-signed, algorithm confusion, embedded key, ID token, refresh token, wrong audience, other issuer and expired: all **401** with one identical body |
| Tenant isolation | Another tenant's merchant, a sibling merchant without a grant, an unknown or malformed ID: identical **404**. Own merchant without the permission: **403** |
| Forged authority | Forged headers and query values; real Keycloak-signed tokens carrying forged tenant, persona, realm-role and user-metadata claims: nothing changes |
| Revocation | A grant an owner revokes through the gateway is denied on the next request, for the same token and the same console session; a new grant restores access |
| Grant administration | Invite, accept, request, approve, access works, revoke, denied, with a fresh synthetic user; maker ≠ checker ≠ member, never above the delegator, single-use invitations, stale versions, owner roles refused, a grant event for every change, and the database refusing a grant the runtime role writes directly (Q40) |
| Accounts | Create account (email, full name, country, no username; weak password and missing country refused), straight to a TEST sandbox as owner, Verify your business locked, verify email from the dashboard through Mailpit, Verify your business submitted, change email (must be verified again), change password on Keycloak's page, forgot password (same answer for an unknown email) and reset; step-up by a fresh sign-in that returns to the same page |
| Audit | Every gateway request has exactly one entry in `governance.audit_events` with the right status and outcome; 401s have no actor, 404s no tenant; every console request is audited through the gateway |
| Logs | No token, authorization code, email link or password in the gateway, console backend, frontend, Keycloak or Postgres logs, or in the audit table |

The check briefly changes the local realm (a 5-second token lifespan, extra
claims and roles) and puts every change back. It refuses non-local URLs.

Options:

- `E2E_KEEP_STACK=1 make e2e-auth` reuses the running stack instead of
  resetting it. It is faster but not a clean run.
- `npm --prefix backend run test:e2e` runs only the checks, against servers
  you started yourself. The log-file checks are then skipped (`SKIP`).

## 6. Notes and troubleshooting

**Windows: integration tests and `DOCKER_HOST`.** Run the full Go integration
suite with Docker's pipe set for that one command:

```sh
DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine make test-integration
```

Without it, parallel test packages can fail in under two seconds with
"rootless Docker is not supported on Windows". `make e2e-auth` does not need it.
There is no C compiler on a default Windows setup, so `-race` cannot run
locally; run `go test -tags integration ./...` instead of the make target if it
complains. CI runs on Linux.

**Windows: console tests.** Run `npm test` in `backend/` or `frontend/` from
PowerShell, or from a shell whose working directory uses the same drive-letter
case as Node sees. If every test file fails with "Cannot read properties of
undefined (reading 'config')", the drive letter's case is the cause, not the
code.

**Windows: Spectral.** `make lint-openapi` from Git Bash needs
`MSYS_NO_PATHCONV=1` so Docker receives `/work` unchanged.

**Keycloak realm changes need a new container.** Keycloak imports
`deploy/compose/keycloak/zoikopay-realm.json` only when it creates the realm,
which happens only in a new container. After editing the realm file, recreate
the container:

```sh
docker compose -f deploy/compose/compose.yaml up -d --force-recreate keycloak
```

This also deletes accounts created in the local realm since the last import.
`make nuke && make up` does the same for the whole stack.

**Postgres roles on an old data volume.** Roles come from
`deploy/compose/postgres/init/01-roles.sql`, which runs only when the data
volume is new. If `make migrate` fails because a role such as `zp_audit` is
missing, run `make nuke && make up && make migrate` (this deletes local data)
or create just that role with the statement from the init script.
The TEST sandbox migration (`merchant` 00006) needs the role
`zp_sandbox_provisioner`, added on 2026-12-10: on an older volume, create it
with the two statements for it in the init script, or recreate the stack.

**Sign-in limits.** Passwords are checked only by Keycloak, which locks an
account for 1 to 15 minutes after 10 wrong passwords (never permanently;
OPEN_QUESTIONS Q41 41.12). The console allows 30 sign-in starts and 30
callbacks a minute per address; a script that goes faster gets `429`.

**No email arrives.** Check Mailpit at http://localhost:8025. If it is
empty, check that the `mailpit` container runs (`make up` starts it) and that
Keycloak was recreated after the realm change (below).

**A staff user has access.** Access is exactly the user's live rows in
`merchant.memberships`. If a staff user has a role, a merchant grant exists for
their Keycloak ID, for example from earlier manual testing. `make e2e-auth`
starts clean, so it never sees such rows.

**Ports in use.** `make e2e-auth` stops before touching anything if 8080, 4000
or 5173 is in use. Stop the process listening there and retry.
