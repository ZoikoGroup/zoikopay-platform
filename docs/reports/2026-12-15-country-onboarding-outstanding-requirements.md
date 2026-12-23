# Country-specific KYC/KYB onboarding: status and outstanding requirements

- Date: 2026-12-15
- Scope: console merchant onboarding (`backend/src/onboarding/`, `frontend/src/pages/MerchantOnboarding.tsx`)
- Status: **COMPLETE & LOCKED for the local development scope (owner approval, 2026-12-15).** No further changes
  to this module without explicit approval. **Not production-ready. Not compliance-approved.** Section 3 items are
  production blockers.
- Production gate: the onboarding repository, verification runtime and provider callback are created only when
  `config.production` is false (`backend/src/app.ts:76-78, 113`). Nothing here runs in production.
- Changes are uncommitted and not pushed. A local backup is listed at the end.

## 1. What was built

| Area | India (submission) | US, UK, Canada (draft collection) | Other countries |
|---|---|---|---|
| Tax ID | PAN; GSTIN when GST applies | EIN / UTR (10 or 13 digits) / BN (9 digits) | Generic tax reference, free text |
| Registration ID | CIN (company), LLPIN (LLP), firm/trust registration, Udyam or shop licence (sole proprietor) | US state file number; UK Companies House CRN (company, LLP); CA corporation number | Generic, free text |
| Identity | Passport, driving licence, voter ID, masked Aadhaar (last 4 digits only), other OVD; personal PAN | Passport, driving licence, other; US SSN or ITIN, last 4 digits only | Passport, other |
| Bank | Account (6–20 digits) and IFSC | ABA + 4–17 digits; sort code + 8 digits; institution + transit + 7–12 digits | Not configured |
| Documents | Business-type-specific names (for example "Certificate of incorporation (CIN)") | EIN letter (CP 575 or 147C), HMRC UTR letter, CRA BN confirmation, registration document | None (draft only) |
| Submission | Allowed (except LLC structures) | Refused: draft only | Refused: draft only |

Behaviour:
- Changing the business country asks for confirmation, clears jurisdiction-bound details (PAN, GSTIN, IFSC,
  other routing codes and tax IDs, identity types not accepted for the residence, SSN outside the US) and
  stale address, account and registration values. The server applies the same cleanup on save.
- On a country change every document becomes inactive (kept in history). Inactive documents cannot be reused,
  are not reactivated by switching back, and do not count for submission or approval.
- Changing the identity document type clears the ID number.
- Drafts saved before a format rule existed stay openable and saveable while the outdated value is unchanged.
  The value is listed as an issue and submission is refused until it is corrected.
- Submission is not verification: the application becomes VERIFICATION_PENDING, provider checks show
  NOT_CONNECTED, approval needs passed provider checks and an independent reviewer, and payment capabilities
  stay restricted even after approval.

## 2. Check against official sources (2026-12-15)

| Rule in code | Source | Result |
|---|---|---|
| Masked Aadhaar as OVD; Aadhaar number redacted before storage | RBI KYC Master Direction (updated 14 Aug 2025); UIDAI masked-Aadhaar FAQ | Confirmed. Only the last 4 digits are collected. **Uploaded images are not technically checked (see 3.1).** |
| CIN: 21 characters, L/U + NIC + state + year + type + number | MCA format as published by banks and registrars | Confirmed |
| LLPIN: `AAA-1234` | Secondary sources only | **Unverified against an MCA primary source** |
| Indian passport: 1 letter + 7 digits | No primary source retrieved | **Unverified against a primary source** |
| Voter ID (EPIC) | Legacy state formats exist | Format check removed so valid older cards are not rejected |
| UK CRN: 8 digits or 2 letters + 6 digits | Companies House | **Corrected**: also accepts `R` + 7 digits (older Northern Ireland numbers) |
| UK UTR | HMRC design patterns ("10 or 13 digits") | **Corrected**: accepts 10 or 13 digits |
| UK account number: 8 digits | Pay.UK / HMRC bank details guide (7-digit numbers padded with a leading 0) | Confirmed; message now mentions the leading 0 |
| US EIN letter CP 575 or 147C | IRS | Confirmed |
| Canada BN: 9 digits | CRA | Confirmed |

Format checks are not verification. None of these values is checked against an issuing authority or provider.

## 3. Outstanding before production (blocking)

### 3.1 Unmasked Aadhaar in uploaded documents (production blocker)
Today the only safeguard is the uploader's confirmation and help text. That is not a technical control. Before
production, one of these must be in place and approved by Compliance and Security:
1. Use the provider's Aadhaar flow (offline e-KYC XML / DigiLocker / provider-hosted capture), so Zoiko Pay never
   receives an Aadhaar image; or
2. Automated masking: OCR detects a 12-digit Aadhaar number and redacts the first 8 digits before the file is
   stored, with failure keeping the file in quarantine; or
3. Quarantine every AADHAAR upload until a trained reviewer confirms or applies masking, with an audit record.

Also required: no Aadhaar number in logs, retention and deletion rules for Aadhaar-bearing files, and
confirmation of Zoiko Pay's status under the Aadhaar Act and Regulations (whether it may handle Aadhaar at all).

### 3.2 Compliance decisions
- Confirm which RBI direction applies to Zoiko Pay's entity type. One secondary source reports the 2016 KYC
  Master Direction was consolidated into entity-specific directions on 28 Nov 2025; not confirmed from RBI.
- Confirm LLPIN and Indian passport formats from primary sources.
- India document set per entity (CIN/LLPIN certificate, governing document, ownership, signatory authority,
  PAN, two business proofs for sole proprietors) needs Compliance sign-off against the applicable direction.
- US: FinCEN BOI reporting was narrowed (final rule 11 Aug 2026) and FinCEN granted CDD exceptive relief
  (2026); the CDD 25% ownership threshold text in `countryConfig.ts` needs Compliance review.
- UK: 2025 amendments to the Money Laundering Regulations 2017; ownership and PSC rules need approved local policy.
- Canada: FINTRAC beneficial ownership policy needed.
- No country other than India may move beyond draft until its policy is approved (current behaviour).

### 3.3 Verification-provider requirements
- No provider is connected for real checks. Sumsub runs as a sandbox hosted flow; Cashfree and CKYCR are not wired.
- Provider document-type mapping (PAN, Aadhaar, passport, voter ID, driving licence, CIN/LLPIN, EIN, UTR, BN)
  must be agreed with each authorised provider and tested.
- Provider contracts, data processing terms and data residency (India data in India) are not in place.
- Malware scanning (ClamAV) is not provisioned locally; uploads stay quarantined without it.

## 4. Test results (local, 2026-12-15)

| Project | Lint | Typecheck | Tests | Build |
|---|---|---|---|---|
| Backend | Pass | Pass | 411 passed | Pass |
| Frontend | Pass | Pass | 216 passed | Pass |

A Super Admin navigation test (`frontend/src/navigation/navigation.test.tsx`) occasionally exceeds its 1-second
wait when the whole suite runs under load. It is unrelated to onboarding, unchanged by request, and passes on rerun.

## 5. Local backup
`/Users/kailanaresh/Desktop/Zoiko_pay/backups/country-onboarding-2026-12-15/` (see its `MANIFEST.txt`).
