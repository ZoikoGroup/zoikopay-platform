# Merchant KYC/KYB engineering completion and verification report

3 December 2026. Local isolated sandbox; fictional fixtures only.

## Executive result

The existing KYC platform was extended rather than rebuilt. The confirmed hosted-provider race is fixed, confidential merchant responses are explicitly projected, settlement-bank evidence has a separate honest lifecycle, and duplicate-reference investigations now use the existing Governance case registry with independent confirmation and append-only, paginated history.

**Readiness: IMPLEMENTED AND TESTED for the local controls described below; NOT production-ready and NOT genuinely provider-verified.** No authorized Cashfree/Sumsub account is configured. CKYCR, Aadhaar verification and alternative regulatory routes remain blocked or unimplemented pending the specific dependencies below. These are not represented as successful checks.

No live payments were enabled. No historical record was deleted. All 24 original legacy applications remain payment-ineligible, with original approval actors, versions and timestamps preserved.

## Baseline and preserved functionality

The baseline inventory and plan are in `2026-12-02-kyc-completion-baseline.md`. Inspection covered the Product Charter, bounded-context architecture, risk decisions, regulatory/persona documents, previous implementation/audit reports, API/BFF routing, control/governance services, provider adapters, migrations, policies and test fixtures.

Reused without rebuilding: the six entity types; dynamic required/optional/conditional fields; incomplete draft saving/reopening; encrypted evidence and versioned submissions; standard proprietor two-proof route; compatible PAN/OVD evidence links; linked replacement invalidation; scan/OCR and explicit manual transcription; consent; leased jobs, bounded retries and expiry; reviewer assignment/escalation; independent recommendation/approval; capability decisions; immutable history and original legacy holds.

The previous merchant risk disclosure and incomplete-draft defects were already fixed. Fresh browser/API checks confirmed that the disclosure no longer reproduces and that the existing fictional draft remained version 5 with its uploaded evidence unchanged. No defect was deliberately reintroduced.

## Implementations and actual behavior

### Hosted-provider race and recovery

`kyc-managed.ts` now binds authenticated reports and session writes to an additive persisted **generation** as well as the existing lease and submission. Accepted newer callbacks advance the generation, invalidate cached evidence and in-flight leases, and requeue affected hosted checks. Duplicate or stale callbacks do not advance it.

A response that loses its generation/lease is discarded with an audit event. `KycService.finish` also checks the current generation and persisted receipt before committing a provider-sourced result. `providerProofFailure` requires generation agreement again at approval/payment gating. A stale result cannot become a current Passed check merely because its HTTP request eventually completes.

The adversarial regression inserts a signed newer callback while an older poll response is in flight, checks that no generation-0 result survives, verifies duplicate-callback idempotency, recovers through fresh authenticated reads and completes independent sandbox approval. Its provider transport is an explicitly **offline test fixture**, not genuine Sumsub connectivity.

### Merchant confidentiality

Existing backend role enforcement and safe history search were retained. Merchant application/detail and directory projections now have explicit top-level field allowlists as well as nested filtering. Internal provider configuration/registry, bank binding hashes and session generations are withheld. Newly introduced private application fields are omitted by default. Authorized reviewers retain the internal view.

Submitted business category, declarations and requested capabilities remain the merchant's own data. They are not replaced with fabricated defaults. Current check status, operational blockers, permitted correction references and simulation/provider provenance remain visible. The new investigation API rejects merchant access independently of the UI.

### Bank evidence lifecycle

`kyc-bank.ts` distinguishes NOT_PROVIDED, PROVIDED, PENDING, PROCESSING, FAILED, EXPIRED, SIMULATED, SANDBOX_VERIFIED and BLOCKED_EXTERNAL_DEPENDENCY.

BANK job results receive a binding to the merchant, submission and exact holder/account/IFSC. A sandbox-verified display requires the matching binding and valid existing provider receipts. Replaced account details or a different submission cannot inherit the display. Local mock results say SIMULATED. Neither a statement/cheque, a valid format nor a sandbox response establishes real ownership or live settlement authorization.

The document screen shows a masked account and the actual status. **Live settlement is always restricted.** There is no implemented live payout/settlement activation API to certify in this project; this work does not invent one or move into another module.

### Investigation and independent disposition

The existing `governance.cases` registry was extended. No parallel case registry was created. The KYC API obtains the current application/evidence digest under the existing application lock and holds that lock through the Governance commit, preventing concurrent replacement from making a new case decision silently refer to obsolete material.

Supported case actions: open/reopen, claim, note, propose disposition, independent confirm, escalation and information-required. Supported recorded dispositions: confirmed duplicate, false positive, related legitimate identity, additional information required and escalated. Detection is **exact normalized-reference fingerprint matching**, not fuzzy matching or a fraud verdict.

Backend controls enforce human reviewer roles, application-maker exclusion, current case version, current application/evidence binding, case ownership and a different compliance approver. Commands are idempotent. An immutable case-history record stores actor, UTC time, correlation ID, snapshot reference/digest, case version, reason and authority. Notes use existing-style structured identifier masking. History uses 50-record keyset pages preserving database timestamp precision; the UI can load older events.

A confirmed disposition is **RESOLVED_WITH_HOLD**, never a fabricated verification pass. A narrow tenant-bound database function lets the authoritative approval, capability and payment gates enforce investigation holds without granting Control access to confidential case notes. Generic finance/operations resolution cannot bypass the KYC workflow; unrelated finance roles cannot list confidential KYC cases.

**Important limitation:** investigation-hold release/exception policy is not approved. There is deliberately no automatic release path, including for a recorded false-positive/related-identity disposition. The disposition is actionable investigation history, not legal permission or verified identity. Formal exception/release authority remains a policy dependency.

### Policy/provider boundaries and declarations

`kyc-governance.ts` exposes versioned, fail-closed route metadata. STANDARD remains the existing sandbox route. Discretionary one-proof and PA-specific alternatives are disabled; neither low turnover nor missing CKYCR access waives evidence. Aadhaar offline/online and CKYCR are explicitly disabled with their dependencies. Automated retention deletion is disabled pending approved retention/legal-hold policy. Cross-border classification is funds-flow/authorization dependent; a foreign-issued card alone does not establish PA-CB activity.

An optional annual export turnover declaration is persisted without inventing a value on old drafts. It does not activate a waiver, change the existing risk threshold, approve a capability or establish PA-CB eligibility.

The internal provider capability registry separates configured credentials from independently established credential validity/access, supported checks and the last recorded sandbox-response timestamp. It never calls configuration proof of connectivity or production authorization. It is not exposed to merchants.

## Changed files and database/API changes

| Area | Files |
| --- | --- |
| Provider fencing/receipts | `modules/control/src/application/kyc-managed.ts`, `provider-proof.ts`, `kyc.ts` |
| Bank lifecycle | `modules/control/src/application/kyc-bank.ts`, `kyc-bank.test.ts` |
| Disabled governed routes | `modules/control/src/domain/kyc-governance.ts`, `kyc-governance.test.ts` |
| Provider registry | `modules/control/src/application/kyc-external.ts` |
| Investigations and eligibility | `modules/governance/src/application/kyc-cases.ts`, `service.ts`; `modules/control/src/application/service.ts`, `payment-capabilities.ts`, `kyc.ts` |
| Privacy/contracts/declarations | `packages/contracts/src/merchant-kyc-view.ts` and test; `onboarding-policy.ts`; control domain `kyc.ts`, `kyc-risk.ts`; `packages/contracts/openapi.yaml` and generated contract files |
| API/BFF | `apps/api/src/app.ts`, `backend/src/routes/engine.ts`, `backend/test/engine.test.ts` |
| UI/tests | `frontend/src/pages/KycInvestigation.tsx` and test; `MerchantOnboarding.tsx` and test |
| Integration/browser evidence | `apps/api/test/managed-kyc.test.ts`, `apps/api/test/sandbox.test.ts`, `scripts/pilot/kyc-investigation-browser-smoke.mjs` |

Additive migrations:

- `0031_kyc_provider_generation.sql`: default-0 session generation. Old receipts lacking a generation do not acquire fresh approval by migration.
- `0032_kyc_investigation_cases.sql`: extends existing cases; append-only tenant-isolated case history; narrow eligibility read. It does not remove or rewrite legacy holds/history.

API:

- Added documented `GET /v1/merchant_applications/{application_id}/investigations?cursor=…` and `POST .../investigations`.
- Existing application details add bank verification, governed-route metadata and the reviewer-only provider registry.
- Existing onboarding/update accepts optional `annual_export_turnover_minor`.
- Existing approval/capability/payment gates check investigation holds.
- Existing generic case resolution refuses KYC cases.

## Test evidence

Final automated runs:

| Suite/check | Result |
| --- | --- |
| Core unit | PASS: 189 |
| API/database integration | PASS: 136 |
| Frontend | PASS: 166 |
| Console backend | PASS: 164 |
| Total | **655 passed** |
| API/worker TypeScript; frontend production build; BFF typecheck | PASS |
| Core/frontend/BFF lint, module import boundaries, whitespace check | PASS |
| Generated OpenAPI contracts | Regenerated from source |
| Sandbox API/worker build/start | PASS; existing volumes preserved |
| Real worker ClamAV/OCR probe | PASS: PDF, PNG, JPEG, capture decoding and EICAR detection; authenticity remains NOT_ESTABLISHED |

Regression coverage includes evidence reuse/replacement/expiry, partial acceptance, draft round trips, consent, lease recovery, provider timeout/unknown/receipt failure, callback signatures/replay/order, stale polling, ownership discrepancies, reviewer assignment/escalation, maker-checker, rejection/suspension, independent capability approval, cross-border restriction and payment denial. New investigation tests cover merchant/cross-tenant denial, self-confirmation denial, idempotency, competing decisions, changed evidence, immutable history, pagination and preservation of holds after disposition.

The root legacy Go implementation was preserved; this run's 655 count is the active TypeScript platform/BFF/frontend suites, not an assertion that every repository tool/language was rerun.

Browser evidence (fictional sandbox only):

- All six entity paths: `.sandbox/dynamic-onboarding-browser/result.json`, business/document screenshots for each type.
- Standard synthetic evidence, compatible PAN reuse, independent review/approval and reload: `.sandbox/kyc-evidence-reuse/result.json` and screenshots. This is simulator approval, not real verification.
- Invalid/old evidence, current-address handling, no arbitrary bank expiry and blocked CKYCR: `.sandbox/kyc-validity/result.json`.
- Merchant API/UI risk denial and authorized reviewer access: `/private/tmp/risk-disclosure-browser/result.json` and screenshots; preserved original fictional draft version/evidence.
- New confidential investigation, self-confirmation denial, independent disposition, bank restrictions and paginated history: `.sandbox/kyc-completion-investigation/result.json` and screenshots.

Actual legacy checks: `.sandbox/validation/kyc-legacy-eligibility-proof.json` confirms 24 DENY. `.sandbox/validation/kyc-completion-legacy-metadata.json` confirms exact original approval actors, versions and full-precision timestamps for all 24.

Earlier failed diagnostic runs were not counted as passes: the document probe first targeted the API container without the worker signature volume, then a worker probe hit its bounded scanner deadline under concurrent load. The final quiet worker probe passed every case without weakening timeouts or accepting unavailable scans. One concurrent frontend run timed out loading an unrelated navigation page; the final rerun passed all 166. Capacity/scanner maintenance remain operational readiness considerations.

## Requested journey coverage and external blockers

| Requested scenario | Actual evidence / limitation |
| --- | --- |
| Six structures / new sole proprietor / incomplete drafts | Unit, API/frontend and six browser paths |
| Standard two-proof submission and PAN reuse | Policy/API tests and synthetic browser lifecycle |
| OVD/address reuse and invalid/expired evidence | Policy/API/frontend; current-address and old-document browser tests; no authenticity inference |
| Replacement, linked invalidation, partial acceptance and reverification | Existing regressions rerun; no claim all variants were repeated in Chrome |
| Alternative route with reviewer authorization | Disabled boundary tested. Activation requires approved PG/PA model and exact legal/policy route |
| Duplicate investigation | API concurrency/security/history tests and Chrome reviewer/checker journey |
| Genuine external provider success / timeout / recovery | **BLOCKED**. Offline transport regressions pass; zero genuine provider validation is claimed |
| Bank ownership | Bound lifecycle and receipt tests; simulator/provider-fixture tests only. Genuine verification blocked |
| Independent approval, rejection and suspension | Browser independent simulator approval; API rejection/suspension/eligibility regressions |
| Merchant privacy / reviewer access | Actual API and browser role journeys |
| Legacy holds | Read-only checks of the exact 24 original IDs and approval metadata |
| Incomplete KYC / cross-border denial | Actual API regression and browser capability state checks |
| Unverified live settlement activation | Always disabled. Live payout/settlement activation service is NOT IMPLEMENTED, not a verified money-moving feature |

The requested 19-scenario **genuine-provider browser acceptance matrix is not fully executable**. Provider-success/recovery, authorized alternative routes, Aadhaar and CKYCR cannot truthfully be marked passed without access and policy approval. Browser evidence above does not substitute for them.

## Remaining dependencies and readiness classification

| Capability | Classification | Exact dependency |
| --- | --- | --- |
| Local onboarding/evidence/review/case controls | IMPLEMENTED AND TESTED | Independent operational/compliance acceptance still needed |
| Explicit TEST references and sandbox approval | SIMULATED / SANDBOX ONLY | Never real merchant verification or live authorization |
| Cashfree SecureID adapter/runtime | IMPLEMENTED BUT NOT EXTERNALLY VERIFIED; BLOCKED BY EXTERNAL DEPENDENCY | SecureID account, entitled products, sandbox client ID/secret in private mount, active 2FA/IP or RSA arrangement, authorized tenants/fictional fixtures and genuine test responses |
| Sumsub hosted identity/KYB/AML/liveness/authenticity | IMPLEMENTED BUT NOT EXTERNALLY VERIFIED; BLOCKED BY EXTERNAL DEPENDENCY | `sbx:` token/signing secret, separate webhook secret, enabled company/individual levels and checks, approved fictional media, signed HTTPS callback delivery and genuine journeys |
| CKYCR retrieval | BLOCKED BY EXTERNAL DEPENDENCY; retrieval transport NOT IMPLEMENTED | Reporting-entity/authorized-partner access, issued current API contract, certificates/network credentials, subject consent/authentication and permitted fixtures; no endpoint is invented |
| Aadhaar offline signature verification | REQUIRES POLICY OR LEGAL APPROVAL; validator NOT IMPLEMENTED | Lawful purpose/OVSE route, consent and minimization policy, issued XML/QR contract, pinned UIDAI trust material/rotation and approved signed fictional fixtures; OCR/image upload is never accepted as verification |
| Aadhaar online | BLOCKED BY EXTERNAL DEPENDENCY | Legal authentication authorization and authorized contract/credentials |
| Alternative evidence routes and investigation-hold release | REQUIRES POLICY OR LEGAL APPROVAL | Confirmed PG/PA funds flow, named policy approval, exact applicability/eligibility, CPV operations, independent exception authority; no waiver enabled |
| Form 60 / subtype-specific legal routes | NOT IMPLEMENTED | Approved policy and authorized verification process; existing supported PAN route remains explicit |
| Fuzzy/possible identity matching | NOT IMPLEMENTED | Approved matching policy, validated data and false-positive controls; exact-reference matching is not relabelled fuzzy matching |
| Automated retention deletion | REQUIRES POLICY OR LEGAL APPROVAL | Approved schedule, legal-hold/erasure process and authority; no destructive cleanup was performed |
| Live settlement / production payments | NOT IMPLEMENTED / NOT AUTHORIZED | Separately approved money-movement services, acquiring permissions, security/operations/compliance readiness and release gates |

Provider preflight is saved at `/private/tmp/kyc-completion-provider-preflight.json`: zero provider calls, no Cashfree or Sumsub credentials, no authorized fixtures, CKYCR disabled, live payments disabled. Exit 2 denotes unresolved prerequisites, not a completed verification.

## Official sources checked

- [RBI Payment Aggregator Directions](https://www.rbi.org.in/Scripts/NotificationUser.aspx?Id=12896): applicability must follow the actual operating/funds-flow model; this report does not confer PA/PA-CB authority.
- [Sumsub verification webhooks](https://docs.sumsub.com/docs/user-verification-webhooks): reset, changed-information and review events require careful invalidation/re-reading; webhook results alone are not local approval.
- [Sumsub API results](https://docs.sumsub.com/docs/receive-and-interpret-results-via-api): private administrative findings must not be exposed to merchants.
- [UIDAI online services](https://www.uidai.gov.in/en/aadhaar-online-services) and [offline verification playbook](https://www.uidai.gov.in/images/OVSE_Playbook.pdf): signature-backed offline verification is distinct from OCR/image collection. No real Aadhaar data was collected or tested.
- Existing Cashfree integration contracts and official product references in `docs/pilot/KYC_PROVIDER_SANDBOX.md` remain subject to authorized account entitlement and genuine validation.

**Final position:** local engineering controls improved and tested; genuine identity/provider verification, legal exceptions and production readiness remain explicitly unestablished. All 24 legacy holds remain intact. Live payments remain disabled.
