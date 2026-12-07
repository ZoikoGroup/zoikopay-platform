# KYC/KYB upgrade — completed sandbox validation

Date: 1 December 2026 (Asia/Kolkata).

## Completed continuation

Resumed the [30 November implementation](2026-11-30-kyc-verification-center.md), preserved existing application/evidence data, rebuilt the sandbox and finished the checks interrupted on the previous day. No Orders or Disputes functionality was added. No live provider, live verification or real-money execution was enabled.

Confirmed the additive migrations through **0022**. The sandbox `compliance.officer` has the independent `compliance_approver` membership; `risk.analyst` remains a separate compliance reviewer. The merchant maker cannot review its own evidence. Enhanced review requires a compliance approver, while standard operational approval remains limited to its existing scope.

The enhanced browser exercise exposed an ambiguous accessible name on the business-category selector. Its label now identifies the selector explicitly, and a frontend regression test verifies category selection and persistence of enhanced-review information.

Updated the KYC setup guide to remove outdated instructions for a second sandbox username/password. The console identity is delegated automatically. Different reviewers use their own console accounts and must select the same authorized tenant.

## Results

| Check | Actual result |
| --- | --- |
| Backend integration | **83 passed**, five files, including the 22-migration upgrade/preservation test |
| Unit/workflow | **43 passed**, ten files |
| Frontend | **110 passed**, sixteen files |
| Console backend | **161 passed**, eighteen files |
| Total automated tests | **397 passed** |
| API / worker TypeScript | Passed |
| Frontend and console type/build checks | Passed |
| Frontend, console and backend-module lints | Passed |
| Module boundaries / whitespace | Passed |
| Standard browser lifecycle | Passed in isolated local Chrome |
| Enhanced browser lifecycle | Passed in isolated local Chrome |
| Financial integrity audit | Passed; no detected ledger/payment invariant violations |

The existing frontend bundle-size advisory remains; it is not a build failure.

### Real document-processing tools

The actual sandbox image passed all four file-tool checks:

1. Generated fictional PDF: ClamAV clean result and real text extraction.
2. Generated fictional PNG: ClamAV clean result and real OCR.
3. Generated fictional JPEG: ClamAV clean result and real OCR.
4. Harmless standard EICAR marker: detected and blocked by ClamAV.

All three readable file results explicitly retain `authenticity: NOT_ESTABLISHED` and require independent field review. These checks establish the local scanner/extractor boundary, not government-backed authenticity or external identity verification. The earlier scanner failures did not recur in this sequential run. Their precise root cause was not proven; no scan timeout was relaxed and no failure was converted into a pass. Sustained-load scanner capacity remains a production-readiness task.

### Browser verification

Both standard and enhanced runs passed:

- Merchant draft creation and reopening.
- Unsupported-file rejection in the UI and invalid-image rejection by the API.
- Consecutive versioned evidence uploads without stale-version conflicts.
- Explicitly labelled synthetic evidence submission and durable worker completion.
- No merchant upload controls for reviewers.
- Independent review recommendation and final approval.
- Saved approval visible after browser reload.
- Responsive layout at 390 pixels without horizontal page overflow.
- No browser JavaScript exceptions.

The standard case had seven document requirements; the enhanced case had eight, including additional due-diligence evidence. Enhanced approval used `merchant.owner` → `risk.analyst` → `compliance.officer`, all scoped to `ten_northwind`. These are fictional local test identities, not production grants.

The successful browser cases use TEST identifiers and synthetic document artifacts. Real scanner/OCR tests are a separate boundary check. Normal-format identifiers still cannot be externally verified or approved through a mock success.

## Reproduce and inspect

See [Merchant KYC setup](../pilot/MERCHANT_KYC.md) for the current UI flow.

```sh
node scripts/pilot/kyc-browser-smoke.mjs
KYC_BROWSER_EDD=1 node scripts/pilot/kyc-browser-smoke.mjs
```

The browser script uses temporary Playwright tooling and installed local Chrome as described in the implementation report. It creates labelled fictional records, closes its isolated contexts and logs out test sessions. It does not delete existing applications or evidence.

Private local evidence, excluded from Git:

- `.sandbox/kyc-browser/result.json` and desktop/mobile screenshots.
- `.sandbox/kyc-browser-edd/result.json` and desktop/mobile screenshots.
- `.sandbox/validation/2026-12-01/` — regression summaries, browser logs, file-tool output and financial audit output.
- `.sandbox/transaction-audit.json` — read-only financial invariant snapshot.

Older failed-run screenshots may remain beside current browser artifacts for diagnosis; use each `result.json` timestamp and successful log to identify the validated run.

## Remaining boundaries

The implemented India sandbox policy remains an internal, explainable rule set. It is not a certified regulatory policy or calibrated fraud model. External PAN/GST/MCA/bank/identity verification, actual sanctions/PEP screening, domain ownership and website legitimacy, government-backed document authenticity, liveness/video KYC, ownership graph resolution and additional country policies remain unavailable without authorized provider integrations and approved compliance policy.

Website/sanctions/identity adapter entries are explicitly simulations or NOT_CONFIGURED; they do not demonstrate a live connection. Normal identifiers stay unverified. Statistical confidence is not invented. Requested cross-border capabilities are not enabled by approval. Production storage, key rotation/reindexing, sustained-load scanning and ongoing monitoring remain production-readiness work. The fuller limitation inventory is in the implementation report.

## Follow-up: legacy draft upload access

Confirmed a tenant-access gap: the older draft belonged to `ten_demo`, while existing console merchant accounts were scoped to `ten_northwind`. Added a dedicated fictional `sandbox.merchant` account with only ten_demo merchant membership through additive migration 0023 and the console membership directory. Reviewer roles, other tenant grants and existing application/evidence records were not changed.

Fresh console realms import the fixed-subject account from the local realm seed. Existing realms use `scripts/pilot/provision-console-merchant.mjs`, which validates loopback, uses subject-preserving partial import, verifies the subject, and refuses rebinding/password resets. The initial user-create approach generated an unexpected subject; only that newly created, unbound task account was rolled back before verified provisioning. No pre-existing account was deleted or changed.

Read-only browser checks confirmed seven enabled upload controls on the exact legacy draft, with unchanged profile, version and documents. A separate fictional application passed the full ten_demo browser lifecycle. Evidence is `.sandbox/legacy-draft-upload-check.json` and `.sandbox/kyc-browser-demo/result.json`. The read-only UI now names the correct account when the workspace is ten_demo.

Follow-up validation: 84 integration tests (including all 23 migrations), 162 console tests and 111 frontend tests passed. The 43 unchanged unit/workflow tests remain covered by the earlier run. Type checks, builds, lint and whitespace checks passed. Tenant-escape attempts for the dedicated account are denied; Rowan's payment approver remains unable to upload documents.
