# India KYC evidence policy — IN_EVIDENCE_2

Updated 2 December 2026. This is an implemented sandbox policy, not an assertion that Zoiko has PA, reporting-entity, CKYCR or live verification authorization. Live payments remain disabled. Approval responses identify `SANDBOX_ONLY` and `real_verification_complete:false`.

## Entity-specific collection

The standard CDD route implemented for this change distinguishes these entities:

| Entity | Business evidence | Personal scope |
| --- | --- | --- |
| Sole proprietor | Two distinct business/activity proofs; Udyam, shop licence, tax return, utility, GST (where applicable), IEC/professional licence are alternatives | Proprietor and authorized signatory; matching proprietor PAN can be linked to business PAN |
| Partnership | Partnership deed, registration evidence, firm PAN, authority and ownership | Signatories, beneficial owners/controllers, or declared senior-management fallback |
| LLP | Incorporation evidence, LLP agreement, entity PAN, authority and ownership | Signatories, beneficial owners/controllers, or declared senior-management fallback |
| Private limited company (COMPANY) | Incorporation, Memorandum and Articles, company PAN, authority and ownership | Signatories, beneficial owners/controllers, or declared senior-management fallback; director registry checks remain separate |

GST evidence is added only when declared applicable. Udyam is an alternative business proof, not a universal registration requirement. Full personal PAN/address evidence is not imposed on every minority shareholder. Ownership/control is evaluated at more than 10 percent for company/partnership scope, including control through other means and explicit senior-management fallback. Ownership-chain information and independent review are still required. LLP agreement collection is identified as Zoiko policy rather than inventing a standalone RBI LLP checklist.

Business address and bank supporting files are Zoiko collection controls. They do not replace business due diligence or authorized bank ownership verification. Personal address defaults to a current OVD; an ordinary bank statement is not presented as an OVD.

## Traceable policy and gates

`modules/control/src/domain/kyc-policy.ts` attaches requirement IDs, regulatory/internal/conditional classification, source sections, verification method, upload-fallback basis and approval gate. The API exposes these on document requirements and verification-plan entries. The UI provides “Why this evidence is needed”.

Migration 0027 stores the evidence-policy version and complete requirement mapping on the existing immutable submission record. Approval and payment eligibility require that snapshot. Old decisions and originals are preserved; old submissions must be resubmitted before meeting the new evidence-policy gate. Existing generic-date normal uploads require refresh; their dates are not silently erased or converted to non-expiring evidence.

Sources checked:

- [RBI Payment Aggregator Directions, updated 11 November 2026](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896): paragraph 13, merchant CDD, registry-access fallback and own-account validation; paragraph 14, acquiring-bank policy.
- [RBI Commercial Banks KYC Directions 2025](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13141): paragraph 5 definitions, paragraph 23 individual CDD, paragraphs 30–34 entity evidence and paragraph 38 beneficial ownership. These provisions are mapped through the PA CDD reference, subject to actual authorization and acquiring-bank policy.
- [CKYCR consent notification](https://uat.ckycindia.in/ckyc/assets/doc/Download_Consent_Notification.pdf): consent does not confer reporting-entity access.

## Validity

No universal 90-day upload expiry, 365-day document expiry, cancelled-cheque expiry or selfie expiry is invented. Non-expiring evidence has SQL NULL `expires_on`, handled by upload, reuse, submission, scanning, review, UI and eligibility. Printed identity expiry remains mandatory for passport/driving licence and caps linked evidence. Invalid/future issue dates and expired printed documents are rejected.

The narrow personal deemed-OVD utility route checks a two-calendar-month freshness window at upload and again at submission; it does not automatically expire an established KYC decision when a bill ages. Approval on this supported route requires replacing interim utility evidence with a current-address OVD. It is interim evidence and does not waive obtaining a current OVD/follow-up. Bank statements and corporate documents do not inherit that rule. There is no implemented automatic approval of the deemed-OVD follow-up exception. Risk-based periodic KYC review is separate from document expiry; this release does not claim to implement a complete statutory periodic-review scheduler.

Explicit synthetic test validity remains labelled `SIMULATED_TEST_VALIDITY` and cannot establish real verification.

## Reuse and scanning

Same-application, same-tenant PAN/address reuse requires matching expected identities and addresses; company PAN cannot become personal PAN. A typed personal passport, driving licence or voter ID may also be linked to that person's address requirement. The linked address must independently match the declared address; merely selecting the link proves nothing.

Each link has its own immutable document record, encrypted content, source reference, date cap, frozen document job and field checks. No scan, result or decision is inherited. A rejected/flagged/replaced/expired original cannot be reused; replacement supersedes dependent links. Reuse chains and unlinked duplicate bytes are rejected. Two business-activity slots cannot be satisfied by renaming the same file.

## CKYCR consent and external blockers

POST `/v1/merchant_applications/{application_id}/ckycr_consent` records grant/withdrawal, subject, merchant-CDD purpose, consent policy, profile version, actor and time in the existing persisted tenant audit trail. It uses human merchant permissions, version locking and idempotency. It returns `BLOCKED_NOT_AUTHORIZED`, never success or a retrieval job. The UI clearly shows this blocker and consent history. Consent is not a substitute for registry authorization and never satisfies a requirement.

Actual CKYCR retrieval remains externally blocked: registered reporting-entity/authorized partner onboarding, an authorized retrieval contract, secure access credentials and the applicable subject-consent process are unavailable. No public retrieval API was invented. Cashfree/Sumsub sandbox verification still requires previously documented authorized accounts and configured credentials.

Form 60, the one-business-proof/CPV exception, the PA small-merchant alternative route, full listed-entity exceptions, foreign jurisdictions and trust-specific control structures are not certified by this four-entity change. The current PAN/standard-evidence route cannot claim these exceptions or substitute fake identifiers. An acquiring/compliance policy and authorized workflows are required before expanding those routes.

## Verification

Use the pilot unit and integration configs, frontend and console-backend suites, and existing browser smoke scripts. Browser scripts create fictional local merchants only; personal drafts are preserved. The evidence-reuse journey now locates the target section dynamically instead of relying on a fixed row number.

## Completed validation on 2 December 2026

145 unit, 112 disposable API/database integration, 122 frontend and 162 console-backend tests passed (541 total). API/worker type compilation, frontend/backend builds, ESLint, module boundaries and whitespace checks passed. Three browser journeys passed: compatible PAN reuse with separate reviewer/checker, enhanced due diligence, and normal document metadata/blocked CKYCR consent. The final normal-document journey was repeated after the freshness-versus-expiry correction.

Evidence manifest: `.sandbox/validation/2026-12-02-kyc-entity-policy.json`. Browser screenshots and per-journey results are in `.sandbox/kyc-evidence-reuse`, `.sandbox/kyc-browser-edd` and `.sandbox/kyc-validity`. The additive migration is applied to the local sandbox and API/worker health checks passed. No real verification provider or CKYCR call was made. No production configuration, real-money capability or existing personal application was changed.
