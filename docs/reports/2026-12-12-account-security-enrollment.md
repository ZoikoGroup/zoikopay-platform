# Account security enrollment — local implementation

Implemented a compact account security step with passkey, security key, authenticator and recovery-code enrollment through existing Keycloak OIDC. Browser/device PIN dialogs and recovery secrets remain with the identity provider and authenticator. No simulated enrollment success is generated.

## Changed files for this task
- backend/src/controllers/securityEnrollmentController.ts (new)
- backend/src/integrations/oidc.ts
- backend/src/types/express.d.ts
- backend/src/routes/index.ts
- backend/test/securityEnrollment.test.ts (new)
- frontend/src/pages/MerchantOnboarding.tsx
- frontend/src/pages/MerchantOnboarding.test.tsx
- frontend/src/styles/onboarding.css

Existing unrelated changes remain untouched. No migration, deployment or live activation.

## Security
Authenticated TEST sessions only; allowlisted required actions; existing origin protection and rate limit; PKCE/state/nonce transaction; five-minute callback expiry; one-use callback transaction; subject binding; credential registry confirmation; audit events without credential secrets. Continue requires the existing backend-confirmed security gate. Failed refresh clears stale confirmation. Recovery codes alone do not satisfy that gate.

## Validation
305 backend tests and 127 frontend tests passed. Backend type checking, backend and frontend builds, and both lint checks passed. Tests include missing authentication, invalid origin, successful mocked provider callback with credential registry confirmation, callback replay, cancellation, wrong state, identity mismatch and absent credential. These are automated fixtures, not genuine Keycloak enrollment evidence.

Desktop/mobile browser screenshot checks remain NOT VERIFIED: the isolated browser harness encountered module/router setup failures and failed to open the application.

## External validation required
Keycloak must enable the relevant required actions and authorize the exact /auth/security/callback redirect URI. Validate each action with a real sandbox identity and supported browser authenticator, including cancellation and recovery-code lifecycle. No genuine passkey/security-key/TOTP enrollment was demonstrated in this task. Exact native dialogs vary by device and password manager.

Official reference: https://www.keycloak.org/docs/latest/server_admin/ (Application Initiated Actions).

## Rollback
Restore only the listed task hunks from a reviewed backup; do not reset the working tree because it includes pre-existing work. No database rollback is needed.

## Follow-up: application continuity
Enrollment now retains a validated application reference and returns to that application. Opening the security step fetches authoritative security status automatically; callback query parameters never grant enrollment. Callback also enforces TEST environment and revokes the exchanged refresh token before subject validation. Added return-path and invalid-reference regression coverage. 306 backend and 127 frontend tests passed; backend typecheck and lint passed, frontend lint passed. Genuine enrollment remains externally unverified.

## Production account-security preparation
Production enrollment is now supported behind SECURITY_ENROLLMENT_PRODUCTION_ENABLED=true (default false), with OIDC_SSO_ENABLED=true and HTTPS console public origin and OIDC issuer required. Both start and callback enforce this gate. No runtime environment settings were changed. Production identity realm/client credentials and redirect allowlist must be configured separately from sandbox; WebAuthn relying-party ID/origins and required actions must match the actual production domain. Genuine enrollment, cancellation, recovery and subsequent authentication must pass independently before release. Account-security enrollment does not authorize financial capabilities.

308 backend tests passed, including production disabled, insecure production configuration rejected and explicit HTTPS production enrollment allowed using fixture IdP. Type checking and lint passed. No production deployment, genuine production enrollment or live financial activation occurred.
Rollback: revert only the production flag and controller/test hunks; leaving the flag unset disables production enrollment immediately.
