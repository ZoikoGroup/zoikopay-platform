# Local TEST document OCR

OCR transcribes document pixels and checks consistency with submitted fields. It does **not** establish authenticity, legal ownership, identity, sanctions clearance or bank existence. All existing provider and two-reviewer gates still apply. No country’s submission policy or financial eligibility is enabled by OCR.

## Engine decision

| Engine | Relevant capability | Data/operational trade-off | Decision |
|---|---|---|---|
| PaddleOCR | Local multilingual model families, confidence-scored text detection/recognition; PDFs rendered locally before recognition | Operate and patch Python/native runtimes and models; benchmark each language/layout | Implemented local engine. English and French real synthetic tests; English/Latin models installed locally. |
| Google Cloud Document AI Enterprise OCR | Document text/layout, language hints, quality/rotation features, PDF/image input | Cloud project, processor/version/location, IAM credentials, quota/cost, residency and data-processing approval required | Evaluated; **not enabled or called**, no document egress. |
| Azure AI Document Intelligence Read | Multilingual printed/handwritten text, lines/words/locations/languages and PDF/image input; separate prebuilt/custom models | Azure resource/model/API version/region, identity/credentials, quota/cost, residency and data-processing approval required | Evaluated; **not enabled or called**, no document egress. |

Sources: [PaddleOCR local deployment and model table](https://www.paddleocr.ai/v3.6.0/en/version3.x/pipeline_usage/OCR.html), [Paddle multilingual models](https://www.paddleocr.ai/v3.6.0/en/version3.x/algorithm/PP-OCRv5/PP-OCRv5_multi_languages.html), [Google Enterprise OCR](https://docs.cloud.google.com/document-ai/docs/enterprise-document-ocr), [Azure Read](https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/prebuilt/read?view=doc-intel-4.0.0). Publisher language coverage is not evidence of accuracy on Zoiko documents; no benchmark rate is asserted.

## Repeatable setup

Use a dedicated Python 3.12 environment. From the repository root on macOS/Linux or Windows WSL2:

```sh
python3 -m venv backend/.data/ocr/venv
backend/.data/ocr/venv/bin/python -m pip install -r backend/scripts/ocr/requirements.lock
backend/.data/ocr/venv/bin/python backend/scripts/ocr/setup_local.py --directory backend/.data/ocr/models
```

The setup script downloads public models from the PaddlePaddle publisher only, pins the returned upstream revision for that installation, records hashes/provenance, and refuses to overwrite existing model directories. No document or secret is accepted by the downloader. The full dependency lock records the tested environment; validate platform-specific wheel availability. Native Windows ACL enforcement has not been validated; use WSL2 rather than weakening the existing private-file controls.

Set this absolute path in the **private** backend `.env`, never in the committed example:

```dotenv
ONBOARDING_OCR_CONFIG_FILE=/absolute/path/to/backend/.data/ocr/models/config.json
```

Restart the backend normally. Current local setup was exercised and configured in the gitignored `.data/ocr` directory. The previous private environment file was backed up there before adding this OCR path; no existing credential value was changed. No cloud credential or provider configuration was added.

`config.json` must be a private service-owned regular file, mode0600, not a symlink. It selects only `PADDLE_LOCAL`, an absolute Python executable and local detection/recognition directories, plus an explicit country-to-model-language map. Setup maps IN/GB/US to English and FR/DE/ES to a Latin-script model. These mappings enable **transcription only**, not verification or additional country submissions. A country with no configured language returns `unsupported_country_language`; no cloud fallback runs. The language is a configured model hint, not proof of a document’s language/issuer. Additional models need explicit local provisioning, hash manifests and language/layout tests. No claim of 249-language/template support is made.

## Processing and controls

1. Existing tenant/owner/role, CSRF, idempotency, draft-version, document type, date and PDF active-content controls run unchanged.
2. Only ClamAV `CLEAN` documents reach OCR. Failed/unavailable scanning never reaches extraction.
3. PDF/JPG/PNG pixels enter a private temporary directory. PDFs are rasterized; hidden PDF text is not trusted. Limits:2MB input,5PDF pages,20million total rendered pixels,4000lines,512characters/line,2MB result,one concurrent worker,45seconds and bounded stdout/stderr. Timeout kills the worker; temporary data is removed in `finally`.
4. The worker loads only local hash-checked model files. Its Python socket operations are denied; child environment excludes application/provider credentials. No text or engine exception is logged or surfaced. **This Python guard is not an operating-system sandbox against compromise of native libraries**. Production needs a separately reviewed non-root, read-only, resource-limited, network-denied execution boundary and dependency/model security review.
5. Explicit labels identify names, PAN/GSTIN, tax references, company registrations, identity numbers, bank account/routing data, ISO dates and address lines, according to the submitted country/document slot. No guessed identifiers, transliteration, date-order guessing or O/0/I/1 repair. Unsupported layouts, missing labels, duplicated fields and unreadable content remain unresolved. Business/identity/tax/bank/address slots have separate field plans; this is not an exhaustive worldwide template library.
6. Field values use the existing strict matching module. Identifiers require line confidence>=0.99; names/addresses/dates>=0.95. A differing identifier character is `MISMATCH`, even with low confidence. A matching-looking value below threshold is unresolved. Thresholds are conservative local TEST policy, **not calibrated accuracy estimates**. Apostrophe normalization applies to field labels only.
7. Extracted values are ephemeral. The encrypted application stores only versioned OCR status/reason, field confidence, value-free match/mismatch evidence and a binding to file hash/type/slot/dates and the relevant submitted fields. No OCR output updates merchant-entered data. Any relevant edit/replacement invalidates the binding.
8. Aadhaar upload types remain forbidden; OCR detecting Aadhaar/UIDAI text or a recognized full Aadhaar number returns `PRIVACY_BLOCK`. A new prohibited upload is rejected before persistence; a retry detecting prohibited legacy content deactivates/erases that evidence’s content. DigiLocker-only rules remain unchanged. Detection is defense in depth, not a guarantee against every hidden/non-readable form of sensitive content.
9. Every active uploaded document must have a current OCR `MATCH` before approval, **in addition to** required authoritative provider checks, restrictions, consent and independent reviewers. Missing/uncertain/mismatched OCR blocks approval; there is no manual mismatch override or OCR-to-provider-PASSED conversion. Legacy applications are not bulk rewritten or deleted; records lacking OCR need reprocessing before passing the current approval gate.

## Resubmission / existing review flow

Owners can replace a document using the existing upload controls. The existing authenticated `POST /api/v1/onboarding/applications/:id/rescan?tenant=...` command now also permits retrying CLEAN documents with unresolved/stale OCR (body `version`, `document`; UUID Idempotency-Key and existing CSRF client required). Only editable DRAFT/INFORMATION_REQUIRED states permit changes. Use existing reviewer request-information flow to obtain clearer evidence, a supported-language document or corrected submitted details. Review notes cannot override an identifier mismatch, missing OCR, failed provider check or sanctions requirement. No UI was added or redesigned; OCR metadata is available in the existing scoped application API and stored aggregate.

## Tests

`npm test` in backend includes clearly labeled synthetic transport fixtures and separate real disposable PostgreSQL tests. Fixture OCR/provider passes are never issued to the running service. Real Paddle tests use visibly synthetic documents in the private evidence directory and exercise the installed engine, not cloud responses. See the implementation report for results and limitations. Model confidence on fictional examples is not genuine verification or a population success rate.


Repeatable actual-engine smoke test (after configuring the private local engine):

```sh
npm run test:ocr --prefix backend
```

This generates clearly synthetic PNG/JPG/PDF fixtures using Pillow’s built-in font, invokes actual local PaddleOCR, checks extracted field consistency and rejects a changed registration digit. It reports MATCH versus REVIEW_REQUIRED separately; low confidence is not counted as an automatic match. No mocked engine response is used, and temporary synthetic files are removed. Missing configuration fails as BLOCKED rather than fabricating results.


Reviewer recommendation/approval errors now explicitly identify unresolved OCR and direct the reviewer to request corrected or clearer evidence through the existing information-request flow. This uses the existing error display, with no UI code change. Country-specific bank routing fields (including Canadian institution/transit and existing `local.*` routing definitions) are selected from the existing country configuration rather than an invented OCR country policy.


Final reproducible acceptance benchmark and independent audit:

```sh
npm run test:ocr:acceptance --prefix backend -- /absolute/private/results-directory
python3 backend/scripts/ocr/audit_acceptance_metrics.py /absolute/private/results-directory
```

This retains actual **synthetic-only** OCR output for metric audit. The [2026-12-17 final local acceptance report](../reports/2026-12-17-kyc-kyb-local-acceptance.md) defines the COMPLETE & LOCKED local scope and all remaining provider/production blockers. Do not apply synthetic corpus accuracy to real KYC verification.
