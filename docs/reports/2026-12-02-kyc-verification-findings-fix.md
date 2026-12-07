# Verification findings and unavailable-provider status — 2 December 2026

The reported page combined legitimate review requirements with two misleading classifications. Normal document inspection extracts text but currently returns no structured fields. The comparison treated every absent field as an observed mismatch. Separately, the semantic-state mapper did not recognize `sumsub_sandbox_access_required` as unavailable.

## Changes

- `documentFieldFindings` distinguishes absent normal OCR fields from explicitly extracted differences. Missing fields require manual confirmation; they never establish a match or a pass. Explicit differences remain mismatches, and synthetic fixtures still fail missing-field comparisons.
- Document processing de-duplicates identical findings without dropping distinct scan, readability, alteration or comparison signals.
- Missing Sumsub access/product configuration is presented as UNAVAILABLE. Durable job outcomes are unchanged.
- UI messages distinguish unextracted fields, extracted differences, unreadable text, PDF saved revisions and missing provider access. Original technical codes remain accessible. Legacy stored mismatch flags with empty extracted fields are explained as unavailable automatic comparison, without rewriting original evidence/history.
- Hosted capture is disabled when Sumsub is not configured, with an explanation that consent alone cannot connect a provider. UNDER REVIEW is explicitly distinguished from approval.
- No credentials were supplied, provider access enabled, uploaded user documents modified/reprocessed, approvals issued or live payment settings changed. No migration was required. The sandbox API/worker were rebuilt and restarted successfully.

## Validation

- 159 unit tests passed, including absent real fields, genuine mismatches, strict synthetic fields and missing hosted-provider access.
- Full API/database integration: 124 passed. The KYC file was also rerun with the new normal-OCR assertions: 55 passed. Repeated tests are not added to totals.
- Console backend: 163 passed. Frontend: 134 passed, including legacy empty-field messages, duplicate unreadable findings and disabled unconfigured capture.
- Total distinct automated tests: 580 passed.
- API/worker compilation and build, frontend production build/lint, core lint, module boundaries and whitespace checks passed. Existing frontend large-chunk warning remains.
- Browser fixture used newly generated fictional PDFs only, no external disclosure consent or provider credentials. The first browser run exceeded its wait window while a scanner retry was pending. Normal worker retry recovered without intervention. A follow-up reused the same record, retained all original assertions and passed: eight CLEAN scans, eight inconclusive manual document checks, zero invented OCR mismatches, 13 unavailable external checks, blocked hosted capture and no browser exceptions. No scanner checks or approval gates were bypassed.
- Runtime/browser evidence: `.sandbox/validation/kyc-findings-browser.json`, `kyc-findings-browser.png`; final log `/private/tmp/kyc-findings-browser-recovered.log`.

External verification still requires authorized accounts, credentials, entitled products, approved test fixtures and scoped consent. The earlier independent-audit callback/poll finding is unchanged by this targeted reporting/comparison fix. Production readiness is not established and live payments remain disabled.
