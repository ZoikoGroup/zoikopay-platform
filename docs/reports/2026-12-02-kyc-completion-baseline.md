# KYC completion baseline and implementation plan

2 December 2026. Sandbox only. Existing records and legacy holds must remain intact.

Inspected existing Product Charter, bounded-context architecture, risk decision proposal, regulatory matrix and persona documents (DOCX text extraction); existing KYC reports; contracts/onboarding policy; control application/domain services; managed/direct provider adapters; document processing; eligibility/proof bindings; API routing, migration runner and integration fixtures.

| Area | Actual baseline |
| --- | --- |
| Six entity types, draft persistence, conditional fields, evidence reuse/replacement/versioning | Implemented and locally tested; preserve |
| Merchant confidential-risk projection | Fixed in Priority 1; retain API-level denial and staff access tests |
| Evidence scanning/OCR and provider results | Explicit source/provenance; OCR is not authenticity |
| Cashfree and Sumsub signing/consent/fixtures/adapters | Implemented; genuine access not established |
| Sumsub callback vs in-flight poll | Confirmed prior audit recovery defect; fix with generation fencing and adversarial tests |
| Standard proprietor two-proof route | Existing; preserve |
| Alternative one-proof / PA route, CKYCR, Aadhaar authorization | No approved operating-model decision or issued access; technical boundary must remain disabled |
| Bank ownership | Existing BANK jobs and provider receipts; inspect separate lifecycle visibility and settlement gate |
| Duplicate identity | Fingerprint detection and approval/payment hold exist; investigate resolution-case completeness |
| Reviewer assignment/escalation/maker-checker/history | Existing; extend only confirmed gaps |
| Legacy applications | Exact original 24-record read-only hold/eligibility audit to rerun |
| Live payments | Disabled; no activation in this work |

Plan: (1) reproduce/repair provider race and security regressions; (2) audit remaining evidence/status/bank and case-management gaps and implement safe extensions in existing modules; (3) expose governed disabled policy/provider boundaries with exact dependencies; (4) verify authoritative approval/payment gates; (5) full regression and browser evidence, separating fixture tests from genuine provider responses.

The Charter explicitly says it is a controlled proposal and does not establish a license or provider contract. No PG/PA classification or legal approval is inferred. No account signup, purchase, real identity disclosure or provider network call is authorized by a mere local configuration flag.
