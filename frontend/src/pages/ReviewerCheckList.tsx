/** Reviewer view: one row per verification check, in plain words, with a count of what still needs attention. */
export interface ReviewCheck {
    kind: string;
    state: string;
    reason: string;
    slot: string;
    source: string;
    simulated?: boolean;
    mode?: 'SANDBOX' | 'MOCK_SIMULATION';
}

const NAMES: Record<string, string> = {
    SANCTIONS: 'Sanctions lists (OFAC, UK, UN)', ADDRESS: 'Address', BANK: 'Bank account', IDENTITY: 'Identity document',
    BUSINESS: 'Business registration', TAX: 'Tax ID', OWNERSHIP: 'Ownership', EDD: 'Enhanced due diligence',
    PAN: 'PAN', AADHAAR: 'Aadhaar', GSTIN: 'GSTIN', CIN: 'CIN / LLPIN',
};
const REASONS: Record<string, string> = {
    provider_review: 'The check asked for a person to look at it.',
    jurisdiction_requires_edd: 'Extra checks are required for this country.',
};
const SOURCES: Record<string, string> = { PROVIDER_SANDBOX: 'Automatic (TEST)', MANUAL_REVIEW: 'Reviewer', NOT_CONNECTED: 'Not connected' };

export type CheckResult = 'Passed' | 'Failed' | 'Needs review' | 'In progress' | 'Not connected' | 'Retrying';
export function resultOf(c: Pick<ReviewCheck, 'state' | 'reason'>): CheckResult {
    if (c.state === 'PASSED') return 'Passed';
    if (c.state === 'FAILED') return 'Failed';
    if (c.state === 'PENDING') return c.reason === 'provider_review' ? 'Needs review' : 'In progress';
    if (c.state === 'UNKNOWN') return 'Retrying';
    return 'Not connected';
}
const TONE: Record<CheckResult, string> = { Passed: 'good', Failed: 'bad', 'Needs review': 'warn', 'In progress': 'muted', 'Not connected': 'muted', Retrying: 'muted' };

const plainKind = (kind: string) => NAMES[kind] ?? kind.charAt(0) + kind.slice(1).toLowerCase().replace(/_/g, ' ');
const plainReason = (reason: string) => REASONS[reason] ?? (/^[a-z_]+$/.test(reason) ? reason.replace(/_/g, ' ') : reason);
function subjectOf(slot: string, people: readonly { id: string; name?: string }[]) {
    const id = slot.split(':')[1] ?? '';
    if (id === 'business' || !id) return 'Business';
    return people.find(p => p.id === id)?.name?.trim() || 'Person';
}

export function ReviewerCheckList({ checks, people }: { checks: readonly ReviewCheck[]; people: readonly { id: string; name?: string }[] }) {
    if (checks.length === 0) return null;
    const results = checks.map(resultOf);
    const count = (r: CheckResult) => results.filter(x => x === r).length;
    const attention = count('Failed') + count('Needs review');
    const summary = (['Passed', 'Failed', 'Needs review', 'In progress', 'Not connected', 'Retrying'] as const).filter(r => count(r) > 0).map(r => count(r) + ' ' + r.toLowerCase()).join(' · ');
    return <section className="reviewer-checks" aria-labelledby="reviewer-checks-title" data-testid="reviewer-check-list">
        <h3 id="reviewer-checks-title">Checks</h3>
        <p data-testid="reviewer-check-summary">{attention > 0 ? <strong>{attention} need{attention === 1 ? 's' : ''} your attention. </strong> : null}{summary}</p>
        <table className="table">
            <thead><tr><th scope="col">Check</th><th scope="col">For</th><th scope="col">Result</th><th scope="col">How</th><th scope="col">Note</th></tr></thead>
            <tbody>{checks.map((c, i) => <tr key={c.slot + c.kind + i}>
                <td>{plainKind(c.kind)}</td>
                <td>{subjectOf(c.slot, people)}</td>
                <td><span className={'reviewer-check-result ' + TONE[results[i] as CheckResult]}>{results[i]}</span></td>
                <td>{SOURCES[c.source] ?? c.source}{c.simulated || c.mode === 'MOCK_SIMULATION' ? <><br/><small>DEMO / NOT GOVERNMENT VERIFIED</small></> : null}</td>
                <td>{plainReason(c.reason)}</td>
            </tr>)}</tbody>
        </table>
    </section>;
}
