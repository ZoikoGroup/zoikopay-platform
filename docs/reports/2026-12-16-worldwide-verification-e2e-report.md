# Worldwide KYC/KYB end-to-end testing report

Date: 2026-12-16. Environment: existing local TEST installation on macOS, actual headless Google Chrome through Playwright. **Overall acceptance: FAIL / BLOCKED, not production-ready.** The authorised tests that can run locally are complete; genuine provider testing and full production-like approval are not complete.

**Scenario results: 3,162 PASS, 5 FAIL, 15 BLOCKED across 3,182 rows.** These rows include unit tests, configuration variants and browser scenarios; they are not independent verification attempts or an accuracy measurement. No achieved 80–90% verification success rate is claimed.

## Deliverables

- [Every scenario: expected result, actual result, execution mode, status and evidence](2026-12-16-worldwide-verification-e2e-scenarios.csv).
- [Screenshot gallery and detailed browser/provider scenario table](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/index.html): **272 raw screenshots**, including one actual document-screen screenshot for **every one of the 249 countries**.
- [Machine-readable results and counts](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/summary.json), [browser country results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/country-browser-results.json), [all scenario JSON](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/scenarios.json), [backend test results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/backend-tests.json), [frontend test results](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/frontend-tests.json).
- [Exact provider credential acquisition/configuration instructions and prerequisites](../runbooks/verification-provider-sandbox-credentials.md). These instructions were documented, not executed against vendor accounts.

Screenshots/logs are private local evidence outside the Git checkout. Nothing was uploaded or published. The CSV links each browser scenario to its screenshot; scenarios not executed have explicit BLOCKED reasons, not fabricated success images.

## What was actually exercised

| Area | Execution | Result |
|---|---|---|
| Local services | Existing frontend :5173, console backend :4000, gateway :8080 and Keycloak :8180 reused; normal browser login and real local APIs | PASS |
| Merchant onboarding | Actual Keycloak password flow, scoped merchant workspace, new fictional draft created through Register your business | PASS |
| Country document screens | Real UI country selection, normal save/navigation and rendered company checklists for all **249** countries; no browser network responses mocked | **249 PASS**, 249 screenshots |
| Country/entity configuration | Current configuration functions across 249 countries × six supported entity types | **1,494 PASS**; internal draft collection, not legal-policy approval |
| PAN input | Short PAN rejected; company supplied personal PAN rejected by fourth character; shaped fictional company PAN advanced | PASS; no claim that the PAN exists or belongs to anyone |
| Required documents | Incomplete checklist prevents Continue | PASS |
| Upload validation | Invalid PDF signature rejected; valid visibly fictional PDF uploaded and returned CLEAN | PASS |
| Expired document | Passport printed expiry 2020-01-01 rejected by real backend | PASS |
| Real scanner | Configured ClamAV **1.5.5**, actual configured signature DB; benign PDF clean, canonical harmless 68-byte EICAR detected | PASS |
| Scanner unavailable | Existing configuredScan function called with missing paths; running server configuration unchanged | PASS: UNAVAILABLE |
| OCR | No OCR extraction pipeline/engine implemented or configured | BLOCKED; no OCR output invented |
| Bank fields | Non-digit account and invalid IFSC rejected; correctly shaped fictional account/IFSC accepted by form | PASS for formatting only; actual account/holder verification BLOCKED |
| Required owner details | Real browser validation opens the collapsed details section | PASS |
| Account security | Existing account already has server-confirmed strong enrollment; UI continuation agrees with confirmed=true | PASS; no enrollment changed or virtual authenticator substituted |
| Review/submit | Incomplete application remains unable to submit | PASS |
| Reviewer boundary | Merchant gets HTTP 403 for reviewer metrics; Super Admin/risk/compliance accounts sign in but have no organisation grants | PASS for access controls; dashboard/reviewer workflows BLOCKED |
| Real providers | Owner explicitly confirmed no approved credentials configured; actual local API returns all four NOT_CONFIGURED | BLOCKED for real calls; fail-closed availability observed |
| Unit/contract/component tests | Existing full backend suite **915 PASS** and frontend suite **477 PASS**, including one real isolated PostgreSQL security integration | PASS; fixture responses are not genuine provider evidence |
| Strict matching | Existing mutation tests cover every non-canonical single-character substitution across 12 identifier families, plus provider mappings and ownership logic | PASS in local unit/contract tests; no real provider mismatch test completed |
| Financial activation | Actual application read-back: liveEnabled=false, eligible=false, NOT_VERIFIED, NOT_ACTIVATED | PASS; no payment activated |

The EICAR marker appended to a PDF was an exploratory non-canonical probe and was not detected. The canonical standard 68-byte file was then correctly detected. The passing scanner case refers to that canonical file; it does not claim that the exploratory PDF proves malicious-PDF detection or document authenticity. No real malware or executable document content was used.

## Failed acceptance scenarios: three findings, five failed rows

### F1 — UK UTR accepts thirteen digits

**FAIL** in a direct format check and in the actual browser. HMRC defines the UTR as ten digits. The current `countryTax('GB')` pattern accepts either ten or thirteen. With a shaped company registration number and the fictional value `1234567890123`, the real UI advanced from tax details to business details. [HMRC UTR guidance](https://www.gov.uk/find-utr-number).

Evidence: [direct validator result](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/identifier-conformance.json), [browser result](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/browser-utr-result.json), [screenshot after the incorrect advance](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/17-uk-utr-thirteen-digits.png). Source: `backend/src/onboarding/countryTax.ts`. The UK remains draft-only; this did not verify a taxpayer or enable submission/payments. Correcting the format rule and adding regression coverage requires approval to reopen the locked implementation.

### F2 — Trulioo OAuth request omits the documented scope

**FAIL** in offline outbound request inspection. Trulioo's authentication instructions specify `scope=napi.api`. The existing token request sends client credentials and grant_type but no scope. The test intercepted the request and deliberately threw before network transmission; **no response was fabricated and no provider was contacted**. The actual effect on an issued account has not been tested. [Official Trulioo authentication](https://developer.trulioo.com/reference/authentication).

Evidence: [request inspection](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/trulioo-oauth-contract.json). Source: `backend/src/onboarding/trulioo.ts`. Obtain an approved correction/vendor clarification before claiming genuine integration success; do not switch to production credentials or bypass safeguards.

### F3 — Merchant-owner draft-resume controls do not meet the earlier owner-specific UX requirement

Two **FAIL** rows: with reviewer=false and existing drafts, the page shows a continuation heading but still offers “Register your business”; staff-style search, status and pagination controls remain visible to the merchant owner. The test selected its existing named test draft explicitly. It did not press Register again or delete any existing draft. **Duplicate creation was not independently re-tested**, so this report does not claim the test created duplicates.

Evidence: [actual owner screen](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/10-resumed-session.png), [reviewer=false API read](/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/verification-e2e-2026-12-16T09-42-06-504Z/actual-local-api-checks.json). No role/tenant bypass was observed. The visible Skip to registration link was recorded on the standalone page; a modal-logo overlap was not reproduced and is not counted as a failed scenario.

## Blocked real end-to-end scenarios

- **All four real sandbox API request/response tests:** no approved Sumsub, Trulioo, Veriff or Cashfree credentials, account/country/package entitlements or permitted test applications supplied. The owner requested BLOCKED status. Public documentation research is not an API verification test.
- **External webhook deliveries:** no approved endpoint/credential configuration, and public exposure is forbidden. No tunnel, forwarding service or public server was created. Trulioo business callback signing/flow is not established; no invented callback integration was tested.
- **Genuine bank verification and beneficial ownership:** no entitled external record source. Local tests use clearly labelled fixtures/contract doubles; no provider result or identity truth was inserted into the running application.
- **Super Admin verification dashboard and real two-reviewer approval:** the three existing staff accounts show no access because grants are absent. Grant creation through the authorised IAM/provisioning workflow and genuine required evidence are prerequisites. Keycloak role labels alone are not sufficient authority; no grants or realm configuration were changed. Existing synthetic reviewer tests pass, but they do not establish a completed browser approval workflow.
- **OCR:** not implemented/configured. Uploading a readable PDF is not OCR, authenticity or identity verification.
- **Successful worldwide approval:** non-India remains draft-only and India retains its documented provider/coverage/legal gaps. Credentials alone do not unlock countries or replace those gates.

Missing credentials were observed to yield unconfigured/unavailable providers and no automatic verification. This run did not manufacture a fully evidenced submitted application to isolate missing credentials as the sole failing gate. In the genuine UI, other mandatory evidence requirements also prevent completion.

## Environment, test data and preservation

The single new draft used for this run is `2ca562e9-353c-4017-ba2c-cbbd792c9e12` (“Fictional Browser QA Ltd”). All captured mutating onboarding requests targeted that application only. Final actual read-back: **India, DRAFT, zero checks**, no active evidence document, **NOT_VERIFIED / NOT_ACTIVATED**, payment eligibility false. Country changes correctly retained the test PDF as inactive evidence; no existing draft was deleted or changed. All entered identifiers/document content were explicitly fictional local test data.

The existing local services were left running. A separate disposable PostgreSQL cluster was used for the database security test, not the application's persistent database. The isolated browser was closed after evidence capture. Normal workflow/audit records for these test interactions remain.

A SHA-256 comparison found **212 application/test/realm source files unchanged** from the locked implementation snapshot. No UI, CSS, layout, navigation, provider implementation, country rule, security control, grant, realm, production endpoint or payment setting was changed. Only testing documentation and private evidence were added. The local COMPLETE & LOCKED implementation designation is retained; this QA report identifies unresolved acceptance defects without authorising code changes.

No commit, push, deployment or payment activation was performed. No real provider request was sent. No production readiness, identity truth, real verification accuracy or achieved 80–90% success rate is asserted.

## Reproduction and next steps

1. Open the private HTML evidence gallery and CSV. Filter by execution mode before interpreting a PASS: browser/local configuration, synthetic contract tests and genuine vendor tests are separate categories.
2. Reproduce F1 with a UK company draft, a shaped eight-character registration value, and the 13-digit fictional UTR above. Observe the incorrect advance. Reproduce F2 with the preserved no-network request-inspection script. Do not insert a passed verification record to test approval.
3. Request explicit approval to correct the three findings while keeping security/country gates intact. Current test work does not authorise implementation changes.
4. Follow the [sandbox credential runbook](../runbooks/verification-provider-sandbox-credentials.md) for each provider, including actual sandbox confirmation, approved entitlements, data-processing approvals, private files and field bindings. Sumsub's existing token-prefix assumption also requires confirmation; never alter a vendor token to satisfy it.
5. Use only genuine authorised provider test paths once credentials and required policies exist. Keep external webhook tests BLOCKED until an endpoint is separately approved. A manually selected sandbox decision demonstrates transport handling, not genuine automated identity verification.


## Authorized correction and retest follow-up

The user subsequently authorized local fixes for B32–B34. See [fixes and final retesting](2026-12-16-worldwide-verification-fix-retest.md). Original FAIL rows above are historical. Real provider and OCR results remain BLOCKED.


## Local OCR implementation follow-up — 2026-12-16

The previously missing OCR extraction pipeline is now implemented for local TEST. See [OCR implementation, actual engine tests and limitations](2026-12-16-local-document-ocr-implementation.md) and [local setup/security runbook](../runbooks/local-document-ocr.md). Real PaddleOCR has been tested on synthetic PDF/JPG/PNG and English/French text; uncertain identity/French identifier extraction remains review-required. Only current OCR consistency can satisfy the new OCR gate, and it never replaces genuine provider verification or independent review. Real provider/cloud credentials, production template/language accuracy, native-code isolation and legal/operational approvals remain BLOCKED or outstanding. Earlier “OCR not implemented” entries describe the historical test state, not the current implementation.
