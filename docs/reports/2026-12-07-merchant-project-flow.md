# Zoiko Pay — project flow and new-merchant checklist in plain English

7 December 2026. This describes the current code and its sandbox boundaries. It is not a new legal policy, a fresh full-system test result, or permission to use real merchant data. Phase 2 remains OPEN / NO-GO; external verification and acquiring must not be claimed connected without genuine authorized evidence.

## What we are building

Zoiko Pay is a shared payment platform that Zoiko products and other authorized merchant websites can connect to. It manages who may accept payments, creates and tracks payment requests, records financial events, handles refunds and gives the operations team a history of what happened. An authorized acquiring provider/bank is still needed to move real money. Our local simulator tests behavior without moving money.

The two sides are different: **merchant onboarding** checks the business that wants to accept payments; **customer checkout** is where its customer pays for an order. Customers do not complete the merchant KYC form each time they buy something.

## Complete flow

1. **Merchant gets an account and merchant-administrator access.** The administrator can enter business information and upload evidence. A compliance-review account can inspect the application but does not become its evidence-submitting merchant.
2. **Merchant starts an application.** Select country India and legal structure: individual, sole proprietor, partnership, LLP, company or trust. The form changes for that structure.
3. **Merchant enters details and requested capabilities.** Card payments means credit/debit card acceptance; website checkout means a checkout connected to its website. Cross-border is a separate restricted request. Checking a box does not approve or activate it.
4. **Save a draft.** A draft preserves the information entered so work can continue later. It is not submission, verification or approval. Open that same application to upload documents; do not create a new application for every corrected document.
5. **Upload applicable evidence.** The checklist is generated for this business, relevant people, GST declaration, risk and requested capabilities. Compatible PAN/address evidence may be linked to more than one slot where policy permits.
6. **Submit for checks.** Server validates required fields/evidence/consent. Jobs inspect files, extract text and compare fields. OCR can read a document; it does not prove that it is genuine. External checks need an authorized provider and consent. Unavailable checks remain unresolved, not Passed.
7. **Correct issues if asked.** Reviewer requests information with a reason. Replace only the affected evidence; acceptable unrelated documents remain. Replacing an original also invalidates every linked use and reruns the affected checks. Material changes need a new bound decision.
8. **Independent review.** An authorized reviewer checks the current application version, evidence and results. The maker cannot approve their own application. Missing/failed/expired mandatory checks cannot be relabelled Passed just to approve it. The outcome can be information required, approved or rejected; approved merchants can later be suspended where the workflow permits.
9. **Separate payment eligibility.** KYC approval alone does not activate all capabilities. Backend checks current approval, holds, requested/approved capability, provider authorization and environment. All 24 legacy-held applications stay payment-ineligible. A sandbox decision does not enable live payments.
10. **Customer checkout.** For an eligible sandbox merchant, its app creates a payment request and the customer completes the allowed sandbox flow. The simulator provides explicit test outcomes. Real card data must never be typed into a local simulator; an authorized provider-hosted/tokenized sandbox checkout would use that provider's approved fictional fixtures.
11. **Payment result and Transactions.** Backend records attempts, authentication, capture, failure/cancellation or unknown outcome. An authoritative result determines the payment status; a timeout is not success. Transactions shows the saved payment and related history. It is an inspection view of the payment, not another charge.
12. **After payment.** Refund requests/approval and confirmed refunds are recorded separately from original capture. Ledger/reconciliation provide financial inspection. Settlement must not be shown as completed without matching evidence. Merchant notifications tell the merchant app about the outcome; individual notification-attempt history is the current unaccepted Phase 2 work.
13. **Disputes.** Existing sandbox dispute exercises attach to eligible captured, not fully refunded payments, prevent duplicate active exercises and record responses/outcomes with independent controls. They explicitly have no network-chargeback or financial side effect. They do not prove a real bank/card-network chargeback connection.

## What a new merchant enters

| Part of form | Details |
| --- | --- |
| Business | Legal name, entity type, India, business address, business activity and PAN |
| Registration | Registration reference for supported registered-entity routes; proprietor registration/Udyam is not universally mandatory |
| GST | Whether GST applies; GSTIN and certificate only when applicable. GSTIN must match declared PAN |
| Business profile | Business category, estimated annual domestic turnover, optional export turnover, ownership complexity and politically exposed person declaration; source of funds/business-model explanation when enhanced review applies |
| Payment request | Card payments, website checkout, cross-border; one or more requested, each independently controlled |
| People | Authorized signatory and relevant proprietor/partners/directors/beneficial owners/controllers; names, roles/relationships, applicable ownership percentage, personal PAN, residential address and identity reference/type. Trusts identify settlor/trustees and relevant beneficiaries/controllers |
| Identity details | Date of birth for supported direct passport/driving-licence verification, and passport application file number where that direct route requires it |
| Contact | Support email and phone; HTTPS website required for website checkout, otherwise optional |
| Settlement | Account holder, bank account number and IFSC. Entering these is not bank-ownership verification |
| Consent | Authority to submit the application; separate scoped external-provider and biometric consent where relevant |

Not every shareholder needs the same personal verification. Current policy determines required people from signatory/beneficial ownership/control. A director can also be a signatory. Draft saving allows incomplete submission-stage fields; required draft identity/authority fields still apply. Required stars and correction messages should follow the same policy rules as the backend.

## What documents to upload

These are **current application's supporting-evidence requirements**, not a claim every upload is universally required by law. The exact generated checklist is authoritative for that saved application.

Common evidence: business PAN, business address proof, settlement-bank proof, and identity/PAN/current residential-address evidence for the signatory and other required people. For a proprietor, the proprietor's PAN can also satisfy the business-PAN slot when matching rules permit; it does not need duplicate uploads.

| Business type | Additional entity evidence in current policy |
| --- | --- |
| Individual | No separate business-registration/constitution requirement from entity type alone; common applicable evidence still applies |
| Sole proprietor | **Two distinct business/activity proofs**. Udyam is an optional accepted choice, not mandatory for every proprietor. A one-proof alternative is not automatically authorized |
| Partnership | Registration evidence for the supported registered route, partnership deed, ownership/partner declaration and signatory authority |
| LLP | Incorporation/registration certificate, LLP agreement, ownership/partner information and signatory authority |
| Company | Certificate of incorporation, Memorandum and Articles of Association, ownership/beneficial-owner information and board resolution/authorization; declare relevant directors |
| Trust | Registration certificate, trust deed, trust-party/ownership information and authorized signatory evidence |

Conditional evidence:

- GST certificate only when GST applies. It must not be treated as compulsory merely because a business exists.
- Enhanced due-diligence evidence when risk/capabilities require it, such as source-of-funds and ownership/business explanation.
- Identity capture/selfie only through the supported configured channel with required explicit consent and approved fictional media. A random photo is not a liveness result.
- An accepted identity document showing the same current residential address may satisfy linked identity/address slots where the existing reuse rule permits it.

**File format:** clear PDF, PNG or JPEG, up to **2 MB per file**. Upload the actual fictional test document, not screenshots of Zoiko Pay, chats or dashboards. Keep every edge visible and relevant names/numbers/addresses readable. Do not upload unmasked Aadhaar or real merchant identity/bank/biometric data in this isolated sandbox task. Printed expiry is used where applicable; the latest policy does not impose one arbitrary expiry on every document. The limited personal utility-bill address route needs a recent issue date and follow-up current identity/address evidence.

Normal-format identifiers or uploaded images are not automatically verified. TEST references/fixtures are explicitly simulated. Authorized Cashfree/Sumsub responses require provider accounts, entitlements, credentials and consent. CKYCR is blocked pending authorized access and contract; an entered consent checkbox alone does not retrieve a record. Alternative KYC/Aadhaar/cross-border routes remain restricted as reflected in governance policy.

## Simple example

ABC Shoes is a fictional sole proprietor. Its administrator enters the proprietor/business details, requests card payments, saves a draft and uploads the applicable PAN, two distinct activity proofs, address and bank proof plus required personal evidence. A matching proprietor PAN can be linked rather than uploaded twice. If one bank proof is unreadable, ABC Shoes replaces that document; the other acceptable evidence stays.

After checks and independent sandbox review, backend eligibility still decides whether its sandbox payment capability can be used. Rahul then uses the fictional checkout for a **$49 USD sandbox payment**; the current engine must not be assumed to support INR/UPI merely because merchant onboarding is for India. A successful test is stored once and visible in Transactions. A later refund is a separate record. A dispute exercise is explicitly simulated. No real money moves.

## What is implemented versus still open

| Area | What existing code provides | Limit / current acceptance status |
| --- | --- | --- |
| KYC/KYB | Persisted applications/evidence, dynamic requirements, jobs/recovery, consent, remediation, versioned review and eligibility controls | Genuine external verification needs authorized provider access; simulator evidence is not real identity verification. No fresh full KYC audit performed in this explanation task |
| Payments | Sandbox payment creation/confirmation, authentication/capture flows, idempotency, recovery, refunds and financial inspection | Live acquiring disabled; external connectivity not established by simulator outcomes |
| Transactions | Stored payment listing/filters and inspection of amounts/statuses/refunds/timelines/related financial records | Some Phase 2 acceptance remains open; this explanation is not new end-to-end verification |
| Disputes | Persisted sandbox cases, eligible-payment checks, response/history and independent outcome controls | Simulated exercises, no real network chargebacks or dispute financial effects |
| Notifications | Existing logical events, signed delivery, retry counters/latest outcome and lease fencing | **Individual START/result/recovery history is only proposed in R2. Production integration and migration tests are not complete** |

Source references: `packages/contracts/src/onboarding-policy.ts`, `modules/control/src/domain/kyc.ts`, `kyc-policy.ts`, `kyc-evidence.ts`, `kyc-governance.ts`, `modules/control/src/application/kyc*.ts`, `modules/execution/src/application/service.ts`, `modules/control/src/application/service.ts`, and existing Phase 2 acceptance reports. No new product behavior was implemented while writing this explanation.
