import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { OnboardingReview } from './OnboardingReview';
import { blankProfile } from './onboardingModel';
it('summarizes saved details, masks identifiers and keeps optional preferences distinct from activation', () => {
 const profile=blankProfile();profile.legalName='Fictional Review Ltd';profile.pan='ABCDE1234F';profile.bank.account='123456789012';profile.extraPreferences={fraud:'STANDARD',taxCategory:'Software',climateBasisPoints:50};
 const edit=vi.fn();render(<OnboardingReview profile={profile} confirmed={false} issues={[]} documentCount={0} documentTotal={2} onEdit={edit} emailField={null}/>);
 expect(screen.getByText('•••• 234F')).toBeVisible();expect(screen.getByText('•••• 9012')).toBeVisible();expect(screen.queryByText('ABCDE1234F')).toBeNull();expect(screen.queryByText('123456789012')).toBeNull();
 expect(screen.getAllByText('Selected')).toHaveLength(3);expect(screen.queryByText('On')).toBeNull();expect(screen.getByText('0.5% of revenue preference')).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'Edit Public details'}));expect(edit).toHaveBeenLastCalledWith('public');
 fireEvent.click(screen.getByRole('button',{name:'Edit Account security'}));expect(edit).toHaveBeenLastCalledWith('security');
});
