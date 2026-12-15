# Local sandbox backup code — schema approval package, revision 1

Proposal: `docs/reports/proposals/0002_passkey_recovery.sql`. Applied after explicit user approval to the dedicated local passkey database only. See final validation below.

Target: only the new dedicated local passkey database (`zoiko_passkeys`, private Unix socket port 55490). Existing financial and onboarding databases are excluded.

- `recovery_codes`: random UUID ID; account/environment/issuer scope; SHA-256 digest of account-bound 160-bit random code; ACTIVE/USED/REPLACED status; database-assigned creation and closing timestamps. No plaintext secret stored. One partial unique index prevents multiple active codes per account. Existing codes and passkeys are not backfilled or changed by migration.
- `recovery_events`: identity event ID, scope, code UUID, ISSUED/USED/REPLACED action, database timestamp. Composite foreign key binds scope to the code; uniqueness prevents duplicate lifecycle events. Only the database lifecycle trigger produces events. Updates/deletes rejected; runtime receives no event mutation grants except INSERT for the guarded code trigger.
- FORCE RLS on both tables enforces the existing account scope setting, including WITH CHECK. Runtime is not superuser, not owner, and cannot bypass RLS. Advisory transaction locks serialize issuance and recovery; partial uniqueness adds database defense.
- Runtime grants after migration: SELECT/INSERT/UPDATE on recovery_codes, SELECT/INSERT on recovery_events, USAGE on its identity sequence, DELETE on passkeys for explicit user recovery. No code deletion or schema-owner privileges.
- Recovery requires an authenticated password session, re-verification of that password by the identity provider with matching subject, and one unused code. It consumes the code, removes only that account's local passkeys and challenges atomically, and clears this session's step-up. No KYC, capability, payment approval or identity-provider MFA bypass.
- Plaintext code returned once over the same-origin authenticated POST, with Cache-Control: no-store. No code retrieval endpoint, browser storage or log body. UI keeps code only while modal open; merchant may deliberately copy or download. Hosted Zoiko iD recovery is separate.
- Rotation requires a fresh verified local passkey. Code use rate limited. Database failure rolls back all credential changes. Session-save failure after commit fails closed; sign in again. Other sessions are not centrally revoked; production remains blocked. Existing console audit is development memory; code lifecycle events are persisted in the new tables. Email recovery notifications are not connected.

Tests before approval: unit/frontend/route tests without applying schema. After approval: lifecycle, concurrent/replay/wrong-account tests in the dedicated sandbox with synthetic account; row security, immutable events, timestamp guards and browser virtual-authenticator flow. This stores only fictional test credentials, no real merchant data.

Rollback: stop offering local backup code actions; revert feature hunks. Retain recovery tables and history; do not drop populated recovery tables. Revoke new runtime grants if disabling. Existing passkey creation continues if recovery schema unavailable; UI reports backup unavailable. No migration catalogue exists for this separate security schema, so retain the SQL approval package as deployment evidence.

Guidance: https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html

Executable checks (after explicit SQL approval/application only):

```
PASSKEY_TEST_DATABASE_URL=<approved-url> node --import ./backend/node_modules/tsx/dist/loader.mjs backend/scripts/security/recovery-db.mts
PASSKEY_TEST_DATABASE_URL=<approved-url> node --import ./backend/node_modules/tsx/dist/loader.mjs backend/scripts/security/recovery-browser.mts
```

The database script retains synthetic append-only lifecycle records. Browser script uses a fictional test session and Chrome virtual authenticator, not a real identity provider or physical-device validation. Neither script applies SQL.

## Implementation and validation

Implemented: backup-code dialog, download/copy/acknowledge, automatic issuance request after verified passkey registration, explicit replacement confirmation, password-plus-code local recovery, atomic consumption/removal, account scoping, no-store responses, TEST-only enforcement, safe audit metadata. Changed: backend/src/security/passkeys.ts, new backend/src/security/recovery.ts, backend/src/routes/index.ts, backend/src/types/express.d.ts; frontend/src/pages/MerchantOnboarding.tsx, new BackupCodeDialog.tsx and its tests, onboarding.css; new recoveryCode.test.ts and recovery test scripts; existing onboarding component test updated for the new button label.

Actual checks: backend 313 tests / 34 files passed; frontend 131 tests / 14 files passed. Both lint commands, backend typecheck/build and frontend typecheck/build passed. Frontend build retains the existing chunk-size advisory. New SQL and database/browser recovery tests are NOT EXECUTED pending explicit schema approval. Consequently this is implemented code, not an activated or database-verified recovery feature. Existing passkey enrollment still operates without the new schema and reports backup setup unavailable honestly.

No migrations applied during this task. No deployment, live payments, existing KYC or financial record changes.

## Duplicate registration correction

When the browser reports ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED / InvalidStateError, the frontend now requests a fresh authentication challenge, asks the existing passkey to sign it, and waits for server verification before reporting “Existing passkey verified.” A duplicate error alone never counts as successful verification. Cancellation or rejected signatures remain errors. New frontend helper: services/passkeys.ts and passkeys.test.ts; existing MerchantOnboarding.tsx invokes it.

Latest frontend regression: 135 tests / 15 files passed; lint and production build passed. Chrome virtual authenticator against the approved dedicated local passkey database: registration HTTP 200, native duplicate rejection observed, signed authentication HTTP 200, replay HTTP 400. Evidence: /private/tmp/zoiko-duplicate-passkey-browser-evidence.json. Fictional test session only; no physical-device claim. No recovery migration applied; backup-code activation still awaits approval.

## Approved application and final validation — 12 December 2026

User explicitly approved application. Revision 1 and the documented runtime grants were applied successfully to `zoiko_passkeys` on its private socket, port 55490. No financial or KYC database was targeted. Earlier pending-approval statements above describe the pre-approval stage and are superseded by this section.

Dedicated database executable check: PASS for issuance, no second reveal, rotation, wrong-account rejection, concurrent one-time consumption, account credential removal, digest-only storage, immutable history, terminal states, RLS read/write isolation and transaction rollback. Synthetic test history retained.

Chrome virtual-authenticator browser/API journey: registration 200, replay rejected 400, authentication 200; two concurrent password-and-code recovery requests returned 200 and 400, proving one successful consumption. Evidence: `/private/tmp/zoiko-backup-browser-evidence.json`. This uses fictional test identity-provider sessions and a virtual authenticator; physical-device and genuine external identity-provider testing are not claimed.

Regression evidence retained: backend 313 tests in 34 files; frontend 135 tests in 15 files; lint, type checks and builds passed as recorded above. The local running backend can use the new tables without restart. Users must verify their passkey again to issue a backup code; previously issued plaintext codes are never retrieved.

Production remains blocked by the session revocation, durable general audit and notification dependencies documented above. No deployment or live-payment activation. Rollback remains feature disablement with recovery history retained.
