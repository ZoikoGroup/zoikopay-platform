# Direct passkey enrollment

Add passkey now calls SimpleWebAuthn startRegistration and the native WebAuthn prompt directly. No navigation or popup occurs for passkeys. Existing hosted enrollment for other security methods is preserved.

Server verifies challenge, origin, relying party, user presence and user verification. PostgreSQL stores public keys, counters, device transports and names, never private keys, PINs or biometric data. Challenges are server persisted, scoped to issuer/environment/account, expire after five minutes, and are atomically consumed before verification. Authentication locks the credential while checking/updating counters. Existing permissions are not changed. Registration errors never grant enrollment.

## Actual checks
- 310 backend tests passed.
- 128 frontend tests passed, including no-popup and fail-closed unavailable storage.
- Backend typecheck and both lint checks passed. Frontend build passed (existing chunk-size warning).
- Chrome virtual authenticator + disposable PostgreSQL: registration 200, replay 400, signed authentication 200. This is genuine WebAuthn cryptography using a virtual device, not a physical-device or external identity-provider validation.
- Non-superuser row isolation: wrong account scope sees no credential. Transactional schema rollback retains the credential.

## Migration and activation
New db/migrations/security/0001_passkeys.sql was applied ONLY to an isolated disposable PostgreSQL instance under /private/tmp. No existing database or runtime configuration changed. Set PASSKEY_DATABASE_URL only after separately approving an application database migration. Until then Add passkey fails closed with storage unavailable. Direct enrollment is intentionally blocked in production pending independent security review. Local origin must match CONSOLE_PUBLIC_ORIGIN exactly (localhost and 127.0.0.1 are different relying parties).

Database runtime role must be non-superuser with NOBYPASSRLS and minimum schema/table privileges; database owner/migration access must not be used at runtime. Scope is a server derived account boundary, not a merchant-controlled tenant parameter.

## Remaining scope
Physical device/browser acceptance; full passwordless login entry and credential revocation/recovery lifecycle; persisted immutable security audit rather than existing console audit; production RP configuration and release review. Authentication verification is implemented as signed-in step-up, not a new unauthenticated login method. Recovery codes remain with Zoiko iD; none are fabricated locally. This is not a production readiness claim.

## Reproduction
From repository root, with the schema in an explicitly approved disposable database:
PASSKEY_TEST_DATABASE_URL=... node --import ./backend/node_modules/tsx/dist/loader.mjs backend/scripts/security/passkey-browser.mts
Script uses Chrome virtual authenticator and synthetic directory fixture account. It does not contact live providers.

## Rollback
Leave PASSKEY_DATABASE_URL unset to disable direct enrollment. Revert only direct-passkey task files/hunks, retaining unrelated user changes. Do not drop a populated credential schema; preserve keys for recovery and export review. Disposable database was stopped and removed after checks.

Reference: https://simplewebauthn.dev/docs/packages/server and https://simplewebauthn.dev/docs/packages/browser/
