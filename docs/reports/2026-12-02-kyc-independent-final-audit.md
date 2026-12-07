# Zoiko Pay — final independent technical audit

Audit date: 2 December 2026. Scope: existing Merchant KYC/KYB, local sandbox only.

## Verdict

**The requested legacy restrictions and existing workflow controls are verified locally. External sandbox sign-off and production readiness are not established.**

The existing **570 automated tests passed again**, and all **24 original legacy applications remain payment-ineligible**. An additional adversarial audit probe found a reproducible **Sumsub callback/in-flight-poll consistency gap**. In that reproduction, the existing provider-receipt gate **blocked approval**, and payment eligibility remained **DENY**. This is an unresolved recovery defect, not a demonstrated approval or payment bypass.

No application implementation, migration, credential, production configuration or running-service configuration was changed during this audit. No provider account was purchased, no real merchant data was used as a test fixture, and no external verification or payment was executed. Read-only browser visits produced ordinary access audit entries; existing applications, documents and decisions were not edited. Probe applications existed only in disposable test databases.

This is a fresh engineering review and test rerun, not an accredited third-party compliance certification or penetration-test attestation.

## Evidence and inspection scope

The audit inspected the actual application/domain code, API authentication and routing, console proxy, UI, migrations, database privileges, runtime configuration metadata, and existing regression tests. A SHA-256 manifest pins **25 inspected source components** in `.sandbox/validation/kyc-independent-source-manifest.json`.

Principal paths:

- `modules/control/src/application/kyc.ts`: onboarding, documents/reuse, submission, consent, assignment/escalation, review, leased worker processing, retries, recovery, expiry and history pagination.
- `kyc-binding.ts`, `provider-proof.ts`, `service.ts::canExecute`: immutable decision material, legacy assurance holds, provider receipts/digests and payment eligibility.
- `kyc-external.ts`, `verification-sandbox.ts`, `cashfree-auth.ts`, `verification-config.ts`: Cashfree dispatch, consent, credentials/2FA, mapping and recovery.
- `kyc-managed.ts`, `sumsub-sandbox.ts`: hosted sessions, authenticated provider reads, signed callbacks, cache, leases and mapping.
- `kyc-documents.ts`, domain `kyc-policy.ts`, `kyc-evidence.ts`, `kyc-risk.ts`: document safety, entity/person requirements, compatible reuse, validity and deterministic risk.
- `kyc-history.ts`, `kyc-state.ts`: note masking and presentation states.
- `apps/api/src/app.ts`, `auth.ts`; `backend/src/routes/engine.ts`; frontend `MerchantOnboarding`, `KycVerificationCenter`, `KycHistoryExplorer`.
- Existing KYC migrations, including 0028/0029, and actual PostgreSQL RLS/grants/triggers.

## Status classification

| Capability | Implemented | Fresh local testing/evidence | Externally sandbox-verified | Remaining qualification |
|---|---|---|---|---|
| Entity/person onboarding, dynamic evidence, upload/replacement/reuse, versioned submission | Yes | Existing regression coverage rerun | No | External authenticity and legal-policy sign-off are separate |
| Reviewer claim/assignment, ownership, maker-checker, escalation authority | Yes | Fresh DB tests; current-version independent decisions and concurrent decision coverage | Not applicable to local role enforcement | Basic workload visibility; not a staffing/SLA product |
| Searchable application/attempt/decision history, exact-timestamp keyset pages | Yes | Pagination, 53-event boundary, identical microsecond timestamps, invalid cursor and cross-tenant tests | Not applicable | Application list itself remains newest 100 |
| Note masking and reviewer identifier masking | Yes, scoped | Fresh unit/UI tests and browser visit to an existing fictional application | Not applicable | Display masking is not server-side anonymization; arbitrary prose/names are not reliably redacted |
| Append-only legacy holds and original decision preservation | Yes | Actual DB grants/triggers, baseline comparison and per-record eligibility proof | Not applicable | Fresh authorized evidence and independent reapproval remain necessary |
| Cashfree SecureID adapters, consent, response mapping, references/digests, inquiries/recovery | Yes | Offline fictional transport/contract tests rerun | **No** | Authorized account, credentials, 2FA/network and product access missing |
| Sumsub signing, hosted capture, per-check mapping, signed callbacks and recovery | Yes, with audit defect below | Offline fixture tests plus adversarial probe | **No** | Access/levels/callback endpoint missing; callback-poll race must be resolved before sign-off |
| CKYCR consent/access blockers | Yes | Local consent/access-denial tests rerun | **No** | Actual retrieval is not implemented or authorized without the issued contract/access |
| Genuine identity, liveness, document authenticity, sanctions and beneficial-owner verification | Provider-dependent paths exist | Offline response mapping only | **No** | No genuine provider responses currently exist in this runtime |
| Production readiness/live activation | **Not established** | Sandbox-only gates checked | No | Separate security/compliance/operational review and authorization required |

## Verified controls

### Reviewer assignment and escalation

`KycService.review` checks a permitted human role, maker participation, application row lock, exact version and idempotency receipt. Supervisor assignment resolves the target through the existing narrow `control.resolve_membership` function and checks tenant membership, reviewer role and maker independence. A different reviewer cannot recommend an assigned case. Escalation clears ownership and advances the application version, invalidating an older recommendation; compliance authority is required for the escalated recommendation and final decision.

Fresh tests cover unauthorized reassignment, unknown assignee, assignment to a registered reviewer, ownership conflicts, escalation, payment-operations rejection on an escalated case and independent compliance approval. Existing concurrent-decision tests continue to pass.

### History and masking

History is separated into application, attempt and decision/assignment categories. The existing endpoint uses parameterized search and 50-row keyset pages ordered by timestamp and ID. Cursor timestamps preserve PostgreSQL microseconds. Invalid cursors and cross-tenant access are rejected. The console exposes only an explicit path allowlist.

Structured PAN/email/long-number patterns are masked in new notes and historical projections without rewriting immutable originals. Reviewer form PAN/identity/bank fields are masked by default. Authorized preview/transcription remains a distinct action. `get()` still returns the full authorized profile/expected fields to permitted roles; browser masking must not be presented as a server-side data minimization boundary. Retention and free-text PII handling still need operational policy.

Provider history has safe request/session references, but some provider-specific producers do not explicitly repeat all correlation/submission fields in every JSON detail object. Investigation can join the existing job/session records; a uniformly self-contained export schema remains an improvement, not a verified complete property.

### All 24 legacy applications

Re-ran `scripts/pilot/audit-legacy-kyc.mjs` against the **exact original 24 IDs** using a connection with `default_transaction_read_only=on`.

- **24 inspected; 24 DENY** through the actual `ControlService.canExecute` method.
- Every denial reason: `legacy_authorized_reverification_required`.
- **24 immutable holds** exist in the sandbox database.
- All 24 original approval actors, versions and timestamps exactly match the preserved baseline. This is a metadata comparison, not an invented hash comparison of historical note bodies that were not captured in the baseline.
- Runtime `zp_control` can SELECT holds but cannot INSERT, UPDATE, DELETE or TRUNCATE them.
- Actual immutable UPDATE/DELETE and TRUNCATE triggers exist on holds and the checked history/submission tables.
- Forced tenant RLS is enabled on all **18 KYC tables** inspected.

Evidence: `.sandbox/validation/kyc-legacy-eligibility-proof.json`, `kyc-independent-history-proof.json`; runtime SQL readbacks. No historical approval was upgraded or deleted.

The hold is a durable policy marker. Its current UI projection always shows the stored marker; a future successful authorized reverification will need a consistent “requirement satisfied” presentation without deleting the immutable history. No such provider-verified legacy record currently exists to validate that future UX.

## New audit finding: callback/in-flight response fencing

**M1 — Medium, unresolved; external sandbox sign-off blocker.**

Code: `modules/control/src/application/kyc-managed.ts::verify`, especially report persistence/completion around lines 100–105, and `::callback` around lines 125–140; `kyc.ts::finish`.

A callback clears `report_cipher`/`last_poll_at` and advances `last_callback_at`, but does not invalidate an already running provider-session lease or bind its eventual result to a newer session generation. A poll started before that callback can subsequently persist its older report under the still-valid lease. In the reproduced VERIFICATION_PENDING path, a job can finish PASSED from that response and the application becomes UNDER_REVIEW.

A dedicated audit probe injected a newer correctly signed sandbox callback **after constructing the older poll response but before returning it**. It used normal event ordering (a short delay), no future timestamp trick, no real provider, and a disposable database. It reproduced **one passing check from the pre-callback poll**.

A follow-up independent reviewer/checker attempt was **rejected** by `provider_capture_receipt_missing_or_invalid`. The application remained UNDER_REVIEW and actual sandbox eligibility returned DENY (`merchant_kyc_not_approved`). Thus the observed impact is inconsistent/recovery-blocked verification state; the probe did not demonstrate successful approval, live capability or money movement.

Proof: `.sandbox/validation/kyc-independent-race-proof.json`. Harness: `.sandbox/audit-probes/managed-race.test.ts`; final log: `/private/tmp/kyc-independent-race-final.log`. The harness is local audit material, not new application functionality. Its passing assertion documents the defect and the working rejection gate; it is **not** a security all-clear.

Recommended correction before external sign-off:

1. Bind polls and returned results to a persisted session generation/revision; advance it on accepted invalidation callbacks.
2. Fence in-flight session/job commits on that generation as well as the existing lease/submission; ignore discarded results rather than returning them as PASS.
3. Recompute affected dependent checks from one current authenticated receipt generation; do not leave mixed old/new digests.
4. Append discarded/recovered-response history and test callback-before/during/after-commit, duplicate/out-of-order events, worker death and multiple subjects.
5. Re-run approval/eligibility tests to prove stale results cannot populate current passing checks and that fresh authenticated rereads recover normally.

No implementation fix was made in this audit, preserving the requested implementation-review boundary. Existing safety gates and absent provider access remain in place.

## Authorized external validation prerequisites

Active **API and worker** metadata both show sandbox mode, provider-config path unset and provider-config file absent. Preflight reports zero provider network calls. Actual runtime database count: **zero passing checks with source PROVIDER_SANDBOX**.

### Cashfree SecureID

Required: authorized **SecureID** sandbox account (not merely payment-gateway credentials); sandbox client ID/secret; entitled PAN/GST/CIN/Udyam/bank and any selected identity/media products; confirmation of the account-active public-key-signature or IP-whitelist 2FA mode; approved fictional fixture references and per-tenant disclosure approval.

Use the existing private configuration loader. The operator must provision a read-only configuration mount visible to **both** API and worker, owned by the runtime UID, mode 0600, regular file/no symlink, at most 64 KB. Setting a host filename in an environment variable does not by itself mount it into containers. Secrets must not be committed, pasted into chat or emitted in logs. Start with the documented fixed verification sandbox host and entitled products only.

### Sumsub

Required: authorized `sbx:` token, API signing secret, separate webhook secret, entitled individual/company level names and features, approved fictional document/media templates, explicit identity/biometric consent and authorized tenant/fixture digests.

The provider must be given an approved reachable HTTPS callback endpoint for `/webhooks/verification/sumsub`, on port 443 with valid trusted TLS, and SHA256/SHA512 raw-body HMAC configured. Localhost URLs cannot receive vendor callbacks. Callback timing/retry delivery must be measured against the provider requirements. No public ingress was created or production dashboard setting changed in this audit.

Sumsub documents that sandbox has no real approval algorithms. A genuine authorized sandbox HTTP response verifies integration behavior, not a real person's identity or production merchant eligibility.

### CKYCR

Required: confirmed reporting-entity or authorized-partner eligibility and permitted purpose, current **issued** search/retrieval API contract, required credentials/certificates/network approval, subject consent/authentication requirements, approved test data and certification access. Local consent storage is not authorization to query the registry.

No current authorized contract is available. The public operating-guidelines PDF could not be fetched by the research tool during this audit; prior public guidance must not be treated as the current private API contract. No retrieval protocol or successful CKYCR response is invented.

## Validation sequence once prerequisites are genuinely available

Access alone is insufficient for sign-off: resolve M1 first. Then use the existing workflow, not a second onboarding implementation.

1. Verify private mount/permissions, sandbox token/environment, entitled products/levels, tenant and fixture allowlists. Run preflight; configuration still is not connectivity evidence.
2. Create fictional applications covering the supported legal structures and scoped associated persons. Save/upload evidence, record provider-specific consent and separate explicit biometric/media consent, then submit to freeze application/evidence bindings.
3. Execute entitled Cashfree checks; record actual references, sanitized outcomes and response digests. Verify negative/mismatch/unsupported/inactive cases against the account's official fixtures. For pending/unknown results, use documented safe inquiries; never repeat uncertain POSTs blindly.
4. Complete actual provider-hosted Sumsub capture using approved templates. Fetch authenticated data/status/steps/screening evidence; validate associated-party reconciliation. Do not treat overall GREEN or a manual `testMode` callback as sufficient evidence.
5. Deliver genuine signed sandbox callbacks through approved HTTPS ingress. Validate raw bytes/signature, tenant/applicant/submission binding, replay conflicts, duplicates, late/out-of-order delivery and the M1 in-flight race regression.
6. Verify consent withdrawal/expiry, evidence replacement, status refresh, provider access denial/429/5xx, interrupted requests, worker restart/lease expiry and retry exhaustion. Where the provider cannot inject a failure, label a local fault-injection test separately from a vendor-observed failure.
7. Independently review and decide. Prove missing/failed/unknown/unavailable mandatory checks cannot be approved; verify all legacy holds remain enforced until fresh authorized evidence and independent reapproval qualify.
8. Preserve sanitized request/reference/digest/attempt/callback/decision evidence for each journey. Re-audit the final state before claiming **externally sandbox-verified**. CKYCR journeys can start only against its issued authorized contract.

## Fresh test and validation results

| Validation | Result |
|---|---|
| Unit | **155 passed** — `/private/tmp/kyc-independent-unit.log` |
| Complete API/DB integration | **124 passed** — `/private/tmp/kyc-independent-integration.log` |
| Console backend | **163 passed** — `/private/tmp/kyc-independent-bff.log` |
| Frontend | **128 passed** — `/private/tmp/kyc-independent-frontend.log` |
| Existing regression suite total | **570 passed**, serial execution |
| Additional adversarial audit probe | Reproduced M1; verified approval and eligibility rejection; not included in the 570 count |
| Existing-fixture browser audit | Passed reviewer masking, history category/search through actual proxy, mobile layout and no browser exceptions; zero business mutations |
| Provider-blocker browser audit | Passed desktop/mobile; no provider calls |
| API/worker compilation, frontend/backend builds and type checks | Passed |
| Core/frontend/backend lint, import boundaries and diff whitespace | Passed |
| Build warning | Existing frontend chunk >500 kB; not hidden or a failed build |
| Genuine authorized vendor sandbox journeys | **Not executed: access unavailable and M1 unresolved** |
| Production readiness/live payments | **Not established / disabled** |

Browser artifacts: `.sandbox/validation/kyc-independent-browser.json`, `kyc-independent-history.png`, and `.sandbox/verification-provider-access/result.json`. Provider preflight: `/private/tmp/kyc-independent-preflight.json` (exit 2 means prerequisites unresolved).

## Current official references checked

- [Cashfree Udyam API](https://www.cashfree.com/docs/api-reference/vrs/v2/udyam/verify-udyam): verification sandbox host and credential headers. This does not establish account entitlement.
- [Sumsub API authentication](https://docs.sumsub.com/reference/authentication): token, HTTPS and timestamp/method/path/body request signature.
- [Sumsub webhook manager](https://docs.sumsub.com/docs/webhook-manager): raw-body signature validation, manual test events and HTTPS/callback delivery requirements.
- [Sumsub sandbox limits](https://docs.sumsub.com/docs/test-in-sandbox): no real approval algorithms; provider templates/presets are integration test tools.

**Sign-off:** local controls are verified within the stated limits. Preserve the implementation and historical records. Keep external verification unconfigured and live payments disabled while M1 and the external access/validation dependencies remain unresolved. Do not describe this as production-ready KYC.
