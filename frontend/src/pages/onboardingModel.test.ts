import { describe, it, expect } from 'vitest';
import { blankProfile, newPerson, steps, stages, labels, referenceHeadings, referenceDescriptions, normalStep, sidebarSteps, sidebarKey } from './onboardingModel';
describe('reference-sidebar merchant onboarding model', () => {
    it('starts with empty personal data, no paid extras and no invented verification', () => { const p = blankProfile(); expect(p.legalName).toBe(''); expect(p.pan).toBe(''); expect(p.people[0]?.name).toBe(''); expect(p.extras).toEqual({ fraud: 'BASELINE', tax: false, climate: false }); expect(p.capabilities).toEqual([]); expect(p.pep).toBeNull(); expect(p).not.toHaveProperty('verified'); });
    it('keeps all four stages and fifteen navigable substeps distinct', () => { expect(stages).toHaveLength(4); expect(steps).toHaveLength(15); expect(new Set(steps.map(x => x[0])).size).toBe(15); expect(steps.at(-1)?.[0]).toBe('review'); });
    it('creates independent owner/address objects and unique identifiers', () => { const a = blankProfile(), b = blankProfile(); a.people[0]!.name = 'Fictional Person'; a.address.city = 'Fictional City'; expect(b.people[0]?.name).toBe(''); expect(b.address.city).toBe(''); expect(newPerson().id).not.toBe(newPerson().id); });
    it.each(['INDIVIDUAL', 'SOLE_PROPRIETOR', 'PARTNERSHIP', 'LLP', 'COMPANY', 'TRUST'])('offers readable business structure %s', type => { expect(labels[type]).toBeTruthy(); });
});

it('uses the reference headings with ZoikoPay branding and keeps all steps covered', () => {
 for (const [step] of steps) expect(referenceHeadings[step!]).toBeTruthy();
 expect(referenceHeadings.businessType).toBe('Let’s start with your business type');
 expect(referenceHeadings.security).toBe('Keep your account secure');
 expect(referenceDescriptions.businessType).toContain('ZoikoPay');
 expect(JSON.stringify(referenceDescriptions)).not.toContain('Stripe');
});

it('matches the reference sidebar labels and order while retaining required bank and document steps', () => {
 expect(stages.map(s => s.title)).toEqual(['Verify your business', 'Secure your account', 'Add extras', 'Review and submit']);
 expect(steps.filter(s => ['business','representative','owners','products','public','descriptor'].includes(s[0]!)).map(s => s[1])).toEqual(['Business details','Account representative','Business owners','Products or services','Public details','Statement descriptor']);
 expect(steps.some(s => s[0] === 'bank')).toBe(true); expect(steps.some(s => s[0] === 'documents')).toBe(true);
});

it('resumes the retired structure page on the combined business type screen', () => { expect(normalStep('businessStructure')).toBe('businessType'); expect(steps.some(s=>s[0]==='businessStructure')).toBe(false); });

it('shows Business owners immediately after Account representative with its own active state',()=>{
 const index=sidebarSteps.findIndex(([key])=>key==='representative');
 expect(sidebarSteps[index+1]).toEqual(['owners','Business owners']);
 expect(sidebarKey('owners')).toBe('owners');
 expect(sidebarKey('representative')).toBe('representative');
});
