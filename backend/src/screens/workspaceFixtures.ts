/** Read-only sandbox projections for the November 20 operations wireframes.
 * No bank connection, fraud evaluation, policy sign-off, or financial effect.
 */
import { LEGAL_ENTITIES, MERCHANTS } from '../database/fixtures.js';
import type { ScreenDef } from './types.js';
const at = (now: number) => new Date(now).toISOString();
export const workspaceFixtures: ScreenDef[] = [
  {
    id: 'ZP-BRW-015', title: 'Balances & Accounts', area: 'area.finance', scoped: true,
    generate: ({ now }) => MERCHANTS.flatMap((merchant, index) => merchant.currencies.map((currency, offset) => ({
      id: `bal_${merchant.id.slice(4)}_${currency.toLowerCase()}`, status: 'SIMULATED', version: 1,
      tenantId: merchant.tenantId, merchantId: merchant.id, legalEntityId: merchant.legalEntityId, environment: 'TEST' as const,
      fields: { merchant: merchant.displayName, currency, account: `${merchant.displayName} · ${currency} account`,
        available: { minor: String((index + 1) * 125000 + offset * 15000), currency }, pending: { minor: String((index + 1) * 25000), currency },
        bankAccount: `••${String(7421 + index * 137 + offset).slice(-4)}`, evidence: 'Synthetic balance example. No bank-confirmed available funds.',
      }, timeline: [{ at: at(now), event: 'Sandbox account projection created', actor: 'Fixture generator' }], updatedAt: at(now),
    }))),
    summary: (rows) => [{ label: 'Sandbox accounts', value: String(rows.length) }, { label: 'Currencies', value: String(new Set(rows.map((row) => row.fields.currency)).size) }], actions: {},
  },
  {
    id: 'ZP-BRW-016', title: 'Fraud & Risk', area: 'area.risk_compliance', scoped: false,
    generate: ({ now }) => LEGAL_ENTITIES.flatMap((entity) => ([
      ['Card velocity', 'More than five token references per source in one hour', 'BLOCK'],
      ['High-value review', 'Amount exceeds the approved merchant threshold', 'REVIEW'],
      ['Country mismatch', 'Verified issuer country differs from the declared buyer country', 'REVIEW'],
      ['Customer authentication', 'Provider requires additional customer authentication', 'CHALLENGE'],
      ['Disposable email', 'Email domain appears on the configured review list', 'BLOCK'],
    ] as const).map(([name, condition, action], index) => ({
      id: `rule_${entity.id}_${index + 1}`, status: index === 4 ? 'DISABLED' : 'DRAFT', version: 1, legalEntityId: entity.id, environment: 'TEST' as const,
      fields: { name, condition, action, hits: 0, policyVersion: 'sandbox-v1', legalCell: entity.id,
        notice: 'Read-only rule example. A fraud evaluator and rule publishing workflow are not connected.' },
      timeline: [{ at: at(now), event: 'Sandbox rule draft created', actor: 'Fixture generator' }], updatedAt: at(now),
    }))),
    summary: (rows) => [{ label: 'Rule drafts', value: String(rows.filter((row) => row.status === 'DRAFT').length) }, { label: 'Enabled live rules', value: '0' }], actions: {},
  },
  {
    id: 'ZP-BRW-017', title: 'Compliance & Policies', area: 'area.risk_compliance', scoped: false,
    generate: ({ now }) => LEGAL_ENTITIES.flatMap((entity) => ['AML & CTF Policy', 'Sanctions Screening Policy', 'Payment Data Security', 'Data Retention Policy'].map((name, index) => ({
      id: `policy_${entity.id}_${index + 1}`, status: 'UNVERIFIED', version: 1, legalEntityId: entity.id, environment: 'TEST' as const,
      fields: { name, policyVersion: 'sandbox-v1', owner: index === 2 ? 'Security' : index === 3 ? 'Privacy / Legal' : 'Compliance',
        nextReview: new Date(now + (index + 1) * 86400000 * 30).toISOString().slice(0, 10), acknowledgement: 'Not recorded', legalCell: entity.id,
        evidence: 'Illustrative policy inventory only. No signed policy, certification, or personal acknowledgement is asserted.' },
      timeline: [{ at: at(now), event: 'Unverified sandbox policy reference created', actor: 'Fixture generator' }], updatedAt: at(now),
    }))),
    summary: (rows) => [{ label: 'Policy references', value: String(rows.length) }, { label: 'Verified approvals', value: '0' }], actions: {},
  },
];
