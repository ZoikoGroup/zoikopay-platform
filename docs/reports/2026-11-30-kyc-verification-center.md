# Merchant verification center — sandbox engineering report

Date: 30 November 2026. Scope: Merchant KYC/KYB only. No new Orders or Disputes functionality, external provider requests, live credentials, production configuration or real-money execution.

## Outcome

Extended the existing persisted KYC system rather than replacing it. The console now has a verification overview and separate Business, Documents, Verification, Compliance review and Decision history steps. The backend owns the risk policy, dynamic evidence checklist, verification job plan, immutable assessment and eligibility decision. The browser cannot manufacture a verification outcome or grant a payment capability.

## Research and design boundaries

- [Stripe Connect required verification information](https://docs.stripe.com/connect/required-verification-information): requirements depend on account location, business structure and requested capabilities. This informed server-generated requirements and explicit capability requests; this project is not connected to Stripe Connect.
- [Stripe verification guide](https://support.stripe.com/questions/stripe-verification-guide): readable complete evidence, matching declared information and requirement-specific documents inform upload guidance. OCR is not authenticity verification.
- [Razorpay merchant activation checklist](https://razorpay.com/blog/razorpay-merchant-activation-checklist/): business-type-specific preparation and separate integration/testing versus activation inform the workflow. No universal activation deadline is promised.
- [RBI Payment Aggregator Directions, 2025, current consolidated page](https://rbi.org.in/SCRIPTS/BS_ViewMasDirections.aspx?id=12896): the merchant due-diligence section addresses CDD, PAN verification, merchant background checks, bank-account validation and ongoing monitoring. These are production obligations to be mapped by the authorized operator and compliance team, not capabilities proved by this sandbox.

The implemented policy is an internal India sandbox policy. It is not a legal determination, certified KYC process, complete jurisdictional rules library, or a copy of either provider's proprietary architecture. Countries other than India remain rejected by the API. Production entity-specific document alternatives, applicability and regulated-activity decisions require compliance approval.

## Implemented changes and evidence paths

| Area | Implementation | Primary files |
| --- | --- | --- |
| Risk declarations | Requested card/website/cross-border capabilities, business category, declared annual INR turnover, complex ownership, PEP declaration, source of funds and business model. Strict API schema and server validation; encrypted in the existing profile snapshots. | `modules/control/src/domain/kyc.ts`, `packages/contracts/openapi.yaml` |
| Versioned risk | Deterministic priority score, explicit reason/remediation flags, high/medium/low priority and null statistical confidence. Includes business-context gaps, declared PEP/complex ownership/regulated activity, cross-border requests, volume and duplicate identities. | `modules/control/src/domain/kyc-risk.ts` |
| Dynamic requirements | Existing entity/GST/person requirements retained. Enhanced scenarios require EDD evidence plus source-of-funds/business-model details. Website-checkout requests require an HTTPS website. Unsupported countries fail closed. | `requirements`, `submissionIssues`, `verificationPlan` |
| Verification coverage | Existing PAN/GST/business/identity/bank/owner jobs extended with ADDRESS, AUTHORITY, DIRECTOR, WEBSITE, SANCTIONS and EDD adapters/jobs where applicable. Existing durable queue, leases, deadlines, retries, recovery, callbacks and immutable histories reused. | `KycService.submit/process/retry/callback`, `MockVerificationProvider` |
| Duplicate identities | Purpose/tenant-bound keyed HMAC fingerprints for business/person PAN and identity references. Serialized index updates, tenant RLS and no plaintext identifiers or cross-tenant linked-application disclosure. Same-tenant duplicates block approval and payment eligibility. | `KycService.indexIdentity/duplicateCount`, `ControlService.canExecute` |
| Persisted risk evidence | Immutable assessment per submitted version, stored with the job manifest. Current risk preview is separate from the frozen submission assessment. | migration `0021_kyc_verification_center.sql`, `KycService.submit/get` |
| Reviewer controls | Existing maker-checker and independent recommendation remain authoritative. Enhanced due diligence additionally requires `compliance_approver`; payment-operations approval is insufficient. UI explains and disables approval for unresolved checks, expiry or identity duplicates. | `KycService.review`, `MerchantOnboarding.tsx` |
| Payment gate | Requires current policy, approved application, current assessment, valid evidence and no duplicate identity signal. Cross-border-only requests do not grant card execution. The existing SIM legal-cell restrictions remain. | `ControlService.canExecute` |
| UX | Merchant names in the queue, requirement/risk overview, explicit next action and role access, evidence-source and confidence labels, separate workflow steps, readable responsive cards, scroll-contained tables, review reasons and detailed histories. | `KycVerificationCenter.tsx`, `MerchantOnboarding.tsx`, `styles/kyc.css` |
| Upload correctness | MIME validation before upload, existing server signature/size checks retained, next upload held until the refreshed application version is received, and upload interactions disabled during the command. | `MerchantOnboarding.run/upload`, UI regression test |

Policy `IN_SANDBOX_4` replaces `IN_SANDBOX_3` for new submissions. Existing evidence, profiles, journals and decisions are retained. Earlier approved policy versions lose execution eligibility and are placed into the existing information-required/resubmission path by the worker. They are not silently promoted to the expanded policy.

The volume rule currently uses 100,000,000 INR minor units (₹10 lakh declared annual turnover) as an internal sandbox enhanced-review trigger. It is not an RBI threshold or a validated risk model. Risk scores prioritize review; they do not represent a fraud probability. A PEP declaration is not a sanctions-screening result.

## What is real and what is simulated

Actual persisted operations: encrypted applications/documents, revisions, MIME validation, document processing, worker execution/recovery, assessment snapshots, fingerprint comparison, RBAC/RLS, reviewer decisions, audit history, expiry remediation and payment gating.

PDF/image processing uses local ClamAV and extraction tools. It may identify malware, unreadability, document-content duplicates, field discrepancies and limited PDF risk signals. It does not establish document authenticity or biometric identity. Manual transcription does not convert external identity verification into a pass.

No authorized external verification credentials or sandbox integration were available. All twelve provider adapter types explicitly report availability and source. Normal identifiers produce `NOT_CONFIGURED` / `INCONCLUSIVE`; synthetic TEST inputs may produce `ZOIKO_MOCK` outcomes. Website and sanctions checks are simulations only. No arbitrary merchant URL is fetched, avoiding an unreviewed SSRF path. No external match confidence is invented. Live payments stay disabled even after sandbox approval.

## Verification

- **83 integration tests passed**, across five files, using disposable PostgreSQL databases. Added enhanced-review requirements and immutable assessment checks, operational-approver denial for EDD, duplicate-identity payment denial, cross-tenant fingerprint isolation, and capability-request enforcement. Existing KYC recovery, retries, manifest integrity, expiry, concurrent decisions, callbacks, encryption, eligibility and migration-preservation regressions passed.
- **43 unit/workflow tests passed**, including policy validation, dynamic EDD/website requirements, bounded risk priorities and unconfigured-provider behavior.
- **108 frontend tests passed**, including role-specific upload access, draft reopening, check-source presentation, no fake confidence, current-submission filtering and the upload-version race.
- **161 console backend tests passed**.
- API/worker TypeScript build, frontend type/build, console type/build, both lints, module boundaries and whitespace checks passed. The existing frontend bundle-size advisory remains.
- Browser run in isolated local Chrome passed merchant draft reopening, unsupported-file rejection, invalid-image rejection, document collection, synthetic submission, worker completion, reviewer upload denial, independent recommendation/approval, persisted reload, responsive layout and absence of browser exceptions. The normal-profile/EDD negative and concurrency scenarios are covered by integration tests; the successful browser approval uses explicitly synthetic evidence.

Reproduce automated checks with the existing root pilot scripts and frontend/backend test commands. Reproduce browser checks with:

```sh
npm install --prefix /private/tmp/zoiko-kyc-browser playwright --no-audit --no-fund
node scripts/pilot/kyc-browser-smoke.mjs
```

Browser tooling is isolated from production dependencies. The script targets loopback services and fictional local accounts only. It writes private IDs/results to `.sandbox/kyc-browser/result.json` and screenshots in that directory; no passwords, tokens or document identifiers are included in the public report. Applications created by the browser are explicitly named `Sandbox test business ...`. All test sessions are logged out in cleanup. Test evidence is retained rather than deleting applications.

## Remaining production and advanced-verification gaps

1. Authorized external PAN/GST/MCA/identity/bank verification, website/domain ownership verification and actual sanctions/PEP screening. Requires approved providers, contracts, credentials, consent rules and provider-specific response/callback validation. Adapters currently simulate these checks; they are not live integrations.
2. Government-backed authenticity checks, CKYCR retrieval, authorized video KYC/liveness, registry-backed director/UBO checks, complex ownership graph resolution and physical/contact-point verification where applicable.
3. A compliance-approved country/entity/capability document-policy catalog, including accepted document alternatives and multiple business proofs where applicable. The present checklist is an India sandbox implementation, not evidence that all legal document requirements are satisfied.
4. A calibrated risk model, independently verified business classification, ongoing sanctions/transaction monitoring, scheduled periodic reviews and case-assignment/escalation SLAs. Current scores and declarations are explainable internal rules only.
5. Production evidence infrastructure: managed KMS/key rotation and reindexing, object-store access controls, retention/legal holds, redaction, availability/disaster recovery and independent security/compliance review. Current private encrypted sandbox storage is retained.
6. Cross-tenant identity matching is intentionally absent. Any organization-wide fraud correlation needs separate lawful authorization, access controls and privacy design.

These gaps remain explicit blockers to calling the system externally verified or production compliant. No live provider or real-money capability was enabled.

## Continuation completed — 1 December 2026

The previously pending scanner, final migration and enhanced browser checks are now complete. See [final validation report](2026-12-01-kyc-validation.md): 397 automated tests passed; standard and enhanced browser lifecycles passed; real PDF/PNG/JPEG extraction and harmless antivirus detection passed. Migration 0022 provides the existing local compliance officer with the independent enhanced-review checker role. The setup guide now uses single console sign-in. External-provider and production-readiness limitations above remain in force.
