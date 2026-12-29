import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ReviewerCheckList, resultOf } from './ReviewerCheckList';

const people = [{ id: 'p1', name: 'John Sample' }];
const checks = [
    { kind: 'SANCTIONS', state: 'PASSED', reason: 'No match', slot: 'IDENTITY:p1', source: 'PROVIDER_SANDBOX' },
    { kind: 'ADDRESS', state: 'PENDING', reason: 'provider_review', slot: 'ADDRESS:business', source: 'PROVIDER_SANDBOX' },
    { kind: 'BANK', state: 'PASSED', reason: 'Deposits confirmed', slot: 'BANK:business', source: 'PROVIDER_SANDBOX', simulated: true, mode: 'MOCK_SIMULATION' as const },
    { kind: 'IDENTITY', state: 'UNAVAILABLE', reason: 'Authorised provider access is not configured.', slot: 'IDENTITY:p1', source: 'NOT_CONNECTED' },
];

describe('ReviewerCheckList', () => {
    it('maps check states to plain results', () => {
        expect(resultOf({ state: 'PASSED', reason: '' })).toBe('Passed');
        expect(resultOf({ state: 'FAILED', reason: '' })).toBe('Failed');
        expect(resultOf({ state: 'PENDING', reason: 'provider_review' })).toBe('Needs review');
        expect(resultOf({ state: 'PENDING', reason: 'queued' })).toBe('In progress');
        expect(resultOf({ state: 'UNKNOWN', reason: '' })).toBe('Retrying');
        expect(resultOf({ state: 'UNAVAILABLE', reason: '' })).toBe('Not connected');
    });

    it('lists every check in plain words with a summary', () => {
        render(<ReviewerCheckList checks={checks} people={people} />);
        expect(screen.getByTestId('reviewer-check-summary')).toHaveTextContent('1 needs your attention. 2 passed · 1 needs review · 1 not connected');
        const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
        expect(rows).toHaveLength(4);
        expect(rows[0]).toHaveTextContent('Sanctions lists (OFAC, UK, UN)John SamplePassedAutomatic (TEST)No match');
        expect(rows[1]).toHaveTextContent('AddressBusinessNeeds review');
        expect(rows[1]).toHaveTextContent('The check asked for a person to look at it.');
        expect(rows[2]).toHaveTextContent('DEMO / NOT GOVERNMENT VERIFIED');
        expect(rows[3]).toHaveTextContent('Identity documentJohn SampleNot connectedNot connected');
    });

    it('shows nothing when there are no checks', () => {
        const { container } = render(<ReviewerCheckList checks={[]} people={people} />);
        expect(container).toBeEmptyDOMElement();
    });
});
