import type { Profile, Requirement } from '../../../backend/src/onboarding/policy';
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
export { issuesForStep } from '../../../backend/src/onboarding/policy';
export const steps = stages.flatMap(x => x.steps);
export const labels: Record<string, string> = { INDIVIDUAL: 'Individual', SOLE_PROPRIETOR: 'Sole proprietor', PARTNERSHIP: 'Partnership', LLP: 'LLP', COMPANY: 'Private limited company', TRUST: 'Trust', PAN_CARD: 'PAN card', REGISTRATION: 'Registration certificate', UDYAM: 'Udyam registration', SHOP_LICENSE: 'Shop licence', TAX_RETURN: 'Tax return', GST_CERTIFICATE: 'GST certificate', IEC_LICENSE: 'IEC licence', UTILITY_BILL: 'Utility bill', BANK_STATEMENT: 'Bank statement', GOVERNMENT_ADDRESS: 'Government address proof', CANCELLED_CHEQUE: 'Cancelled cheque', PASSPORT: 'Passport', DRIVING_LICENSE: 'Driving licence', VOTER_ID: 'Voter ID', STATE_ID: 'State ID card', RESIDENCE_PERMIT: 'Biometric residence permit', CERT_INCORPORATION: 'Certificate of incorporation', ARTICLES_OF_ASSOCIATION: 'Articles of association or LLP agreement', HMRC_LETTER: 'HMRC letter showing your UTR', VAT_CERTIFICATE: 'VAT registration certificate', COUNCIL_TAX_BILL: 'Council tax bill', EIN_LETTER: 'IRS EIN letter (CP 575 or 147C)', FORMATION_DOCUMENT: 'Articles of incorporation or organization', VOIDED_CHECK: 'Voided check', OTHER: 'Other accepted identity document', CONSTITUTION: 'Governing document', OWNERSHIP_DECLARATION: 'Ownership declaration', AUTHORIZATION: 'Signatory authorization', EDD_EVIDENCE: 'Additional business evidence' };

/** TEST only: bank name from an IFSC's first 4 letters. A real lookup (with branch) needs the RBI list or a provider. */
const IFSC_BANKS: Record<string, string> = { SBIN: 'State Bank of India', HDFC: 'HDFC Bank', ICIC: 'ICICI Bank', UTIB: 'Axis Bank', KKBK: 'Kotak Mahindra Bank', PUNB: 'Punjab National Bank', BARB: 'Bank of Baroda', CNRB: 'Canara Bank', UBIN: 'Union Bank of India', BKID: 'Bank of India', IOBA: 'Indian Overseas Bank', IDIB: 'Indian Bank', INDB: 'IndusInd Bank', YESB: 'Yes Bank', FDRL: 'Federal Bank', IDFB: 'IDFC FIRST Bank', MAHB: 'Bank of Maharashtra', CBIN: 'Central Bank of India', UCBA: 'UCO Bank', PSIB: 'Punjab & Sind Bank' };
export const ifscBank = (ifsc: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) ? IFSC_BANKS[ifsc.slice(0, 4)] : undefined;

export const referenceHeadings: Record<string, string> = {
 businessType: 'Set up your business profile', businessStructure: 'Choose your business structure', tax: 'Business tax records', business: 'Your business at a glance',
 representative: 'Confirm your role in the business', owners: 'People behind your business', products: 'Your products and services', bank: 'Where you receive settlements',
 public: 'Help customers contact you', descriptor: 'Choose your payment reference', documents: 'Upload business evidence', security: 'Protect your Zoiko Pay account',
 extras: 'Explore optional tools', fraud: 'Choose a fraud protection preference', taxExtra: 'Set your tax preferences', climate: 'Choose a climate preference', review: 'Check your details and submit'
};
export const referenceDescriptions: Record<string, string> = {
 businessType: 'Choose the location and structure that match your business records.',
 tax: 'Add the tax identifiers registered to this business. We check them as part of verification.',
 business: 'Tell us how your business operates so we can assess your account application. Read our',
 representative: 'We check the identity of the person authorised to manage this Zoiko Pay account.',
 owners: 'Add the people who own or control your business, using their official records.',
 products: 'Describe your offering and choose its closest category. This helps us assess payment eligibility.',
 public: 'Provide the contact details customers should use when they need help with a payment.',
 descriptor: 'Choose a recognisable name for customers’ bank statements. Use a name connected to your business or website.',
 security: 'Add a sign-in protection method for your own account. Each team member sets up their own protection.'
};

export const sidebarSteps = [['businessType','Business type'],['business','Business details'],['representative','Account representative'],['owners','Business owners'],['products','Products or services'],['public','Public details'],['descriptor','Statement descriptor']];
export const sidebarKey = (step: string) => ({businessStructure:'businessType',tax:'business',bank:'public',documents:'descriptor'} as Record<string,string>)[step] ?? step;
