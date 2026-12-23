# Worldwide KYC/KYB onboarding: country configuration summary (2026-12-15)

**Status:** COMPLETE & LOCKED for the current local development scope (owner approval, 2026-12-15). **Not** production-ready, **not** compliance-approved, and **not** verification. Uncommitted; no commit, push or deploy without explicit owner approval.
Full per-country matrix: `2026-12-15-worldwide-onboarding-matrix.csv` (249 rows).

## What every selectable country now gets

All 249 selectable countries share the same flow and step order:

- business type and legal structure
- registration and tax identifiers
- representative identity
- beneficial owners and directors
- identity and business documents
- bank details
- document upload, draft save and resume, and review

What differs by country:

| Tier | Countries | Basis |
|---|---|---|
| `COUNTRY_POLICY` | 4 (IN, US, GB, CA) | Unchanged locked policies from the earlier task |
| `VERIFIED_OVERLAY` | 123 | FATF baseline, plus country values confirmed from official sources (58 researched countries), and/or an IBAN from the SWIFT IBAN Registry |
| `FATF_BASELINE` | 122 | FATF Recommendations 10, 24 and 25 baseline. Fields are free text, with no invented formats |

Totals:

| Item | Count |
|---|---|
| Countries with a tax-ID format check | 42 (incl. India PAN) |
| Countries with a registration-ID format check | 24 |
| IBAN countries (incl. 16 territories using FR/GB/FI IBANs) | 104 |
| Countries offering a national ID card | 53 |
| Countries where submission is enabled | **1 (India, TEST sandbox only)** |

## Submission eligibility

Submission stays India-only. No other country has both:

- an approved local AML/KYB policy (ownership threshold, accepted documents, verification method), and
- an authorised verification provider.

Every other country's provider is `NOT_CONFIGURED`. A submit attempt is refused with "draft saving only", and the tests cover this for all 248 countries. Submission is never treated as verification. Verification, independent approval and payment activation restrictions are unchanged, and the onboarding module is still disabled in production builds.

## How the country values were sourced

Countries are configured in `backend/src/onboarding/countryRegistry.ts`, and each field cites an https source.

- **Tax IDs:** OECD Automatic Exchange of Information TIN country sheets. Where those fell short, national tax authorities (UAE FTA, Egypt ETA, BIR Philippines, NBR Bangladesh, GDT Vietnam).
- **Registers:** national business registers and their ministries.
- **Identity cards:** the issuing interior or identity authorities.
- **Bank routing:** central banks and payment-scheme operators: AusPayNet, Payments NZ, ABS, HKICL, Zengin, KFTC, PBoC, Bank of Thailand, Bangladesh Bank, CBN, BCB, BCRA, CONDUSEF, Banco de la República. Kenya's codes come from the Kenya Bankers Association.
- **IBAN lengths:** an unedited copy of the SWIFT IBAN Registry. swift.com refused automated download, so the copy was cross-checked against two independent builds, and every example passes mod-97. **Re-confirm against swift.com before production.**

Encoding rules:

1. A format pattern is set only where the official source publishes the format and the research rated it high confidence. Otherwise the field shows the official name but accepts free text. Medium-confidence formats are label only (AT, CZ, HU, DE, ES, LI, RO, SG, CN, PH, VN, BD, MY, AE, SA, EG, NG, MX, AR, CL).
2. The national ID card option is offered only where the country issues one. It is not offered for DK, IE, AU, NZ or MX.
3. Every example value must satisfy its own pattern, and tests enforce this.
4. Patterns check shape only. A passing format is never verification.

## Known caveats

- **NG:** FIRS TINs were replaced by a new Tax ID from 1 Jan 2026, and its format is not published. The field is free text.
- **AR:** the CUIT is free text because the OECD sheet lists only the 30/33 prefixes, while 34 is seen in practice.
- **BR:** the CNPJ pattern already accepts the alphanumeric format from July 2026. The branch (agência) length is not officially confirmed, so it is not a separate field.
- **ZA:** no official universal branch-code format was found, so no routing field is shown. The account number is free text.
- **CL:** the CMF bank-code table was unreachable, so no bank-code field is shown.
- **Old OECD sheets:** SA (2018), AE (2021) and AR (still names AFIP) are dated. Re-check before policy approval.
- **NZ:** the full account number (bank-branch-account-suffix) is collected as one field, as IRD publishes it.

## Outstanding before any country beyond India can submit

These are per country and listed in the CSV `outstanding` column:

1. Approved local AML/KYB policy: ownership threshold, accepted documents and verification method.
2. Authorised verification provider and contract.
3. Where the matrix says so, an official entity TIN or register format, or the domestic routing format.
4. A legal check of the current FATF high-risk and monitored jurisdiction lists. These lists are **not** encoded and must be applied by policy.

India's production blockers are unchanged. See `2026-12-15-country-onboarding-outstanding-requirements.md` §3:

- Aadhaar masking safeguard
- RBI direction confirmation
- a real provider

## Tests run (local)

| Project | Lint | Typecheck | Tests | Build |
|---|---|---|---|---|
| Backend | pass | pass | 722 / 722 | pass |
| Frontend | pass | pass | 469 / 469 | pass |

Coverage includes:

- the configuration of all 249 countries
- the journey for all 249 countries: create, save, upload, resume and a refused submit
- the frontend tax and bank fields for all 249 countries
- for each of the 58 researched countries, its examples are accepted, and a malformed value is rejected only where a format is published
- IBAN examples and the 16 territory aliases
- clearing the previous country's data on a country change
