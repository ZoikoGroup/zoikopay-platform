# Local merchant onboarding and passkeys (TEST only)

Prerequisites: Docker Desktop/Engine with Compose v2, Node.js 22.16+ and npm. `make` runs the repository stack targets (Windows: Git Bash plus make, or WSL). Backend startup itself is plain Node.js and works from PowerShell, Terminal, or a Linux shell. No Homebrew, local PostgreSQL, OpenSSL CLI, or installed ClamAV is required. Sandbox bootstrap files are checked out with LF endings even when Windows uses autocrlf.

1. From the repository root, run `make up`. Compose initializes `onboarding-db`, `passkeys-db`, and `document-scanner` alongside the existing stack. ClamAV's first signature download can take several minutes. Its official image is x86-only and runs through Docker emulation on Apple Silicon; allow sufficient Docker memory (at least 6 GB for the full stack).
2. Run `npm ci` in `backend/` and `frontend/`.
3. In `backend/`, run `npm run dev`. It reads existing `.env` overrides without editing them, supplies local TEST database/scanner defaults, and generates `backend/.data/compose-onboarding/data.key` exactly once. Keep that gitignored key with its encrypted database; losing it makes existing records unreadable. Never commit or print it.
4. In `frontend/`, run `npm run dev`. Continue using the existing gateway startup and identity configuration described in the auth runbook. This setup does not alter Keycloak, login, or membership grants.
5. Open the console and enter KYC/KYB onboarding with an authorised account. Windows users should keep their checkout/key in a private user directory with restrictive inherited ACLs. POSIX systems require mode 0600; key symlinks are rejected on every platform.

## Local configuration

See `backend/.env.onboarding.example`. The runtime PostgreSQL role is `zp_sandbox_runtime` (local-only default password `local-only-sandbox-runtime`), database `zoikopay_sandbox`, on loopback ports 55481 (onboarding) and 55490 (passkeys). ClamAV listens only on loopback port 3310. Override `ZP_ONBOARDING_PORT`, `ZP_PASSKEYS_PORT`, `ZP_SANDBOX_PASSWORD`, and `ZP_CLAMAV_PORT` in `deploy/compose/.env`; backend startup reads the same settings. Shell environment wins. Explicit `ONBOARDING_*` and `PASSKEY_DATABASE_URL` settings take precedence. An old custom Homebrew database URL will continue to be honoured; remove that override to use Compose. Old private `.data/*/runtime.json` files are no longer loaded.

Only the dedicated sandbox services mount `backend/sql/sandbox`. Their empty volumes initialize separate schemas owned by a NOLOGIN role. Runtime roles are NOSUPERUSER, NOBYPASSRLS, NOINHERIT, not table owners, and cannot SET ROLE to the schema owner. RLS stays forced. Recovery-code tables are included in the passkey database, with append-only history restrictions. No gateway migrations, application grants, or production databases change.

Initialization is **first-volume creation only**, following PostgreSQL's entrypoint semantics. Restarting preserves records and does not replay CREATE TABLE statements. Future upgrades need reviewed versioned migrations. Do not reset a database to upgrade it. `make nuke` deletes local stack volumes, including these sandboxes. The host encryption key is retained; back it up privately with any database dump.

## Document scanning

The backend streams bytes directly to ClamAV's INSTREAM protocol: no document is mounted into the scanner or logged. A VERSION check must report valid signatures no older than 48 hours. Only an exact clean response releases quarantine. Infection returns INFECTED; missing/stopped scanner, stale signatures, timeout, malformed responses or scanner errors return UNAVAILABLE. Freshclam in the container updates signatures. On first boot the daemon may need its periodic database reload after the initial download; until the fresh database is loaded (up to ten minutes), uploads remain UNAVAILABLE. The original explicitly configured executable scanner remains available; production receives no automatic TCP-scanner defaults.

Check `docker compose -f deploy/compose/compose.yaml ps` and `docker compose -f deploy/compose/compose.yaml logs document-scanner` if uploads remain unavailable. ClamAV download throttling/network failure must be repaired; never bypass scanning or label unavailable evidence clean.

## Verification

- `npm run test:local-setup` in backend checks key reuse, overrides, and production/LIVE refusal.
- `npm test` in backend covers scanner protocol and fail-closed cases; frontend tests cover revised headings.
- `make up` checks fresh Compose initialization/health. Repeating it must preserve existing volumes.
- `make e2e-auth` remains the existing real-auth regression check. It resets its selected Compose stack and temporarily changes its test realm, so run only on a disposable isolated project, never against personal data. This PR does not change that test's login configuration.

Production still requires managed keys, hardened databases/scanning, configured providers and separately approved activation. Local drafts and passkeys do not simulate verified merchants or enable live payments.

## Continuing an owner registration

The merchant-owner entry point resumes a saved DRAFT or INFORMATION_REQUIRED application. A dedicated lookup finds it even outside the first queue page. Creation requests are serialized by the sandbox's tenant/legal-entity scope in PostgreSQL, so double clicks and concurrent tabs cannot create another open registration through the API. Existing legacy duplicates are retained unchanged; Continue selects the most recently updated open application deterministically, and saved applications remain selectable. No cleanup/deletion migration runs.

An unfinished application has the sandbox business name as a display label, without filling the legal business name automatically. Search, status filtering and pagination belong to the staff review queue, not the owner entry page. The dialog focuses its loaded heading and keeps keyboard focus in the native modal; use Save and exit to leave safely.
