# Dynamic merchant onboarding — sandbox implementation report

Date: 2 December 2026. Scope: existing India KYC/KYB onboarding and mandatory-field indicators. No live activation, acquiring-provider connection, real merchant submission or destructive database operation was performed.

## Outcome

The existing onboarding form now uses a browser-safe, shared field/evidence policy (`IN_ONBOARDING_1`) for Individual, Sole proprietor, Partnership, LLP, Company and Trust. Requirements change with entity relationships, ownership/control, GST applicability, risk declarations, verification channel and requested capabilities. Draft saving is separate from full submission validation. Required fields have red asterisks, conditional fields have “Required when applicable” labels, optional fields have “Optional” labels, and missing fields have inline errors and a linked correction summary.

This is sandbox policy enforcement, not evidence of regulatory authorization or external identity verification. Other jurisdictions remain unsupported.

## Existing functionality reused

- Encrypted application profiles; persisted applications, evidence, submissions, jobs, consent and immutable history.
- Existing five workflow workspaces for business, documents, verification/recovery, compliance review and decision history.
- Document upload/scan/expiry policies, compatible reuse links, original/dependent invalidation and partial correction workflows. Valid unaffected evidence is retained.
- Existing provider adapters, explicit simulated/provider assurance, maker-checker decisions, reviewer permissions, tenant isolation, legacy reverification holds and backend execution restrictions.
- Separate capability decision records and the existing local SIM card/website-checkout restrictions.

No duplicate onboarding service, new database or replacement verification engine was introduced.

## Changes and inspected implementation paths

| Area | Files | Result |
| --- | --- | --- |
| Shared policy | `packages/contracts/src/onboarding-policy.ts` and `.test.ts`, contracts index | Central field metadata, conditional evidence, ownership/CDD scope and validation shared by UI and backend. |
| Draft/API contract | `packages/contracts/openapi.yaml`, generated contracts; `modules/control/src/domain/kyc.ts` | A minimal draft needs legal name, supported entity/country and authority consent. Missing submission details remain blockers. Supplied malformed values are still rejected. |
| Ownership and evidence | `modules/control/src/domain/kyc-policy.ts`, `kyc-evidence.ts`, `kyc-risk.ts` | Entity relationships supplement existing roles, allowing a director/partner/trustee also to be the signatory without duplicate people. Trust deed and trust-party scope included. |
| Submission and approval | `modules/control/src/application/kyc.ts`, `kyc-binding.ts` | Field-policy version is bound to immutable submission requirements. Submission and approval enforce current structural requirements. |
| Eligibility and capabilities | `modules/control/src/application/service.ts`, `payment-capabilities.ts` | Payment execution and capability approval require a current onboarding-policy submission in addition to existing KYC/evidence/decision safeguards. Capability decision and local activation are shown separately. |
| Form and indicators | `frontend/src/pages/MerchantOnboarding.tsx`, `OnboardingFieldIndicator.tsx`, `PaymentCapabilities.tsx`, `frontend/src/styles/kyc.css` | Six numbered onboarding sections/navigation inside the existing business workspace; document preview; red indicators; accessible errors; conditional website/GST/EDD/identity fields and entity-specific people options. |
| Regression tests | `apps/api/test/kyc.test.ts`, `modules/control/src/domain/kyc.test.ts`, frontend onboarding tests | Six complete entity lifecycles, minimal drafts, structure errors, conditional requirements and explicitly simulated outcomes. Existing failure, replacement, permission and integrity coverage retained. |

### Entity-specific behavior

- **Individual/proprietor:** identify the sole 100% owner and an authorized signatory. Individual has no business-registration field. Sole-proprietor registration/Udyam reference is optional; existing alternative business/activity proofs remain required under the supported route.
- **Partnership/LLP:** partner interests/control, signatory, registration route, constitution/agreement and ownership/authority evidence.
- **Company:** relevant directors, owners/controllers and signatory; a signatory may also have a director relationship. Registered-entity reference and constitution evidence are required.
- **Trust:** trustee and author/settlor declarations; trust deed, registration and ownership/authority evidence. CDD includes trust parties, controllers and beneficiaries with at least 10% interest. Senior-management fallback cannot substitute for trust parties.
- **Personal CDD:** applies to signatories, relevant owners/controllers and permitted senior-management fallback; not automatically to every minority shareholder/director.
- **GST:** GSTIN/evidence only when applicable, including embedded PAN consistency for normal identifiers.
- **Risk/capabilities:** PEP, complex ownership, regulated activity, cross-border request or the configured turnover threshold trigger enhanced evidence/source-of-funds/business-model requirements. Website checkout requires an HTTPS website. Selecting a capability never grants approval or activation.

Ownership reference: [RBI KYC Direction](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13141), beneficial-owner definitions and entity CDD provisions. Company/partnership ownership thresholds, trust-party treatment and permitted senior-management fallback informed the implementation. Zoiko’s precise operating role, policy and production applicability still require independent compliance approval. Form 60 and unregistered-entity alternatives are not implemented or silently inferred.

## Database and historical records

No schema migration was necessary. Optional `relationship` values are stored in the existing encrypted profile JSON. `onboarding_policy_version` is saved in existing application history and immutable submission requirement snapshots. Existing evidence, checks and decisions remain in their original tables.

Older submitted applications without this current field-policy binding cannot authorize capabilities or payment execution. They need controlled remediation/resubmission and independent review; their historical status, records and usable evidence are preserved. This is separate from the stricter immutable hold on the original 24 legacy applications, which still requires genuine authorized provider evidence and cannot be cleared by simulator results.

## Validation evidence

- Core unit suite: **181 passed**.
- API integration suite with isolated PostgreSQL Testcontainers: **134 passed**. Includes all six entity paths through persisted evidence, submission, explicitly simulated verification, independent KYC approval and separate local capability decisions; genuine verification remains false.
- Frontend suite: **153 passed**.
- Console/backend suite: **163 passed**.
- Total: **631 automated tests passed**.
- API/worker TypeScript compilation; frontend production build; console TypeScript check; core/frontend/console lint; module import boundaries; whitespace checks passed. Frontend retains the existing advisory about a bundle above 500 kB.
- Updated local sandbox API/worker images built and started successfully, with existing volumes retained.
- Six browser entity journeys passed: dynamic requirements/markers, GST and website conditions, people, saved drafts, persisted policies, document checklists/upload controls and no browser exceptions. These are draft/collection browser paths, with full lifecycle coverage supplied by the API tests.
- Existing browser KYC lifecycle passed: fictional evidence uploads, invalid file rejection, external-consent grant/revocation, worker completion, reviewer upload denial, independent recommendation/approval, reload persistence and mobile layout.
- Read-only legacy audit: **24 of 24** original applications still held and payment-ineligible.
- Read-only transaction audit: **52 journals / 33 payment intents**, zero unbalanced journals, duplicate journal effects, invalid refund totals, cross-tenant links or provider/accounting mismatches.

Logs: `/private/tmp/dynamic-unit.log`, `dynamic-integration.log`, `dynamic-ui-tests.log`, `dynamic-bff-tests.log`, `dynamic-ui-build.log`, `dynamic-core-lint.log`, `dynamic-ui-lint.log`, `dynamic-bff-typecheck.log`, `dynamic-bff-lint.log`, `dynamic-browser.log`, `dynamic-kyc-lifecycle-browser.log`, `dynamic-screenshots.log`, `dynamic-legacy.log`, `dynamic-ledger.log`.

Browser evidence: `.sandbox/dynamic-onboarding-browser/result.json`; six paired `*-business.png` and `*-documents.png` screenshots and `trust-mobile.png`. Existing complete journey evidence: `.sandbox/kyc-browser/result.json`, `merchant-documents.png`, `verification-center.png`, `independent-approval.png`, `mobile.png`. Read-only audits: `.sandbox/validation/kyc-legacy-eligibility-proof.json`, `.sandbox/transaction-audit.json`.

## Browser screenshots

| Entity | Business path | Documents |
| --- | --- | --- |
| Individual | [View](../../.sandbox/dynamic-onboarding-browser/individual-business.png) | [View](../../.sandbox/dynamic-onboarding-browser/individual-documents.png) |
| Sole Proprietor | [View](../../.sandbox/dynamic-onboarding-browser/sole_proprietor-business.png) | [View](../../.sandbox/dynamic-onboarding-browser/sole_proprietor-documents.png) |
| Partnership | [View](../../.sandbox/dynamic-onboarding-browser/partnership-business.png) | [View](../../.sandbox/dynamic-onboarding-browser/partnership-documents.png) |
| Llp | [View](../../.sandbox/dynamic-onboarding-browser/llp-business.png) | [View](../../.sandbox/dynamic-onboarding-browser/llp-documents.png) |
| Company | [View](../../.sandbox/dynamic-onboarding-browser/company-business.png) | [View](../../.sandbox/dynamic-onboarding-browser/company-documents.png) |
| Trust | [View](../../.sandbox/dynamic-onboarding-browser/trust-business.png) | [View](../../.sandbox/dynamic-onboarding-browser/trust-documents.png) |

[Mobile Trust path](../../.sandbox/dynamic-onboarding-browser/trust-mobile.png) · [Six-path browser results](../../.sandbox/dynamic-onboarding-browser/result.json) · [Complete KYC browser results](../../.sandbox/kyc-browser/result.json).

## External dependencies and readiness

Cashfree SecureID, Sumsub hosted/biometric checks and CKYCR require authorized accounts, sandbox credentials, product entitlements/levels, approved fictional fixtures and scoped consent. No such access was supplied or purchased. Normal identifiers cannot become genuinely verified through local TEST fixtures; unavailable mandatory checks continue to block genuine approval. No external sandbox verification was claimed or performed in this task.

Cross-border remains restricted; “Active” is explicitly local simulator activation only, with provider authorization and live enablement false. Production readiness is **not established**. Previously documented provider-recovery/concurrency concerns and acquiring/runtime dependencies remain outside this focused onboarding change; see the existing KYC audit and card-acceptance reports. No Orders or Disputes work was undertaken.

## Local review

Sign in as the existing authorized merchant administrator, open KYC/KYB → Start application, and select the entity type. Inspect the six sections and red/conditional/optional markers. Save a draft; use Documents to add or link the applicable evidence. Review submission requirements to see precise outstanding fields. Submission, verification and independent compliance/capability decisions remain separate operations.
