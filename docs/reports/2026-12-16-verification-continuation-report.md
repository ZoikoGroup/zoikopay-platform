# Worldwide KYC/KYB continuation — local TEST implementation

Date: 2026-12-16. Scope: the attached continuation request, blockers B24–B31. This report supersedes their earlier implementation status, not the outstanding legal or provider approvals in the blocker register. No real provider transaction was performed. All successful provider responses used in tests are explicit test doubles, never application fallback results.

## COMPLETE & LOCKED — local development scope only

Owner-authorised closure: 2026-12-16. **The worldwide KYC/KYB local TEST implementation is COMPLETE & LOCKED.** This closes the technically achievable local development work; external onboarding/verification dependencies remain **BLOCKED**. Reopening implementation or changing verification/security controls requires an explicit owner instruction. Evidence and dependency status must remain accurate as circumstances change.

This lock does not configure credentials, grant provider entitlements, approve legal processing, expose callbacks, remove country restrictions, or establish production readiness. Preserve Sumsub primary identity, Veriff backup identity, Trulioo international KYB/ownership and Cashfree India routing. Preserve strict character-by-character comparison after only documented field-specific canonicalisation: one unexplained required-identifier character mismatch blocks automatic approval. Missing evidence, failed checks, tenant isolation, scoped consent/binding, immutable audit, independent review and fail-closed unavailable integrations remain enforced.

**Production readiness: NOT ESTABLISHED. Real provider sandbox validation: NOT COMPLETED. Achieved 80–90% verification success/completion rate: NOT CLAIMED and NOT MEASURED.** Contract doubles and local passing tests do not establish real verification accuracy or success rates. A success-rate claim requires real provider testing and measured evidence for a defined population; production readiness requires its separate approvals as well.

No commit, push, deployment, new country activation, production endpoint activation or payment activation is authorised by this lock. Commit, push, deployment and payment activation require explicit owner approval.

## Implemented

- Ownership now requires two independent facts: a current, matched business/ownership structure and a completed, current identity check for every relevant declared person. Sumsub remains the primary identity provider; Veriff remains the controlled backup. A Veriff identity can complete ownership with a Trulioo ownership structure. An identity alone cannot establish ownership, a structure cannot establish identity, and FAILED checks remain failed. The existing Sumsub company/beneficiary-link route is retained.
- Trulioo is the primary international BUSINESS and OWNERSHIP route. India retains Cashfree and the existing exclusions; no country submission gate was opened. The existing registry v1 is preserved. All 249 country configurations remain present.
- UBO Discovery is opt-in by privately configured, approved country/package entitlement. Requests use `BusinessDataFields.UBODiscovery`, `EnhancedProfile` and `Entities`. The documented `UBO Discovery` datasource / `CompanyOwnershipHierarchy` object is mapped to internal person IDs only. Names and percentages must match exactly under the documented comparison policy; undeclared, duplicate, unresolved or incomplete owners block completion. A declared director/representative absent from the available ownership source still requires another approved source; it is never silently skipped.
- UBO can run separately when the business check already passed. It never reruns a decided BUSINESS check to obtain a different business decision. Ownership completion does not approve an application or enable payments.
- Trulioo BUSINESS now requires returned name, registration and active status as evidence, beyond a provider's match flags. Missing values remain inconclusive. Substantive one-character differences block a pass. The shared document comparison no longer silently removes hyphens or changes case where an issuing scheme has not justified that transformation. Aadhaar's separate masked-last-four restrictions remain intact.
- US, CA and DE remain conservative holds unless the exact jurisdiction and supported required fields have been confirmed for the account and bound fictional application. No inference from business address, ISO subdivisions, court names or registration text is made. Unknown required fields cause configuration validation to fail. An operator-only helper reads the documented package/country field and JOI endpoints as opaque metadata; their undocumented response shape is not guessed.
- Worker, Sumsub and Veriff refresh decisions carry sanitised field evidence and queryable attempt records. Evidence retains mismatch position and lengths, never submitted/returned values. It survives the database round trip. Queryable records and encrypted application/audit/idempotency changes share a transaction. The existing immutable audit also receives sanitised attempt evidence when migration 0002 is not installed.
- Migration `backend/sql/sandbox/0002_verification_attempts.sql` adds append-only TEST attempt storage, forced tenant RLS, scoped indexes, a security-invoker summary view and database validation of allowed evidence keys/statuses/integer bounds. Runtime roles receive no ownership, bypass-RLS, superuser, update/delete/truncate or DDL rights. Applied only to disposable test databases in this task.
- Reviewer metrics distinguish current check completion from historical attempts. Attempt metrics are constrained to the reviewer's visible application IDs, tenant, last 90 days and at most 10,000 records. The current application population remains capped at 100 and is labelled accordingly. False acceptance/rejection accuracy remains null: independently labelled outcomes do not exist.
- Existing Required Owner Details automatic expansion is retained. Added a keyboard regression for Enter on Continue, focused heading, expanded content, associated field errors and keyboard entry. No product markup, CSS, spacing, navigation or step order was changed during this continuation.
- Compatible development-tool updates: ESLint 10.17.0 and typescript-eslint 8.76.0, with lockfiles, addressing the minimatch dependency findings. Runtime UI dependencies were not changed.

## B24–B31 disposition

| ID | Local result | Remaining external requirement |
|---|---|---|
| B24 | BLOCKED: contract tests and fail-closed paths implemented; no genuine sandbox test claimed. | Issued sandbox credentials, vendor-confirmed test mode, entitled levels/packages/countries, approved fictional application IDs, approved processing policy, and permission for the actual sandbox test. |
| B25 | PARTIAL: official field/JOI endpoints documented; exact per-application account-confirmed JOI inputs supported. Public docs do not establish universal US/CA/DE literals or every required field. | Obtain the actual package's country/field/JOI responses and Trulioo confirmation for the selected business service. Confirm Germany register/court input requirements and accepted registration values. Do not supply a guessed format. |
| B26 | LOCAL IMPLEMENTATION COMPLETE: opt-in documented UBO mapping, exact owner matching, independent execution, incomplete-data guards. | Trulioo UBO datasource entitlement for each proposed sandbox country; sample responses and confirmation of completeness/source authority and permitted use. No entitlement is enabled by default. |
| B27 | LOCAL FIX COMPLETE: a completed Veriff identity no longer depends on a Sumsub identity/link when a separate valid ownership structure exists. | A genuine permitted ownership source and genuine matched identities are still required. Unresolved ownership is not bypassed. |
| B28 | BLOCKED: additional processors remain unconfigured. | Legal/Compliance-approved DPA, hosting/data-residency, transfer basis, retention/deletion, subprocessors, notices and permitted purpose for Trulioo/Veriff. Technical code cannot provide these approvals. |
| B29 | RESEARCH/CONTRACT WORK COMPLETE; real integration BLOCKED under the no-production-endpoints restriction and absent approved access. Norway's documented entity-response mapper is offline only; `REGISTRY_ADAPTERS` stays empty. | Country-specific access/terms/privacy approval described below; credentials where required; approval of a specific test environment. No public-register lookup, scraping, protected personal-data endpoint or production route was enabled. |
| B30 | LOCAL STORAGE/EVIDENCE COMPLETE; disposable PostgreSQL controls tested. | Apply reviewed migration/grants to an explicitly approved persistent sandbox database using its migrator, then restart the runtime. Data retention/purge policy and independently labelled outcomes are still required; no accuracy target is asserted. |
| B31 | BLOCKED by the existing public-exposure restriction; current authenticated decision polling remains. | Explicit approval of a public HTTPS callback endpoint, its domain/certificate, proxy limits, secret and retention policy. No tunnel or deployment was created. |

## Trulioo documentation findings

[Business Verify](https://developer.trulioo.com/reference/post_v3-business-verify) documents the v3 POST, package and country inputs, synchronous timeout and a Demo option. It does not establish a separate sandbox hostname; issued credentials and vendor confirmation must establish sandbox mode. This implementation retains Demo and never substitutes Live from an example.

[Get Fields](https://developer.trulioo.com/reference/get_v3-configuration-fields-packageid-countrycode) documents bearer-authenticated `GET /v3/configuration/fields/{packageID}/{countryCode}` for account-specific fields. [Country JOI](https://developer.trulioo.com/reference/get_v3-business-countryjoi-countrycode) documents `GET /v3/business/countryJOI/{CountryCode}`. The public pages read do not publish a reliable complete response schema or exhaustive US/CA/DE accepted values. The helper therefore returns opaque data for operator review and has no browser route.

[Comprehensive View](https://developer.trulioo.com/reference/comprehensive-view) specifically says US, Canada and Germany require jurisdiction for Comprehensive View. That is not proof every basic verification package has the same requirement. [Step 6](https://developer.trulioo.com/reference/business-verification-step6-verify) gives a Canadian `BC` example and account/country-dependent business products. It does not justify mapping every country to a two-letter code or using an address region as incorporation jurisdiction. A German court field/format was not established in the sources read.

[UBO Discovery](https://developer.trulioo.com/reference/ubo-discovery) documents explicit entitlement, the request flag, datasource name and hierarchy. Its example includes root businesses, natural-person beneficial owners, direct/indirect percentages and an ownership summary. The mapper supports those documented fields and refuses incomplete/ambiguous evidence. Public availability claims do not establish our account's coverage or legal authority. Callback signing for this business workflow was not established, so no Trulioo callback was mounted.

## Official government registry assessment

| Register | Documented access/contract | Unresolved requirement before use |
|---|---|---|
| UK Companies House | [HTTP Basic](https://developer.company-information.service.gov.uk/authentication): API key as username, blank password; `GET https://api.company-information.service.gov.uk/company/{company_number}`. [Limits](https://developer.company-information.service.gov.uk/developer-guidelines): 600 requests per five minutes, 429 thereafter. Public data describes company records, not independent identity truth. | Register an application/key; approve terms/privacy and attribution; confirm PSC/officer endpoints and applicable personal-data access restrictions for the intended use. No key or adapter is active. |
| France INSEE Sirene | [Official connection guide](https://static.insee.fr/api-sirene/Insee_API_publique_modalites_connexion.pdf) documents API-key subscription, `X-INSEE-Api-Key-Integration`, 3.11 base `https://api.insee.fr/api-sirene/3.11` and siren/siret services. [INSEE notices](https://www.insee.fr/fr/information/9053325) and [government API catalogue](https://www.data.gouv.fr/dataservices/api-sirene-acces-ouvert-v4) describe the v4 transition and Open Licence 2.0. | Select/version-pin the subscribed service; get key, quota and exact entity/status schema; honour diffusion/privacy restrictions and licence. Sirene is not a beneficial-owner service. |
| Norway Brønnøysund | [API v2 documentation](https://data.brreg.no/enhetsregisteret/api/dokumentasjon/no/index.html): public entity GET `/enhetsregisteret/api/enheter/{enhetorgnr}`, `navn`, `organisasjonsnummer`, dissolution/insolvency indicators; protected role endpoints are separate. Deleted entities can still return 200; legally removed records return 410. [NLOD 2.0](https://data.norge.no/nlod/no/2.0) permits reuse subject to its conditions, attribution and exceptions, including privacy. | Offline mapper only. Approve a test-access plan and processing/attribution/erasure handling before enabling a real lookup; rate expectations and access to any protected ownership source must be separately agreed. Public entity status is not UBO proof. |
| Denmark CVR | [Official Datafordeler access guidance](https://datafordeler.dk/vejledning/brugeradgang/anmodning-om-adgang/det-centrale-virksomhedsregister-cvr) distinguishes unrestricted and access-restricted entities. The Virk pages were inaccessible to this research tool. | Obtain the selected service's documented authentication, schema, terms, permitted use and owner-data permissions. No guessed endpoint or Elasticsearch request is implemented. |
| Australia ABN Lookup | [Registration](https://abr.business.gov.au/Documentation/WebServiceRegistration) requires an authentication GUID. [Methods](https://abr.business.gov.au/Documentation/WebServiceMethods) describe ABN searches; [agreement](https://abr.business.gov.au/Tools/WebServicesAgreement) is binding on registration and grants conditional service access. | GUID and accepted agreement, documented current method/schema, quotas and purpose approval. ABN public lookup is not a complete beneficial-owner register. No GUID/query or client-side request is added. |
| New Zealand NZBN/Companies Office | [MBIE getting started](https://portal.api.business.govt.nz/getting-started) requires an access agreement and subscription; sandbox keys/endpoints are distinct. [NZBN product](https://portal.api.business.govt.nz/api/nzbn) provides subscription information. | Signed agreement, sandbox subscription key, selected API version, sandbox schema and approved fictional NZBNs; independently establish beneficial-owner coverage. No production subscription or endpoint is used. |

Research used public documentation only. No credentials, customer identifiers, documents or private merchant records were sent to any research/provider service. An inaccessible page is an unresolved requirement, never evidence of permitted access.

## Exact sandbox prerequisites

1. Supply secret files through a secure local mechanism; do not paste them into chat or add them to Git. Existing private-file validation applies. Keep all new configurations absent until the processing approvals are recorded.
2. Sumsub: issued sandbox token, signing secret, webhook secret, explicit dashboard sandbox confirmation, approved individual/business levels, coverage per level, country list and capture origins. Preserve primary routing and the India exclusion.
3. Trulioo: OAuth client ID/secret, sandbox-account confirmation, region, package UUID, approved countries, tenant IDs, fictional application UUIDs and policy reference. Set `ONBOARDING_TRULIOO_CONFIG_FILE` only after approval. `ownershipCountries` defaults to `[]`. For UBO, obtain country/package entitlement first. For a held country, a `fieldApprovals` entry must identify the application UUID, exact current binding, country, provider-confirmed literal jurisdiction, supported `requiredFields` and evidence reference. Unknown required fields remain blocked until implemented from documented requirements. Never reuse an approval after the binding changes.
4. Veriff: test-integration API key/shared secret, explicit test-integration confirmation, supported API host, approved HTTPS capture origins, approved callback URL, country/application allowlists and processing policy. Set `ONBOARDING_VERIFF_CONFIG_FILE` only after approval. Leave public exposure disabled until B31 is separately authorised; use existing signed decision polling where the vendor permits it.
5. Cashfree: keep the India sandbox integration disabled until its credentials, entitlement, IP-whitelist confirmation and processing approvals are supplied. This continuation does not change the India provider assessment's sanctions, document-authenticity/address and legal blockers.
6. Database: use a dedicated sandbox DB. Apply onboarding 0001 then attempt migration 0002 as a migrator; grant runtime schema usage, SELECT/INSERT on attempts, sequence USAGE and summary-view SELECT. The runtime remains NOSUPERUSER/NOBYPASSRLS and must own no onboarding objects. Do not apply this to gateway or production databases. If already running without 0002, metrics explicitly report NOT_MIGRATED and the immutable audit remains the fallback evidence source.
7. Real acceptance tests must cover exact pass, every required-field mismatch, missing/inactive records, undeclared owners, incomplete graphs, expired consent/stale bindings, technical fallback, provider refusals, duplicate callbacks, retries and independent reviewer enforcement. Store permitted machine evidence and transaction references only. Vendor demo fixtures validate a contract; they do not verify a real customer or establish measured production accuracy.

## Validation and security evidence

Final check totals and local backup locations are recorded below after the closing verification run. No commit, push, deployment, tunnel, real provider call or payment activation is part of this task.

### Final results

| Check | Result |
|---|---|
| Backend automated tests | **915 passed / 54 files**, no skipped tests in the final run. Includes the disposable PostgreSQL integration test. |
| Frontend automated tests | **477 passed / 19 files**, including keyboard owner expansion and navigation regressions. |
| Backend/frontend lint | Passed. |
| Backend/frontend typecheck | Passed. |
| Backend/frontend build | Passed. Frontend retains its bundle-size warning (>500 kB) and a build timing diagnostic; neither is a build failure. |
| Dependency security audit | **0 findings** in each project after the compatible lint-tool updates (previously 9 moderate findings per project). |
| SQL security | Forced tenant RLS, non-owner/runtime role checks, immutable history, unsafe-JSON rejection, scoped summaries, idempotent replay and transaction rollback passed on a fresh isolated PostgreSQL 18 instance. No persistent application DB was migrated. |
| Scope verification | All **82 product frontend source files** match the opening SHA-256 manifest. Country catalogue/coverage retains **249 entries**. No Keycloak realm/login source was edited. |
| Common secret-pattern scan | No matches in task-changed source. Limited to private-key markers and common GitHub/AWS credential patterns; this is not a full secret-scanning certification. |
| Whitespace/conflict check | git diff --check passed. |

The existing lazy Super Admin route test now allows five seconds for its initial module load; its original one-second query timed out under concurrent cold transforms. Navigation assertions and product routing are unchanged. Test-environment scrollTo notices remain non-failing. No simulated result was introduced into application behavior.

### Files changed in this continuation

- `backend/sql/sandbox/0002_verification_attempts.sql`
- `backend/src/onboarding/aadhaar.ts`
- `backend/src/onboarding/officialRegistries.ts`
- `backend/src/onboarding/trulioo.ts`
- `backend/src/onboarding/veriff.ts`
- `backend/src/onboarding/verificationCoverage3.ts`
- `backend/src/onboarding/verificationEvidence.ts`
- `backend/src/onboarding/verificationStatus.ts`
- `backend/test/matching.test.ts`
- `backend/test/verificationAadhaar.test.ts`
- `backend/test/verificationOrchestration.test.ts`
- `docs/reports/2026-12-15-verification-production-blocker-register.md`
- `docs/reports/2026-12-16-verification-coverage-matrix-v3.csv`
- `backend/package-lock.json`
- `backend/package.json`
- `backend/src/onboarding/repository.ts`
- `backend/src/onboarding/service.ts`
- `backend/src/onboarding/verificationRuntime.ts`
- `backend/src/onboarding/verificationWorker.ts`
- `frontend/package-lock.json`
- `frontend/package.json`
- `frontend/src/navigation/navigation.test.tsx`
- `frontend/src/pages/MerchantOnboarding.test.tsx`
- `backend/src/onboarding/ownership.ts`
- `backend/src/onboarding/truliooOwnership.ts`
- `backend/test/verificationContinuation.test.ts`
- `backend/test/verificationEvidenceDatabase.test.ts`
- `docs/reports/2026-12-16-verification-continuation-report.md`
- `docs/runbooks/verification-sandbox-evidence.md`

### Backup and delivery

Private source snapshots, manifests and validation logs are stored outside the Git checkout at `/Users/kailanaresh/Desktop/Zoiko_pay/local-backups/zoiko-continuation-20261216-144546`. The opening source archive preserves pre-existing tracked/untracked local work; the closing archive captures the final source. Ignored runtime databases, credentials and data keys are excluded from these source snapshots. Persistent application databases/keys were not changed. Disposable test databases contain fictional fixtures only.

No commit, push, PR, deployment or payment activation was performed. Provider integrations remain unconfigured. A real sandbox exercise and the external approvals listed above remain BLOCKED; this local report does not assert production readiness.


## Authorized local OCR extension

The user subsequently authorized a local OCR implementation without UI, provider-activation or payment changes. See [local OCR implementation and tests](2026-12-16-local-document-ocr-implementation.md). Previous OCR-not-implemented statements are historical; external provider verification, unprovisioned language/layout coverage and production readiness remain unestablished.
