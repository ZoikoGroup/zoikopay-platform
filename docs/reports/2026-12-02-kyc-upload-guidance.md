# Saved-upload guidance fix — 2 December 2026

Read-only metadata inspection of the reported application confirmed DRAFT, version 4, three stored uploads (business address, business bank proof and personal PAN), no submitted version and zero verification jobs. File contents were not opened. The uploads were not lost: five of the eight current requirements remain incomplete, and the existing workflow starts checks only after submission.

Frontend-only changes preserve the backend policy and submission gates:

- A named remaining-document checklist shows saved and outstanding counts and the exact outstanding subjects/types, including eligible reuse hints.
- Draft progress explicitly says scans have not started and begin after submission, rather than suggesting failed security checks.
- The page explains that a blank native file picker only means no replacement is selected; persisted files remain identified by filename.
- Submission feedback explains what remains before the existing disabled button becomes available. No checks are marked passed, no files are automatically reused, and no required evidence is waived.
- Irrelevant generic expiry text is removed from PAN/business evidence guidance; additional business proof gets a clearer description. Backend validity rules are unchanged.
- Non-draft progress no longer incorrectly says “Draft saved”.

Validation: all 130 frontend tests passed, production build and lint passed, and whitespace checks passed. New regressions cover the reported three-of-eight/five-missing state, reuse availability, scan explanation, and enabling submission after all required uploads are present without claiming completed checks. Backend code, migrations, provider connections, live settings and the user's application records were not modified.

Browser evidence: `.sandbox/validation/kyc-upload-guidance.json` and `kyc-upload-guidance.png`, using an existing fictional draft and no business mutations. Existing large frontend chunk warning remains.
