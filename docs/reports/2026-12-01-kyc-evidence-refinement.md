# KYC/KYB evidence refinement — 1 December 2026

Implemented in the existing persisted KYC workflow. No live providers were contacted, no services purchased and live payments remain disabled.

## Changes

- Added the India sandbox evidence policy IN_EVIDENCE_1. Existing entity/ownership/risk requirements now expose accepted evidence types, jurisdiction, contextual guidance, date rules and compatible reuse candidates. GST and EDD remain conditional. Unsupported jurisdictions fail closed; this release does not enable unresearched foreign-country policies.
- Added migration 0026 with original-evidence links, document type, issue date, printed expiry, policy version and validity basis. Original content and audit history are preserved. Links are tenant-bound foreign keys; sources are restricted to the same application.
- Added the authenticated, idempotent reuse_document API and console proxy route. Compatible proprietor PAN and exact matching address evidence can be linked across requirements. Corporate PAN-to-person reuse, mismatches, unrelated categories, reuse chains, rejected/flagged/expired originals and cross-tenant sources are rejected.
- Each linked requirement has its own document record and frozen scan job. No security result, field attestation, provider result or approval is inherited. Concurrent identical reuse requests create one linked record. Source replacement supersedes dependent links, including when replacing with the same bytes. Submission revalidates active source relationships and current profile compatibility.
- Unlinked duplicate bytes are rejected with a clear recovery message; filename changes cannot bypass content checking. Existing duplicate findings are retained for review/replacement, not silently erased.
- Replaced user-facing quarantine wording with explicit upload, waiting/running checks, completion, attention, failure, replacement and validity-ended statuses. Internal quarantine remains fail-closed.
- Added per-document date/type controls. PAN and registration have policy review deadlines rather than invented printed expiry. Statements/utility bills need recent issue dates; cancelled cheques do not. Passport/driving-licence identity evidence requires printed expiry. Supplied dates are declarations; authenticity is not inferred.
- Normal generic-date legacy uploads require refresh under the new policy before submission, approval or payment eligibility. Existing originals remain available in history. Explicit synthetic evidence retains labelled test validity.
- Fixed nondeterministic job display ordering by ordering equal-time jobs by ID as well as creation time.
- Preserved source labels, provider-access blockers, maker-checker, independent approval, immutable submissions and sandbox-only eligibility.

## Automated validation

| Suite | Result |
|---|---:|
| Pilot unit/property/contract/policy tests | 135 passed |
| API/database/payment/KYC integration tests | 108 passed |
| Frontend tests | 119 passed |
| Console backend tests | 162 passed |
| Total | **524 passed** |

API/worker and console type checks, frontend/backend builds, lint, generated contracts, module boundaries and whitespace checks passed.

The new policy tests cover all six supported entity types, unsupported jurisdiction denial, proprietor reuse versus corporate misuse, date parsing, future/stale/expired evidence, statement freshness, cheque validity, identity printed expiry, review caps and explicitly simulated validity.

Persisted tests cover concurrent idempotency, tenant/role restrictions, independent scanning of both original and linked requirements, duplicate rejection, disallowed reuse chains, source replacement propagation and independent approval. Existing failure, recovery, provider consent, payment, ledger and webhook regressions remain in the full suite.

The frontend tests cover readable processing states, reuse commands, document-specific date/type inputs and the absence of a generic expiry control for normal evidence.

## Operational scope

Only India is enabled. No document policy is represented as regulatory approval or proof of actual authenticity. Real provider verification is still blocked by unavailable authorized provider credentials and product access. Dates/metadata and OCR cannot substitute for authoritative checks. All browser approvals use clearly fictional local simulation.

See [Evidence policy and workflow](../pilot/KYC_EVIDENCE_POLICY.md) for API, validity rules and reproduction commands. Browser and post-migration evidence follows.


## Post-migration checks

Migration 0026 applied successfully to the local sandbox, preserving existing volumes and evidence. API, worker and dependencies are healthy.

- Compatible PAN browser journey passed: one original linked to the second requirement, no inherited scan/approval before submission, independent recommendation/checker approval, persisted reload and mobile layout. Evidence: .sandbox/kyc-evidence-reuse/result.json.
- Enhanced due diligence browser regression passed with conditional evidence and independent compliance approval. Evidence: .sandbox/kyc-browser-edd/result.json.
- Normal-format metadata browser check passed: required dates gate file selection; an old statement was rejected by the backend; switching to a cancelled cheque cleared unrelated dates; the resulting upload has no invented issue/printed-expiry date and remains DRAFT with zero verification jobs. Evidence: .sandbox/kyc-validity/result.json.
- The final UI distinguishes evidence uploaded from security checks complete.
- Read-only accounting audit passed with no nonzero integrity checks. Evidence: .sandbox/transaction-audit.json.

No browser test authenticated a real merchant identity, sent an external verification request or enabled live payments. Test-only approvals remain clearly labelled.

## Additional failure-case hardening

A follow-up review found a synthetic-date boundary: an explicitly requested simulated review deadline could be later than a supplied printed expiry. The validity function now caps the final result after all review-date inputs, keeping synthetic and normal evidence consistent with the database constraint.

Additional persisted coverage checks:
- A stale-version reuse command is rejected before a link is created.
- Both original and linked evidence independently fail a labelled synthetic malware scenario.
- Failed source/link checks prevent approval and simulator payment eligibility.
- Rejected originals cannot be reused again during remediation.

The malware fixture is explicitly simulated; it is not an external authenticity result or a claim that a live provider ran. Existing independent scanning and approval rules remain unchanged.


Follow-up validation: 135 pilot unit tests and all 108 integration tests passed. The focused KYC rerun passed all 45 cases after the stale-version assertion was added. The unchanged frontend/console suites remain 119 and 162, respectively, for 524 automated tests across these suites. Type checks, lint, boundaries and whitespace checks passed. Runtime image rebuild includes the expiry cap; no new database migration is required.
