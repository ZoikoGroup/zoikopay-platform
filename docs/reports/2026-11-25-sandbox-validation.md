# Sandbox validation — 2026-11-25

The existing local sandbox was started without deleting data. Both merchant test-key sets were verified/reused; raw secrets were not printed. The payment/refund/finance demo and worker crash-recovery test passed. Seven unit/property tests and 22 isolated integration tests passed.

The repeatable `pnpm sandbox:audit` command checks every saved transaction in a consistent read-only database snapshot. It records only transaction metadata and counts, never credentials or raw provider payloads. Its private per-transaction report is `.sandbox/transaction-audit.json`.

Final local snapshot:

| Item | Result |
| --- | --- |
| Stored intents | 13, including two read-only tenant-isolation fixtures |
| Successful simulated payments | 11 |
| Successful refunds | 4 |
| Captured total | USD 539.00 |
| Refunded total | USD 60.00 |
| Payments with synthetic bank evidence matched | 11 |
| Unsettled captured payments | 0 |
| Balanced draft journals | 25 |
| Independently approved and acknowledged CoreX stub exports | 5 |
| Active merchant key records | 2, each with secret and publishable test keys |

All 13 audit checks passed: no duplicate charge operations, invalid refund totals, inconsistent payment totals, unsupported final outcomes, provider mismatches, unbalanced journals, missing economic journals, duplicate journal effects, incorrect export approval/acknowledgement, cross-tenant operation links or invalid key hashes.

No pending/authentication payments, review items, reconciliation exceptions, unpublished events, unprocessed authenticated provider events or failed merchant webhook deliveries remained in this snapshot. The latest recovery-test capture was matched to synthetic settlement and bank files before the final audit.

This verifies the local SIM-only environment. Bank evidence and accounting remain synthetic/DRAFT_SANDBOX; no real money was processed. The existing dashboard connection and real provider integration are separate work.
