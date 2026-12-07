# KYC sandbox runtime resume — 2 December 2026

Completed the runtime confirmation left interrupted on 1 December.

- The sandbox containers were stopped; existing database, private-key and signature volumes were present.
- Started the services using those existing volumes. No volumes were deleted or replaced.
- Started the missing frontend; preserved the already running console backend.
- API, worker, simulator, identity server, frontend and console are healthy.
- Invoked the pure validity function inside the running API image and confirmed a synthetic requested review date cannot exceed a supplied printed expiry.
- Re-ran all 135 pilot unit tests: passed.
- Re-ran the browser evidence-reuse journey: passed, including compatible PAN linkage, no inherited checks before submission, independent review/approval, persisted reload and mobile layout. Only a fictional simulator merchant was created.
- Re-ran the read-only financial audit: passed, with 49 journals and no nonzero integrity checks.

Evidence: .sandbox/validation/2026-12-02-kyc-runtime.json and .sandbox/kyc-evidence-reuse/result.json.

The earlier full-suite result of 524 tests remains historical; today's rerun covers the 135 unit tests, browser journey and runtime/financial checks listed above. No backend feature or database-policy change was necessary to resume the stopped runtime. Real verification still requires authorized provider access, unsupported jurisdictions remain blocked, and live payments remain disabled.
