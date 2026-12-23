# Aadhaar security remediation plan (B9, B10)

Status: **proposal for approval**. Nothing in this plan has been executed. No record, database row or backup has been deleted, changed or moved. Steps marked *needs approval* wait for the named approver.

## 1. What is already in place (Phase 4, local TEST)

- New Aadhaar card uploads are refused in the UI and API (types `AADHAAR`, `DIGILOCKER_AADHAAR`).
- Full Aadhaar numbers are refused in four places:
  - India-relevant profile text
  - file names
  - PDF text layers
  - provider responses
- Legacy Aadhaar images:
  - can't be previewed, reused or counted as evidence
  - block approval while active
  - are withdrawn, with their content erased from the **live** record, on the owner's next change (audited count `aadhaarImagesErased`)

## 2. B9: where historical copies can still exist

Found by reading the code and schema (`backend/src/onboarding/repository.ts`, `backend/sql/sandbox/0001_onboarding_sandbox.sql`):

| Location | Contents | Current controls | Gap |
|---|---|---|---|
| `onboarding.applications.cipher` | Current application, AES-256-GCM, tenant-bound AAD | RLS; the runtime role is not superuser and has no BYPASSRLS | An application the owner never changes again (submitted, under review, approved) keeps an active legacy image |
| `onboarding.commands.response_cipher` | A **full encrypted snapshot per command** (idempotency cache), including document content | RLS; triggers make it append-only (no UPDATE, DELETE or TRUNCATE) | Every snapshot taken before the safeguard still contains the image. There is no retention or expiry |
| `onboarding.audit.detail` | Event metadata (ids, counts, reasons) | Append-only triggers | Not expected to hold content; to be confirmed by the inventory (step 3.1) |
| Database backups, WAL, point-in-time recovery | Copies of all of the above | Operator-managed | A restore brings old images back |
| `Zoiko_pay/backups/*` (local) | Source code and reports only | — | No application data, by inspection |
| Logs | The service logs no document content or request bodies | pino redaction; fixed-phrase errors | To be confirmed by a log search during the inventory |
| Legacy `OnboardingStore` (in-memory TEST) | No identity documents (per code comment and fields) | — | None |

## 3. B9 remediation steps

### 3.1 Inventory (read-only) — *needs approval: Owner + Compliance*

- An offline job in an isolated environment holds the onboarding key only in memory.
- It decrypts each row of `applications` and `commands` in turn and flags:
  - documents of type `AADHAAR`
  - any document whose PDF text contains a checksum-valid full Aadhaar number (`containsFullAadhaar`)
- Output: row identifiers, document ids, counts and hashes only. Never content, names or numbers.
- Two people run it (operator + Compliance witness). The run itself is written to an approved audit log.

### 3.2 Quarantine and access restriction — *needs approval: Owner + Compliance + DBA*

- **Live records:** a reviewer-triggered, audited `quarantine_aadhaar` command withdraws and erases flagged images in any state. It clears checks and the binding, and sends the application back for corrected evidence. This changes submitted applications, which is why it is not enabled yet.
- **Command snapshots:**
  - A forward-only migration adds `onboarding.quarantine` (separate table, separate key held under dual control).
  - It also adds a narrowly scoped, audited redaction procedure. For each flagged `commands` row, the procedure:
    1. copies the encrypted snapshot into quarantine
    2. replaces `response_cipher` with a redacted snapshot that has the same idempotency semantics and no image
    3. records an audit event
  - The append-only trigger gets one exception: a dedicated `zp_redactor` role, used only through that procedure. The runtime role is unchanged.
- **Access:**
  - The runtime role gets no grant on `onboarding.quarantine`.
  - Reading quarantine needs a break-glass role, two approvers and an audit entry.
  - Preview stays blocked in the application.
- **Restores:** the restore runbook must re-run 3.1 and 3.2 before a restored database serves traffic.

### 3.3 Retention and deletion — *needs approval: Legal + Compliance (policy), then Owner (execution)*

- **Policy questions to settle first:**
  - PMLA record-keeping retention period and trigger
  - UIDAI and RBI requirements to redact or mask Aadhaar numbers in stored copies
  - DPDP erasure duties
  - The likely reconciliation: keep the KYC record but with the Aadhaar number masked; do not keep the raw image.
- **Idempotency cache:** set a retention window (for example 7 days; to be decided) and purge older `commands` rows with the same audited role. That way, new snapshots stop becoming long-term copies.
- **Deletion of quarantined images:**
  - Only after the policy is approved.
  - Done by crypto-shredding (destroying the quarantine key) or by audited DELETE under dual approval.
  - Produces a deletion certificate (ids, counts, time, approvers).
- **Backups:** old backups expire under the approved backup retention. They are never edited in place. Until they expire, restores follow the runbook rule in 3.2.

## 4. B10: detecting unmasked Aadhaar in uploaded images

The remaining risk is an Aadhaar card uploaded under another document type, for example a government address proof or a utility bill. Options:

| Option | How | Data leaves our boundary? | Confirmed? | Notes |
|---|---|---|---|---|
| A. Local OCR in the scan step (recommended first) | Run OCR (for example Tesseract, on our own servers) beside the malware `scanner`. Apply the existing Verhoeff detector to the text. Optionally detect the Aadhaar secure QR. Result `QUARANTINED` blocks the document like `INFECTED` | No | Technique only; accuracy must be measured on fictional samples | Fail-closed: if OCR is unavailable, the status is `UNAVAILABLE` and submission stays blocked (same as the scanner today) |
| B. Cashfree `POST /aadhaar-masking` | Documented in the Cashfree Secure ID OpenAPI: masks the first 8 digits and disables QR codes; returns `image_link`. Accepts JPEG, JPG, PNG and PDF | Yes, to Cashfree | Endpoint documented; entitlement, retention and location **unconfirmed** (B6) | Masks rather than detects. It needs a decision on whether masked Aadhaar copies are acceptable evidence at all (D3 currently blocks them) |
| C. Cashfree `POST /bharat-ocr` (Smart OCR) | Documented: extraction, "image quality checks, fraud detection"; `document_type` includes `AADHAAR` | Yes | Documented; whether it **classifies** an unlabelled image is not stated, so it is not usable as a detector | Not recommended for detection |
| D. Third-party India-hosted OCR or forgery services | See the India provider assessment | Yes | Per provider | Needs a contract and a data-processing review |

Recommended sequence:

1. Option A, behind a configuration flag, off by default.
2. Measure false positives and false negatives on fictional samples only.
3. Compliance reviews the results.
4. Enable it in TEST.
5. Consider B only if the owner decides masked Aadhaar copies may be stored.

## 5. What stays blocked until approval

- No deletion, redaction, quarantine migration, inventory run or OCR rollout without the approvals named above.
- B9 and B10 stay **OPEN** in the production-blocker register.
