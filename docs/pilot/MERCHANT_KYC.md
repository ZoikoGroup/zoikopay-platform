# Current evidence policy\n\nSee [document requirements, reuse and validity](KYC_EVIDENCE_POLICY.md) for the 0026 refinement, supported jurisdiction, document-type dates, legacy-upload refresh and safe reuse. This supersedes older generic-expiry upload guidance below.\n\n# Merchant KYC sandbox

This implements persisted onboarding in the existing TypeScript Control module, with Governance audit delivery through the existing outbox. It does not authorize real identities, a production provider, or live payment capabilities. Use test records for initial validation. Normal-format records use private encrypted storage and remain externally unverified while no authorized verification provider is integrated.

## Start and test

1. Use the existing Node 22 / pnpm toolchain. Install dependencies with `pnpm install --frozen-lockfile`.
2. Build and start the sandbox with `pnpm sandbox:up`. The API applies forward-only pilot migrations through the existing startup command. Migration 0014 adds KYC tables and fictional identity bindings; 0015 adds reliable verification recovery, immutable submission manifests, job-attempt history and payment/ledger safeguards; 0016 adds per-owner verification; 0017 introduced the personal-PAN/address checklist; 0021 adds the current `IN_SANDBOX_4` risk policy, keyed identity index and immutable assessment snapshots; 0022 maps the existing sandbox compliance officer as the enhanced-review checker. These migrations do not replace the legacy database or erase evidence/history.
3. Start the existing console identity server with `docker compose -f deploy/compose/compose.yaml up -d keycloak`. It uses port 8180; the pilot identity server on 8181 is separate. The optional `node scripts/pilot/provision-kyc.mjs` is for direct pilot API test identities only, not a second console sign-in.
4. Start the existing console with `npm run dev`. Local sandbox console sessions are encrypted under the backend working directory’s ignored `.sandbox/console-sessions/` folder and survive backend restarts with the same session secret and vault key. Passwords are never saved. The normal 30-minute idle and eight-hour absolute console limits still apply; logout, revoked identity access or an expired Keycloak session requires reconnecting. Keep using the same browser host (`localhost`, rather than alternating with `127.0.0.1`). Sign in with the authorized console Merchant owner account. The local console delegates this identity automatically; do not enter a second sandbox username/password. Applications and uploads are scoped to the account’s assigned tenant. A reviewer or payment approver can inspect evidence but cannot upload on behalf of the merchant.
5. Open **Risk & Compliance → KYC / KYB & Onboarding**. Start an application, supply fictional names and `TESTPAN_`, `TESTREG_`, `TESTID_`, `TESTBANK_` and `TESTIFSC_` references, and save it. GST is conditional. Companies/partnerships/LLPs/trusts also need ownership and authority evidence.
6. For each requirement select **Use labelled synthetic test document**. These generate JSON test artifacts, not government-issued documents. Submit. The existing worker drains persisted verification jobs and the page polls status.
7. Sign in to the console as the existing local `risk.analyst` account. Select the same authorized tenant (`ten_northwind` for the Merchant owner example) in workspace settings. Open the application, inspect Verification and Documents, then use Compliance review to add a reason and choose **Recommend after review**. Do not enter separate sandbox credentials.
8. Sign in separately as `compliance.officer`, select that same authorized tenant and open the same application. This account maps to `compliance_approver` and can finalize enhanced due diligence after the independent recommendation and passing checks. `ops.agent` may finalize standard cases but cannot approve enhanced cases. The maker, reviewer and final checker must remain independent; console permissions and backend memberships are both enforced.
9. If card or website-checkout capability was requested and the application is eligible, the new `mer_…` ID can create/confirm simulator-only USD/card payments under the existing Demo Market legal cell. It does **not** enable INR/UPI or any real provider. Suspension or expired current evidence denies new charges. Customer-authentication completion also rechecks eligibility. Inquiry of already-sent effects and eligible refund recovery remain available.

**Entities & Accounts** links to the same persisted application record; no second onboarding system or independent approval is maintained. Legacy fixture decision endpoints for ZP-BRW-002 and ZP-BRW-003 return 410. The two pre-existing `mer_demo` / `mer_negative` simulator regression fixtures have explicit read-only sandbox exemptions; newly created merchants have none.

## Uploading documents to an older ten_demo draft

`merchant.owner` belongs to `ten_northwind` and cannot edit `ten_demo` applications. The dedicated fictional console account **sandbox.merchant** is assigned only to `ten_demo` as `merchant_admin`. It uses the local test password declared in `deploy/compose/keycloak/zoikopay-realm.json`; no existing user password is reset.

For an existing console realm, run `node scripts/pilot/provision-console-merchant.mjs` after migration 0023 is applied. The script permits only loopback HTTP, uses fixed-subject partial import, verifies the resulting identity and refuses to rebind an existing account. A normal Keycloak user-create request does not preserve a supplied subject; the verified partial-import path is required for the database membership binding.

Sign out of the reviewer account, sign in as **sandbox.merchant**, open the existing draft and choose **2. Documents**. Each requirement exposes an Upload document input. Saving a draft does not verify it. The dedicated account cannot switch into `ten_northwind` or live mode. Payment approvers remain unable to upload evidence, preserving maker-checker separation.

Verified on 1 December: seven upload inputs were enabled on the existing legacy draft without changing its profile, version or documents. A separate fictional ten_demo application completed upload, submission, worker checks and independent approval in the browser.

## Document processing and limits

Files: PDF, PNG, JPEG; 2 MiB maximum; PDFs at most 20 pages, unencrypted. The upload transport is bounded base64 JSON through the existing BFF (3 MiB body limit), with MIME magic validation and idempotency. All original content, profile versions, extraction and field attestations are AES-256-GCM encrypted in private PostgreSQL records. There are no public object URLs or client-selected filesystem paths. This bounded database vault is for the local pilot, not a production large-file storage service.

For PDF/image experiments, configure the **same private** `PILOT_KYC_DATA_KEY` on API and worker before creating the first application, and rebuild the sandbox image to install the bundled `clamscan`, `pdfinfo`, `pdftotext` and `tesseract` tools. Initialize/update the private sandbox signature volume with `npm run sandbox:kyc:definitions`, then run `npm run sandbox:kyc:files-test`. Signature downloads are an explicit maintenance action, not a verification-provider connection. Missing signatures fail closed. Files stay in the sandbox worker; the update service receives no merchant documents. The disposable public all-zero key refuses PDF/image uploads. Keep the key backed up securely: changing it without a key migration makes existing ciphertext unreadable.

The worker creates private temporary files, invokes fixed executables without a shell, bounds runtime/output and removes temporary files. A missing scanner, failed parser or unavailable extractor retries at 2/4 seconds and terminates unresolved after three attempts. Documents remain quarantined; no fallback clean/pass is fabricated. Scanned PDF text extraction is supported; scanned image-only PDFs require replacement as images or a later PDF rasterization/OCR extension. OCR results always retain `authenticity: NOT_ESTABLISHED`. Empty extraction, mismatch, duplicate content and alteration signals (including synthetic tamper flags and PDF incremental-update hints; not a forensic forgery detector) block automatic approval.

For readable, genuinely scanned files, an independent reviewer can transcribe comparison fields. Only exact normalized matches are accepted; the attestation is encrypted and append-only. Original extraction stays intact. This resolves field extraction only, never authoritative authenticity. Altered/duplicate/unreadable documents require investigation and replacement; there is no hidden pass override. Browser previews render text and scanned raster images; raw PDFs are not embedded as active browser content.

## Provider and job safety

`VerificationProvider` is the adapter boundary. The supplied `ZOIKO_MOCK` registry covers PAN, GST, business registration, identity, bank, ownership, address, authority, director, website, sanctions and enhanced-review check categories with explicitly synthetic results. An adapter entry is not an authorized provider connection. This is not a government API. `FAIL`, `UNKNOWN` and `TIMEOUT` in the appropriate synthetic reference exercise failure paths. No live adapter is registered; merely adding credentials cannot enable live verification.

Jobs persist submission version, subject/person, attempt count, retry round, stable request ID, completion time and a fenced lease token. Every submission freezes its exact verification job manifest; each associated person has an identity check. Attempt history is append-only. Stale workers and obsolete callbacks cannot overwrite a newer submission. Worker crashes recover expired leases, with three automatic attempts per retry round. Terminal job updates and application finalization commit together. An idempotent repair sweep also repairs completed submissions left pending by an older worker. Error checks can be retried with a reason through the UI or `POST /v1/merchant_applications/{id}/retry`, up to three manual rounds. Failed/inconclusive evidence cannot be promoted by retrying; request corrected information instead. Workers discover active tenant IDs through a narrow, fixed Control bootstrap function. KYC has a separate polling loop so document tools do not block payment recovery, outbox relay or webhook delivery.

Optional `POST /webhooks/verification/mock` requires `PILOT_KYC_CALLBACK_SECRET` and the shared kernel's timestamped `X-Zoiko-Signature`. The envelope binds `event_id` (`evt_…`), `tenant_id`, `job_id`, `request_id` and `result` (`provider: ZOIKO_MOCK`, `simulated: true`, `outcome`). Replay is deduplicated; changed content with the same event ID conflicts. Only a current pending provider check can complete. Callbacks cannot mark document scans clean or approve merchants. Do not use this endpoint for a real provider.

## API and authorization

See the generated `/openapi.json` for the `merchant_applications` routes. All commands require `Idempotency-Key`; updates, uploads, submission, field attestation and decisions require the current numeric `version`. Changed-body key reuse returns 409. A successful submission returns 202, not approval.

Merchant admins create/edit/upload/submit; merchant viewers read. Compliance reviewers inspect/recommend/request information. Compliance approvers approve/reject/suspend. Existing payops analyst/approver roles also participate as local operational reviewers. The creator and anyone who edited or uploaded the application cannot later review it, even after a role change. The final checker cannot approve evidence they personally transcribed. Approval requires a current recommendation from another identity and all current jobs passed with ready, unexpired evidence. Document preview access and application reads are audited. KYC access does not grant finance, payment writes or universal Super Admin access.

`control.kyc_history` stores immutable decisions, reasons and evidence/submission versions. Immutable encrypted profile snapshots retain submitted information across corrections. Application changes require atomic history at the database boundary. Outbox events carry status metadata only; Governance receives its audit copy through the existing relay. Provider responses, document bodies and identifiers are not placed in event payloads or request logs.

## Validation

- `pnpm pilot:test`: domain/provider/file boundary tests.
- `pnpm pilot:test:integration`: disposable PostgreSQL migrations, RLS, idempotency, evidence replacement, independent decisions, eligibility, provider callbacks and HTTP contracts.
- `npm --prefix frontend test`: UI findings, permitted controls and versioned commands.
- `npm --prefix backend test`: console boundary permissions and disabled legacy decisions.

Production remains blocked on approved legal/partner policy, authorized sources, production identity, hardened isolated scanning infrastructure, private managed keys/rotation, retention/deletion/legal holds, operational monitoring and security review. The current `IN_SANDBOX_3` checklist is a versioned sandbox policy, not a certified Indian regulatory checklist.

## Audit remediation safeguards (0015)

1. Customer-authentication completion requires current merchant eligibility; a suspended merchant cannot finalize a challenged payment through that API.
2. Committed journals are sealed by a deferred database trigger. Existing journals are sealed during the additive migration; no journal/entry values are rewritten. New accounting changes use the existing approved correction flow.
3. Execution conflict/unresolved events persist Finance holds. Export creation, approval and new dispatch also query the current Execution hold through its public interface, covering outbox delay. Recovery of an already proven remote acknowledgement is preserved; holds have no automatic unsafe clearance.
4. Dispatch records a lease and stable attempt reference. The own SIM adapter distinguishes authoritative 404 from unavailable inquiry. Only that idempotent sandbox adapter may replay an identical instruction after confirmed absence; unavailable inquiry never proves absence and never selects a fallback provider.
5. Signed payment webhook event-ID conflicts retain both hashes and conflicting content, flag affected payments, and emit a financial hold. Identical replay remains harmless.
6. KYC completion/finalization is atomic and a repair sweep handles older pending submissions. Missing manifest/jobs, unavailable tools and verification errors never produce approval.
7. Merchant delivery workers use lease tokens and atomic attempt counting. A stale completion cannot change a delivered webhook back to pending.

Payment scheduling rotates pending work beyond the oldest 50 operations. Escalated unresolved operations stop automatic workflow restart loops and remain held for investigation. The workflow unit tests cover recovery decisions; they do not claim a real Temporal server restart/replay test.

`PASSED` from `ZOIKO_MOCK` means only the configured synthetic scenario passed. `DOCUMENT_PIPELINE` identifies file processing, and `HUMAN_FIELD_REVIEW` identifies a recorded transcription. None establishes government authenticity or live payment authority.

## Completed sandbox lifecycle — November 30, 2026

This is a functional fictional verification workflow. A passed mock check does not verify a government identity, bank ownership or business authenticity. No live adapter or live payment permission is added.

- All six entity types are supported: individual, sole proprietor, partnership, LLP, company and trust. GST requirements are conditional. Corporate ownership and authority documents compare the declared owner IDs/percentages and authorized signatories. Every person has an identity check; every declared owner also has a separate ownership check. Company settlement accounts must match the entity name in the mock check; individual/proprietor accounts can match the declared owner/signatory. Normal-format identifiers can be collected but remain unverified without an authorized provider; only TEST references use the mock adapter.
- The UI collects/replaces documents, shows extraction/findings, job/request/source details, attempt history and decisions. Synthetic document scenarios explicitly exercise PASS, UNREADABLE, ALTERED and MALWARE. Invalid JSON/MIME/empty uploads are rejected; duplicate checks serialize concurrent uploads. Replacing the same requirement does not falsely flag its previous version as a separate merchant's duplicate.
- Provider calls have a ten-second deadline; document processing has a ninety-second deadline within a 120-second job lease. Error attempts retry at most three times per round; at most three manual rounds are allowed with a reason. Exhaustion requires compliance remediation, never a forced pass. Errors retain specific timeout/scanner/source information. Obsolete work/callbacks cannot authorize a corrected submission.
- Expired submitted/approved evidence is moved into `INFORMATION_REQUIRED` by the worker, with a versioned reason and the affected document IDs. The payment gate independently denies expired evidence immediately, even before the worker sweep. Replace the expired requirement, resubmit and obtain a fresh recommendation plus independent approval. Old approval never transfers to the new submission.
- A merchant can use **Request correction** on approved, pending or under-review applications. `POST /v1/merchant_applications/{id}/remediate` requires current version, reason and idempotency key; it immediately withdraws eligibility. A merchant cannot reopen a suspended/rejected application; compliance must request information. Removing a person or conditional requirement supersedes its obsolete documents without deleting them.
- New submissions use `IN_SANDBOX_2`. Existing version-1 decisions remain immutable; their payment eligibility is denied, and the worker opens a policy-refresh remediation request. Resubmission creates a complete new check manifest under version 2. Existing draft data and historical evidence are retained.
- Missing manifest/job records open remediation rather than claiming a complete verification. Concurrent final decisions serialize on the application version. Application creators/editors cannot review their own evidence, recommenders cannot approve their own recommendation, and field transcribers cannot act as final checker.

### Reproducible checks

```bash
# Complete KYC domain/HTTP/database lifecycle; uses disposable PostgreSQL, not your saved sandbox database.
npm run sandbox:kyc:test

# Real file tooling (sandbox image, no merchant/provider API calls).
npm run sandbox:kyc:definitions
npm run sandbox:kyc:files-test
```

The real-file smoke check generates fictional PDF/PNG/JPEG evidence, runs actual ClamAV and extraction/OCR, requires `authenticity: NOT_ESTABLISHED` and manual field confirmation, and verifies that the harmless EICAR antivirus marker is blocked. It does not manufacture a PASSED authenticity result. Raw file uploads still require the same private KYC encryption key on API and worker, configured before creating the applications. Do not replace a key already used for stored ciphertext without a deliberate key migration.

### Acceptance evidence

The integration suite covers registration/idempotency, document replacement and scope, every entity type, per-person/owner checks, conditional GST, failed/unknown verification, malformed/stale callbacks, scanner outage, exhausted retries, interrupted leases, atomic finalization, missing records, competing decisions, independent approval, rejection/reopening, suspension, expiry/remediation/reapproval and legacy-policy renewal. The authenticated HTTP flow also checks denied payment creation and confirmation during remediation and denied authentication completion after suspension. UI tests cover findings, versioned decisions, retry/error history, expiry messaging, correction requests and state-appropriate controls.

Orders, Disputes and other product modules were not advanced by this KYC work.

### Verified results — November 30, 2026

- 23 unit/workflow tests passed.
- 66 disposable-database integration tests passed, including the authenticated KYC/remediation/payment-gate flow and migration upgrade.
- 87 frontend tests passed; 131 console-backend tests passed (307 automated tests total).
- Real ClamAV and PDF/image extraction smoke checks passed for fictional PDF, PNG and JPEG files. The canonical harmless 68-byte EICAR marker was detected and blocked. These scanner checks do not establish identity authenticity.
- TypeScript builds, frontend build, ESLint, module import boundaries, Compose validation and whitespace checks passed. The frontend retains the existing bundle-size warning.
- No live verification/payment adapter, real-money execution or production configuration was added. Antivirus definitions were downloaded into the sandbox signature volume; no merchant data was transmitted to that update service.

## Save-form correction and normal-format records

The earlier form prefilled incomplete `TESTPAN_` / `TESTREG_` values and could report a generic identifier error. It now starts blank, reports field-specific errors without clearing entered data, and moves a successful save into document collection. An optional button fills complete labelled test references for simulation; this is never the default onboarding data.

Normal-format PAN/GSTIN, registration references, identity document references and bank details can be saved. Format checks are input validation only. The supplied adapter returns `NOT_CONFIGURED / INCONCLUSIVE / verification_provider_not_configured` for non-test references; it never reports a simulated pass for them. Mock callbacks cannot change that. Only explicitly labelled TEST references exercise the own simulated provider. No external verification integration or credentials were added.

The local Compose setup initializes one private, persistent KYC key in the sandbox key volume; API and worker mount it read-only. Keys are never logged. Existing explicitly configured private keys retain priority. Historical unprefixed test ciphertext can still be read using the old zero test key, while new `kyc2:` ciphertext is never decrypted with that fallback. Existing evidence and immutable history are not rewritten. Back up the key volume with the database; do not delete or replace it independently.

The typed KYC bank account field is treated as a bank account, rather than a payment-card input. Card-number/CVV fields remain refused. Do not enter full 12-digit national identity numbers into the opaque identity-reference field.


### Merchant onboarding comparison (30 November 2026)

Reviewed Razorpay public setup, business-document and partner-account documentation:
- https://razorpay.com/docs/payments/set-up
- https://razorpay.com/docs/payments/business-types-kyc-documents/
- https://razorpay.com/docs/api/partners/accounts

Public onboarding collects business/contact information, entity-specific evidence and bank details, then resolves verification and clarification requirements. Provider requirements must come from the authorized account/product contract; this does not describe Razorpay proprietary internals. Payment credentials do not automatically authorize partner onboarding.

The existing Zoiko workflow persists encrypted profiles, evidence, asynchronous checks and independent decisions. Optional support email, phone and HTTPS website now round-trip in the encrypted profile and strict API contract. These details are self-reported; no OTP verification is claimed. The page shows evidence readiness, current verification progress and application decision separately. Saving is a draft operation, followed by document upload and submission.

At that revision the remaining differences included separate signatory PAN and address evidence; revision 3 below now collects and checks those fields. Provider onboarding/requirements synchronization, contact OTP verification, product-specific underwriting and authorized CKYC/video KYC remain external integration requirements. The checklist is not a regulatory certification or live authorization. Normal identifiers remain NOT_CONFIGURED/INCONCLUSIVE until an authorized adapter exists. No external verification calls or live activation were added.


## Sandbox checklist revision 3 and merchant/reviewer screens

Migration 0017 changes only the default checklist version. It does not rewrite earlier documents, encrypted profiles, journals or approval history. New submissions use IN_SANDBOX_3; the existing expiry/policy worker requests remediation for older pending/approved decisions, and the payment gate independently blocks outdated policy. Earlier drafts remain editable.

The merchant workspace has five linked sections: business and people, document collection, verification/recovery, independent review status, and decision history. Application search and status filters operate on the actual tenant-scoped records. Every upload requirement explains the document and named subject. Submission shows server-calculated missing profile details and disables the button when required evidence is missing/expired. Draft saving is separate from submission. Reviewers retain the existing permission-checked recommendation, request-information, rejection, approval and suspension commands.

Each associated person now declares a personal PAN and residential address. PAN and address documents are required for the business and each person, alongside existing conditional business/GST/ownership/authority requirements. Person PAN jobs reuse the existing PAN adapter with that person's name/PAN; they never verify the business PAN instead. Signed mock callbacks use the same subject binding. Normal-format personal PAN is NOT_CONFIGURED/INCONCLUSIVE, including when the business has synthetic references. Business support email/phone are required before submission, but remain explicitly self-reported rather than OTP verified.

Address evidence is checked for extracted/transcribed field agreement, not authoritative residence verification. OCR and antivirus do not establish authenticity. Mock verification remains explicitly ZOIKO_MOCK/simulated; real-source verification remains unavailable until authorized providers are integrated. Production OTP, CKYC, video KYC, product underwriting and live activation are outside this sandbox completion and have not been fabricated.

Validation for revision 3 (30 November 2026): 28 unit/workflow tests, 73 API/database integration tests across four files (including HTTP KYC lifecycle and migration upgrade), 92 frontend tests, and 131 console-backend tests passed. TypeScript API/worker builds, frontend type/build/lint and module boundaries passed. Integration tests use disposable PostgreSQL containers. Tests cover all six entity types, missing details/evidence, mismatches, malware/unreadable evidence, independent field transcription, retry/deadline/lease recovery, callbacks/replays, concurrent decisions, rejection, suspension, expiry/remediation and policy-refresh eligibility. A failed or externally unverified personal PAN cannot be approved. Running local API/worker were rebuilt and expose the expanded contract.

Real file-tool smoke checks on the rebuilt sandbox image also passed: generated PDF/PNG/JPEG were scanned by ClamAV and extracted by the real tools; the canonical harmless EICAR marker was detected and blocked. Every extraction retained authenticity NOT_ESTABLISHED. Sandbox API and worker health checks passed after migration.

### Draft document collection and role guidance

A draft means details were saved, not submitted or verified. Reopen the application as an authorized `merchant_admin` in the same tenant, choose **Continue to documents**, upload every required PDF/PNG/JPEG (maximum 2 MB each), complete missing profile fields and submit. `payops_approver` and compliance reviewers have read-only document collection; changing the UI must not bypass the API’s merchant-only upload permission. The page now explains access, next steps, missing uploads and why verification has not started. It provides an internal-note explanation for reviewers opening drafts.

UX reference: [Stripe verification guide](https://support.stripe.com/questions/stripe-verification-guide). Requirement checklists, readable complete documents and explicit remediation are the reference patterns; Stripe verification is not connected or represented as implemented. Normal-format evidence cannot receive a fake authenticity pass from OCR or manual transcription.

Validation: 104 frontend tests passed, including reopening a draft as merchant administrator and denied upload access for a payment approver.

## Verification center upgrade

See [30 November engineering and validation report](../reports/2026-11-30-kyc-verification-center.md) for the current IN_SANDBOX_4 risk policy, provider boundaries, new assessment/fingerprint tables, reviewer/capability safeguards, browser evidence and remaining production gaps. Earlier policy approvals require resubmission; evidence and history remain intact.

## Verified continuation — 1 December 2026

The final 22-migration upgrade, standard browser flow, enhanced-review browser flow, real ClamAV/OCR tools, all 397 automated tests and financial integrity audit passed. See [validation evidence and limitations](../reports/2026-12-01-kyc-validation.md). No external verification provider or live payment capability was enabled.

## Cashfree sandbox runtime

See [Cashfree sandbox integration](CASHFREE_SANDBOX.md) for external consent, credential provisioning, durable dispatch recovery, test-only result mapping and products that remain unavailable. No Cashfree account or credentials are currently configured.
