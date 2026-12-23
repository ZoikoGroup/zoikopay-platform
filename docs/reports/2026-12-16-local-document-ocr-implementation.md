> Final local acceptance: **COMPLETE & LOCKED**, 2026-12-17. See [the final acceptance report](2026-12-17-kyc-kyb-local-acceptance.md) for36 actual OCR cases,297 blocked perturbations,958 backend/479 frontend tests and remaining external blockers. Earlier counts below are historical.

# Local TEST OCR implementation and validation — 2026-12-16

## Delivered

Implemented a modular local PaddleOCR adapter, bounded offline PDF/JPG/PNG worker, explicit document-field extraction and strict matching, encrypted value-free OCR assessment persistence, Aadhaar detection/refusal, and an additional approval consistency gate. Clean upload, permitted retry and evidence reuse invoke OCR. No frontend/UI/CSS/navigation changes. No provider, country submission, login/realm or payment activation code was enabled or reconfigured.

The [engine evaluation and setup/security runbook](../runbooks/local-document-ocr.md) compares PaddleOCR, Google Document AI and Azure Document Intelligence with primary sources. The persistent local TEST runtime/models were installed in gitignored `backend/.data/ocr`, with private configuration referenced from the backend’s private `.env`. Only that OCR path was added; the prior private environment file was backed up without printing credentials.

## Actual engine/API tests versus fixtures

| Scenario | Actual result | Status |
|---|---|---|
| English synthetic business certificate, PNG/JPG/PDF | Real Paddle extraction matches submitted name/registration; changing one digit returns MISMATCH in all three formats | PASS |
| French synthetic certificate, Latin model | Names/registration transcribed; identifier line confidence approximately0.9896 is below0.99, therefore REVIEW_REQUIRED; changing one submitted digit is MISMATCH | PASS for safe handoff; not automatic-match success |
| Synthetic Indian PAN, bank statement and address proof | Real local extraction and matching | PASS |
| Synthetic passport-style identity | Name/DOB/expiry extracted; identity reference confidence approximately0.9800 triggers REVIEW_REQUIRED | SAFE REVIEW REQUIRED; no false approval |
| Blank image | Real engine returns no useful fields, review/resubmission required | PASS |
| Six-page PDF / malformed PNG | Actual worker rejects, no result file released | PASS |
| Worker Python network guard | Socket attempt refused before connection | PASS; not an OS-level confinement claim |
| Real authenticated merchant API → ClamAV → OCR | Existing fictional QA draft only; synthetic PAN image scans CLEAN, intended name mismatch persists, payment eligibility remainsfalse | PASS |
| Strict matching / confidence / duplicate labels / errors / privacy / stale binding | Automated synthetic engine and service fixtures | See full suite evidence |
| Real identity/authenticity, government records, bank ownership and provider webhooks | No approved provider credentials | BLOCKED |
| Google/Azure cloud OCR and credentials | Not configured; no document transmitted | BLOCKED / not enabled |
| Unprovisioned languages and unrecognized worldwide layouts | No exhaustive model/template validation; fail-closed review/resubmission | BLOCKED for automatic matching |

The initial French run exposed an unrecognized equivalent apostrophe in a label. Label-only canonicalization was fixed and the original failed test evidence retained. Confidence thresholds were not reduced. The final expected result is review, not a claimed French automatic pass.

## Regression and evidence

Private evidence directory: [ocr-implementation-20261216-231723](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723).

- [Actual Paddle file-format/mismatch results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/actual-paddle-results.json) and [actual document-category results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/actual-document-category-results.json).
- [Actual authenticated upload result](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/authenticated-upload-result.json) and [browser screenshot](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/actual-onboarding-after-ocr-upload.png).
- [Backend tests](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/backend-tests.json), [frontend tests](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/frontend-tests.json), [quality gates](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/quality-gates.json), [1494 country/entity checks](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/country-config-tests.json).
- [Worker resource guards](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/worker-resource-guards.json), [network guard](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/network-guard.json), [dependency audit](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/ocr-implementation-20261216-231723/ocr-dependency-audit.json), model provenance, source backup and closing hashes accompany the evidence.

Final exact test counts and exit codes are recorded in the evidence JSON and final validation addendum below. Tests distinguish actual Paddle inference, actual local API/database behavior and explicitly synthetic OCR/provider fixtures. None constitutes real external provider verification. Python dependency audit:63 pinned packages, zero known vulnerabilities at audit time; this is not proof that native PDF/model processing has no vulnerabilities.

## Security behavior and remaining limits

OCR never establishes authenticity and never creates an authoritative PASSED provider check. Every unresolved mismatch—including one identifier character—blocks the current approval gate, even if other provider fixtures pass. Low confidence, unreadable output, missing fields, repeated labels, engine unavailability and unsupported country/language need replacement/reprocessing and existing independent review. A reviewer cannot simply override a mismatch. Existing checks for provider failure, sanctions, ownership, bank verification, two independent reviewers and India-only submission remain.

Existing applications/drafts are not silently corrected, deleted or mass migrated. OCR stores only matching metadata, not recognized names/numbers/addresses or raw text. Relevant merchant edits/replacements make the OCR binding stale. The sole live local mutation in testing was a synthetic upload to the already identified fictional QA draft; other merchant drafts were not modified. Legacy records without OCR cannot satisfy the strengthened approval gate until reprocessed.

Local language examples and explicit-label parsing do not establish complete worldwide document coverage. Better template coverage, calibrated field confidence, rotated/poor-quality documents, native-code isolation, model supply-chain maintenance, operational retention and each jurisdiction’s legal/privacy requirements still need further assessment before production. Real Sumsub, Trulioo, Veriff and Cashfree sandbox APIs remain BLOCKED; no credentials/entitlements/callback approvals were invented. Google/Azure require separately approved credentials, processors/resources/regions, data-handling terms and document egress. No public endpoint, deployment or payment activation was created.

No commit or push was performed. Existing uncommitted work is preserved in the pre-change source snapshot; final source and artifact manifests are retained locally.


## Final validation addendum

- Backend: **954 PASS, zero FAIL, zero skipped**, including fresh disposable PostgreSQL tests.
- Frontend: **479 PASS, zero FAIL, zero skipped**.
- Country policies/document configuration: **1,494 PASS** across all249 countries and six business types; no country configuration changed.
- Backend and frontend lint, typecheck and build: **PASS**. Frontend build retains its existing bundle-size warning; no UI/code splitting redesign was made.
- Repeatable actual-engine `npm run test:ocr`: PNG/JPG/PDF matched and changed identifiers mismatched, with authenticity always NOT_ASSESSED.
- OCR dependency audit:63 pinned packages, zero known vulnerabilities. Native engine security/isolation and real-world accuracy still need production assessment.

The OCR smoke script initially hit a strict lint non-null-assertion rule; tuple typing was corrected and lint rerun without disabling the rule. All genuine external provider and cloud OCR tests remain BLOCKED, and financial activation remains disabled.


Closing verification on 2026-12-17 confirmed the final saved results:954 backend tests and479 frontend tests passed, with all six lint/typecheck/build gates passing. The added regressions cover country-specific bank routing and actionable OCR resubmission errors. No genuine provider test was counted as passed.
