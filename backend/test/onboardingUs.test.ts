import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { issues, issuesForStep, profileSchema, requirements, supportsVerification, usIssues, type Profile } from '../src/onboarding/policy.js';

/** United States onboarding (TEST draft collection). Fictional values only. */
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

describe('US onboarding collection (draft only)', () => {
  it('a complete US company has no US issues, but submission stays off', () => {
    const p = usProfile();
    expect(usIssues(p, true)).toEqual([]);
    expect(supportsVerification(p)).toBe(false);
    expect(issues(p, true).map((i) => i.path)).toEqual(['country']);
  });

  it('lists what a US application still needs on Review', () => {
    const p = usProfile();
    p.taxIdentifiers = {}; p.stateOfFormation = ''; p.bank.aba = ''; delete p.bank.accountType; p.people[0]!.roles = ['REPRESENTATIVE', 'OWNER'];
    const paths = issues(p, true).map((i) => i.path);
    for (const path of ['taxIdentifiers.US', 'stateOfFormation', 'bank.aba', 'bank.accountType', 'people', 'country']) expect(paths).toContain(path);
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
    expect(r.every((x) => x.basis === 'GLOBAL_COLLECTION_1:DRAFT_COLLECTION')).toBe(true);
  });
});
