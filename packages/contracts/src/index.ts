export interface MoneyJson {
    amount_minor: string;
    currency: string;
}
export interface EligibilityRequest extends MoneyJson {
    merchant_id: string;
    method: string;
    processor: string;
    territory: string;
}
export type { paths, operations } from './api.generated.js';
export { validBody, validResponse, validOperationBody } from './validation.js';
export * from './sandbox.js';
export { document as openApiDocument } from './document.generated.js';

export * from './onboarding-policy.js';
export {merchantKycView,merchantHistoryRow,merchantHistoryActions,merchantProblem,isMerchantRole,canViewInternalKyc} from './merchant-kyc-view.js';
export {transactionTechnicalPermission,canReadTransactionTechnical,businessTransaction,technicalTransaction,transactionReadPath} from './transaction-access.js';
