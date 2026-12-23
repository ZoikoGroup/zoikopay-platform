# Verification provider integration: Phases 2–6 consolidated report

Date: 2026-12-15. Scope: local TEST only, branch `Naresh-65` (base `dbbd6bd`). Nothing was committed, pushed or deployed. No tunnel was opened. No live credentials or real customer data were used.

## Summary

All five phases are implemented and tested locally. Every provider connection is still **NOT CONFIGURED**: no authorised sandbox credentials exist, so in the running application no check can pass and no application can be approved through a provider. That is the intended fail-closed state (owner decision D6). The code paths are complete and are exercised only by contract doubles in automated tests.

Phase 1 (`verificationCoverage.ts`) is unchanged. `OnboardingReview.tsx`, `OnboardingReview.test.tsx` and `onboarding.css` are unchanged. No UI design, CSS, layout, navigation or step-order change was made.

## Phase status

| Phase | Status | What was built | What stays disabled |
|---|---|---|---|
| 2 — Sumsub | **Complete (disabled: B1, B2)** | Approved-country list (refuses `IN`); country-specific levels; required sandbox-mode confirmation; circuit breaker on a signed non-sandbox event; registry and restriction gate on every check; representatives, directors and owners linked to the company applicant through the documented beneficiary endpoint; separate sanctions, PEP and adverse-media results from documented rejection labels; `onHold` kept pending; existing webhook signature, deduplication, status polling, retry and recovery retained | Everything, until an authorised sandbox token is confirmed |
| 3 — Cashfree | **Complete (disabled: B6, B7)** | Sandbox-only adapter (fixed host, private credential files, 10 s timeout, bounded body, typed errors): PAN `/pan`, GSTIN `/gstin`, company CIN `/cin`, bank `/bank-account/sync`; DigiLocker Aadhaar identity; connected to the existing worker with a fail-closed registry gate; signed callback route `POST /api/v1/onboarding/providers/cashfree/callback`; 30 s recovery drain; services not listed in config stay UNAVAILABLE | Everything, until credentials and IP allowlisting exist |
| 4 — Aadhaar | **Complete (open: B8–B10)** | Card uploads blocked in UI and API; Aadhaar identity needs DigiLocker (`DIGILOCKER_AADHAAR`, never uploadable); submission refused while DigiLocker is unavailable (choose another ID); full numbers refused in profile text, file names and PDF text; masked last-4 matching; a full number from a provider is refused and never stored; Aadhaar removed from identity-to-address reuse; legacy images cannot be previewed, reused or count as evidence, and are erased from the live record on the owner's next change | Historical encrypted copies (B9); image OCR (B10) |
| 5 — Gates | **Complete (policies disabled: B13, B14)** | Registry applied to all 249 countries for both providers; KP and IR blocked for the merchant and for any person's residence, with drafts preserved; configurable restrictions and EDD levels in a private, Compliance-reviewed file (KP and IR cannot be unblocked); restriction-driven EDD check added at submission; PEP or adverse-media hits add an EDD check; manual review requires an approved policy, clean evidence, a PCOMP or PRISK reviewer and a different PCOMP to confirm, and is fully audited; never for sanctions, provider-routed checks or provider failures; submission stays India-only; payment activation unchanged | Every manual policy, until Compliance approves one |
| 6 — Tests, docs, backups | **Complete** | 58 new backend tests and 1 new frontend test; all suites, lint, typecheck and builds pass; updated matrix; blocker register; checksummed backups before and after | — |

## Country-wise provider coverage

The full matrix for 249 countries and 11 checks is in `2026-12-15-verification-phases2-6-coverage-matrix.csv`. Each cell shows the provider route as the code now enforces it, and whether it is implemented and configured.

| Group | Countries | Provider routes | Can be approved today |
|---|---|---|---|
| India | 1 (IN) | Cashfree: PAN, GSTIN, company CIN, bank, DigiLocker identity. Sumsub refused (D2). Sanctions, document authenticity and address: no provider (B3, B4). Ownership, authority, EDD: manual, disabled | No |
| Sumsub-covered | 233 | Sumsub hosted levels for identity, document, address, sanctions and business; linked individuals for ownership; bank and EDD manual (disabled) | No (not configured; submission is India-only in TEST) |
| Partial (Sumsub has no ID documents there) | 13 (AQ BV EH FK GS HM IO NF SJ TF TK UM, plus CC unconfirmed) | Sumsub sanctions only; identity, document and address have no provider | No |
| Blocked | 2 (KP, IR) | None. Verification refused; drafts preserved | No |
| EDD by restriction | 1 (MM) | As Sumsub-covered, plus a mandatory EDD check | No |
| Increased monitoring | 18 | As Sumsub-covered. Monitoring is recorded and configurable, with no extra gate | No |

Check-level totals across 249 countries: Sumsub hosted 1,165; Sumsub linked individuals 220; Cashfree 5 (India); manual review, disabled, 547; no provider 42; blocked 16.

## Test results

| Project | Lint | Typecheck | Tests | Build |
|---|---|---|---|---|
| Backend | pass | pass | **788 / 788** (730 before + 58 new) | pass |
| Frontend | pass | pass | **470 / 470** (469 before + 1 new) | pass (chunk-size warning only, as before) |

New backend suites:

| Suite | Tests | Covers |
|---|---|---|
| `verificationSumsubPhase2` | 13 | India refusal; unapproved country; KP and IR refusal with the draft kept; country levels; separate screening; role-to-type mapping; OWNERSHIP only after linking; an uncertain link is not repeated; sanctions hit fails; PEP adds EDD; unscreened level stays pending; masked Aadhaar match and unmasked refusal; non-sandbox circuit breaker; unsigned event ignored |
| `hostedProvider` | +4 | India, missing sandbox confirmation, unapproved country level and non-`sbx:` token refused; documented beneficiary request; rejection labels; `onHold` |
| `verificationCashfree` | 19 | Config refusals; sandbox host and headers; 401, 403, 422, 429, 5xx, timeout, oversize and non-JSON; PAN, GSTIN, CIN and bank status mapping; inputs only for India and company CIN; worker pass, fail, unknown, retry, auth failure, unconfigured service; no data sent for GB or KP; DigiLocker pass, unmasked, mismatch, pending, expired, consent denied, failure, untrusted URL, intruder, missing consent; recovery without a second POST; callback signature, other secret, tamper, stale and malformed timestamp, duplicate; HTTP route |
| `verificationAadhaar` | 10 | Checksum detection; masked matching; free-text scan; DigiLocker requirement; upload, file name and PDF refusals; save refusal; submission refusal without DigiLocker; legacy images not previewable, reusable or approvable, and erased with an audit count |
| `verificationGovernance` | 12 | All 249 countries: gate equals registry, KP and IR blocked, India never Sumsub, CKYCR never, sanctions never manual; India-only submission; residence gates; governance file loading, KP and IR lock, sanctions policy refused, file mode, unknown country; blocked residence and EDD block approval; blocked submission keeps the draft; manual review disabled by default, evidence, independent confirmation, policy withdrawal, never for sanctions, provider-routed or provider-failed checks; activation stays restricted |

Existing test changes: the fixture changed only. The Sumsub runtime fixture moved to `test/verificationFixture.ts` and uses GB, because Sumsub now refuses India. The worker tests pass an explicit test-only gate, because their contract adapter is not a registry provider. Every existing assertion is kept.

**Super Admin navigation test** (`frontend/src/navigation/navigation.test.tsx`, "sends Super Admin from / to the Super Admin page"): not modified. Earlier today it failed 3/3 when run alone (its 1 s `findByRole` timed out), and it failed 2/2 alone in a worktree built from the pre-Phase-1 backup, so the failure predates this work. In this final run it passed in the full suite and 3/3 alone. It is timing-sensitive (intermittent), not fixed.

## Security assessment

- **Fail-closed:** a missing or invalid config means unavailable; a transport error means UNKNOWN; a malformed response means UNKNOWN; an unavailable service stays UNAVAILABLE and NOT_CONNECTED. Callbacks never carry an outcome; only an authenticated status read can change a check.
- **Credentials:** read only from private files (owner-only mode, regular file, no symlink). They are never logged, stored, returned or written to reports. There are no hardcoded secrets. Test secrets are fictional strings. `backend/.env` was not read.
- **Sandbox only:** the Cashfree host is a fixed constant (sandbox). For Sumsub, the `sbx:` prefix, the recorded sandbox confirmation and the runtime circuit breaker together cover the undocumented token prefix without relaxing any check.
- **Webhooks:** raw-body HMAC with constant-time comparison (Sumsub SHA-256/512 hex; Cashfree SHA-256 Base64 over timestamp and body); timestamp windows; digest deduplication; 256 KB limit; rate limit; exempt from browser CSRF but never accepted without a signature.
- **Authorisation:** the owner can start sessions only for their own current application, with consent. Manual review needs PCOMP or PRISK and never the owner. Confirmation needs a different PCOMP. Approval still needs two independent reviewers.
- **Sensitive data:** no Aadhaar image upload; full Aadhaar numbers refused in text, file names, PDF text and provider responses. DigiLocker photo, XML and address are never parsed. Provider free text is not stored; only snake_case reasons are. Merchants see no reviewer, screening or manual-review detail.
- **Residual risks:** B9 (historical encrypted copies), B10 (images are not OCR-checked), and the absence of India AML (B3).

## Modified and new files (Phases 2–6)

Backend source:
- `src/onboarding/aadhaar.ts` (new)
- `src/onboarding/cashfree.ts` (new)
- `src/onboarding/verificationGate.ts` (new)
- `src/onboarding/hostedProvider.ts`
- `src/onboarding/verificationRuntime.ts`
- `src/onboarding/verificationWorker.ts`
- `src/onboarding/providers.ts`
- `src/onboarding/providerSecurity.ts`
- `src/onboarding/policy.ts`
- `src/onboarding/service.ts`
- `src/app.ts`
- `src/server.ts`

Backend tests:
- `test/verificationFixture.ts` (new)
- `test/verificationSumsubPhase2.test.ts` (new)
- `test/verificationCashfree.test.ts` (new)
- `test/verificationAadhaar.test.ts` (new)
- `test/verificationGovernance.test.ts` (new)
- `test/verificationRuntime.test.ts`
- `test/hostedProvider.test.ts`
- `test/verificationWorker.test.ts`

Frontend (functional only):
- `src/pages/MerchantOnboarding.tsx`: upload refusal, input disabled for non-uploadable types, DigiLocker-only evidence counted as ready.
- `src/pages/onboardingModel.ts`: one label.
- `src/pages/MerchantOnboarding.test.tsx`: one test.

Docs (new):
- `docs/reports/2026-12-15-verification-phases2-6-coverage-matrix.csv`
- `docs/reports/2026-12-15-verification-production-blocker-register.md`
- this report

New private configuration (environment variables pointing to owner-only files; none was created):
- `ONBOARDING_CASHFREE_CONFIG_FILE`
- `ONBOARDING_GOVERNANCE_FILE`
- `ONBOARDING_SUMSUB_CONFIG_FILE`, which now requires `countries` and `sandboxConfirmation`

## Remaining blockers

See `2026-12-15-verification-production-blocker-register.md` (B1–B20). The ones that stop any approval:

- **B3**: there is no India AML provider.
- **B4**: India document authenticity and address checks have no provider.
- **B5**: India non-CIN business checks have no route. This is a new finding, and it needs an owner decision.
- **B13**: no manual policy is approved.
- **B1 and B6**: no credentials exist.

## Backups

- **Before:** `Zoiko_pay/backups/pre-verification-phases2-6-2026-12-15/` (`MANIFEST.txt` with SHA-256). Files first changed in these phases were unmodified against git `dbbd6bd`, and that commit is their pre-change copy.
- **After:** `Zoiko_pay/backups/verification-phases2-6-2026-12-15/` (`MANIFEST.txt` with SHA-256, plus `tracked-changes.patch` against `dbbd6bd`).
