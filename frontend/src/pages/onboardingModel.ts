import type { Profile, Requirement } from '../contracts/onboarding';
export type { Profile, Requirement };
export const address = () => ({ line1: '', line2: '', city: '', region: '', postal: '' });
export const newPerson = () => ({ id: crypto.randomUUID(), name: '', email: '', phone: '', title: '', dob: '', address: address(), pan: '', identityType: 'OTHER' as const, identityReference: '', ownership: 0, roles: ['REPRESENTATIVE'] as Profile['people'][number]['roles'] });
export function blankProfile(): Profile { return { country: 'IN', entity: 'SOLE_PROPRIETOR', legalName: '', publicName: '', pan: '', gstApplies: false, gstin: '', registration: '', address: address(), operatingAddress: null, phone: '', website: '', category: '', description: '', people: [{ ...newPerson(), ownership: 100, roles: ['REPRESENTATIVE', 'OWNER'] }], support: { email: '', phone: '', website: '', address: null, showPhone: false }, descriptor: '', shortDescriptor: '', bank: { holder: '', account: '', ifsc: '' }, capabilities: [], pep: null, complexOwnership: null, sourceOfFunds: '', beneficiaryClass: '', extras: { fraud: 'BASELINE', tax: false, climate: false } }; }
export const stages = [
 { title: 'Verify your business', steps: [['businessType', 'Business type'], ['tax', 'Tax details'], ['business', 'Business details'], ['representative', 'Account representative'], ['owners', 'Business owners'], ['products', 'Products or services'], ['bank', 'Bank and settlement'], ['public', 'Public details'], ['descriptor', 'Statement descriptor'], ['documents', 'Business documents']] },
 { title: 'Secure your account', steps: [['security', 'Secure your account']] },
 { title: 'Add extras', steps: [['fraud', 'Fraud protection'], ['taxExtra', 'Tax calculation'], ['climate', 'Climate contributions']] },
 { title: 'Review and submit', steps: [['review', 'Review and submit']] }
];
export const normalStep = (step: string) => step === 'businessStructure' ? 'businessType' : step === 'extras' ? 'fraud' : stages.some(s => s.steps.some(x => x[0] === step)) ? step : 'businessType';
export { issuesForStep, draftStepComplete, recommendedFraudTier } from '../contracts/onboarding';
export const steps = stages.flatMap(x => x.steps);
export const labels: Record<string, string> = { INDIVIDUAL: 'Individual', SOLE_PROPRIETOR: 'Sole proprietor', PARTNERSHIP: 'Partnership', LLP: 'LLP', COMPANY: 'Private limited company', TRUST: 'Trust', PAN_CARD: 'PAN card', REGISTRATION: 'Registration certificate', UDYAM: 'Udyam registration', SHOP_LICENSE: 'Shop licence', TAX_RETURN: 'Tax return', GST_CERTIFICATE: 'GST certificate', IEC_LICENSE: 'IEC licence', UTILITY_BILL: 'Utility bill', BANK_STATEMENT: 'Bank statement', GOVERNMENT_ADDRESS: 'Government address proof', CANCELLED_CHEQUE: 'Cancelled cheque', PASSPORT: 'Passport', NATIONAL_ID: 'National identity card', DRIVING_LICENSE: 'Driving licence', VOTER_ID: 'Voter ID', AADHAAR: 'Aadhaar (last 4 digits only)', DIGILOCKER_AADHAAR: 'Aadhaar through DigiLocker (no upload)', OTHER: 'Other accepted identity document', CONSTITUTION: 'Governing document', OWNERSHIP_DECLARATION: 'Ownership declaration', AUTHORIZATION: 'Signatory authorization', EDD_EVIDENCE: 'Additional business evidence' };

export const referenceHeadings: Record<string, string> = {
 businessType: "Let’s start with your business type", businessStructure: 'Business structure', tax: 'Enter your tax details', business: 'Tell us about your business', representative: 'Verify you represent this business', owners: 'Verify you represent this business', products: 'What products or services will you offer?', bank: 'Bank account and settlement details', public: 'Add customer support details', descriptor: 'Add a statement descriptor', documents: 'Documents and evidence', security: 'Keep your account secure', extras: 'Add extras', fraud: 'Fraud protection', taxExtra: 'Automate tax collection on your sales', climate: 'Show customers your climate commitment', review: 'Review and submit'
};
export const referenceDescriptions: Record<string, string> = {
 tax: 'Provide the tax information shown on your business records. Authorized verification is required to confirm these details.',
 businessType: 'This helps ZoikoPay set up your account correctly. Not sure which to choose?',
 business: 'This information is collected to better serve your business and comply with regulators and financial partners, as indicated in the',
 representative: 'We will use this information to verify your identity and keep your account safe.',
 owners: 'We will use this information to verify your identity and keep your account safe.',
 products: 'We use this information to ensure your product or service offerings meet regulatory and banking partner requirements. Some businesses may have restrictions.',
 public: 'We require this so that we know customers can reach you if they have questions about a charge – which helps reduce disputes. It’s also required by our financial partners.',
 descriptor: 'This shows up on your customers’ bank or credit card statements. To prevent chargebacks and disputes, it must be similar to your business name or URL.',
 security: 'These settings apply only to you. Anyone you invite to your team will need to configure their own two-step authentication.'
};

export const sidebarSteps = [['businessType','Business type'],['business','Business details'],['representative','Account representative'],['owners','Business owners'],['products','Products or services'],['public','Public details'],['descriptor','Statement descriptor']];
export const sidebarKey = (step: string) => ({businessStructure:'businessType',tax:'business',bank:'public',documents:'descriptor'} as Record<string,string>)[step] ?? step;
