import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OnboardingExtras } from './OnboardingExtras';
import { blankProfile } from './onboardingModel';
import { profileSchema } from '../contracts/onboarding';
afterEach(cleanup);
it('saves plan preferences without activating fraud, tax or climate services',()=>{
 const profile=blankProfile(),change=vi.fn();
 render(<OnboardingExtras step="fraud" profile={profile} onChange={change} onNext={vi.fn()}/>);
 fireEvent.click(screen.getByRole('button',{name:/^Recommended/}));
 expect(change).toHaveBeenCalledWith({fraud:'STANDARD'});
 expect(profile.extras).toEqual({fraud:'BASELINE',tax:false,climate:false});
 expect(screen.getByRole('status')).toHaveTextContent('No charges or contributions');
});
it('badges the tier recommended from the merchant’s own answers, without choosing it',()=>{
 const change=vi.fn();
 render(<OnboardingExtras step="fraud" profile={{...blankProfile(),capabilities:['CROSS_BORDER']}} onChange={change} onNext={vi.fn()}/>);
 expect(screen.getAllByText('Recommended · preview')).toHaveLength(1);
 expect(screen.getByRole('button',{name:/^Recommended · preview\s*Plus/})).toHaveAttribute('aria-pressed','false');
 cleanup();
 render(<OnboardingExtras step="fraud" profile={{...blankProfile(),pep:true}} onChange={change} onNext={vi.fn()}/>);
 expect(screen.getByRole('button',{name:/^Recommended · preview\s*Pro/})).toBeVisible();
 expect(change).not.toHaveBeenCalled();
});
it('persists validated preferences and rejects activation or unsupported rates',()=>{
 const p={...blankProfile(),extraPreferences:{fraud:'PLUS',climateBasisPoints:100,thresholdMinor:'10000',deferClimate:true,taxCategory:'Software'}};
 expect(profileSchema.safeParse(p).success).toBe(true);
 expect(profileSchema.safeParse({...p,extras:{fraud:'PLUS',tax:true,climate:true}}).success).toBe(false);
 expect(profileSchema.safeParse({...p,extraPreferences:{climateBasisPoints:200}}).success).toBe(false);
 expect(profileSchema.safeParse({...p,extraPreferences:{thresholdMinor:'-10'}}).success).toBe(false);
});
it('resumes the chosen climate rate and clears it when skipped',()=>{
 const next=vi.fn();
 render(<OnboardingExtras step="climate" profile={{...blankProfile(),extraPreferences:{climateBasisPoints:100}}} onChange={vi.fn()} onNext={next}/>);
 expect(screen.getByRole('button',{name:'1% of revenue'})).toHaveAttribute('aria-pressed','true');
 fireEvent.click(screen.getByRole('button',{name:'No thanks'}));
 expect(next).toHaveBeenCalledWith({climateBasisPoints:0,deferClimate:false,thresholdMinor:''});
});
it('shows tax category selection and permits skipping',()=>{
 const next=vi.fn(),change=vi.fn();
 render(<OnboardingExtras step="taxExtra" profile={blankProfile()} onChange={change} onNext={next}/>);
 fireEvent.change(screen.getByRole('combobox'),{target:{value:'Software'}});
 expect(change).toHaveBeenCalledWith({taxCategory:'Software'});
 fireEvent.click(screen.getByRole('button',{name:'Skip for now'}));expect(next).toHaveBeenCalledOnce();
});

it('shows the selected 0.5 percent starting card and an explicitly non-financial badge preview',()=>{
 render(<OnboardingExtras step="climate" profile={{...blankProfile(),extraPreferences:{climateBasisPoints:50}}} onChange={vi.fn()} onNext={vi.fn()}/>);
 expect(screen.getByRole('button',{name:'0.5% of revenue'})).toHaveAttribute('aria-pressed','true');
 expect(screen.getByText('STARTING')).toBeVisible();
 expect(screen.getByRole('button',{name:'Continue with 0.5%'})).toBeVisible();
 expect(screen.getByText('Badge preview only · No contribution is collected.')).toBeVisible();
 expect(screen.queryByText(/Services are not connected/)).not.toBeInTheDocument();
});
