# Zoiko Pay OCR and Provider Sandbox Planning

Date: 2026-12-17
Scope: planning and documentation only
Status: submitted for owner review
Implementation status: blocked
External sandbox testing status: blocked

This report prepares the next OCR and Sumsub/Cashfree work but authorizes neither implementation nor testing.

No source code was changed. No provider credential was configured. No provider API or webhook was called. No callback was exposed. No database migration was run. No commit, push, deployment or payment activation was performed.

## 1. Executive summary

The current local implementation is COMPLETE & LOCKED. The local engine is a functional transcription aid; it does not establish document authenticity or verification.

Verified local evidence:

- 36 of 36 actual synthetic OCR acceptance scenarios passed.
- 23 of 29 clean synthetic documents had exact normalized whole-document transcription.
- 15 of 29 clean synthetic documents produced automatic OCR consistency matches.
- 14 of 29 clean synthetic documents required manual review.
- Six manual reviews were caused by recognized registration-label corruption in French or Spanish.
- Eight manual reviews were caused by identifier or registration line confidence below the existing threshold.
- 297 of 297 single-character submitted-identifier perturbations were blocked.
- 958 backend tests are recorded by the final local acceptance/lock report.
- A separate backend Vitest run reported 957 passed and 1 skipped.
- 479 frontend tests passed.
- Backend and frontend typecheck, lint and build passed.

These figures cover a small synthetic printed corpus. They do not establish real-document accuracy or an 80–90% population verification rate.

The OCR pipeline remains suitable for local TEST but requires representative real-document validation before any threshold or layout changes.

Sumsub and Cashfree remain configured as unavailable integrations until approved credentials and entitlements exist.

## 2. Existing OCR implementation

### 2.1 Processing path

The implementation currently:

1. Applies existing upload, malware, tenant, owner, document-type and expiry controls.
2. Requires a CLEAN security scan.
3. Sends PDF/JPG/PNG pixels to a private local PaddleOCR subprocess.
4. Rasterizes PDFs locally.
5. Loads hash-verified detection and recognition model directories.
6. Produces text lines and per-line confidence.
7. Matches only explicit field labels.
8. Compares names, addresses, dates and identifiers through the existing strict matching module.
9. Stores value-free OCR status and binding evidence, not extracted identifiers.
10. Blocks approval until every active document has OCR MATCH.

Primary implementation files:

- `backend/src/onboarding/ocr.ts`
- `backend/src/onboarding/ocrEngine.ts`
- `backend/scripts/ocr/paddle_worker.py`
- `backend/src/onboarding/matching.ts`
- `backend/test/ocr.test.ts`
- `backend/test/ocrEngine.test.ts`

### 2.2 Existing controls that must remain

The following controls are not areas for relaxation:

- Identifier confidence threshold: 0.99.
- Name/address/date confidence threshold: 0.95.
- Character-exact identifier matching.
- No `O/0`, `I/1` or other ambiguous-character repair.
- No identifier transliteration or fuzzy correction.
- No OCR determination of ownership or document authenticity.
- No raw OCR values persisted or logged.
- No provider fallback from uncertain OCR.
- Aadhaar upload and detection blocks remain active.
- One OCR worker, 45-second timeout and bounded resource limits remain active.
- No network access in the OCR process.

### 2.3 Verified deferral analysis

| Deferral | Verified count | Root-cause evidence |
|---|---:|---|
| French registration label | 3 | `Numéro d'immatriculation` was returned as `NumØro d'immatriculation` |
| Spanish registration label | 3 | `Número de registro` was returned as `NØmero de registro` |
| German registration confidence | 2 | Correct-looking registration line had 0.989906 confidence |
| India bank account confidence | 3 | Account lines had 0.985172 or 0.980990 confidence |
| India passport confidence | 3 | Passport line had 0.981056 or 0.981914 confidence |

The 14 deferrals split into:

- Six label-recognition failures.
- Eight identifier-confidence deferrals.

The low-confidence values were deferred, not modified. The final report records no false substantive mismatch on the clean 29-document corpus.

### 2.4 Current implementation risks

1. **Latin-model limitation:** French and Spanish letters are being recognized by a shared Latin-script model.
2. **No field crops:** Full-page recognition provides no geometry-based field plan.
3. **Exact label aliases:** A label-character substitution causes the field to be missing.
4. **No preprocessing:** Orientation, unwarping and text-line orientation are disabled.
5. **Low-confidence line handling:** A correct-looking value is unresolved if the full line score is below threshold.
6. **Subprocess startup:** A new worker and model load occur for each request.
7. **Synthetic-only calibration:** Existing confidence is not calibrated against representative real documents.
8. **Limited layout coverage:** The pipeline does not contain an exhaustive worldwide template library.
9. **Native runtime risk:** Native libraries are not protected by an operating-system sandbox.
10. **Privacy risk:** OCR output is temporary, but representative real-document data requires retention and legal review.

## 3. OCR Improvement Plan

### Phase 1 - Evidence and corpus approval

Before implementation, collect or approve:

- A labelled representative real-document corpus.
- Exact country and document-type distribution.
- Synthetic printed-document regression corpus.
- JPG, PNG and PDF variants.
- Rotated, blurred, low-resolution, photographed and low-light variants.
- Ground-truth fields and expected match/mismatch/review results.
- A separately labelled mismatch population.
- Data processing, retention and erasure approval.
- Independently approved review of OCR field plans.

No corpus accuracy claim should be made without a documented population and independently labelled outcomes.

### Phase 2 - Field-label improvement

Recommended label handling:

- Normalize Unicode and whitespace.
- Use explicit accent-insensitive label aliases.
- Add locale-specific aliases for registration, tax, account and identity fields.
- Normalize field-label punctuation only.
- Preserve value text byte-for-byte from the transcription.
- Reject ambiguous or duplicate label candidates.

This improvement may address French and Spanish labels only. It must not correct OCR identifiers.

Example:

- `Numéro d'immatriculation` may normalize as a label alias.
- `12345678` must remain `12345678`.

No identifier may be corrected through fuzzy matching or character substitution.

### Phase 3 - Model and layout validation

Recommended work, subject to explicit approval:

- Benchmark locale-specific PaddleOCR models.
- Verify each model against only its approved languages and layouts.
- Add model hashes and provenance manifests.
- Use country-to-language configuration without adding country submissions or eligibility.
- Benchmark orientation and deskew correction.
- Benchmark contrast and resolution preprocessing.
- Introduce field crops or region rules for repeated document layouts.
- Use label/value line geometry to improve association.

No model or language is activated solely because public documentation claims coverage.

### Phase 4 - Confidence and match review

Do not lower thresholds.

Recommended safe improvements:

- Report confidence by field, language and layout.
- Calibrate confidence using an approved representative labelled corpus.
- Require stable agreement across a crop or preprocessing variant when it is safely available.
- Preserve MISMATCH as the highest-priority result.
- Preserve MISSING for missing, ambiguous or low-confidence fields.
- Keep low-confidence identifiers in manual review.
- Compare only strict canonical forms documented in `matching.ts`.

Any proposal to change a threshold must specify:

- Old threshold.
- Proposed threshold.
- Population and field distribution.
- False-match rate.
- False-rejection rate.
- Ambiguous-result rate.
- Independent approval.
- Security impact.

The existing lock does not authorize any threshold change.

### Phase 5 - Performance improvement

Recommended optimization areas:

- Warm or pooled private OCR workers.
- Bounded process reuse.
- Explicit startup/shutdown lifecycle.
- CPU and memory constraints.
- Per-request queue and timeout metrics.
- No credentials or provider secrets in OCR environment variables.
- Preserve fail-closed behavior for busy or unavailable workers.

Performance should not be accepted at the expense of strict matching or privacy controls.

### Phase 6 - Security and operational review

Before implementation approval:

- Retain network-denied native execution.
- Complete native-runtime isolation review.
- Review dependency and model provenance.
- Complete privacy and retention review for real documents.
- Add approved metrics that do not expose values.
- Test malformed PDFs, malformed images, frame limits and concurrent requests.
- Test worker timeout and process kill behavior.
- Test model hash mismatch and model removal.

### Phase 7 - OCR implementation test plan

Required regressions:

- Existing 36 synthetic acceptance scenarios.
- Existing 297 single-character identifier perturbations.
- French registration-label variants.
- Spanish registration-label variants.
- German low-confidence registration.
- India bank account low-confidence variants.
- India identity/passport low-confidence variants.
- GST and GST business-proof field binding.
- Missing and duplicate labels.
- Rotated and blurred documents.
- Aadhaar upload and unmasked Aadhaar detection.
- Unsupported country and unsupported language.
- Model, file-size and worker limits.
- Concurrent request busy behavior.
- Malformed PDF/image handling.
- Existing backend and frontend suites.

### OCR acceptance criteria

Implementation approval may proceed only if:

- 36-document synthetic acceptance remains passing.
- 297 identifier perturbations remain blocked.
- No identifier mismatch is converted into MATCH.
- No threshold is relaxed silently.
- No extracted value is returned or persisted.
- French and Spanish label aliases are label-only.
- Real-document accuracy is reported separately from synthetic accuracy.
- False acceptance, false rejection and manual-review rates are measured.
- Security and privacy controls remain passing.
- Existing local source lock has an explicit owner-approved reopening instruction.

## 4. Provider Sandbox-Testing Plan

No external provider call is authorized by this plan.

### 4.1 Shared prerequisites

Provider testing requires:

- Issued sandbox credentials.
- Contracted sandbox account and test mode confirmation.
- Approved test tenant IDs.
- Approved fictional application IDs.
- Entitled services and countries.
- Approved fictional identities and business records.
- IP allowlisting where required.
- DPA, processing, residency and retention approval.
- Public callback approval where callback delivery is tested.
- Dedicated disposable database.
- Redacted evidence retention procedure.
- Independent reviewer arrangements.
- Live payment capability kept false.

### 4.2 Sumsub sandbox test matrix

#### Configuration

Verify:

- `sbx:` or the provider-issued exact sandbox token format is officially confirmed.
- Dashboard Sandbox mode is confirmed.
- Signing, webhook and app credentials load from private mode-0600 files.
- Only approved countries are configured.
- Only entitled individual/business levels are configured.
- Level coverage exactly names provider-supplied checks.
- India remains excluded.
- KP and IR remain excluded.
- Capture origins are approved.
- Biometrics remain disabled unless separately approved.

#### Session lifecycle

Verify:

- Eligible business and individual sessions create correctly.
- Existing sessions resume without duplicate capture.
- Duplicate start requests do not create duplicate effects.
- Session expiry and `UNKNOWN` creation are handled.
- Retry and refresh backoff remain bounded.
- A stale application binding cannot update provider state.
- A consent-expired application cannot start or refresh capture.

#### Identity matching

Verify:

- Exact name match.
- Exact date-of-birth match.
- Exact identity/document number match.
- One-character mismatch.
- Missing or unreadable document result.
- Aadhaar masked last-four matching.
- Unmasked Aadhaar rejection.
- No provider identity value appears in application storage or logs.

#### Business and ownership

Verify:

- Exact business name match.
- Exact registration match.
- Incomplete or unknown registry status remains pending.
- One-character registration mismatch remains failed.
- Ownership passes only after the business and every linked person pass.
- A missing or unverified owner blocks ownership.
- An uncertain ownership link is not repeatedly retried.
- Independent structure and identity evidence remain separate.

#### Screening

Verify:

- Sanctions hit produces failed.
- PEP and adverse-media labels map to the approved policy.
- Missing screening coverage remains pending or unavailable.
- Screening clearance cannot replace identity or ownership evidence.
- Unknown screening status remains unresolved.

#### Callback and recovery

Only after callback approval:

- Valid signed callback is accepted once.
- Replay creates no duplicate effect.
- Bad signature is rejected.
- Timestamp outside window is rejected.
- Malformed event fields are rejected.
- Session/applicant/application binding mismatch is rejected.
- Stale event is audited and cannot reactivate an older binding.
- Signed non-sandbox event disables the runtime.
- Unsigned non-sandbox event does not disable the runtime.
- Transport unknown is reconciled by status read.

#### Sumsub expected outcomes

- Pass only on exact returned values and approved level coverage.
- Name/document mismatch remains failed or unresolved.
- Missing evidence remains blocked.
- Sanctions or ownership uncertainty remains blocked.
- No real customer or fictional application is approved for financial activity.
- Live payment eligibility remains false.

### 4.3 Cashfree sandbox test matrix

#### Configuration

Verify:

- Sandbox Secure ID client credentials are issued and entitled.
- API version matches the approved sandbox account.
- IP allowlisting is confirmed.
- Fixed sandbox host is used.
- Only entitled PAN, GST, CIN, bank and DigiLocker checks are enabled.
- DigiLocker is disabled unless separately entitled.
- India remains subject to all existing restrictions.

#### PAN

Verify:

- Valid PAN plus exact name match passes.
- Invalid PAN fails.
- One-character PAN mismatch fails.
- Name mismatch fails.
- Missing PAN status remains pending.
- Malformed, cancelled or timeout response remains unresolved or unavailable.
- Authentication failure is recorded without pass.

#### GSTIN

Verify:

- Active GSTIN plus exact GSTIN and name match passes.
- Cancelled GSTIN fails.
- GSTIN mismatch fails.
- Name mismatch fails.
- Missing or malformed response remains unresolved.

#### CIN

Verify:

- Active company CIN plus exact CIN and name match passes.
- CIN mismatch fails.
- Struck-off or inactive CIN fails.
- LLP, partnership, sole proprietor and trust remain outside this adapter.
- Unsupported registration type remains reviewer work or unavailable.

#### Bank account

Verify:

- Valid account, valid IFSC and exact name match passes.
- Invalid account or IFSC fails.
- Fraud account fails or is blocked.
- `RECEIVED` remains pending.
- `UNABLE_TO_VALIDATE` remains unknown.
- Timeout and malformed response remain unresolved.

#### DigiLocker

Verify if entitled:

- Masked Aadhaar last-four plus name and DOB match passes.
- Full Aadhaar number is rejected.
- Name or DOB mismatch fails.
- Pending, expired, consent-denied and failure states do not pass.
- Consent URL uses an approved HTTPS origin.
- Missing consent blocks capture.
- Non-Aadhaar person remains blocked.
- Photo, XML, address and full Aadhaar never persist.
- Callback schedules status read only.

#### Transport

Verify:

- 401/403 authentication failure.
- 422 request refusal.
- 429 and 5xx transient behavior.
- Timeout behavior.
- Malformed JSON.
- Oversized response.
- Redirect refusal.
- Invalid path rejection.
- Fixed sandbox host only.

#### Cashfree expected outcomes

- PASS requires every status and exact field match.
- Mismatch, missing status and technical uncertainty do not pass.
- Aadhaar and high-risk identity states remain blocked.
- No provider demo or callback result is treated as genuine evidence.
- No application is live-ready or payment-enabled.

## 5. Nine-Gate Approval Checklist

All gates are mandatory. A gate can be marked approved only with named owner evidence. Contract, credentials or a code change must not be assumed to satisfy an approval gate.

### Gate 1 - Exact provider scope

- [ ] Sumsub scope explicitly approved or excluded.
- [ ] Cashfree scope explicitly approved or excluded.
- [ ] Provider account and sandbox mode identified.
- [ ] Product and API levels identified.
- [ ] UBO or DigiLocker scope identified if relevant.

Pending: real provider entitlement and account-contract confirmation.

### Gate 2 - Exact country scope

- [ ] Approved countries enumerated.
- [ ] Sumsub individual and business levels per country approved.
- [ ] Cashfree India route approved separately.
- [ ] Existing restrictions remain in force.
- [ ] No country is activated solely from planning.

Pending: account entitlement and compliance review.

### Gate 3 - Exact test applications

- [ ] Fictional tenant IDs approved.
- [ ] Fictional application UUIDs approved.
- [ ] Fictional names and identifiers approved.
- [ ] Matching and mismatch test data approved.
- [ ] Retention and deletion procedure approved.

Pending: owner-selected fictional test data and applications.

### Gate 4 - OCR implementation change approval

- [ ] A written implementation specification is approved.
- [ ] Exact source files and lock reopening are approved.
- [ ] Label aliases and model additions are approved.
- [ ] Threshold policy remains unchanged unless separately approved.
- [ ] OCR source hashes and lock update are approved.

Pending: explicit reopening approval and final implementation design.

### Gate 5 - Provider credential configuration approval

- [ ] Private secret-file location approved.
- [ ] Sumsub secrets and environment path approved.
- [ ] Cashfree secrets and environment path approved.
- [ ] Secret rotation and erasure procedure approved.
- [ ] Credentials are not added to Git or chat.

Pending: issued credentials and security approval.

### Gate 6 - Callback exposure approval

- [ ] Public HTTPS endpoint approved.
- [ ] Domain, certificate and proxy approved.
- [ ] Callback authentication secret approved.
- [ ] Vendor callback registration approved.
- [ ] Replay, stale-event and body-limit controls approved.
- [ ] Sumsub callback scope approved if used.
- [ ] Cashfree callback scope approved if used.

Pending: B31/public-exposure approval. No callback or tunnel is authorized.

### Gate 7 - Database migration approval

- [ ] Dedicated sandbox database approved.
- [ ] Migration 0001 approval recorded.
- [ ] Migration 0002 approval recorded.
- [ ] Runtime grant and RLS review approved.
- [ ] Migrator/rollback procedure approved.
- [ ] Retention and purge procedure approved.
- [ ] No production database migration authorized.

Pending: dedicated sandbox database and reviewed migration.

### Gate 8 - Independent reviewer approval

- [ ] First reviewer approval organization/grant recorded.
- [ ] Second reviewer approval organization/grant recorded.
- [ ] Owner cannot act as reviewer.
- [ ] Self-review is prohibited.
- [ ] Existing approvals, stale evidence and failed checks block approval.
- [ ] OCR-only approval remains prohibited.

Pending: real organization grants and reviewer process approval.

### Gate 9 - No-deployment and no-payment confirmation

- [ ] No commit or push.
- [ ] No deployment or public endpoint.
- [ ] No payment activation.
- [ ] No LIVE or production country activation.
- [ ] Sandbox approval remains TEST-only.
- [ ] Final owner confirmation is recorded.

Pending: owner instruction after implementation and testing.

## 6. Risk and Dependency Assessment

### High risks

| Risk | Impact | Required control |
|---|---|---|
| Threshold changed without calibrated evidence | False pass or security bypass | Do not change thresholds without independent metrics and approval |
| French/Spanish label alias over-generalized | Cross-field or wrong-field extraction | Label-only normalization and duplicate/ambiguity rejection |
| Identifier character correction added | A mismatch may become a pass | Exact matching remains mandatory |
| Real document data retained improperly | Privacy and legal exposure | Approved retention and temporary-storage controls |
| Non-sandbox provider event accepted | Live provider data can enter TEST | Sumsub circuit breaker and Cashfree host guards |
| Callback signature or timestamp misinterpreted | Replay or spoofed outcome | Signed callback, exact raw body and vendor contract confirmation |
| Provider result used without binding | Stale or wrong application may pass | Binding, consent, tenant and session checks remain |
| Provider demo response treated as verification | False production readiness claim | Results labelled provider sandbox and independently measured |
| Independent review bypassed | Unauthorized approval | Distinct reviewer permissions and state-machine enforcement |
| Database migration applied to wrong database | Security or data exposure | Dedicated sandbox database and migrator allowlist |
| OCR implementation reopened without lock update | Inaccurate implementation evidence | SHA-256 lock and owner approval update |

### Medium risks

- Synthetic benchmark differs from real layouts.
- Model startup latency affects throughput.
- A pooled OCR worker may increase memory use.
- Provider-level entitlement differs from published coverage.
- Provider names and status payloads change.
- Callback timestamp unit differs from assumptions.
- Real organization reviewer grants may not exist.
- Retention or erasure schedules may not support provider result storage.

### External dependencies

- Sumsub issued sandbox token and exact sandbox mode confirmation.
- Sumsub entitlement, levels and country coverage.
- Cashfree Secure ID entitlements and IP allowlisting.
- Cashfree webhook payload and timestamp contract confirmation.
- DPA, privacy, residency and processor approval.
- Public callback approval.
- Dedicated sandbox database.
- Independent reviewer organization grants.
- Real-document corpus and legal review.
- No-payment activation approval.

## 7. Verified facts and assumptions

### Verified facts

- The local OCR implementation and source lock exist.
- 36 synthetic acceptance scenarios passed.
- 14 of 29 clean synthetic documents required review.
- French and Spanish label corruption was observed.
- Low-confidence identifier cases were observed.
- 297 identifier perturbations were blocked.
- Backend, frontend and Go suites pass.
- Sumsub and Cashfree remain unconfigured and unavailable.
- No real provider sandbox test was completed.
- No real 80–90% verification accuracy was established.
- No payment activation was performed.

### Assumptions

- No assumption is made that a real-document 80–90% target is achievable.
- No assumption is made that PaddleOCR label normalization or model changes will improve real accuracy.
- No assumption is made that the issued Sumsub token uses `sbx:`.
- No assumption is made that Cashfree callback timestamp and payload contracts are fully confirmed.
- No assumption is made that callback URLs can be legally or technically exposed.
- No assumption is made that independent reviewer grants exist.

### Pending approvals

- OCR implementation reopening.
- Real-document corpus approval.
- Representative model/layout selection.
- Threshold or calibration approval.
- Sumsub credential and entitlement approval.
- Cashfree credential and entitlement approval.
- Callback exposure approval.
- Database migration approval.
- Independent reviewer approval.
- Deployment and payment activation.

## 8. Implementation Readiness Report

### Ready for future implementation planning

The repository has enough local evidence and source tracing to prepare:

- OCR label normalization.
- OCR field-region plans.
- OCR model benchmarks.
- OCR regression tests.
- Provider sandbox test scripts.
- Evidence and acceptance checklists.
- Approval and review gates.

### Not ready for implementation

Do not reopen the implementation because:

- Real-document accuracy is unmeasured.
- OCR confidence is not calibrated.
- Model/language coverage is limited.
- Real provider credentials are unavailable.
- Legal and processing approvals remain unresolved.
- Sumsub sandbox token format is unconfirmed.
- Cashfree callback contract details remain unconfirmed.
- Public callback exposure is unauthorised.
- Independent reviewer grants are absent.
- Source lock is not reopened.

### Not ready for provider testing

Do not call Sumsub or Cashfree because:

- No approved sandbox credential configuration exists.
- Entitlements are unconfirmed.
- Approved fictional test data is not recorded.
- Public callback exposure is not approved.
- No dedicated database migration approval exists.
- Independent reviewer grants are not present.

## 9. Owner decision requested

Review and approve only the planning scope. Approval of this report does not authorize any implementation or provider testing.

The next separate approval must select, at minimum:

1. Provider scope.
2. Country scope.
3. Test applications.
4. OCR implementation change scope.
5. Credential configuration scope.
6. Callback scope.
7. Database migration scope.
8. Independent reviewer scope.
9. Explicit no-deployment and no-payment confirmation.
