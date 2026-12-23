# Worldwide automated KYC/KYB verification: implementation report

Date: 2026-12-16 · Branch `Naresh-65` (uncommitted) · Environment: TEST only

## COMPLETE & LOCKED — local development scope only

Owner-authorised closure: 2026-12-16. **The worldwide KYC/KYB local TEST implementation is COMPLETE & LOCKED.** This closes the technically achievable local development work; external onboarding/verification dependencies remain **BLOCKED**. Reopening implementation or changing verification/security controls requires an explicit owner instruction. Evidence and dependency status must remain accurate as circumstances change.

This lock does not configure credentials, grant provider entitlements, approve legal processing, expose callbacks, remove country restrictions, or establish production readiness. Preserve Sumsub primary identity, Veriff backup identity, Trulioo international KYB/ownership and Cashfree India routing. Preserve strict character-by-character comparison after only documented field-specific canonicalisation: one unexplained required-identifier character mismatch blocks automatic approval. Missing evidence, failed checks, tenant isolation, scoped consent/binding, immutable audit, independent review and fail-closed unavailable integrations remain enforced.

**Production readiness: NOT ESTABLISHED. Real provider sandbox validation: NOT COMPLETED. Achieved 80–90% verification success/completion rate: NOT CLAIMED and NOT MEASURED.** Contract doubles and local passing tests do not establish real verification accuracy or success rates. A success-rate claim requires real provider testing and measured evidence for a defined population; production readiness requires its separate approvals as well.

No commit, push, deployment, new country activation, production endpoint activation or payment activation is authorised by this lock. Commit, push, deployment and payment activation require explicit owner approval.

The final implementation details, **915 backend / 477 frontend passing tests**, security checks, B24–B31 disposition and exact sandbox prerequisites are recorded in the [consolidated continuation report](2026-12-16-verification-continuation-report.md). Where earlier sections below describe pre-continuation gaps, that consolidated report supersedes them. The latest coverage artifact is [matrix v3](2026-12-16-verification-coverage-matrix-v3.csv); its local completion status is separate from provider availability and production readiness.

## 1. Status

Every integration below is built and tested against contract doubles, but none has run against a real provider.

| Integration | Implemented | Sandbox-tested against the provider | Credentials configured | Verified live |
|---|---|---|---|---|
| Sumsub (primary global identity) | Yes (Phases 2–6, now ordered by the orchestrator) | No | No | No |
| Trulioo (global KYB) | Yes (new) | No | No | No |
| Veriff (identity fallback) | Yes (new) | No | No | No |
| Cashfree Secure ID (India) | Yes (Phases 2–6, now uses the shared matching engine) | No | No | No |
| Official company registers | Assessed requirements and offline Norway contract mapper; no active adapter | No | No | No |

- **Tested** here means automated tests that use contract doubles: fake provider responses that follow each provider's published API. No request reached a provider.
- **Production readiness is not claimed.**
- Payments stay disabled in every case.
- Submission is still India-only in TEST.
- No country was enabled.

## 2. Audit of what existed

The codebase already had most of the safety framework. This work added the provider order and new providers on top of it; nothing was rebuilt.

**Already in place:**
- **Checks fail closed.** States are UNAVAILABLE / PENDING / PASSED / FAILED / UNKNOWN. Sources are PROVIDER_SANDBOX / NOT_CONNECTED / MANUAL_REVIEW.
- **Approval needs two people.** It requires every check to be authoritative, plus two independent reviewers (`approvalIssues`).
- **Activation is hard-coded off:** `liveEnabled:false`, `NOT_ACTIVATED`.
- **Worker:** leases, exponential backoff (5 attempts), and idempotent commands.
- **Callbacks:** Sumsub and Cashfree verify a signature over the raw body.
- **Registries:**
  - v1 is locked; a test pins its SHA-256.
  - v2 adds the B5 supersessions.
  - Restrictions: KP/IR blocked, MM needs EDD.
- **Aadhaar:** images are blocked, and DigiLocker is the only route.

**What was missing:**
- a second provider for any check;
- a provider order or fallback rule;
- a single exact-match engine (each adapter compared values its own way);
- the status vocabulary the spec asks for;
- separate document / merchant / payment decisions in the API;
- metrics.

The UI, step order and onboarding validation are unchanged. `OnboardingReview.tsx` and `onboarding.css` were not touched.

## 3. Country engine (registry v3)

- **Code:** `backend/src/onboarding/verificationCoverage3.ts`.
- **Matrix:** `docs/reports/2026-12-16-verification-coverage-matrix-v3.csv` (249 rows, generated from the code).
- **What it adds:** registry v3 builds on v2 and sets an ordered provider plan for each country and check.

**Plans:**
- **BUSINESS outside India:** Trulioo first, then Sumsub as fallback (246 countries).
- **IDENTITY and DOCUMENT_AUTHENTICITY where Sumsub is primary:** Veriff is the fallback (233 countries).
- **India:** unchanged. Cashfree only; no Sumsub, Trulioo or Veriff (decision D2).
- **KP and IR:** blocked; no provider.

**Fallback rule (`nextProvider`):**
- **When fallback is allowed:** the next provider in the plan may run only when every earlier attempt ended without a decision, for a listed technical, coverage or inconclusive reason. These are `TECHNICAL_REASONS`, such as a timeout, the country not being in the contract, no record source, or an authentication fault.
- **What stops any switch:**
  - a PASSED or FAILED outcome, which covers a mismatch, decline, tampering, face mismatch or sanctions hit;
  - a PENDING outcome (the provider is still working);
  - an UNAVAILABLE outcome caused by the merchant, such as missing input.
- **Checks that never fall back:** SANCTIONS, EDD and AUTHORITY.
- **Expired captures:** an expired or abandoned capture may restart with the same provider, never another.
- **Unconfigured providers** are skipped without sending data. If no provider is configured, the check reports NOT_CONFIGURED.

**Where the order is enforced (`verificationOrchestrator.ts`):**
- the worker, before claiming a check and again inside the claim;
- Sumsub `start` for people and `refresh` for business;
- Veriff `start`;
- service routing (`hosted`).

## 4. Provider integrations

| | Trulioo (`trulioo.ts`) | Veriff (`veriff.ts`) |
|---|---|---|
| Contract source | developer.trulioo.com, researched 2026-12-16 | devdocs.veriff.com, researched 2026-12-16 |
| Auth | OAuth2 client credentials; token cached; fixed hosts; `redirect:'error'`; 30 s timeout; bounded body | `X-AUTH-CLIENT`; decision read signed with HMAC-SHA256 of the session id; response signature checked when present |
| Data sent | Business name, registration number, country, internal reference | Internal references only (no name, date of birth or document number) |
| Pass rule | Name and registration number match exactly, and company status is active | `approved`, and name, date of birth, document type and number all match exactly, and the document has not expired |
| Never a pass | `nomatch`, a differing returned value, missing or censored data (inconclusive), inactive status (review) | declined (tampering, face, liveness), resubmission, expired or abandoned session, review |
| Callbacks | None mounted: Trulioo's callback signing is unconfirmed | `POST /api/v1/onboarding/providers/veriff/callback`. Raw body, `X-HMAC-SIGNATURE`, rate-limited, idempotent per digest. Only schedules a decision read. |
| Retries | Transient codes 1002/1003/1010, 429 and 5xx: retried by the worker | One create POST (Veriff documents no idempotency key); uncertainty is recorded as UNKNOWN; refresh backs off up to 1 h, 20 tries |
| India | Refused by config schema, inputs, gate and plan | Refused by config schema, start, gate and plan |

Sumsub and Cashfree behave as before. Their identifier comparisons now go through the shared matching engine.

## 5. Matching engine

Code: `backend/src/onboarding/matching.ts`.

- **Identifiers:** PAN, GSTIN, CIN, LLPIN, IFSC, IBAN, BIC, bank account, routing number, registration, tax id and document number.
  - Before comparing, the code applies Unicode NFKC normalisation and removes spaces. It uppercases only identifiers that are case-insensitive by definition.
  - Every single-character change gives MISMATCH, for every kind. This is tested.
  - Nothing is corrected, guessed or fuzzy-matched, and no AI is involved.
- **Names:** Unicode NFKC normalisation, trimmed, spaces collapsed, case ignored. Nothing else.
- **Dates:** ISO only.
- **Results:** carry only the field, the status and a reason such as `business_registration_number_mismatch`. The compared values are never returned or logged.
- **After a mismatch:** the check is FAILED and shows as MISMATCH. The merchant corrects the value through the existing "Request corrected information" route, or a reviewer decides.

## 6. Data model

- **No new tables.** Everything stays in the existing encrypted application record (append-only `onboarding.commands`).
- **Additions to the record:**
  - each worker attempt records `provider` and `reason`;
  - hosted sessions may have provider `VERIFF`.
- **New status layer:** `verificationStatus.ts` derives statuses at read time and never stores them.
- **Gap:** the spec's separate database models (provider attempts, match results, metrics) were not built. See §10.

## 7. Compliance workflow and decisions

**Statuses.** Each check is shown as one of:
- VERIFIED
- PENDING
- MISMATCH
- FAILED
- NEEDS_RESUBMISSION
- MANUAL_REVIEW
- PROVIDER_UNAVAILABLE
- NOT_SUPPORTED
- NOT_CONFIGURED

**Rules behind the statuses:**
- A stored PASSED shows as VERIFIED only when the approval rule accepts it: provider evidence bound to this version of the application, or a valid two-person manual review. Otherwise it shows PENDING.
- OCR, format checks and uploads never count as verification.

**Three separate decisions.** Each application now carries an additive `verification` block:
- `documentsVerified`: how many checks are VERIFIED.
- `merchantApproved`: state APPROVED with no approval issues. It still requires two independent reviewers.
- `paymentsEnabled`: always `false`, with a reason. Activation stays `liveEnabled:false` and `NOT_ACTIVATED`.

## 8. Metrics

- **Endpoint:** `GET /api/v1/onboarding/verification/metrics?tenant=…`. Reviewer-only: PCOMP or PRISK. A merchant gets 403.
- **What it reports:** completion for identity, business and bank; the end-to-end automated rate; manual review %; counts by status; and the same broken down by country and by provider.
- **Source:** stored TEST applications only.
- **Target:** `target.achieved` is always `false`. The 80–90% figure is a target, not a result.
- **False approval and false rejection rates:** `null`. They need independently labelled outcomes and are not estimated.

## 9. Configuration and credential requirements

Every provider stays NOT_CONFIGURED until its private file exists, passes its strict schema and lists approved tenants and fictional applications. Credentials are read from separate files and never from the repository.

| Provider | Environment variable | The file must contain |
|---|---|---|
| Sumsub | `ONBOARDING_SUMSUB_CONFIG_FILE` | Unchanged (Phase 2) |
| Cashfree | `ONBOARDING_CASHFREE_CONFIG_FILE` | Unchanged (Phase 2) |
| Trulioo | `ONBOARDING_TRULIOO_CONFIG_FILE` | `environment:"sandbox"`, `sandboxConfirmation{confirmedBy, confirmedAt}`, `region`, `clientIdFile`, `clientSecretFile`, `packageId`, `verificationType:"Demo"`, `countries` (never IN), `tenants`, `approvedFictionalApplications`, `policyApprovalReference` |
| Veriff | `ONBOARDING_VERIFF_CONFIG_FILE` | `environment:"sandbox"`, `testIntegrationConfirmation`, `apiHost` (one of the three published hosts), `hostedOrigins`, `apiKeyFile`, `secretFile`, HTTPS `callbackUrl`, `countries` (never IN), `tenants`, `approvedFictionalApplications`, `policyApprovalReference` |

**Commercial and legal prerequisites:**
- Trulioo: a sandbox account and a KYB package that includes the target countries.
- Veriff: a test integration and a data-processing agreement for a second identity processor.
- Compliance approval for each country.

## 10. Limitations and new production blockers

The new blockers are B24–B31 in `2026-12-15-verification-production-blocker-register.md`. All are OPEN:

- **B24:** no provider has been exercised against a real sandbox, so the contract mappings are unconfirmed.
- **B25:** Trulioo jurisdiction format. US, CA and DE need `JurisdictionOfIncorporation`, whose format is unconfirmed, so those countries return `registration_type_not_supported`.
- **B26:** Trulioo's UBO (beneficial-owner discovery) option is not integrated. OWNERSHIP still relies on Sumsub's linked applicants.
- **B27:** a Veriff-verified person leaves OWNERSHIP pending, because ownership needs Sumsub's linked applicants.
- **B28:** a data-processing agreement, data residency and retention terms are needed for Trulioo and Veriff as additional processors.
- **B29:** official registers. Candidate list only (GB, FR, NO, DK, AU, NZ); each needs its terms reviewed and an access key. No adapter runs.
- **B30:** no separate database models for attempts, match results or metrics; derived views only. False approval and false rejection rates need labelled outcomes.
- **B31:** the Veriff callback endpoint is not exposed publicly (owner instruction), so local runs depend on the 30-second polling.

## 11. Test results (2026-12-16)

| Suite | Result |
|---|---|
| Backend typecheck, lint, build | Pass |
| Backend tests | 896/896 pass (52 files) |
| Frontend lint, typecheck, build | Pass |
| Frontend tests | 476/476 pass. The unrelated Super Admin navigation test is known to fail intermittently; it did not fail in this run. |

**New tests:** `test/verificationOrchestration.test.ts` (44 tests) and one HTTP test in `test/onboardingPersisted.test.ts`. They cover:
- plans for all 249 countries (India and KP/IR exclusions);
- fallback only after technical outcomes, never after a mismatch, decline, PENDING or sanctions;
- Trulioo exact matching, inconclusive and inactive results, transient errors, data minimisation, and refusal of India;
- Veriff strict matching, one-character mismatches, expired documents, decline reason codes, forged and duplicate webhooks, biometric consent, and no personal data in sessions;
- routing in `hosted()`;
- the status vocabulary;
- `paymentsEnabled` always false;
- metrics never claiming the target, and reviewer-only access.

**Mutation check:** weakening the "no fallback after FAILED" rule or Veriff's order guard makes 3 tests fail. Both were restored.

## 12. Not done (needs authorization or an external dependency)

- Sandbox accounts and credentials for all providers.
- Live calls to any provider.
- Public webhook exposure.
- Enabling any non-India country.
- Payment activation.
- Production deployment.
- Commits or pushes.
