# Priority 1: merchant-facing KYC risk disclosure correction

Date: 2 December 2026. Environment: isolated local sandbox.

Only the approved security correction was implemented. No alternative KYC route, regulatory-policy change, new verification provider, schema migration or live activation was introduced.

## Implemented

- An authenticated API response projection removes internal risk assessments, scores, levels, reasons, investigation flags, reviewer assignment/escalation metadata and private decision material from merchant responses. Authorization uses the server-resolved actor role; changing the browser role cannot obtain reviewer API data.
- Application lists, application details, nested provider/document findings, decision history, correction requests and paginated history use merchant-safe presentation. Operational provider-unavailability messages and explicit simulation/provider provenance remain visible. Verification states are preserved; sanitizing a response cannot create a Passed result.
- Freeform internal reviewer notes and reasons are withheld. Merchants receive generic next-action wording and the affected document references. Originals remain in the staff audit trail. A future separate merchant-message field would need its own approved design; keyword redaction is not treated as safe disclosure.
- Merchant history searches exclude private events and private reason text **before pagination**. Queries cannot reveal private notes through returned counts or cursors. Raw worker/provider-attempt diagnostics remain staff-only; current verification status, attempt counts and request identifiers remain available.
- Risk-bearing payment eligibility explanations are generic in merchant responses. The internal eligibility decision and denial audit code remain unchanged. Ordinary validation and non-risk eligibility reasons retain their existing behavior.
- Frontend components defensively project raw responses, hide internal assessment panels and private history, and suppress previously loaded assessments immediately on a role downgrade. Merchant-submitted business category, capability selections and due-diligence declarations remain intact.

Existing authorized compliance and delegated payment-operations reviewer roles retain their existing internal view. No new role was granted access.

## Changed implementation files

| File | Purpose |
| --- | --- |
| `packages/contracts/src/merchant-kyc-view.ts` | Shared nonmutating merchant presentation and error projections; role and public-history allowlists |
| `packages/contracts/src/index.ts` | Export presentation helpers |
| `apps/api/src/app.ts` | Apply merchant projection at authenticated HTTP serialization; preserve original audit outcome |
| `modules/control/src/application/kyc.ts` | Merchant-safe history search/pagination; retain raw internal records |
| `frontend/src/pages/MerchantOnboarding.tsx` | Safe application/list rendering, reviewer-only diagnostics and decision details |
| `frontend/src/pages/KycVerificationCenter.tsx` | Default-deny internal risk presentation; preserve public progress and capability status |
| `frontend/src/pages/KycHistoryExplorer.tsx` | Public history presentation; hide internal attempt diagnostics |

Regression files: `packages/contracts/src/merchant-kyc-view.test.ts`, `apps/api/test/sandbox.test.ts`, and the three corresponding frontend page test files.

## API evidence

The isolated HTTP regression uses real signed test JWTs and a disposable PostgreSQL database. It covers merchant administrator and merchant viewer identities, plus an authorized compliance reviewer:

| Path / operation | Merchant result | Authorized reviewer result |
| --- | --- | --- |
| `GET /v1/merchant_applications` | No risk level, reviewer workload or escalation metadata | Existing internal list view preserved |
| `GET /v1/merchant_applications/:id` | No assessment/snapshot; submitted declarations and evidence retained | Computed assessment and original review note retained |
| `GET /v1/merchant_applications/:id/history` | Private-note search returns no rows/cursor; public events use safe details | The same private-note search finds the original record |
| History `category=attempts` | Empty merchant-safe page | Existing diagnostic access preserved |
| `POST /v1/payment_intents` for duplicate-identity-held fixture | HTTP 403 with generic `application_review_required` explanation | Internal duplicate-identity hold remains present |

Browser reproduction before the API deployment confirmed that the running API exposed the merchant's internal score, even while the revised UI already hid it. After deployment, the actual console proxy response and Chrome UI both omit it. The reviewer journey still shows the internal assessment.

## Verification

| Check | Result |
| --- | --- |
| Core unit suite | PASS: 186 tests |
| API/database integration suite | PASS: 135 tests |
| Frontend suite | PASS: 163 tests |
| Console backend suite | PASS: 163 tests |
| Total automated tests | **647 passed** |
| API/worker TypeScript build | PASS |
| Frontend production build | PASS; existing large-chunk advisory remains |
| Console backend typecheck | PASS |
| Core, frontend and console backend lint | PASS |
| Module import boundaries and whitespace check | PASS |
| Browser: merchant administrator | PASS: API and UI hide internal risk information |
| Browser: authorized reviewer | PASS: internal assessment remains available |
| Original 24 legacy applications | PASS: read-only audit confirms all 24 remain held and payment-ineligible |

The browser used one existing fictional draft. Its version remained **5** and its existing document ID was unchanged. No form save, upload, review decision or provider request was performed; normal access audit events may be appended. The API suite exercises existing lifecycle, evidence replacement, maker-checker, suspension, payment and recovery regressions in disposable databases.

Evidence artifacts in `.sandbox/validation/priority1-risk-disclosure/`:

- `result.json`: two browser journeys, unchanged version and evidence count.
- `merchant-verification-center.png` and `reviewer-verification-center.png`.
- `before-api-check.log`: prior API exposure reproduction.
- `legacy-holds.json`: read-only proof for all 24 original applications.

Detailed test logs: `/private/tmp/risk-disclosure-{unit,integration,frontend,bff}.log`. No credentials or provider secrets are included in the report or evidence JSON.

## Preserved and deferred

The underlying risk engine, two-proof route, PAN/OVD reuse, linked-document invalidation, database records, evidence versions, decision digests, maker-checker controls and immutable legacy holds were not rewritten. No new migration was required. Existing sandbox API/worker images were rebuilt and restarted with their volumes preserved.

PG/PA operating-model confirmation, alternative regulatory routes and other policy corrections remain unapproved and were not implemented. Genuine external verification remains dependent on authorized provider accounts, entitlements, scoped consent and provider-approved fixtures. This security correction does not establish production readiness. Live payments remain disabled.

Work stops here for review of Priority 1.
