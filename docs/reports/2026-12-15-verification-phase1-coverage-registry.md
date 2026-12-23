# Verification provider integration: Phase 1 (country-wise provider coverage registry)

**Date:** 2026-12-15

**Status:** Phase 1 is complete locally and waiting for owner approval before Phase 2. It is TEST only. It is **not** verification, provider connectivity, compliance approval or production readiness. Nothing is committed, pushed or deployed.

## What Phase 1 adds

The registry is a typed, read-only description of which provider *could* perform each verification check in each of the 249 countries, together with the evidence for it. It is kept separate from the COMPLETE & LOCKED onboarding country configuration and does not change it.

- **Providers:**
  - Sumsub: global identity, AML screening and company checks. Excluded for India by owner decision D2.
  - Cashfree Secure ID: India PAN, GST, business registration, bank and DigiLocker identity.
  - CKYCR: deferred (D5).

  All are `NOT_CONFIGURED` or `DEFERRED`. Credentials appear by **name only**.
- **Routes:** each check kind in each country gets one of `AUTOMATED`, `LINKED_APPLICANTS`, `PROVIDER_MANUAL`, `REVIEWER_ONLY` or `NOT_COVERED`, plus the provider and a note.
- **Jurisdiction restrictions:** these are configurable and can be replaced by a table that compliance has reviewed. The defaults are below; each entry is marked `PENDING_COMPLIANCE_REVIEW` and sourced from FATF (as of 30 Oct 2026).

  | Countries | Restriction |
  |---|---|
  | KP, IR | `BLOCK_VERIFICATION` (D4) |
  | MM | enhanced due diligence |
  | 18 countries | increased monitoring |

- **`verificationAvailable`:** always `false` in Phase 1, with the reasons listed.
- **Coverage endpoint:** `GET /api/v1/onboarding/providers/coverage[?country=XX]` returns read-only data behind the existing sign-in, merchant-permission and TEST-only checks. It returns no credentials or configuration.
- **Existing provider list:** `providerDependencies` in the application response is now derived from the registry. It keeps the same shape, with status still `UNAVAILABLE` and a new `configuration` field.

**Enforcement:** blocking verification for KP and IR is recorded here and enforced in Phase 5. Today verification already cannot start for them, because it requires a submitted application and submission remains India-only.

## Modified files

| File | Change |
|---|---|
| `backend/src/onboarding/verificationCoverage.ts` | **New.** The registry, the coverage function and the default restrictions |
| `backend/src/onboarding/providers.ts` | `providerDependencies` derived from the registry (the interface is unchanged) |
| `backend/src/onboarding/routes.ts` | New read-only `GET /providers/coverage` |
| `backend/test/verificationCoverage.test.ts` | **New.** 8 tests |
| `docs/reports/2026-12-15-provider-coverage-registry-matrix.csv` | **New.** Generated from the registry code (249 rows) |
| `docs/reports/2026-12-15-verification-phase1-coverage-registry.md` | **New.** This report |

Untouched: the UI, CSS, layout, navigation, step order, onboarding country configuration, submission rules (India-only), the approval and activation gates, and the OnboardingReview work in progress.

## Coverage summary (from the registry)

| Check | Automated | Other routes |
|---|---|---|
| Identity | 234 (Sumsub 233, Cashfree for IN) | 15 not covered: 13 with no published documents, CC unconfirmed, IR blocked |
| Document authenticity | 233 | 16 not covered, including IN |
| Address | 233 | 16 not covered, including IN |
| Sanctions, PEP and adverse media | 246 | **3 not covered: IN (no approved India AML provider), KP, IR** |
| Business registry | 218 (Sumsub 217, Cashfree for IN) | 3 provider-manual (BQ, CK, NU), 26 reviewer-only, 2 blocked |
| Ownership | 220 linked applicants | 27 reviewer-only, 2 blocked |
| Bank account | 1 (IN, Cashfree) | 246 reviewer-only: no provider bank check outside India |
| EDD and signatory authority | none | Reviewer-only everywhere |

**Consequence for Phase 5:** the existing approval gate requires every check to be `PASSED` by a provider. Reviewer-only checks (EDD, authority, and bank outside India) therefore need either an approved manual-review procedure or a provider before any country can complete review. This is a policy decision and is not changed here.

## Test results

| Project | Lint | Typecheck | Tests | Build |
|---|---|---|---|---|
| Backend | pass | pass | **730 / 730** (722 existing + 8 new) | pass |
| Frontend | pass | pass | **469 / 469** (full suite) | pass |

**Super Admin navigation test:** this is the known 1-second `findByRole` timeout. In one full run it failed, while another full run passed 469/469. When its file runs alone, it fails 3 times out of 3. I ran the same file alone on a temporary copy of the **pre-Phase-1 backup**, and it failed there too (2 of 2), so it is not caused by this change. As instructed, the test was not modified, and the temporary copy was removed.

## Security assessment

| Area | Result |
|---|---|
| Secrets | No values in code, tests, reports or API responses. The registry holds credential *names* only, and a test rejects token-like strings. Credentials remain private 0600 files loaded by the existing `privateCredential` (Phase 2 and later) |
| Fail-closed | The registry cannot start, pass or approve anything. `verificationAvailable` is the literal `false`. No provider is configured. Unknown countries are refused |
| Access control | The endpoint sits behind the existing session, `area.merchants` permission and TEST-environment gate, with the router's rate limit (100 per minute). The country parameter is validated against the ISO list |
| Information exposure | The endpoint returns public, documented provider facts and planning status only: no configuration, tenants, applications or personal data |
| Jurisdiction controls | The defaults are frozen. A replacement table can be injected for compliance-reviewed rules, and the test covers this |
| Audit | Read-only, so no state change and no audit event. Phases 2–5 add audit events for every provider interaction, using the existing immutable event log |
| Network | No outbound calls, no tunnels and no exposed services |

## Remaining production blockers (not confirmed)

1. **Sumsub sandbox token:** the code enforces the `sbx:` prefix, but Sumsub does not publish it. It must be confirmed on the authorised sandbox account before enabling (Phase 2).
2. **Sumsub for India:** excluded until legal and compliance approval of RBI payment-data localisation. Sumsub publishes no India data residency.
3. **India sanctions and PEP screening:** there is no approved provider. Cashfree documents no AML product. This needs a decision on an India-resident AML provider.
4. **India document authenticity and address checks:** no approved provider route.
5. **Aadhaar:** direct card image uploads must be blocked (D3, Phase 4). DigiLocker is the only Aadhaar route. Aadhaar OTP, biometric and offline e-KYC are not permitted for a non-bank payment aggregator.
6. **Cashfree:** contract, product activation, mandatory server IP allowlisting, and data retention and location terms are not published.
7. **Provider coverage vs entitlement:** published coverage is not contractual entitlement. Per-country levels, registry tiers and ongoing monitoring must be confirmed with each provider.
8. **Registry UBO data:** advertised but unconfirmed per country.
9. **Reviewer-only checks:** EDD, authority, and bank outside India need an approved manual procedure or a provider (see the Phase 5 consequence above).
10. **Restriction tables:** FATF and the jurisdiction table need compliance review. FATF facts were taken partly from search summaries, so they must be re-checked on fatf-gafi.org.
11. **Unconfirmed regulation:** the DPDP Rules 2025 text (breach timelines, cross-border rules) and PMLA retention periods are not confirmed.
12. **Erasure:** Sumsub documents deactivation only. DPDP and GDPR erasure must be confirmed.
13. **CKYCR:** deferred pending a CERSAI registration decision.
14. **Webhooks:** they need a public HTTPS endpoint. None will be opened without owner approval; locally, status polling is used.

## Backups

- Before Phase 1: `/Users/kailanaresh/Desktop/Zoiko_pay/backups/pre-verification-phase1-2026-12-15/`
- After Phase 1: `/Users/kailanaresh/Desktop/Zoiko_pay/backups/verification-phase1-2026-12-15/`
- Research sources: `/Users/kailanaresh/Desktop/Zoiko_pay/backups/verification-provider-research-2026-12-15/`
