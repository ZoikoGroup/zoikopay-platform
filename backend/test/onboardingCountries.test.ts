import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issues, issuesForStep, localIssues, profileSchema, requirements, supportsVerification, usIssues, type Profile } from '../src/onboarding/policy.js';

/** United States and United Kingdom onboarding: TEST sandbox submission like India (Q42 42.22). Fictional values only. */
function usProfile(entity: Profile['entity'] = 'COMPANY'): Profile {
  const address = { line1: '1 Fictional Way', line2: '', city: 'Test City', region: 'Delaware', postal: '19801' };
  return profileSchema.parse({
    country: 'US', entity, businessStructure: entity === 'COMPANY' ? 'PRIVATE_CORPORATION' : undefined, stateOfFormation: 'Delaware',
    taxIdentifiers: { US: '12-3456789' }, legalName: 'Fictional Goods Inc', publicName: '', pan: '', gstApplies: false, gstin: '', registration: '',
    address, operatingAddress: null, phone: '+12015550123', website: '', category: 'RETAIL', description: 'Fictional goods',
    people: [{ id: randomUUID(), name: 'Fictional Owner', email: 'owner@example.test', phone: '+12015550123', title: 'CEO', dob: '1990-01-01', address, pan: '',
      residenceCountry: 'US', identityMethod: 'SSN_LAST4', ssnLast4: '1234', identityType: 'DRIVING_LICENSE', identityReference: '', ownership: 100,
      roles: ['REPRESENTATIVE', 'OWNER', 'CONTROLLER'] }],
    support: { email: 'help@example.test', phone: '', website: '', address: null, showPhone: false }, descriptor: 'FICTIONAL GOODS', shortDescriptor: '',
    bank: { holder: 'Fictional Goods Inc', account: '000123456789', ifsc: '', aba: '011000015', accountType: 'CHECKING', routingCountry: 'US' },
    capabilities: ['CARD_PAYMENTS'], pep: false, complexOwnership: false, sourceOfFunds: '', beneficiaryClass: '', extras: { fraud: 'BASELINE', tax: false, climate: false },
  });
}

describe('US onboarding (TEST submission)', () => {
  it('a complete US company has no issues and can be submitted in TEST', () => {
    const p = usProfile();
    expect(usIssues(p, true)).toEqual([]);
    expect(supportsVerification(p)).toBe(true);
    expect(issues(p, true)).toEqual([]);
  });

  it('lists what a US application still needs on Review', () => {
    const p = usProfile();
    p.taxIdentifiers = {}; p.stateOfFormation = ''; p.bank.aba = ''; delete p.bank.accountType; p.people[0]!.roles = ['REPRESENTATIVE', 'OWNER'];
    const paths = issues(p, true).map((i) => i.path);
    for (const path of ['taxIdentifiers.US', 'stateOfFormation', 'bank.aba', 'bank.accountType', 'people']) expect(paths).toContain(path);
    expect(issuesForStep(p, 'tax')).toEqual([]); // Continue only blocks on formats...
    expect(issuesForStep(p, 'tax', true).map((i) => i.path)).toContain('stateOfFormation'); // ...but the step is not ticked done.
  });

  it('checks US formats on each step without blocking empty drafts', () => {
    const p = usProfile();
    expect(issuesForStep(p, 'business')).toEqual([]);
    p.address.postal = '500001'; p.address.region = 'Telangana'; p.phone = '+919000000000';
    const paths = issuesForStep(p, 'business').map((i) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['address.postal', 'address.region', 'phone']));
    p.bank.account = '12';
    expect(issuesForStep(p, 'bank').map((i) => i.path)).toContain('bank.account');
    expect(issues(profileSchema.parse({ ...usProfile(), legalName: '', taxIdentifiers: {} }))).toEqual([]);
  });

  it('lets a sole proprietor use SSN last 4 instead of an EIN', () => {
    const p = usProfile('SOLE_PROPRIETOR');
    p.taxIdentifiers = {};
    expect(usIssues(p, true).map((i) => i.path)).not.toContain('taxIdentifiers.US');
    p.people[0]!.identityMethod = 'GOVERNMENT_ID'; p.people[0]!.identityReference = 'FICTIONAL-DL';
    expect(usIssues(p, true).map((i) => i.path)).toContain('taxIdentifiers.US');
  });

  it('needs the representative to be 18 or older', () => {
    const p = usProfile();
    p.people[0]!.dob = `${new Date().getUTCFullYear() - 10}-01-01`;
    expect(usIssues(p, false).some((i) => i.path === 'people.0.dob' && /18/.test(i.message))).toBe(true);
  });

  it('asks for US documents: EIN letter, articles, voided check, state ID', () => {
    const r = requirements(usProfile());
    expect(r.find((x) => x.key === 'TAX:business')?.types).toContain('EIN_LETTER');
    expect(r.find((x) => x.key === 'BUSINESS:business')?.types).toContain('FORMATION_DOCUMENT');
    expect(r.find((x) => x.key === 'BANK:business')?.types).toContain('VOIDED_CHECK');
    expect(r.find((x) => x.key.startsWith('IDENTITY:'))?.types).toEqual(['DRIVING_LICENSE']);
    expect(r.every((x) => x.basis === 'US_SANDBOX_ONBOARDING_1')).toBe(true);
  });
});

function ukProfile(entity: Profile['entity'] = 'COMPANY'): Profile {
  const p = usProfile(entity);
  const address = { line1: '1 Fictional Street', line2: '', city: 'London', region: '', postal: 'SW1A 1AA' };
  return profileSchema.parse({
    ...p, country: 'GB', businessStructure: entity === 'COMPANY' ? 'UK_LTD' : undefined, stateOfFormation: undefined,
    taxIdentifiers: { GB: '1234567890' }, registration: entity === 'COMPANY' ? '12345678' : '', vatNumber: 'GB123456789', pscConfirmed: true,
    legalName: 'Fictional Goods Ltd', address, phone: '+442071234567',
    people: [{ ...p.people[0]!, address, phone: '+442071234567', residenceCountry: 'GB', identityMethod: undefined, ssnLast4: undefined,
      identityType: 'PASSPORT', identityReference: 'FICTIONAL-PASSPORT', roles: ['REPRESENTATIVE', 'OWNER', 'DIRECTOR'] }],
    bank: { holder: 'Fictional Goods Ltd', account: '12345678', ifsc: '', sortCode: '123456', routingCountry: 'GB' },
  });
}

describe('UK onboarding (TEST submission)', () => {
  it('a complete UK limited company has no issues and can be submitted in TEST', () => {
    const p = ukProfile();
    expect(localIssues(p, true)).toEqual([]);
    expect(supportsVerification(p)).toBe(true);
    expect(issues(p, true)).toEqual([]);
  });

  it('lists what a UK application still needs on Review: UTR, CRN, sort code, directors, PSC', () => {
    const p = ukProfile();
    p.taxIdentifiers = {}; p.registration = ''; p.bank.sortCode = ''; p.pscConfirmed = false; p.people[0]!.roles = ['REPRESENTATIVE'];
    const paths = issues(p, true).map((i) => i.path);
    for (const path of ['taxIdentifiers.GB', 'registration', 'bank.sortCode', 'pscConfirmed', 'people']) expect(paths).toContain(path);
  });

  it('checks UK formats on each step: postcode, +44 phone, CRN, VAT, 8-digit account', () => {
    const p = ukProfile();
    expect(issuesForStep(p, 'business')).toEqual([]);
    p.address.postal = '19801'; p.phone = '+12015550123';
    expect(issuesForStep(p, 'business').map((i) => i.path)).toEqual(expect.arrayContaining(['address.postal', 'phone']));
    p.registration = '123'; p.vatNumber = '123';
    expect(issuesForStep(p, 'tax').map((i) => i.path)).toEqual(expect.arrayContaining(['registration', 'vatNumber']));
    p.bank.account = '1234';
    expect(issuesForStep(p, 'bank').map((i) => i.path)).toContain('bank.account');
    expect(localIssues({ ...ukProfile(), registration: 'SC123456' }, false)).toEqual([]);
  });

  it('a sole trader needs no CRN, directors or PSC confirmation', () => {
    const p = ukProfile('SOLE_PROPRIETOR');
    p.pscConfirmed = undefined; p.people[0]!.roles = ['REPRESENTATIVE', 'OWNER'];
    expect(localIssues(p, true)).toEqual([]);
  });

  it('asks for UK documents: incorporation, articles, HMRC letter, VAT certificate, residence permit', () => {
    const r = requirements(ukProfile());
    expect(r.find((x) => x.key === 'BUSINESS:business')?.types).toContain('CERT_INCORPORATION');
    expect(r.find((x) => x.key === 'CONSTITUTION:business')?.types).toContain('ARTICLES_OF_ASSOCIATION');
    expect(r.find((x) => x.key === 'TAX:business')?.types).toContain('HMRC_LETTER');
    expect(r.some((x) => x.key === 'VAT:business')).toBe(true);
    expect(r.find((x) => x.key === 'ADDRESS:business')?.types).toContain('COUNCIL_TAX_BILL');
    expect(r.every((x) => x.basis === 'GB_SANDBOX_ONBOARDING_1')).toBe(true);
  });
});

describe('India business structures', () => {
  it.each(['IN_PRIVATE_LIMITED', 'IN_PUBLIC_LIMITED', 'IN_OPC', 'IN_LLP', 'IN_SOLE_PROPRIETOR'] as const)('accepts %s and keeps India submission available', value => {
    const base = profileSchema.parse({ ...usProfile(), country: 'IN', taxIdentifiers: undefined, stateOfFormation: undefined });
    const p = profileSchema.parse({ ...base, businessStructure: value });
    expect(p.businessStructure).toBe(value);
    expect(supportsVerification(p)).toBe(true);
  });
});
