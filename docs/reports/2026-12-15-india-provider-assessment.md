# India verification coverage: provider and regulatory assessment

- **Date:** 2026-12-15 (local TEST scope)
- **Status:** assessment only. **Nothing here is integrated, enabled or simulated.** Every India check named below stays NOT COVERED or NOT CONFIGURED in code until the owner and Compliance choose a provider and the account is entitled.
- **Closes nothing:** blockers B3, B4, B5, B8, B9, B10, B15, B17 and B21 stay OPEN (see the blocker register).
- **Method:** read-only web research on official regulator pages and vendors' own public pages and documentation. No credentials or customer data were sent anywhere. The full source notes, with a URL for every fact, are kept with the local backup (`india_provider_research.md`).
- **Marks:** **CONFIRMED** = seen on the official or vendor page at the cited URL. **UNCONFIRMED** = only a search snippet, a secondary source, a login-walled page, or not found. Vendor marketing is not contractual entitlement; every vendor fact must be confirmed in writing before use.

---

## 1. Regulatory baseline (what the checks must satisfy)

| Topic | Requirement | Source | Mark |
|---|---|---|---|
| Operative KYC instrument for a PA | The PA Master Direction (RBI/DPSS/2025-26/141, 15 Sep 2025, updated 11 Nov 2026) para 4(k) defines "MD on KYC" as the **RBI (Commercial Banks – KYC) Directions, 2025** (DOR.AML.REC.No.88/14.01.002/2025-26, 28 Nov 2025). Merchant CDD follows those Directions, not the 2016 KYC MD. | rbi.org.in MasDirections id=12896 and id=13141 | CONFIRMED (explicit repeal of the 2016 MD seen in a snippet only: UNCONFIRMED) |
| Merchant CDD (PA MD para 13) | (a) CDD per MD on KYC and CKYCR retrieval with consent; (b) small-merchant simplified route (turnover ≤ ₹40 lakh or export ≤ ₹5 lakh): PAN verification, contact-point verification, certified OVD of the proprietor; (c) **background and antecedent check of the merchant**; (g) settlement only to the merchant's own validated account; (h) monitoring against business profile; (i) non-bank PAs register with FIU-IND; (j) existing merchants compliant within one year, new onboarding from 1 Jan 2026. | id=12896 | CONFIRMED |
| Sanctions lists | KYC Directions para 17(9) system check; para 56 UNSC ISIL/Al-Qaida and Taliban lists and the 2007 UNSC Order schedules, **verified daily**; para 56(3)-(4) and UAPA s.51A (Order of 2 Feb 2021) reporting to FIU-IND/MHA; para 57 WMD Act s.12A (Order of 1 Sep 2023); para 58 UNSCR 1718 (DPRK) daily; para 59 other UNSCRs and **UAPA First and Fourth Schedules**. | id=13141 | CONFIRMED |
| OVD list | Para 5(1)(xiv): passport, driving licence, proof of possession of Aadhaar number, Voter ID, NREGA job card, NPR letter. Deemed OVDs for address only: utility bill ≤ 2 months, property tax receipt, pension order, employer allotment letter; current-address OVD within 3 months. | id=13141 | CONFIRMED |
| Aadhaar redaction | KYC Directions para 23 Expl. 1 and 27(2)(vii): Aadhaar number redacted or blacked out where authentication is not required. Aadhaar (Authentication and Offline Verification) Regulations 2021, reg 14(1)(mb): **mask the first 8 digits** before storing physical copies. Aadhaar (Sharing of Information) Regulations 2016, reg 6(3)-(5): no public records with unredacted numbers; no retention longer than necessary. | id=13141; uidai.gov.in regulation PDFs | CONFIRMED |
| Aadhaar Data Vault | UIDAI Circular 14 of 2025 (4 Nov 2025) supersedes the 2017 ADV circular: full Aadhaar numbers only in an isolated vault, AES-256, HSM FIPS 140-2 L3, reference key not a hash. Applies to requesting entities (AUA/KUA and sub-entities). **Whether it applies to a non-RE PA that holds only masked copies is not stated.** | uidai.gov.in Circular-No.14_of-2025.pdf, ADV FAQ 03.11.2025 | CONFIRMED (applicability gap) |
| Record retention | PMLA s.12(3): transaction records 5 years from transaction; s.12(4): identity records 5 years after the relationship ends or the account closes, whichever is later. KYC Directions para 50 matches. PML Rules rule 6 is omitted. | fiuindia.gov.in | CONFIRMED |
| DPDP Rules 2025 | G.S.R. 846(E), 13 Nov 2025. Rules 3, 5–16, 22, 23 (notice, security, breach, retention/erasure, rights) in force **~13 May 2027**; consent-manager rule 4 in force ~13 Nov 2026. Breach: notify principals and the Board without delay, detailed report within 72 h (rule 7). Logs retained one year (rules 6(1)(e), 8(3)). Laws such as PMLA override erasure. | meity.gov.in gazette PDF | CONFIRMED (reported 2026 changes to the timeline: UNCONFIRMED) |

**Consequences for this codebase (no code change made):**
- Sanctions screening for India must cover the UNSC lists and the MHA UAPA First and Fourth Schedules **daily**, with ongoing monitoring, not only at onboarding. That is a provider requirement for B3.
- The existing Aadhaar design (no card images, DigiLocker only, last-4 matching, full numbers refused) is consistent with the masking rules. Legacy images (B9) conflict with reg 14(1)(mb) and reg 6(5) and must go through the remediation plan.
- The retention schedule for B9/B15 must reconcile PMLA's 5-year minimum with Aadhaar "no longer than necessary" and the DPDP rules once in force.

---

## 2. Cashfree Secure ID (D2 India TEST provider): what the public OpenAPI documents

From Cashfree's public Secure ID OpenAPI (vrsv2), read earlier this session. **Integrated in code (NOT CONFIGURED):** `/pan`, `/gstin`, `/cin`, `/bank-account/sync`, `/digilocker` (+ status and `/digilocker/document/AADHAAR`).

**Documented but not integrated** (entitlement unconfirmed; would each need owner approval):

| Need | Cashfree endpoint | Fit |
|---|---|---|
| Sanctions / PEP / adverse media | **None documented** | Gap. Cashfree cannot close B3. |
| Document authenticity | `/bharat-ocr` (Smart OCR: PAN, AADHAAR, DL, VOTER_ID, PASSPORT, VEHICLE_RC, CANCELLED_CHEQUE, INVOICE; "fraud detection"; `do_verification` for PAN and DL) | Partial. "Fraud detection" is not specified as tamper or forgery detection. Not enough alone for DOCUMENT_AUTHENTICITY. |
| Aadhaar masking (B10) | `/aadhaar-masking` (masks first 8 digits, disables QR, returns `image_link`) | Option B in the remediation plan. Sends the image to a third party; needs DPA terms. |
| Identity other than Aadhaar (B21) | `/passport` (Indian passports only), `/driving-license`, `/voter-id`, `/face-match`, `/face-liveness`, `/vkyc` | Documented. Would let IDENTITY pass for people without DigiLocker. |
| Address | `/reverse-geocoding`, `/name-match`; DigiLocker address | Supporting signals only. No contact-point or physical address verification product documented. |
| Business registration | `/cin`, `/pan-cin`, `/gstin/advance`, `/udyam`, `/pan-udyam`, `/fssai` | **No LLPIN endpoint**, no partnership-firm, trust or Shop & Establishment endpoint. Udyam can support sole proprietors and partnerships registered as MSMEs. |
| Offline Aadhaar | `/offline-aadhaar/*` | Documented as discontinued. Not used. |

---

## 3. Sanctions, PEP and adverse media (B3)

No vendor's official page explicitly names the **MHA UAPA designated individuals and organisations** lists (UAPA First and Fourth Schedules), which KYC Directions para 59 requires. That must be asked in writing of any candidate.

| Vendor | Product | Lists named (official page) | India hosting | Public API docs | Sandbox | Mark |
|---|---|---|---|---|---|---|
| TrackWizz (TSS) | Screening, with integrated external adverse media | UAPA, UNSC, OFAC; RBI, IRDA, SEBI debarred, NHB feeds | On-premise or cloud (location not stated) | API document linked | Yes ("Sandbox A64", IP whitelist) | CONFIRMED |
| HyperVerge | AML Screening + ongoing monitoring | UNSC, OFAC, Interpol, IRDAI, FIU; daily UAPA updates | Not stated (India region in a login-walled snippet) | Login only | Not found | CONFIRMED (lists) |
| Signzy | AML Screening (PEP, sanctions, adverse media) | Not named | Regional data residence incl. India | Public docs; no AML page | Pre-production/sandbox (generic) | CONFIRMED |
| Perfios (Karza) | Compliance Check (AML, PEP, UBO) | OFAC, Interpol, UN, COFEPOSA, NIA, AU, UK | India storage optional | Not public | Free sandbox (generic) | CONFIRMED; adverse media absent |
| IDfy | AML API | "150+ incl. OFAC, SDN, UN" | GCP Mumbai (snippet) | Not readable | Trial | UNCONFIRMED |
| Protean eGov | AML and sanctions screening (RISE) | Not named | Not stated | Not linked | Sandbox stated | CONFIRMED (product) |
| LSEG World-Check One | Sanctions, PEP, adverse media | India lists not named | Not stated (Singapore deployment snippet) | Public | Pilot account (not self-serve) | CONFIRMED |
| ComplyAdvantage | Screening | UN tool; India not named | EU/US/APAC only | Public | Sandbox | CONFIRMED (no India region) |
| Dow Jones R&C | — | — | — | — | — | UNCONFIRMED (site blocked) |

**Shortlist for Compliance (not a decision):** TrackWizz and HyperVerge are the only vendors whose official pages name both UNSC and UAPA. Signzy is the only one with a CONFIRMED India data-residence option. A choice needs written confirmation of: MHA UAPA Schedule coverage, daily list updates, ongoing monitoring, India data residency, sandbox access, ISO 27001/SOC 2 reports, and data-processing terms.

---

## 4. Document authenticity (B4)

| Vendor | Capability | Mark |
|---|---|---|
| HyperVerge | Fraud Detection API: physical and digital tampering, photo-on-photo, screen capture, PAN signature | CONFIRMED (product page; docs login-only) |
| IDfy | "PAN Tampering" and "Aadhaar Tampering" in the API catalog; tamper detection with forgery scoring | CONFIRMED (catalog); endpoint docs UNCONFIRMED |
| Signzy | Forgery detection of ID cards (docs index); "authenticity checks" in the US section | UNCONFIRMED for India |
| Perfios | Document tamper checks for bank statements, payslips, tax documents only | CONFIRMED, but not ID documents |
| Cashfree | Smart OCR "fraud detection" | Not specified as tamper detection |

DOCUMENT_AUTHENTICITY is in `NEVER_MANUAL`; it stays NOT COVERED for India.

---

## 5. Address verification (B4)

- RBI accepts OVDs and deemed OVDs (utility bill ≤ 2 months, etc.) as address proof; the simplified small-merchant route requires **contact-point verification (CPV)**.
- **IDfy:** digital address verification first, site audit as fallback (background-verification product); geotagging; DAVe address validation for merchant due diligence. CONFIRMED (knowledge base and use-case pages); no API doc found.
- **Signzy:** consent-based device geolocation via link, compared with the address proof. CONFIRMED.
- **HyperVerge:** geolocation validation (distance between typed address and captured coordinates). CONFIRMED; address match docs login-only.
- **Perfios:** "Address Verification API" by name; Total KYC authenticates utility-bill-type documents. CONFIRMED (name only).
- **Cashfree:** reverse geocoding and DigiLocker address only.

No vendor's documented product was confirmed to perform the CPV that PA MD para 13(b) names. ADDRESS stays NOT COVERED for India.

---

## 6. Business registration beyond company CIN (B5)

| Registration | Cashfree | IDfy | Signzy | HyperVerge | Perfios | Surepass |
|---|---|---|---|---|---|---|
| LLPIN | No | MCA API (CIN/name input; outputs LLP partners) | "Fetch by LLPIN" (index only; 404 now) | LLPIN/CIN master data | No | No |
| Partnership firm (state Registrar of Firms) | No | No | No | No | No | No |
| Trust registration | No | No | No | No | No | No |
| Shop & Establishment | No | Yes (licence no. + state) | No | Certificate OCR | Yes (hub) | Yes |
| Udyam | Yes (`/udyam`, `/pan-udyam`) | Yes | 404 | Yes | Yes | Yes |

- **MCA official source:** mca.gov.in refused automated reads; no official public MCA API was confirmed. data.gov.in has a company master-data API that needs a key; LLP coverage unknown.
- **Conclusion:** no provider covers partnership-firm or trust registration, which supports the owner's B5 decision to make those rows REVIEWER_ONLY in registry v2 (manual review still disabled until Compliance approves a scoped procedure). LLPIN has candidate vendors (HyperVerge confirmed; IDfy partial); if one is approved, the `IN_BUSINESS_LLPIN` supersession could be replaced by a provider route in a registry v3.

---

## 7. Recommendations (for owner and Compliance decision; none executed)

1. **B3:** choose an India-resident AML vendor after written confirmation of MHA UAPA Schedule coverage, daily updates and ongoing monitoring. Until then no Indian application can be approved.
2. **B4:** evaluate HyperVerge or IDfy tamper detection for PAN and OVD images, and a CPV-capable address product. Cashfree Smart OCR alone is not sufficient.
3. **B21:** if Cashfree confirms entitlement, integrate `/passport`, `/driving-license` and `/voter-id` behind the existing gate (provider-only, never manual).
4. **B10:** keep the remediation plan's Option A (local OCR, fail-closed) as first choice; Cashfree `/aadhaar-masking` is Option B and needs DPA terms.
5. **B5:** keep partnership, trust, sole-proprietor and constitution rows REVIEWER_ONLY; reconsider LLPIN once a vendor is approved.
6. **Regulatory references:** update internal policy citations from the 2016 KYC MD to the Commercial Banks KYC Directions 2025; ask Legal to confirm applicability of the Aadhaar Data Vault circular and the DPDP commencement dates.
7. **CKYCR (B17):** PA MD para 13(a) requires CKYCR retrieval during merchant onboarding; the D5 deferral is therefore a production blocker, not an optional item.
