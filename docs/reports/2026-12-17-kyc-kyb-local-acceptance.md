# Zoiko Pay KYC/KYB final local acceptance — 2026-12-17

**Local development scope: COMPLETE & LOCKED.** Scope is the local TEST implementation and the functional/security acceptance defined below. This does not mean production readiness, representative worldwide document accuracy, real provider sandbox success or payment authorisation. External provider testing remains **BLOCKED**. Future implementation changes require explicit owner authorisation.

## Final outcome

- **36/36 actual PaddleOCR synthetic-document acceptance scenarios PASS**, across PDF/JPG/PNG, six supported test countries and four language choices (English, French, German, Spanish), plus an unsupported-country refusal. Includes business certificates, PAN, GST certificates, GST used as alternate business proof, bank, identity and address evidence.
- **297/297 single-character submitted-identifier perturbations blocked** against actual saved OCR output:249 produced MISMATCH;48 remained REVIEW_REQUIRED because their registration labels were not recognized. No changed identifier returned MATCH. Perturbations reuse actual recognized output; they are not297 separate inference calls.
- Backend **958 PASS**, frontend **479 PASS**, no failures/skips. Both projects’ lint, typecheck and build PASS. All **1,494 country/business-type configuration checks PASS** across the existing249 countries; no country is newly enabled.
- Actual browser merchant landing page and sandbox storage availability PASS. Read-only provider coverage still reports all249 verification routes unavailable. The full merchant-to-two-reviewer approval state machine passes in **isolated fixtures**; no real grants/provider results/merchant approvals were created.

## Measured OCR results

These figures describe this small, deterministic, visibly synthetic printed corpus only. They are **not** KYC verification success rates, genuine-document accuracy, calibrated confidence or an80–90% population verification claim.

| Measure | Observed result / denominator |
|---|---|
| Normalized text character accuracy | **99.80%** =1−6/2,987; NFKC + whitespace normalization, including headings and labels |
| Character error rate | **0.201%**, independently recomputed in Python from raw synthetic OCR output |
| Exact normalized whole-document transcription | **23/29** clean documents; character accuracy is not field/identity correctness |
| Automatic OCR consistency matches | **15/29 (51.72%)** clean documents |
| Required review/resubmission | **14/29 (48.28%)**:8 low-confidence documents;6 with OCR-corrupted labels |
| Engine failure rate on clean documents | **0/29 (0%)**; intentional malformed/unsupported/over-limit refusals are reported separately |
| False substantive mismatch on clean documents | **0/29**; uncertainty is deferred, not silently corrected |
| Clean-request latency | median **6.16s**, p95 **7.78s**, range **4.71–7.80s** |

Latency includes a new subprocess and model loading for every request. OCR ran sequentially while regression/build jobs ran concurrently; hardware and load details are saved in the evidence. This is not a production throughput/SLA benchmark. Thresholds remain0.99 for identifiers and0.95 for names/addresses/dates. No threshold was lowered to improve a score.

| Country | Clean documents | Automatic matches | Review required |
|---|---:|---:|---:|
| GB | 3 | 3 | 0 |
| US | 3 | 3 | 0 |
| FR | 3 | 0 | 3 |
| DE | 3 | 1 | 2 |
| ES | 3 | 0 | 3 |
| IN | 14 | 8 | 6 |

French and Spanish recognition substituted Ø within the printed registration label. Those6 documents were correctly deferred rather than repairing text or forcing a match. Identifier values and legal names are never fuzzily repaired. Further language/layout/model-quality work remains separate from this local functional acceptance.

## Negative-document and control results

| Scenario | Expected / actual | Result |
|---|---|---|
| Blank/unreadable image | No useful extraction; review required | PASS |
| Incomplete document | Required registration not extracted; review required | PASS |
| Deliberately blurred/low-quality image | No automatic match; review/resubmission | PASS |
| Printed expired identity document versus claimed current expiry | OCR mismatch/unresolved; no automatic match | PASS |
| Expired/missing documents through onboarding | Existing upload/submission tests reject expired metadata and incomplete evidence | PASS — isolated service/HTTP regressions |
| Unsupported country/language mapping | Engine refuses; no automatic match | PASS |
| Malformed PNG / six-page PDF | Worker rejects; no extraction released | PASS |
| Concurrent OCR requests | One completes; excess work refused as ocr_busy | PASS — actual local worker guard |
| OCR matches without provider evidence | Recommendation/approval blocked | PASS — isolated complete-profile fixture |
| Owner/self-review, stale evidence, missing/failed provider results | Existing security gates reject | PASS — isolated service regressions |

## Local defect found and fixed

A failing regression reproduced a real field-plan error: onboarding’s GST requirement uses `GST:business`, while OCR recognized only `GSTIN`. The old path compared only the name and could miss a GSTIN change. The fix compares GSTIN for the real GST slot and for **any GST_CERTIFICATE used in BUSINESS/BUSINESS_SECOND proof slots**. Tests cover all three placements; actual inference includes the alternate-proof case. Existing stored name-only GST assessments fail the current field binding until reprocessed. No saved merchant data was silently changed.

The pre-fix failure is recorded separately; all final regressions and the final36-document run passed after the fix. No OCR-to-authenticity conversion, fuzzy identifier correction, sanctions override, confidence relaxation, UI change, country expansion or provider activation was introduced.

## Merchant and reviewer end-to-end scope

The new isolated state-machine test creates a merchant draft, uploads required fixture documents, submits, and first confirms that OCR matches alone cannot be recommended while providers are UNAVAILABLE. **Only inside the disposable test repository**, explicitly named synthetic provider stand-ins allow exercising claim → recommendation → independent compliance approval. Owner approval and same-reviewer approval are refused. The final TEST approval remains payments-ineligible/liveEnabled=false. Separate tests cover same-person compliance self-approval, failed/stale evidence and missing OCR.

These are fixture results, **not genuine external provider verification**. Real reviewer grants were not created or changed, and no real application was approved. Browser testing was read-only. The initially stopped frontend/backend/gateway were started using their existing documented commands; no realm/login configuration changed. Disposable PostgreSQL setup initially exceeded Unix-socket path length and was retried with a shorter private path; the runtime merchant databases were not used for those tests.

## Remaining BLOCKED / outstanding dependencies

| Area | Remaining dependency |
|---|---|
| Sumsub | Approved sandbox credentials, entitled levels, country/product coverage, approved fictional applications and signed callback/polling tests |
| Trulioo | Approved sandbox client credentials, contracted region/package/napi.api entitlement and real KYB request/response tests; no undocumented callback invented |
| Veriff | Approved sandbox session/API/signing credentials, entitlements, allowlists and callback tests |
| Cashfree / DigiLocker | Approved sandbox PAN/GSTIN/bank/DigiLocker credentials/entitlements, applicable legal approval and real callback/request/response tests |
| Public callbacks | Explicit approval for HTTPS endpoint exposure, signing secrets, provider registration, proxy/origin and replay checks; no tunnel/deployment created |
| OCR quality/coverage | Representative real-document samples and approved handling, additional scripts/layouts, calibrated thresholds, confidence/error studies;6 label failures and8 confidence deferrals remain visible |
| Production operation | Native-code network/resource isolation, model/dependency maintenance, operational privacy/retention and jurisdiction-specific legal/compliance review |
| Real reviewer browser workflow | Existing organisation grants are still required; no authority was added to make a test pass |

See the [provider credential runbook](../runbooks/verification-provider-sandbox-credentials.md) and [blocker register](2026-12-15-verification-production-blocker-register.md). OCR never establishes document authenticity, ownership, sanctions clearance or bank existence. Aadhaar restrictions, strict field matching, consent, current evidence, jurisdiction restrictions and independent-review requirements remain enforced. Financial activation remains disabled.

## Evidence and repeatability

Private evidence: [kyc-final-acceptance-20261217-083619](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619).

- [Metrics](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/ocr-metrics.json), [36 actual OCR results +297 perturbations](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/actual-ocr-results.json), [scenario CSV](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/acceptance-scenarios.csv).
- [Ground truth and synthetic document files](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/synthetic/manifest.json), [actual raw synthetic OCR output](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/raw-synthetic-ocr), [independent metric audit](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/independent-metrics-audit.json), [hardware/load context](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/benchmark-environment.json).
- [Backend test results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/backend-tests.json), [frontend test results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/frontend-tests.json), [lint/typecheck/build gates](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/quality-gates.json), [all249-country configuration results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/country-configuration-results.json).
- [Browser result](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/browser-check.json), [merchant screenshot](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/merchant-owner-landing.png), [concurrency result](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/concurrency-check.json), [pre-fix GST regression](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/kyc-final-acceptance-20261217-083619/gst-defect-before-fix.json).
- [Local lock and source hashes](2026-12-17-kyc-kyb-local-lock.json); closing backup and artifact manifest accompany the evidence.

```sh
npm run test:ocr:acceptance --prefix backend -- /absolute/private/results-directory
python3 backend/scripts/ocr/audit_acceptance_metrics.py /absolute/private/results-directory
```

Use the existing private local OCR configuration and installed models; the command creates synthetic documents itself. Raw OCR is retained only for these explicitly synthetic benchmark files. Production OCR’s no-raw-value persistence/logging controls remain unchanged. No commit, push, deployment, payment activation or live provider test was performed.
