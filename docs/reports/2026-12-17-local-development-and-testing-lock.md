# Zoiko Pay Local Development and Testing Phase

Date: 2026-12-17
Status: COMPLETE & LOCKED
Scope: local development, offline verification and integration-test evidence only

This phase is complete and locked. It does not establish provider sandbox success, production readiness or real-document accuracy.

## Completed and locked

- Local TEST onboarding and verification implementation.
- Sumsub, Trulioo, Cashfree and OCR contract/fake-gateway implementations.
- Application lifecycle status derivation.
- Retry, timeout, provider-outage and exhaustion handling.
- Fail-closed country, consent, binding and provider-order controls.
- Existing two-reviewer approval requirement.
- Existing payment activation restriction.
- Automated approval disabled by default.
- Super Admin navigation behavior.
- OCR synthetic acceptance and offline verification evidence.
- Docker serialization fix for the integration target.

## Final evidence

- Backend Vitest: 961 passed, 1 skipped.
- Frontend Vitest: 479 passed.
- Lifecycle/provider orchestration: 48 passed.
- Navigation: 8 passed.
- Merchant onboarding: 322 passed.
- Complete Go integration suite: passed with package serialization.
- Backend/frontend typecheck: passed.
- Backend/frontend build: passed.
- Backend/frontend lint: passed.
- Go lint: 0 issues.
- Go vulnerability scan: no vulnerabilities found.
- Docker, PostgreSQL and Keycloak integration: passed.

## Explicitly not completed

- No real Sumsub sandbox transaction.
- No real Trulioo sandbox transaction.
- No real Cashfree sandbox transaction.
- No public callback exposure.
- No real reviewer grants.
- No automated approval activation.
- No live verification activation.
- No payment activation.
- No production deployment.
- No production database migration.

## Restrictions

Do not:

- Enable provider credentials.
- Call live or sandbox provider APIs.
- Expose public callbacks.
- Activate automated merchant approval.
- Relax sanctions or other fail-closed controls.
- Change the two-reviewer requirement.
- Enable payments.
- Deploy or migrate production databases.
- Commit or push as part of this lock.
