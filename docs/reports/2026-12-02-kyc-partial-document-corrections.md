# KYC partial document correction — 2 December 2026

## Implementation

The existing application, evidence and approval architecture is retained. No historical records were removed, no migration was required, and no live provider or payment capability was enabled.

- Review requests accept an optional `correction_document_ids` list with the existing mandatory reason. The backend validates distinct, current evidence IDs within the same tenant-scoped application and rejects foreign or superseded evidence. References are only accepted for an information request.
- Correction references and the masked reason are persisted in the existing append-only, versioned decision/audit record. The application response exposes the latest applicable request during Information Required.
- Reviewers can select affected documents. Merchants see the requested corrections and an explanation that other files remain saved. Both frontend and backend block resubmission until explicitly requested documents have been replaced.
- Existing replacement supersedes only the affected evidence and recursively invalidates dependent links. Unaffected evidence IDs, encrypted files and historical checks remain intact. Linked slots must be supplied again or explicitly relinked to the new compatible original; security scanning and checks are not inherited.
- Resubmission deliberately runs fresh checks for all current required evidence and verification requirements. Retaining an upload does not grandfather its old verification result into a new submission. No reupload is required for unaffected files.
- Existing independent recommendation/checker, current-version approval binding, mandatory-check and payment-ineligibility controls remain in force. An Information Required decision is not partial merchant approval.

General information requests without document targets remain supported for profile corrections and provider-access issues. Document-specific requests should select the relevant uploads and describe each correction in the decision reason.

## Regression evidence

New integration coverage exercises one altered bank document among otherwise retained evidence; targeted correction audit/response; rejection of a superseded correction reference; approval and payment blocking; unchanged file IDs and ready status; fresh submission checks; preserved old attempts; and independent reapproval. Expanded linked-PAN coverage confirms original and linked invalidation, mandatory relinking, and separate fresh scan attempts for both slots. These use explicitly synthetic fixtures in disposable PostgreSQL only.

New frontend tests cover merchant correction guidance and disabled resubmission, and the reviewer selection/request payload.

## Verification results

- Full API/database integration suite: **125 passed**, including the new targeted-correction lifecycle and expanded linked-slot test (`/private/tmp/partial-full-integration-final.log`).
- Backend/domain unit suite: **159 passed** (`/private/tmp/partial-unit.log`).
- Frontend suite: **137 passed**, including two new correction UI tests (`/private/tmp/partial-ui-final.log`).
- API/worker TypeScript build, frontend production build, frontend lint, touched backend/test ESLint, module boundaries and whitespace checks passed. Vite retains its existing advisory about bundle size.
- No browser automation was run for this change; UI behavior was checked with component tests. No real merchant data or provider accounts were used.

## Limits

This change does not make synthetic evidence real verification. External provider credentials/entitlements remain required. Live payments remain disabled. The separately documented existing Sumsub poll/callback ordering issue is outside this correction change and remains a readiness limitation; no production-ready claim is made.

## Local runtime

Rebuilt sandbox API/worker and applied with Compose `up -d --wait api worker`; API and worker healthy. Existing volumes and historical applications were preserved. Runtime build/start logs: `/private/tmp/partial-runtime-build.log`, `/private/tmp/partial-runtime-up.log`.
