# Zoiko Pay Local Synthetic and Offline Verification

Date: 2026-12-17
Scope: synthetic OCR and offline provider contract verification only
Status: complete

This verification used synthetic documents and fake provider gateways. It did not configure credentials, contact external providers, expose callbacks, run database migrations, change implementation code, deploy software, or enable payments.

The approved [OCR and Provider Sandbox Planning Report](/Users/kailanaresh/Desktop/Zoiko_pay/zoikopay-platform/docs/reports/2026-12-17-ocr-and-provider-sandbox-planning.md) was not modified. It remains the 690-line planning baseline.

## 1. Verification commands

### OCR acceptance

```sh
npm run test:ocr:acceptance --prefix backend -- /tmp/zoiko-local-verification-2026-12-17
python3 backend/scripts/ocr/audit_acceptance_metrics.py /tmp/zoiko-local-verification-2026-12-17
```

### Offline provider contracts

```sh
npm test --prefix backend -- \
  test/verificationSumsubPhase2.test.ts \
  test/verificationCashfree.test.ts
```

No real provider, network API, webhook endpoint or credential was used.

## 2. OCR acceptance result

Result: PASS

- Acceptance scenarios: 36 passed, 0 failed.
- Clean documents: 29.
- Clean automatic matches: 15.
- Clean manual reviews: 14.
- Clean exact normalized whole-document transcriptions: 23.
- Clean mismatches: 0.
- Clean engine failures: 0.
- Single-character identifier perturbations: 297.
- Single-character perturbations blocked: 297.
- Ground-truth characters audited: 2,987.
- Character edits: 6.
- Character error rate: 0.2008704385671242%.
- Normalized character accuracy: 99.79912956143288%.
- Clean latency median: 5.361 seconds.
- Clean latency p95: 5.985 seconds.
- Clean latency range: 4.392–8.953 seconds.

The independent Python metric recomputation reported:

- Clean documents audited: 29.
- Characters: 2,987.
- Edits: 6.
- Status: PASS.

These metrics apply only to visibly synthetic printed documents. They do not establish real-document accuracy, authenticity, provider verification accuracy or an 80–90% population success rate.

## 3. Clean-document deferrals

The 14 clean manual-review cases are:

### French label-recognition cases

- `FR-business-png`
- `FR-business-jpg`
- `FR-business-pdf`

Each has a matching name field and a missing registration field. The registration label was recognized incorrectly as `NumØro d'immatriculation`.

### Spanish label-recognition cases

- `ES-business-png`
- `ES-business-jpg`
- `ES-business-pdf`

Each has a matching name field and a missing registration field. The registration label was recognized incorrectly as `NØmero de registro`.

### German confidence cases

- `DE-business-jpg`
- `DE-business-pdf`

The registration line is deferred because confidence was `0.9899060130119324`, below the identifier threshold of `0.99`.

### India bank confidence cases

- `IN-bank-png`
- `IN-bank-jpg`
- `IN-bank-pdf`

The account field is deferred at:

- PNG: `0.9851716160774231`
- JPG: `0.9809901118278503`
- PDF: `0.9809901118278503`

The IFSC and name fields remain matching.

### India passport confidence cases

- `IN-identity-png`
- `IN-identity-jpg`
- `IN-identity-pdf`

The identity field is deferred at:

- PNG: `0.9810560345649719`
- JPG/PDF: `0.981914222240448`

The name, date-of-birth and expiry fields remain matching.

## 4. Strict mismatch controls

Confirmed:

- The 297 one-character perturbation cases were blocked.
- No single-character perturbation returned MATCH or PASSED.
- No clean synthetic document returned a false substantive mismatch.
- The French and Spanish registration-label substitutions remain REVIEW_REQUIRED.
- Low-confidence identifier fields remain REVIEW_REQUIRED/MISSING rather than silently repaired.
- No `O/0`, `I/1`, transliteration or fuzzy identifier repair was used.

The six French/Spanish label substitutions are still review-required. The two German, three India bank and three India identity confidence deferrals are still review-required.

## 5. Negative OCR scenarios

Observed outcomes:

- Blank: REVIEW_REQUIRED.
- Incomplete: REVIEW_REQUIRED.
- Blurred: REVIEW_REQUIRED.
- Expired: MISMATCH.
- Unsupported language: UNAVAILABLE.
- Malformed document: UNAVAILABLE.
- Six-page PDF: UNAVAILABLE.

These outcomes preserve fail-closed handling for unreadable, unsupported or invalid evidence.

## 6. Offline Sumsub/Cashfree contract result

Result: PASS

- Test files: 2 passed.
- Tests: 32 passed.
- Failures: 0.
- Skipped: 0.

The test files were:

- `backend/test/verificationSumsubPhase2.test.ts`
- `backend/test/verificationCashfree.test.ts`

They use fake gateways and isolated in-memory test repositories. They do not represent real provider evidence.

## 7. Sumsub contract controls confirmed

The offline suite confirmed, among other cases:

- India and unapproved countries remain blocked.
- KP and IR remain blocked.
- Country-specific levels are used.
- Linked ownership remains pending until every linked individual passes.
- Aadhaar must be masked and matching.
- Unmasked Aadhaar is refused.
- Sanctions hits fail the sanctions check.
- Missing sanctions coverage remains pending.
- Identity mismatches do not become passes.
- Unsigned and invalid callbacks are rejected.
- Signed non-sandbox events disable and audit the provider runtime.
- Unsigned non-sandbox events do not disable the runtime without valid authentication.
- Callback replay and stale-event handling are tested in the implementation suite.

## 8. Cashfree contract controls confirmed

The offline suite confirmed, among other cases:

- PAN passes only for a valid number and matching name.
- PAN mismatch and invalid status remain failed.
- GSTIN passes only for an active GSTIN and matching name.
- Cancelled GSTIN remains failed.
- CIN passes only for an active CIN and matching company name.
- LLP and unsupported registration types remain unavailable or reviewer work.
- Bank account passes only for valid status/code and matching holder name.
- Fraud, invalid and mismatch cases do not pass.
- `RECEIVED` remains pending.
- `UNABLE_TO_VALIDATE` remains unknown.
- Authentication failures remain unavailable.
- Transient, timeout and malformed responses remain unknown or unavailable rather than passed.
- Digilocker passes only on masked Aadhaar, matching name and matching DOB.
- Full Aadhaar numbers are refused.
- Name and Aadhaar mismatches fail.
- Pending, expired and consent-denied states do not pass.
- Untrusted callback or consent URLs are refused.
- Callback delivery schedules status reads and does not carry an outcome.
- Bad signatures, stale timestamps and malformed timestamps are rejected.

## 9. Discrepancies and limitations

### Backend test-count discrepancy

- The final local acceptance/lock report records 958 backend tests.
- A separate fresh Vitest run of the full backend suite previously reported 957 passed and 1 skipped.
- The focused offline Sumsub/Cashfree run reported 32 passed and 0 skipped.

This is a test-selection/reporting discrepancy, not an observed failure in the focused contract suite.

### Synthetic OCR limitation

The 15/29 clean automatic-match result is not a real-world 80–90% target. It does not establish:

- Genuine-document accuracy.
- Document authenticity.
- Ownership.
- Bank existence.
- Provider verification success.
- Production readiness.

### Provider limitation

The 32 offline Sumsub/Cashfree tests are contract tests. They prove fake-gateway and fail-closed behavior only. They do not prove:

- Real sandbox credentials.
- Real provider entitlements.
- Real provider response contracts.
- Real callback delivery.
- Real customer or merchant verification.

## 10. Evidence files

Private temporary evidence:

- `/tmp/zoiko-local-verification-2026-12-17/ocr-metrics.json`
- `/tmp/zoiko-local-verification-2026-12-17/independent-metrics-audit.json`
- `/tmp/zoiko-local-verification-2026-12-17/actual-ocr-results.json`
- `/tmp/zoiko-local-verification-2026-12-17/acceptance-scenarios.csv`
- `/tmp/zoiko-local-verification-2026-12-17/raw-synthetic-ocr/`

## 11. Final status

Local synthetic and offline verification: PASS.

No failures or unauthorized actions were observed.

The existing COMPLETE & LOCKED implementation and approved planning baseline remain unchanged. External provider testing remains blocked until the pending approval gates are authorized.
