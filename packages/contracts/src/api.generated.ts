export interface paths {
    "/healthz": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["health"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["identity"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchants/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["merchant"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["payment"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/api_keys": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listKeys"];
        put?: never;
        post: operations["createKey"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/api_keys/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["revokeKey"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/internal/can_execute": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["canExecute"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/internal/audit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["audit"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Tenant-scoped payment projection. Rejects unsupported query names and malformed filters with HTTP 400 invalid_filter or invalid_cursor. Monetary totals and counts cover full filtered history, independent of pagination. */
        get: operations["listPayments"];
        put?: never;
        post: operations["createPayment"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/confirm": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["confirmPayment"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/cancel": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["cancelPayment"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/timeline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["paymentTimeline"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/refunds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["refunds"];
        put?: never;
        post: operations["createRefund"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/refunds/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getRefund"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/events": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listEvents"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_methods": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["testPaymentMethod"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/providers/sim": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["providerWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/imports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["financeImport"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/cases/{id}/resolve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["resolveCase"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/sandbox": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["sandbox"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/journals": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["journals"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/balances": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["balances"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/exceptions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["reconExceptions"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/corex_batches": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["createCorexBatch"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/corex_batches/{id}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["approveCorexBatch"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/corex_batches/{id}/send": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["sendCorexBatch"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/cases": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["cases"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/settlement": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["settlement"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/webhook_endpoints": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["createWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/complete_authentication": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["completeAuthentication"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/operations/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["operation"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/webhook_deliveries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["webhookDeliveries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/corrections": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listCorrections"];
        put?: never;
        post: operations["proposeCorrection"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/corrections/{id}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["approveCorrection"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/exceptions/{id}/resolve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["resolveException"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/sandbox_files": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["syntheticFiles"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/reconcile": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["reconcile"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/finance/exceptions/{id}/claim": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["claimException"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/providers/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["providerHealth"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/readiness": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["readiness"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/sandbox/execution_control": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["chargeControl"];
        put?: never;
        post: operations["setChargeControl"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/internal/v1/metrics": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["operatorMetrics"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        get: operations["listMerchantApplications"];
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["createMerchantApplication"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        get: operations["getMerchantApplication"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/update": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["kycUpdate"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/submit": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["kycSubmit"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/review": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["kycReview"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/documents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["kycDocuments"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/documents/{document_id}/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        get: operations["previewKycDocument"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/documents/{document_id}/field_reviews": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["attestKycDocumentFields"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/webhooks/verification/mock": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Signed synthetic verification callback only; never document scanning or compliance approval. Requires configured signing secret, timestamped signature, matching stable request ID and active submission. Event ID deduplicates replay. */
        post: operations["receiveMockKycCallback"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/retry": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Sandbox only. Retry terminal ERROR checks with current version and reason; failed/inconclusive evidence is never promoted. Stable request IDs and immutable attempt history are retained. Maximum three manual retry rounds. */
        post: operations["retryKycChecks"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/remediate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Sandbox only. Merchant requests correction of an approved, pending or under-review application. Withdraws payment eligibility immediately. Suspended/rejected applications require compliance to reopen. Requires version, reason and stable Idempotency-Key. */
        post: operations["requestKycRemediation"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/disputes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listSandboxDisputes"];
        put?: never;
        post: operations["openSandboxDispute"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/disputes/{dispute_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getSandboxDispute"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/disputes/{dispute_id}/actions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["actOnSandboxDispute"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/external_consent": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Grant or revoke version-bound consent for authorized Cashfree sandbox test fixtures only. No live verification or payment activation. */
        post: operations["kycExternalConsent"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/provider_sessions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Start version-bound authorized hosted sandbox capture; no real identity approval or live payment activation. */
        post: operations["kycProviderSessionStart"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/provider_sessions/{session_id}/launch": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Merchant-only, consent-checked, audited read of an encrypted short-lived provider capture URL. */
        get: operations["kycProviderCaptureLink"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/reuse_document": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Grant or revoke version-bound consent for authorized Cashfree sandbox test fixtures only. No live verification or payment activation. */
        post: operations["reuseMerchantEvidence"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/ckycr_consent": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Record or withdraw subject-specific CKYCR consent; never grants registry authorization
         * @description Grant or revoke version-bound consent for authorized Cashfree sandbox test fixtures only. No live verification or payment activation.
         */
        post: operations["recordCkycrConsent"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/history": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Read tenant-scoped redacted KYC history with keyset pagination */
        get: operations["merchantApplicationHistory"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/capabilities": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key. */
        post: operations["decideMerchantPaymentCapability"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/merchant_applications/{application_id}/investigations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Review confidential KYC investigations and append-only case history
         * @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.
         */
        get: operations["listKycInvestigations"];
        put?: never;
        /**
         * Record a version-bound independent KYC investigation; never releases payment holds
         * @description Persisted local sandbox KYC only. Checks are simulated, OCR is not authenticity proof and live activation remains disabled. Human OIDC membership required. Writes require Idempotency-Key.
         */
        post: operations["reviewKycInvestigation"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/routing_policies": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["routingPolicies"];
        put?: never;
        post: operations["createRoutingPolicy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/routing_policies/{id}/actions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["routingPolicyAction"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/routing_policies/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["testRoutingPolicy"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/refund_requests/{id}/actions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["refundRequestAction"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_links": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["paymentLinks"];
        put?: never;
        post: operations["createPaymentLink"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_links/{id}/actions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["paymentLinkAction"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_summary": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Tenant-scoped payment projection. Rejects unsupported query names and malformed filters with HTTP 400 invalid_filter or invalid_cursor. Monetary totals and counts cover full filtered history, independent of pagination. */
        get: operations["paymentSummary"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_merchants": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["paymentMerchants"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/inspection": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["inspectPayment"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_links/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["paymentLink"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/operations/{id}/recover": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["recoverOperation"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/payment_intents/{id}/technical": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Read redacted technical inspection with separate payments.technical.read permission
         * @description Available only to the stored merchant_developer role. Payment-read permission alone is insufficient. Sandbox only; secrets are omitted.
         */
        get: operations["getPaymentTechnical"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/operations/{id}/recovery_resolution": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["recoveryResolutionHistory"];
        put?: never;
        post: operations["reviewRecoveryResolution"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        PaymentIntent: {
            /** @constant */
            object: "payment_intent";
            /** @constant */
            livemode: false;
            id: string;
            merchant_id: string;
            legal_cell_id: string;
            external_reference: string;
            amount_minor: string;
            amount_captured_minor: string;
            amount_refunded_minor: string;
            /** @constant */
            currency: "USD";
            /** @enum {unknown} */
            status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
            under_review: boolean;
            /** @enum {string} */
            channel?: "API" | "WEB_CHECKOUT";
            customer_reference?: string;
            description?: string;
            payment_method?: string;
            created_at?: string;
            updated_at?: string;
            metadata?: {
                [key: string]: string;
            };
        };
        Refund: {
            id: string;
            /** @constant */
            object: "refund";
            payment_intent: string;
            operation_id: string;
            amount_minor: string;
            /** @constant */
            currency: "USD";
            /** @enum {unknown} */
            status: "PENDING" | "UNKNOWN" | "SUCCEEDED" | "FAILED";
            /** @constant */
            livemode: false;
        };
        Operation: {
            id: string;
            intent_id: string;
            effect_key: string;
            requested_by: string;
            trace_id: string;
            provider_attempt_ref: string;
            /** @enum {unknown} */
            kind: "CHARGE" | "REFUND";
            amount_minor: string;
            /** @constant */
            currency: "USD";
            /** @enum {unknown} */
            outcome: "PENDING" | "UNKNOWN" | "SUCCEEDED" | "FAILED";
            sent_at: string | null;
            /** @constant */
            livemode: false;
        };
        Journal: {
            id: string;
            effect_key: string;
            source_type: string;
            source_id: string;
            trace_id: string;
            posted_at: string;
            /** @constant */
            approval_status: "DRAFT_SANDBOX";
            entries: {
                account: string;
                /** @enum {unknown} */
                direction: "DEBIT" | "CREDIT";
                amount_minor: string;
                /** @constant */
                currency: "USD";
            }[];
        };
        JournalEntry: {
            account: string;
            /** @enum {unknown} */
            direction: "DEBIT" | "CREDIT";
            amount_minor: string;
            /** @constant */
            currency: "USD";
        };
        Problem: {
            type: string;
            title: string;
            status: number;
            trace_id: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    health: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful operation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        status: "ok";
                        /** @constant */
                        mode: "sandbox";
                        /** @constant */
                        stage: 2;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    identity: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful operation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        subject: string;
                        tenant_id: string;
                        /** @enum {unknown} */
                        role: "merchant_admin" | "merchant_viewer" | "merchant_developer" | "payops_analyst" | "payops_approver" | "finance" | "finance_approver" | "compliance_reviewer" | "compliance_approver" | "merchant_finance";
                        /** @enum {unknown} */
                        credential: "oidc" | "api-key";
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    merchant: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful operation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        tenant_id: string;
                        legal_cell_id: string;
                        status: string;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    payment: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        object: "payment_intent";
                        /** @constant */
                        livemode: false;
                        id: string;
                        merchant_id: string;
                        legal_cell_id: string;
                        external_reference: string;
                        amount_minor: string;
                        amount_captured_minor: string;
                        amount_refunded_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                        under_review: boolean;
                        /** @enum {string} */
                        channel?: "API" | "WEB_CHECKOUT";
                        customer_reference?: string;
                        description?: string;
                        payment_method?: string;
                        created_at?: string;
                        updated_at?: string;
                        metadata?: {
                            [key: string]: string;
                        };
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listKeys: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    createKey: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    label: string;
                    mode?: string;
                };
            };
        };
        responses: {
            /** @description Successful operation */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        key: string;
                        label: string;
                        /** @constant */
                        mode: "sandbox";
                        secret_key: string;
                        publishable_key: string;
                        /** @constant */
                        livemode: false;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    revokeKey: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful operation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        revoked: true;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    canExecute: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    merchant_id: string;
                    amount_minor: string;
                    currency: string;
                    method: string;
                    processor: string;
                    territory: string;
                    /** @enum {string} */
                    channel?: "API" | "WEB_CHECKOUT";
                };
            };
        };
        responses: {
            /** @description Successful operation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        decision: "ALLOW";
                        reason: string;
                        legal_cell_id: string;
                    } | {
                        /** @constant */
                        decision: "DENY";
                        reason: string;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    audit: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful operation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: {
                            id: string;
                            actor: string;
                            action: string;
                            resource: string;
                            outcome: string;
                            trace_id: string;
                            at: string;
                            code: string | null;
                        }[];
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listPayments: {
        parameters: {
            query?: {
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                q?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                merchant?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                currency?: "USD";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                status?: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                from?: string;
                /** @description Inclusive UTC calendar day; summaries cover all matching records, independent of page cursor. */
                to?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                sort?: "created_at" | "updated_at" | "amount_minor";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                direction?: "asc" | "desc";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                limit?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                cursor?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                attention?: "true" | "false";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                unknown?: "true" | "false";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: {
                            /** @constant */
                            object: "payment_intent";
                            /** @constant */
                            livemode: false;
                            id: string;
                            merchant_id: string;
                            legal_cell_id: string;
                            external_reference: string;
                            amount_minor: string;
                            amount_captured_minor: string;
                            amount_refunded_minor: string;
                            /** @constant */
                            currency: "USD";
                            /** @enum {unknown} */
                            status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                            under_review: boolean;
                            /** @enum {string} */
                            channel?: "API" | "WEB_CHECKOUT";
                            customer_reference?: string;
                            description?: string;
                            payment_method?: string;
                            created_at?: string;
                            updated_at?: string;
                            metadata?: {
                                [key: string]: string;
                            };
                        }[];
                    };
                };
            };
            /** @description Invalid, unsupported, duplicated or empty filter value. */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    createPayment: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    merchant_id: string;
                    amount_minor: string;
                    currency: string;
                    external_reference: string;
                    /** @enum {unknown} */
                    payment_method_token: "tok_sim_success" | "tok_sim_decline" | "tok_sim_timeout_success" | "tok_sim_timeout_declined" | "tok_sim_requires_action" | "tok_sim_conflict" | "tok_sim_pending" | "tok_sim_provider_unavailable" | "tok_sim_network_interruption" | "tok_sim_duplicate_webhook" | "tok_sim_delayed_webhook" | "tok_sim_out_of_order_webhook" | "tok_sim_invalid_signature" | "tok_sim_insufficient_funds";
                    /** @enum {string} */
                    channel?: "API" | "WEB_CHECKOUT";
                    customer_reference?: string;
                    description?: string;
                    metadata?: {
                        [key: string]: string;
                    };
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        object: "payment_intent";
                        /** @constant */
                        livemode: false;
                        id: string;
                        merchant_id: string;
                        legal_cell_id: string;
                        external_reference: string;
                        amount_minor: string;
                        amount_captured_minor: string;
                        amount_refunded_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                        under_review: boolean;
                        /** @enum {string} */
                        channel?: "API" | "WEB_CHECKOUT";
                        customer_reference?: string;
                        description?: string;
                        payment_method?: string;
                        created_at?: string;
                        updated_at?: string;
                        metadata?: {
                            [key: string]: string;
                        };
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    confirmPayment: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Sandbox result */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        object: "payment_intent";
                        /** @constant */
                        livemode: false;
                        id: string;
                        merchant_id: string;
                        legal_cell_id: string;
                        external_reference: string;
                        amount_minor: string;
                        amount_captured_minor: string;
                        amount_refunded_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                        under_review: boolean;
                        operation_id: string;
                        /** @enum {string} */
                        channel?: "API" | "WEB_CHECKOUT";
                        customer_reference?: string;
                        description?: string;
                        payment_method?: string;
                        created_at?: string;
                        updated_at?: string;
                        metadata?: {
                            [key: string]: string;
                        };
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    cancelPayment: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        object: "payment_intent";
                        /** @constant */
                        livemode: false;
                        id: string;
                        merchant_id: string;
                        legal_cell_id: string;
                        external_reference: string;
                        amount_minor: string;
                        amount_captured_minor: string;
                        amount_refunded_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                        under_review: boolean;
                        /** @enum {string} */
                        channel?: "API" | "WEB_CHECKOUT";
                        customer_reference?: string;
                        description?: string;
                        payment_method?: string;
                        created_at?: string;
                        updated_at?: string;
                        metadata?: {
                            [key: string]: string;
                        };
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    paymentTimeline: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: {
                            kind: string;
                            detail: Record<string, never>;
                            operation_id: string | null;
                            trace_id: string;
                            at: string;
                        }[];
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    refunds: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    createRefund: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    payment_intent: string;
                    amount_minor: string;
                    reason: string;
                    /** @enum {unknown} */
                    simulation?: "success" | "decline" | "timeout_success" | "timeout_declined" | "pending" | "provider_unavailable" | "network_interruption";
                    internal_reference?: string;
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        /** @constant */
                        object: "refund";
                        payment_intent: string;
                        operation_id: string;
                        amount_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "PENDING" | "UNKNOWN" | "SUCCEEDED" | "FAILED";
                        /** @constant */
                        livemode: false;
                    } | {
                        id: string;
                        /** @constant */
                        object: "refund_request";
                        payment_intent: string;
                        amount_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @constant */
                        status: "PENDING_APPROVAL";
                        version: number;
                        /** @constant */
                        livemode: false;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getRefund: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        /** @constant */
                        object: "refund";
                        payment_intent: string;
                        operation_id: string;
                        amount_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "PENDING" | "UNKNOWN" | "SUCCEEDED" | "FAILED";
                        /** @constant */
                        livemode: false;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listEvents: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    testPaymentMethod: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {unknown} */
                    scenario: "success" | "decline" | "timeout_success" | "timeout_declined" | "requires_action" | "conflict" | "pending" | "provider_unavailable" | "network_interruption" | "duplicate_webhook" | "delayed_webhook" | "out_of_order_webhook" | "invalid_signature";
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        /** @constant */
                        object: "payment_method";
                        /** @constant */
                        livemode: false;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    providerWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        accepted: true;
                        /** @description Conflicting reuse of a signed event ID was retained and placed on financial hold. */
                        conflict?: boolean;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    financeImport: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {unknown} */
                    kind: "PSP_SETTLEMENT" | "BANK_STATEMENT";
                    lines: Record<string, never>[];
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    resolveCase: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    resolution: string;
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    sandbox: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    journals: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        livemode: false;
                        /** @constant */
                        oracle_status: "DRAFT_SANDBOX";
                        items: {
                            id: string;
                            effect_key: string;
                            source_type: string;
                            source_id: string;
                            trace_id: string;
                            posted_at: string;
                            /** @constant */
                            approval_status: "DRAFT_SANDBOX";
                            entries: {
                                account: string;
                                /** @enum {unknown} */
                                direction: "DEBIT" | "CREDIT";
                                amount_minor: string;
                                /** @constant */
                                currency: "USD";
                            }[];
                        }[];
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    balances: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    reconExceptions: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    createCorexBatch: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    business_date: string;
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    approveCorexBatch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    sendCorexBatch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    cases: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    settlement: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @enum {unknown} */
                        status: "UNSETTLED" | "PSP_SETTLED" | "BANK_RECEIVED";
                        /** @constant */
                        livemode: false;
                        /** @constant */
                        evidence?: "SYNTHETIC_SANDBOX";
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    createWebhook: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    url: string;
                };
            };
        };
        responses: {
            /** @description Sandbox result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        url: string;
                        signing_secret: string;
                        /** @constant */
                        livemode: false;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    completeAuthentication: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        object: "payment_intent";
                        /** @constant */
                        livemode: false;
                        id: string;
                        merchant_id: string;
                        legal_cell_id: string;
                        external_reference: string;
                        amount_minor: string;
                        amount_captured_minor: string;
                        amount_refunded_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        status: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                        under_review: boolean;
                        /** @enum {string} */
                        channel?: "API" | "WEB_CHECKOUT";
                        customer_reference?: string;
                        description?: string;
                        payment_method?: string;
                        created_at?: string;
                        updated_at?: string;
                        metadata?: {
                            [key: string]: string;
                        };
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    operation: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        id: string;
                        intent_id: string;
                        effect_key: string;
                        requested_by: string;
                        trace_id: string;
                        provider_attempt_ref: string;
                        /** @enum {unknown} */
                        kind: "CHARGE" | "REFUND";
                        amount_minor: string;
                        /** @constant */
                        currency: "USD";
                        /** @enum {unknown} */
                        outcome: "PENDING" | "UNKNOWN" | "SUCCEEDED" | "FAILED";
                        sent_at: string | null;
                        /** @constant */
                        livemode: false;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    webhookDeliveries: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listCorrections: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Tenant-scoped immutable-journal correction requests */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    proposeCorrection: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    journal_id: string;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Sandbox review result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    approveCorrection: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Sandbox review result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    resolveException: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    resolution: string;
                };
            };
        };
        responses: {
            /** @description Sandbox review result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    syntheticFiles: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Synthetic sandbox PSP settlement and bank files */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    reconcile: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Stored synthetic evidence reconciled */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    claimException: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": Record<string, never>;
            };
        };
        responses: {
            /** @description Exception claimed by current Finance user */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    providerHealth: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Verified local provider health */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    readiness: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Environment capability report; live processing remains NO_GO */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    chargeControl: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Tenant-scoped sandbox charge control */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    setChargeControl: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    enabled: boolean;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Charge control updated; new charges only, never live activation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    operatorMetrics: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Tenant-scoped database metrics for operators and Finance */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    listMerchantApplications: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    createMerchantApplication: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    profile: {
                        legal_name: string;
                        /** @enum {unknown} */
                        entity_type: "INDIVIDUAL" | "SOLE_PROPRIETOR" | "PARTNERSHIP" | "LLP" | "COMPANY" | "TRUST";
                        address?: string;
                        /** @constant */
                        country: "IN";
                        activity?: string;
                        tax_pan?: string;
                        gst_applicable?: boolean;
                        gstin?: string;
                        registration_id?: string;
                        persons?: {
                            id: string;
                            name: string;
                            /** @enum {unknown} */
                            role: "OWNER" | "DIRECTOR" | "SIGNATORY";
                            ownership_percent: number;
                            identity_reference: string;
                            tax_pan?: string;
                            address?: string;
                            /** @enum {string} */
                            identity_type?: "OTHER" | "VOTER_ID" | "DRIVING_LICENSE" | "PASSPORT";
                            date_of_birth?: string;
                            passport_file_number?: string;
                            control_person?: boolean;
                            senior_managing_official?: boolean;
                            /** @enum {string} */
                            relationship?: "OTHER" | "PROPRIETOR" | "PARTNER" | "DIRECTOR" | "TRUSTEE" | "SETTLOR" | "BENEFICIARY" | "PROTECTOR";
                        }[];
                        bank?: {
                            holder: string;
                            account: string;
                            ifsc: string;
                        };
                        /** @constant */
                        consent: true;
                        contact?: {
                            email: string;
                            phone: string;
                            website: string;
                        };
                        due_diligence?: {
                            capabilities: ("CARD_PAYMENTS" | "WEB_CHECKOUT" | "CROSS_BORDER")[];
                            /** @enum {unknown} */
                            category: "RETAIL" | "SERVICES" | "DIGITAL" | "REGULATED";
                            annual_turnover_minor: string;
                            complex_ownership: boolean;
                            politically_exposed: boolean;
                            source_of_funds: string;
                            business_model: string;
                            annual_export_turnover_minor?: string;
                        };
                        /** @enum {string} */
                        verification_channel?: "HOSTED" | "DIRECT";
                        /** @enum {string} */
                        registration_type?: "CIN" | "UDYAM" | "OTHER";
                    };
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    getMerchantApplication: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    kycUpdate: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    profile: {
                        legal_name: string;
                        /** @enum {unknown} */
                        entity_type: "INDIVIDUAL" | "SOLE_PROPRIETOR" | "PARTNERSHIP" | "LLP" | "COMPANY" | "TRUST";
                        address?: string;
                        /** @constant */
                        country: "IN";
                        activity?: string;
                        tax_pan?: string;
                        gst_applicable?: boolean;
                        gstin?: string;
                        registration_id?: string;
                        persons?: {
                            id: string;
                            name: string;
                            /** @enum {unknown} */
                            role: "OWNER" | "DIRECTOR" | "SIGNATORY";
                            ownership_percent: number;
                            identity_reference: string;
                            tax_pan?: string;
                            address?: string;
                            /** @enum {string} */
                            identity_type?: "OTHER" | "VOTER_ID" | "DRIVING_LICENSE" | "PASSPORT";
                            date_of_birth?: string;
                            passport_file_number?: string;
                            control_person?: boolean;
                            senior_managing_official?: boolean;
                            /** @enum {string} */
                            relationship?: "OTHER" | "PROPRIETOR" | "PARTNER" | "DIRECTOR" | "TRUSTEE" | "SETTLOR" | "BENEFICIARY" | "PROTECTOR";
                        }[];
                        bank?: {
                            holder: string;
                            account: string;
                            ifsc: string;
                        };
                        /** @constant */
                        consent: true;
                        contact?: {
                            email: string;
                            phone: string;
                            website: string;
                        };
                        due_diligence?: {
                            capabilities: ("CARD_PAYMENTS" | "WEB_CHECKOUT" | "CROSS_BORDER")[];
                            /** @enum {unknown} */
                            category: "RETAIL" | "SERVICES" | "DIGITAL" | "REGULATED";
                            annual_turnover_minor: string;
                            complex_ownership: boolean;
                            politically_exposed: boolean;
                            source_of_funds: string;
                            business_model: string;
                            annual_export_turnover_minor?: string;
                        };
                        /** @enum {string} */
                        verification_channel?: "HOSTED" | "DIRECT";
                        /** @enum {string} */
                        registration_type?: "CIN" | "UDYAM" | "OTHER";
                    };
                    version: number;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    kycSubmit: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    kycReview: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {unknown} */
                    action: "note" | "request_information" | "under_review" | "approve" | "reject" | "suspend" | "claim" | "assign" | "escalate";
                    reason: string;
                    assignee?: string;
                    correction_document_ids?: string[];
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    kycDocuments: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {unknown} */
                    kind: "PAN" | "IDENTITY" | "BUSINESS" | "GST" | "OWNERSHIP" | "BANK" | "AUTHORITY" | "ADDRESS" | "EDD" | "SELFIE" | "BUSINESS_SECOND" | "CONSTITUTION";
                    subject_id: string;
                    filename: string;
                    /** @enum {unknown} */
                    mime: "application/pdf" | "image/png" | "image/jpeg" | "application/vnd.zoiko.synthetic-document+json";
                    content_base64: string;
                    expires_on?: string;
                    issued_on?: string;
                    document_expires_on?: string;
                    /** @enum {string} */
                    document_type?: "PAN_CARD" | "UTILITY_BILL" | "BANK_STATEMENT" | "GOVERNMENT_ADDRESS" | "CANCELLED_CHEQUE" | "REGISTRATION" | "GST_CERTIFICATE" | "IDENTITY_DOCUMENT" | "OWNERSHIP_DECLARATION" | "AUTHORIZATION" | "EDD_EVIDENCE" | "SELFIE_CAPTURE" | "UDYAM" | "SHOP_LICENSE" | "TAX_RETURN" | "IEC_LICENSE" | "CONSTITUTION";
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    previewKycDocument: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                application_id: string;
                document_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    attestKycDocumentFields: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
                document_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    fields: {
                        [key: string]: string;
                    };
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    receiveMockKycCallback: {
        parameters: {
            query?: never;
            header: {
                "X-Zoiko-Signature": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    event_id: string;
                    tenant_id: string;
                    job_id: string;
                    request_id: string;
                    result: {
                        /** @constant */
                        provider: "ZOIKO_MOCK";
                        /** @constant */
                        simulated: true;
                        /** @enum {unknown} */
                        outcome: "PASSED" | "FAILED" | "INCONCLUSIVE";
                    };
                };
            };
        };
        responses: {
            /** @description Callback receipt persisted */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    retryKycChecks: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    requestKycRemediation: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listSandboxDisputes: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    openSandboxDispute: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    payment_id: string;
                    /** @enum {unknown} */
                    reason: "FRAUDULENT" | "PRODUCT_NOT_RECEIVED" | "DUPLICATE" | "CREDIT_NOT_PROCESSED";
                    /** @constant */
                    simulated: true;
                };
            };
        };
        responses: {
            /** @description Sandbox response */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    getSandboxDispute: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                dispute_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Sandbox response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    actOnSandboxDispute: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                dispute_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {unknown} */
                    action: "respond" | "accept" | "win" | "lose";
                    /** @constant */
                    simulated: true;
                    response_reference?: string;
                };
            };
        };
        responses: {
            /** @description Sandbox response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    kycExternalConsent: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {string} */
                    action: "grant" | "revoke";
                    /** @enum {string} */
                    policy_version?: "EXTERNAL_SANDBOX_1" | "EXTERNAL_SANDBOX_2";
                    test_data_only?: boolean;
                    /** @enum {string} */
                    provider?: "CASHFREE_SANDBOX" | "SUMSUB_SANDBOX";
                    scopes?: ("PAN" | "GST" | "BANK" | "IDENTITY" | "LIVENESS" | "FACE_MATCH" | "DOCUMENT_AUTHENTICITY" | "SANCTIONS" | "OWNERSHIP" | "BUSINESS" | "ADDRESS" | "AUTHORITY" | "DIRECTOR" | "EDD" | "WEBSITE")[];
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    kycProviderSessionStart: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    subject_id: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    kycProviderCaptureLink: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                application_id: string;
                session_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    reuseMerchantEvidence: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {string} */
                    kind: "PAN" | "ADDRESS";
                    subject_id: string;
                    source_document_id: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    recordCkycrConsent: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {string} */
                    action: "grant" | "revoke";
                    subject_id: string;
                    /** @enum {string} */
                    policy_version: "CKYCR_CONSENT_1";
                    /** @enum {string} */
                    purpose: "MERCHANT_CDD";
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    merchantApplicationHistory: {
        parameters: {
            query?: {
                category?: string;
                q?: string;
                cursor?: string;
            };
            header?: never;
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description History page with next_cursor; no mutation of original records */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    decideMerchantPaymentCapability: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    version: number;
                    /** @enum {string} */
                    capability: "CARD_PAYMENTS" | "WEB_CHECKOUT" | "CROSS_BORDER";
                    /** @enum {string} */
                    status: "UNDER_REVIEW" | "APPROVED" | "RESTRICTED" | "REJECTED";
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox KYC result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    listKycInvestigations: {
        parameters: {
            query?: {
                cursor?: string;
            };
            header?: never;
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Versioned investigation result; existing payment holds remain enforced */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    reviewKycInvestigation: {
        parameters: {
            query?: never;
            header: {
                "Idempotency-Key": string;
            };
            path: {
                application_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    action: "open" | "claim" | "note" | "propose" | "confirm" | "escalate" | "request_information";
                    reason: string;
                    version?: number;
                    /** @enum {string} */
                    disposition?: "CONFIRMED_DUPLICATE" | "FALSE_POSITIVE" | "RELATED_LEGITIMATE_IDENTITY" | "ADDITIONAL_INFORMATION_REQUIRED" | "ESCALATED";
                };
            };
        };
        responses: {
            /** @description Versioned investigation result; existing payment holds remain enforced */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
            /** @description Request refused or service unavailable */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    routingPolicies: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    createRoutingPolicy: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    config: {
                        merchant_id: string;
                        /** @constant */
                        method: "card";
                        /** @constant */
                        currency: "USD";
                        /** @constant */
                        country: "DEMO";
                        minimum_minor: string;
                        maximum_minor: string;
                        priority: number;
                        providers: [
                            "SIM"
                        ];
                        fallback_providers: unknown[];
                        effective_from: string;
                        effective_until: string;
                        block: boolean;
                        /** @constant */
                        risk_restrictions: "CONTROL_ELIGIBILITY_REQUIRED";
                    };
                };
            };
        };
        responses: {
            /** @description Persisted sandbox command result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Refused */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    routingPolicyAction: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {unknown} */
                    action: "update" | "approve" | "activate" | "retire";
                    version: number;
                    reason: string;
                    name?: string;
                    config?: {
                        merchant_id: string;
                        /** @constant */
                        method: "card";
                        /** @constant */
                        currency: "USD";
                        /** @constant */
                        country: "DEMO";
                        minimum_minor: string;
                        maximum_minor: string;
                        priority: number;
                        providers: [
                            "SIM"
                        ];
                        fallback_providers: unknown[];
                        effective_from: string;
                        effective_until: string;
                        block: boolean;
                        /** @constant */
                        risk_restrictions: "CONTROL_ELIGIBILITY_REQUIRED";
                    };
                };
            };
        };
        responses: {
            /** @description Persisted sandbox command result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Refused */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    testRoutingPolicy: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    merchant_id: string;
                    amount_minor: string;
                    /** @constant */
                    currency: "USD";
                };
            };
        };
        responses: {
            /** @description Persisted sandbox command result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Refused */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    refundRequestAction: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {unknown} */
                    action: "approve" | "reject" | "cancel";
                    version: number;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox command result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Refused */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    paymentLinks: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    createPaymentLink: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    merchant_id: string;
                    amount_minor: string;
                    /** @constant */
                    currency: "USD";
                    description: string;
                    customer_reference?: string;
                    external_reference: string;
                    expires_at: string;
                    max_payments: number;
                    return_path?: string;
                    /** @constant */
                    method: "card";
                    /** @enum {unknown} */
                    scenario?: "success" | "decline" | "requires_action" | "timeout_success" | "timeout_declined" | "pending" | "provider_unavailable" | "network_interruption" | "duplicate_webhook" | "delayed_webhook" | "out_of_order_webhook" | "invalid_signature" | "conflict" | "insufficient_funds";
                };
            };
        };
        responses: {
            /** @description Persisted sandbox command result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Refused */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    paymentLinkAction: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {unknown} */
                    action: "activate" | "cancel" | "disable";
                    version: number;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Persisted sandbox command result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Refused */
            default: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Problem"];
                };
            };
        };
    };
    paymentSummary: {
        parameters: {
            query?: {
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                q?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                merchant?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                currency?: "USD";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                status?: "REQUIRES_PAYMENT_METHOD" | "REQUIRES_CONFIRMATION" | "PROCESSING" | "REQUIRES_CUSTOMER_ACTION" | "SUCCEEDED" | "FAILED" | "CANCELED";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                from?: string;
                /** @description Inclusive UTC calendar day; summaries cover all matching records, independent of page cursor. */
                to?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                sort?: "created_at" | "updated_at" | "amount_minor";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                direction?: "asc" | "desc";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                limit?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                cursor?: string;
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                attention?: "true" | "false";
                /** @description Optional supported payment filter. Unknown names, duplicates and invalid or empty values are rejected. */
                unknown?: "true" | "false";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
            /** @description Invalid, unsupported, duplicated or empty filter value. */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
        };
    };
    paymentMerchants: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    inspectPayment: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    paymentLink: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    recoverOperation: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Authoritative inquiry outcome; no new instruction */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    getPaymentTechnical: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Persisted tenant-scoped sandbox result */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": Record<string, never>;
                };
            };
        };
    };
    recoveryResolutionHistory: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Human approver sandbox recovery history and current effective status */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
        };
    };
    reviewRecoveryResolution: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    /** @enum {string} */
                    action: "propose" | "approve";
                    proposal_id?: string;
                    reason: string;
                };
            };
        };
        responses: {
            /** @description Immutable decision receipt plus revalidated sandbox hold status; no payment or journal mutation */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        [key: string]: unknown;
                    };
                };
            };
        };
    };
}
