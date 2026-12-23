import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {useState} from 'react';
import {RepresentativeVerification} from './RepresentativeVerification';
import {newPerson,type Profile} from './onboardingModel';
afterEach(cleanup);
function Fixture({country='IN',initial=newPerson()}:{country?:string;initial?:Profile['people'][number]}){const [person,setPerson]=useState(initial);return <><RepresentativeVerification person={person} businessCountry={country} onChange={setPerson}/><output data-testid="saved">{JSON.stringify(person)}</output></>;}
it('renders country and state selectors, postal before state, and hides US SSN for India',()=>{
 render(<Fixture/>);expect(screen.getByLabelText('Home address country')).toHaveValue('IN');
 expect(screen.getByLabelText('State / Province').tagName).toBe('SELECT');
 expect(screen.getByLabelText('ZIP / Postal code').compareDocumentPosition(screen.getByLabelText('State / Province'))&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(screen.queryByLabelText('Last 4 digits of Social Security number or ITIN')).toBeNull();
 fireEvent.change(screen.getByLabelText('State / Province'),{target:{value:'Andhra Pradesh'}});
 expect(screen.getByTestId('saved')).toHaveTextContent('Andhra Pradesh');
});
it('offers masked SSN only for US account and US resident and switches to government ID',()=>{
 render(<Fixture country="US"/>);const ssn=screen.getByLabelText('Last 4 digits of Social Security number or ITIN');expect(ssn).toHaveAttribute('type','password');
 fireEvent.change(ssn,{target:{value:'1234'}});expect(screen.getByTestId('saved')).toHaveTextContent('"ssnLast4":"1234"');
 fireEvent.click(screen.getByRole('button',{name:'Provide a government-issued ID number instead'}));
 expect(screen.queryByLabelText('Last 4 digits of Social Security number or ITIN')).toBeNull();
 expect(screen.getByLabelText('Government-issued ID number')).toHaveAttribute('type','password');
 expect(screen.getByTestId('saved')).not.toHaveTextContent('1234');
});
it('clears obsolete SSN when residence changes without changing the business country',()=>{
 render(<Fixture country="US" initial={{...newPerson(),residenceCountry:'US',identityMethod:'SSN_LAST4',ssnLast4:'1234'}}/>);
 fireEvent.change(screen.getByLabelText('Home address country'),{target:{value:'IN'}});
 expect(screen.queryByLabelText('Last 4 digits of Social Security number or ITIN')).toBeNull();
 expect(screen.getByTestId('saved')).not.toHaveTextContent('1234');
});
it('normalizes phone input and records ownership declaration without inventing an exact ownership percentage',()=>{
 render(<Fixture/>);fireEvent.change(screen.getByLabelText('Phone number'),{target:{value:'9000000000'}});
 expect(screen.getByLabelText('Phone number')).toHaveValue('+919000000000');
 fireEvent.click(screen.getByLabelText('I own 25% or more of the company.'));
 expect(screen.getByTestId('saved')).toHaveTextContent('"owns25Percent":true');
 expect(screen.getByTestId('saved')).toHaveTextContent('"ownership":0');
});

it('shows applicable government identity fields immediately and keeps the selected calling code compact',()=>{
 render(<Fixture/>);
 expect(screen.getByLabelText('Government-issued ID number')).toBeVisible();
 expect(screen.getByLabelText('Identity document type')).toBeVisible();
 const selector=screen.getByLabelText('Phone country code') as HTMLSelectElement;
 expect(selector.selectedOptions[0]?.textContent).toBe('🇮🇳 +91');
 fireEvent.change(selector,{target:{value:'US'}});
 expect(selector.selectedOptions[0]?.textContent).toBe('🇺🇸 +1');
});

it('reveals the sole-owner question without a default answer and clears it when unchecked',()=>{
 render(<Fixture/>);
 expect(screen.queryByRole('radio',{name:'Yes'})).toBeNull();
 const checkbox=screen.getByLabelText('I own 25% or more of the company.');
 fireEvent.click(checkbox);
 expect(screen.getByRole('radio',{name:'Yes'})).not.toBeChecked();
 expect(screen.getByRole('radio',{name:'No'})).not.toBeChecked();
 fireEvent.click(screen.getByRole('radio',{name:'No'}));
 expect(screen.getByTestId('saved')).toHaveTextContent('"onlyOwner25Percent":false');
 fireEvent.click(screen.getByRole('radio',{name:'Yes'}));
 expect(screen.getByTestId('saved')).toHaveTextContent('"onlyOwner25Percent":true');
 fireEvent.click(checkbox);
 expect(screen.queryByRole('radio',{name:'Yes'})).toBeNull();
 expect(screen.getByTestId('saved')).not.toHaveTextContent('onlyOwner25Percent');
});
