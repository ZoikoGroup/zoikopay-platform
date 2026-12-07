# India verification providers and sandbox integration readiness

Historical initial-readiness snapshot. Runtime wiring and consent were subsequently implemented; see [current runtime documentation](../pilot/CASHFREE_SANDBOX.md).

Research date: 1 December 2026. No provider account or credentials are available. No subscription purchased, provider contacted, merchant data transmitted, live configuration changed, or verification represented as genuine success.

## Recommendation and comparison

Recommend **Cashfree SecureID first for the core database checks**, subject to account approval and a written commercial quote. Its public OpenAPI documents sandbox PAN, GSTIN, CIN and bank-account checks. Evaluate **HyperVerge for biometric/document fraud and sanctions**, or **Signzy as a broader single-vendor alternative**. This is a documentation-based fit assessment, not a measured accuracy or cost comparison.

| Provider | Official coverage reviewed | Sandbox/access | Pricing evidence and limitations |
|---|---|---|---|
| Cashfree SecureID | PAN, GST, CIN, bank, identity/DigiLocker, face/liveness, OCR products | Published sandbox endpoints; own account credentials and product entitlement required | PAN page advertises ₹100 free trial credits; bank page advertises signup credits. These are not guaranteed current account entitlements. Pay-per-verification/custom enterprise pricing; no verified complete per-check rate card. |
| Signzy | India identity, KYB, ownership, bank, liveness, AML/PEP products | Official marketplace confirms sandbox availability; access/product scope must be arranged | No numeric price verified from reviewed official pages; obtain itemized quote, minimum spend and retry billing. |
| HyperVerge | Identity, document fraud/quality, face/liveness, database, AML/PEP/adverse media | Pricing page advertises one-month startup sandbox trial and POC access; approval/limits require confirmation | Volume-based tiers; no verified India per-check figures. Avoid assuming all modules included in trial. |
| IDfy | Merchant business/GST and ID checks, address, face/name match, video workflows | Public API documentation exists; sandbox credentials and evaluation terms unconfirmed | Official FAQ describes prepaid credits deducted per completed task; multiple tasks can be billed per journey. Numeric rates require agreed plan. |

No provider's claim to offer KYC APIs makes every use case automatically authorized. Confirm onboarding entity, lawful data sources, consent requirements, permitted identifiers, storage location, retention/deletion, subprocessors, incident terms and screening list freshness. Identity/liveness requires the provider's supported capture/consent journey. OCR or a face match alone does not establish document authenticity. Sanctions matches require adjudication, not automatic rejection on a name hit.

## Code delivered

`modules/control/src/application/verification-sandbox.ts` adds a separate external-adapter boundary without replacing the existing persisted KYC workflow. It prepares documented Cashfree sandbox requests for PAN, GSTIN, CIN and synchronous bank checks. Other requested products explicitly return unavailable.

Controls: fixed HTTPS sandbox host and routes; no redirects; eight-second timeout; bounded 64 KB response; private credential-file loader; explicit tenant allowlist; provider/purpose/actor/time-bound test-data consent; required authorized fixture policy; awaited pre-disclosure audit hook; redacted completion metadata; response digest/reference; no raw response persistence, PII audit payload or credential logging. Exact-name matching is conservative and partial/unknown responses require review. Even a matching provider sandbox response remains INCONCLUSIVE for merchant approval. No production URL or live-payment path exists.

**Not runtime-integrated:** this module is deliberately not constructed by API/worker, exported as the existing trusted VerificationProvider, or used to replace the mock. Existing KYC service rejects untrusted provider identities. Its database-backed audit hook, version-bound external consent record/UI, adapter routing and durable external attempt state still need integration before activation. This prevents deployment of an accountless connector from silently transmitting existing merchant details.

The current connector makes one POST only. A timeout is unknown, never a negative match. Automatic retries are deliberately absent because published contracts do not establish generic POST idempotency for every check. Existing local KYC retry machinery must not blindly retry external calls. Before enabling: persist dispatch/request identifiers, distinguish access denial, rate limiting and unknown outcomes, use documented inquiry where available, otherwise require controlled reconciliation before another billable dispatch. Provider callbacks and their signatures/replay protection are not implemented for external services; existing mock callbacks must remain separate.

## Remaining blockers / activation sequence

1. Create an approved sandbox account (no paid subscription without explicit approval). Confirm free access, product entitlements, rates per completed/failed task, taxes, minimum balance, rate limits and retry charges.
2. Securely provision sandbox credentials in a private server-side file; never chat, browser, Git or audit payloads. Confirm any required IP allowlisting/signature configuration.
3. Obtain provider-designated test fixtures; never test connectivity against the existing personal merchant application. Authorized fixture policy must reject everything else.
4. Persist external consent bound to tenant, application version, subject, provider, purpose and expiry/revocation; integrate it into immutable submission snapshots and UI.
5. Add durable external request/response metadata and transactional audit/attempt records, inquiry/recovery and rate-limit scheduling. Wire only the entitled adapters through existing service validation.
6. Run actual account-authorized sandbox contract tests and full KYC regression/browser flows. Current tests are offline, not proof of provider connectivity.
7. Integrate identity SDK/session/capture, liveness, authenticity and sanctions only after their contracts and access are available. CIN does not cover every entity type, beneficial ownership or all business registrations; those remain distinct pending checks.
8. Keep live payments disabled. Provider sandbox evidence must never authorize real-person/live merchant verification.

## Verification performed

53 pilot unit/workflow tests passed (includes 10 new offline connector tests). API/worker TypeScript build passed after correcting a test mock typing error. Connector ESLint passed. No browser test or real external API test performed: this change has no UI/runtime wiring. Full integration/console regression has not been rerun for this isolated, inactive module.

## Primary sources

- [Cashfree official OpenAPI](https://www.cashfree.com/docs/openapi/vrs/vrsv2.yaml): fixed sandbox host, request/response schemas and authentication.
- [Cashfree API test data](https://www.cashfree.com/docs/api-reference/vrs/data-to-test-integration).
- [Cashfree PAN pricing](https://www.cashfree.com/PAN-verification/).
- [Cashfree bank verification](https://www.cashfree.com/bank-account-verification/).
- [Cashfree KYC suite](https://www.cashfree.com/kyc-verification/).
- [Signzy India marketplace](https://www.signzy.com/india-api-marketplace).
- [HyperVerge pricing and sandbox](https://hyperverge.co/pricing/).
- [HyperVerge India integrations](https://cdn.hyperverge.co/in/integrations-marketplace/).
- [IDfy merchant onboarding](https://www.idfy.com/identity-verification-solutions-by-idfy/merchant-onboarding/).
- [IDfy task pricing FAQ](https://eve-docs.idfy.com/pages/faq/general.html).
