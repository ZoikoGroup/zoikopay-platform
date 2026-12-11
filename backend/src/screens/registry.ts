/**
 * Console screens ZP-BRW-001 … 014 (Business Requirements 01-05 §07).
 *
 * For each screen: the fields its wireframe lists, the statuses it needs, and
 * the actions with the rule the spec states ("requester cannot final-approve",
 * "reason mandatory for refusal", "step-up / dual control", …).
 *
 * DEVELOPMENT FIXTURES: every record is fictional TEST data. Nothing here
 * moves money or calls a provider; decisions only change these mock records
 * and are audited.
 */
import { allMerchants, FIXTURE_IDS, LEGAL_ENTITIES, MERCHANTS, ONBOARDED_PREFIX, registerTestMerchant } from "../database/fixtures.js";
import { BILLING_SCREENS } from "./billing.js";
import { DEVELOPER_SCREENS } from "./developers.js";
import { PRODUCT_SCREENS } from "./products.js";
import { FINANCE_SCREENS } from "./finance.js";
import { DAY, HOUR, count, country, iso, money, people, pick, rng, scope } from "./fixtureKit.js";
import type { Persona } from "../authorization/permissions.js";
import { balanceSummary } from "./balance.js";
import { randomBytes } from "node:crypto";
import { deliverableUrl } from "../services/webhooks.js";
import type { Merchant } from "../types/domain.js";
import type { ActionRule, Money, ScreenDef, ScreenRecord } from "./types.js";


// ---------------------------------------------------------------- ZP-BRW-002
const merchantApplications: ScreenDef = {
  id: "ZP-BRW-002", title: "Merchant Application & KYB Review", area: "area.merchants", scoped: true,
  generate: ({ now }) => {
    const r = rng(2002);
    const statuses = ["SUBMITTED", "IN_REVIEW", "IN_REVIEW", "INFO_REQUESTED", "APPROVED", "REJECTED"];
    return MERCHANTS.map((m, i) => {
      const status = statuses[i % statuses.length]!;
      const at = now - (i + 1) * 7 * HOUR;
      return {
        id: `app_${m.id.slice(4)}`, status, version: 1, ...scope(m),
        requestedBySub: people.owner.sub, requestedByName: people.owner.name,
        fields: {
          merchant: m.displayName, legalEntity: m.legalEntityId, country: country(m.legalEntityId),
          progress: `${[40, 70, 70, 55, 100, 100][i % 6]}%`,
          requestedMethods: ["card", ...(r() > 0.5 ? ["bank_transfer"] : [])],
          beneficialOwners: `${1 + Math.floor(r() * 3)} owners (redacted)`,
          documents: `${3 + Math.floor(r() * 4)} evidence references`,
          riskFindings: status === "INFO_REQUESTED" ? "Proof of address older than 3 months" : r() > 0.6 ? "PEP screening: no match" : "None",
          missingProof: status === "INFO_REQUESTED" ? "Updated proof of address" : "None",
          capabilityNotice: "No account capability until approved partner + legal cell + merchant terms",
        },
        timeline: [
          { at: iso(at), event: "Application submitted", actor: people.owner.name },
          ...(status !== "SUBMITTED" ? [{ at: iso(at + HOUR), event: "Review started", actor: people.comp.name }] : []),
        ],
        updatedAt: iso(at + HOUR),
      };
    });
  },
  summary: (rows) => [
    { label: "Awaiting review", value: count(rows, "SUBMITTED", "IN_REVIEW") },
    { label: "Information requested", value: count(rows, "INFO_REQUESTED") },
    { label: "Approved", value: count(rows, "APPROVED") },
    { label: "Rejected", value: count(rows, "REJECTED") },
  ],
  actions: {
    approve: { label: "Approve", from: ["SUBMITTED", "IN_REVIEW"], to: "APPROVED", deciders: ["PCOMP", "PRISK"], separation: true, reasonRequired: false, stepUp: false,
      source: "ZP-BRW-002 reviewer pane: approve/request/reject with reason",
      effect: (f) => ({ ...f, progress: "100%", ...(f.registrationNumber ? { riskFindings: "Screening: no match (TEST)", capabilities: "Proposed on the Capabilities tab, awaiting activation" } : {}) }),
      // An application made in the console proposes its payment methods on
      // ZP-BRW-003. They stay PROPOSED until an independent person activates them.
      // The approved business also becomes a TEST merchant (mer_new_N) of the
      // same tenant, which can take payments once its card capability is active.
      emits: (r, { at, actor }) => {
        if (!r.fields.registrationNumber || !r.tenantId) return [];
        const methods = Array.isArray(r.fields.requestedMethods) ? r.fields.requestedMethods : ["card"];
        const cell = String(r.fields.legalEntity ?? "cell_uk_01");
        const merchant = registerTestMerchant({ id: `${ONBOARDED_PREFIX}${r.id.slice("app_new_".length)}`, tenantId: r.tenantId, legalEntityId: cell,
          displayName: String(r.fields.merchant ?? r.id), currencies: [cell === "cell_uk_01" ? "GBP" : "EUR"], environment: "TEST" });
        r.fields = { ...r.fields, merchantAccount: merchant.id };
        // Like a new Stripe account: TEST API keys exist from the start. The secret is
        // shown masked; "Roll key" in Developers → API keys reveals a new one once.
        const key = (id: string, name: string, token: string): { screenId: string; record: ScreenRecord } => ({
          screenId: "ZP-STR-034",
          record: { id, status: "ACTIVE", version: 1, tenantId: merchant.tenantId, merchantId: merchant.id, legalEntityId: cell, environment: "TEST",
            fields: { merchant: merchant.displayName, name, token, lastUsed: "—" },
            timeline: [{ at, event: `Key created for ${merchant.displayName} after KYB approval`, actor }], updatedAt: at },
        });
        const tail = randomBytes(2).toString("hex");
        const keys = [
          key(`pk_${merchant.id.slice(4)}`, "Publishable key", `pk_test_${merchant.id.slice(4)}${tail}`),
          key(`sk_${merchant.id.slice(4)}`, "Secret key", `sk_test_••••${tail}`),
        ];
        return [...keys, ...methods.map((method) => ({
          screenId: "ZP-BRW-003",
          record: {
            id: `cap_${r.id.slice(4)}_${method}`, status: "PROPOSED", version: 1,
            tenantId: r.tenantId, merchantId: merchant.id, legalEntityId: cell, environment: "TEST" as const,
            ...(r.requestedBySub ? { requestedBySub: r.requestedBySub, requestedByName: r.requestedByName } : {}),
            fields: {
              merchant: r.fields.merchant ?? "", entity: cell, market: country(cell), method, currency: cell === "cell_uk_01" ? "GBP" : "EUR", psp: "mockpsp",
              effectiveFrom: at.slice(0, 10), effectiveTo: iso(Date.parse(at) + 365 * DAY).slice(0, 10),
              authoritySource: `KYB application ${r.id} (approved)`, contractRef: `CT-${r.id.slice(4).toUpperCase()}`, riskOwner: actor,
              reasonCode: "Awaiting independent activation",
              approvals: { Legal: "Pending", Risk: "Signed", Partner: "Signed", Security: "Signed", Finance: "Pending" },
            },
            timeline: [{ at, event: `Proposed after KYB application ${r.id} was approved`, actor }],
            updatedAt: at,
          },
        }))];
      } },
    request_info: { label: "Request information", from: ["SUBMITTED", "IN_REVIEW"], to: "INFO_REQUESTED", deciders: ["PCOMP", "PRISK"], separation: true, reasonRequired: true, stepUp: false,
      source: "ZP-BRW-002 reviewer pane" },
    reject: { label: "Reject", from: ["SUBMITTED", "IN_REVIEW", "INFO_REQUESTED"], to: "REJECTED", deciders: ["PCOMP", "PRISK"], separation: true, reasonRequired: true, stepUp: false,
      source: "ZP-BRW-002: decision reason mandatory for refusal" },
  },
  // TEST onboarding: a new KYB application, submitted for review. The creator is
  // the requester, so a different reviewer must approve it (maker-checker).
  create: {
    label: "New KYB application", deciders: ["MOWN", "POR", "PCOMP", "PRISK"],
    source: "ZP-BRW-002: merchant onboarding, TEST values only. No identity provider, registry or screening service is called.",
    fields: [
      { key: "businessName", label: "Legal business name", type: "text", required: true, hint: "Test value, e.g. Acme Test Ltd" },
      { key: "businessType", label: "Business type", type: "select", required: true, options: ["Private limited company", "Public limited company", "Sole trader", "Partnership", "Charity"] },
      { key: "registrationNumber", label: "Company registration number", type: "text", required: true, hint: "Test value, e.g. 12345678" },
      { key: "website", label: "Website", type: "text", hint: "e.g. https://acme.example" },
      { key: "ownerName", label: "Beneficial owner (full name)", type: "text", required: true },
      { key: "ownerEmail", label: "Owner email", type: "email", required: true, hint: "Use a test address, e.g. owner@acme.example" },
      { key: "idDocument", label: "Owner ID document", type: "select", required: true, options: ["Passport (TEST)", "Driving licence (TEST)", "National ID card (TEST)"] },
      { key: "addressProof", label: "Proof of address", type: "select", required: true, options: ["Utility bill (TEST)", "Bank statement (TEST)", "Council tax bill (TEST)"] },
      { key: "methods", label: "Payment methods wanted", type: "select", required: true, options: ["Card", "Card + bank transfer"] },
    ],
    check: ({ values, rows }) => rows.some((r) => String(r.fields.registrationNumber ?? "").toLowerCase() === (values.registrationNumber ?? "").toLowerCase())
      ? "An application with this registration number already exists." : null,
    build: ({ values, merchant, seq }) => ({
      id: `app_new_${seq}`, status: "SUBMITTED", event: "Application submitted", requested: true,
      fields: {
        merchant: values.businessName ?? "", legalEntity: merchant.legalEntityId, country: country(merchant.legalEntityId),
        progress: "10%",
        businessType: values.businessType ?? "", registrationNumber: values.registrationNumber ?? "", website: values.website || "—",
        requestedMethods: values.methods === "Card + bank transfer" ? ["card", "bank_transfer"] : ["card"],
        beneficialOwners: `1 owner: ${values.ownerName} (${values.ownerEmail})`,
        documents: `2 evidence references: ${values.idDocument}, ${values.addressProof}`,
        riskFindings: "Not screened yet",
        missingProof: "None",
        capabilityNotice: "No account capability until approved partner + legal cell + merchant terms",
      },
    }),
  },
};

// ---------------------------------------------------------------- ZP-BRW-003
const capabilities: ScreenDef = {
  id: "ZP-BRW-003", title: "Merchant Capabilities & Legal Cell Activation", area: "area.merchants", scoped: true,
  generate: ({ now }) => {
    const out: ScreenRecord[] = [];
    const statuses = ["ACTIVE", "PROPOSED", "DISABLED", "BLOCKED", "EXPIRED", "ACTIVE"];
    MERCHANTS.forEach((m, i) => {
      for (const [j, method] of ["card", "bank_transfer"].entries()) {
        const status = method === "bank_transfer" && i % 2 === 0 ? "DISABLED" : statuses[(i + j) % statuses.length]!;
        out.push({
          id: `cap_${m.id.slice(4)}_${method}`, status, version: 1, ...scope(m),
          requestedBySub: people.ops.sub, requestedByName: people.ops.name,
          fields: {
            merchant: m.displayName, entity: m.legalEntityId, market: country(m.legalEntityId), method, currency: m.currencies[0]!, psp: "mockpsp",
            effectiveFrom: iso(now - 30 * DAY).slice(0, 10), effectiveTo: iso(now + (status === "EXPIRED" ? -DAY : 335 * DAY)).slice(0, 10),
            authoritySource: "Partner agreement PA-2026-0" + (i + 1), contractRef: `CT-${m.id.slice(4).toUpperCase()}`, riskOwner: people.risk.name,
            reasonCode: { ACTIVE: "All scoped approvals current", PROPOSED: "Awaiting independent activation", DISABLED: "Default OFF: never requested",
              BLOCKED: "Sanctions screening hold", EXPIRED: "Effective window ended" }[status] ?? "",
            approvals: { Legal: status === "ACTIVE" ? "Signed" : "Pending", Risk: status === "ACTIVE" ? "Signed" : "Pending", Partner: "Signed", Security: "Signed", Finance: status === "ACTIVE" ? "Signed" : "Pending" },
          },
          timeline: [{ at: iso(now - 20 * DAY), event: status === "DISABLED" ? "Created with default OFF" : "Change requested", actor: people.ops.name }],
          updatedAt: iso(now - 2 * DAY),
        });
      }
    });
    return out;
  },
  summary: (rows) => [
    { label: "Active", value: count(rows, "ACTIVE") },
    { label: "Proposed", value: count(rows, "PROPOSED") },
    { label: "Disabled (default OFF)", value: count(rows, "DISABLED") },
    { label: "Blocked / expired", value: String(Number(count(rows, "BLOCKED")) + Number(count(rows, "EXPIRED"))) },
  ],
  actions: {
    activate: { label: "Activate", from: ["PROPOSED"], to: "ACTIVE", deciders: ["PCOMP", "PRISK", "PSEC", "PFIN", "PPSP"], separation: true, reasonRequired: false, stepUp: true,
      source: "ZP-BRW-003: reviewer separation, requester cannot final-approve",
      effect: (f) => ({ ...f, reasonCode: "All scoped approvals current", approvals: { Legal: "Signed", Risk: "Signed", Partner: "Signed", Security: "Signed", Finance: "Signed" } }) },
    block: { label: "Block", from: ["ACTIVE", "PROPOSED"], to: "BLOCKED", deciders: ["PCOMP", "PRISK", "PSEC"], separation: false, reasonRequired: true, stepUp: false,
      source: "ZP-BRW-003: reason codes for BLOCKED" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-006
const routing: ScreenDef = {
  id: "ZP-BRW-006", title: "Routing Policy Studio & Simulation", area: "area.routing", scoped: false,
  generate: ({ now }) => {
    const rows: [string, string, string, typeof people.ops][] = [
      ["rp_uk_cards", "ACTIVE", "cell_uk_01", people.ops], ["rp_uk_cards", "IN_REVIEW", "cell_uk_01", people.ops],
      ["rp_eu_cards", "ACTIVE", "cell_eu_01", people.comp], ["rp_eu_highvalue", "DRAFT", "cell_eu_01", people.ops],
      ["rp_uk_legacy", "RETIRED", "cell_uk_01", people.comp],
    ];
    return rows.map(([pid, status, cell, author], i) => ({
      id: `${pid}_v${status === "IN_REVIEW" ? 2 : 1}`, status, version: 1, legalEntityId: cell, environment: "TEST",
      requestedBySub: author.sub, requestedByName: author.name,
      fields: {
        policy: pid, policyVersion: status === "IN_REVIEW" ? "v2" : "v1", legalCell: cell, changeTicket: `CHG-${4100 + i}`, author: author.name,
        rules: [`method = card`, `amount ≤ ${cell === "cell_uk_01" ? "£5,000.00" : "€5,000.00"}`, `merchant tier ∈ {standard, plus}`, `provider ∈ {mockpsp}`],
        providers: ["mockpsp"], canaryScope: status === "IN_REVIEW" ? "5% of TEST traffic, 7 days" : "—",
        simulation: status === "DRAFT" ? "Not run" : "Deterministic: 1,000 sample intents → mockpsp 100%, 0 unroutable",
        rollbackRef: status === "IN_REVIEW" ? `${pid}_v1` : "—",
      },
      timeline: [{ at: iso(now - (10 - i) * DAY), event: `Policy ${status === "DRAFT" ? "drafted" : "submitted"}`, actor: author.name }],
      updatedAt: iso(now - (9 - i) * DAY),
    }));
  },
  summary: (rows) => [
    { label: "Active", value: count(rows, "ACTIVE") },
    { label: "In review", value: count(rows, "IN_REVIEW") },
    { label: "Drafts", value: count(rows, "DRAFT") },
  ],
  actions: {
    submit: { label: "Submit for review", from: ["DRAFT"], to: "IN_REVIEW", deciders: ["POR", "PCOMP"], separation: false, reasonRequired: false, stepUp: false,
      guard: (r) => (r.fields.simulation === "Not run" ? "Run a simulation before submitting (simulation trace required)." : null),
      source: "ZP-BRW-006: simulation trace deterministic and exportable" },
    simulate: { label: "Run simulation", from: ["DRAFT", "IN_REVIEW"], to: "", deciders: ["POR", "PCOMP"], separation: false, reasonRequired: false, stepUp: false,
      source: "ZP-BRW-006: simulate eligible paths" },
    promote: { label: "Approve promotion", from: ["IN_REVIEW"], to: "ACTIVE", deciders: ["POR", "PCOMP"], separation: true, reasonRequired: false, stepUp: true,
      source: "ZP-BRW-006: activation approvals maker/checker" },
    reject: { label: "Reject", from: ["IN_REVIEW"], to: "DRAFT", deciders: ["POR", "PCOMP"], separation: true, reasonRequired: true, stepUp: false,
      source: "ZP-BRW-006 approval panel" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-007
const connectors: ScreenDef = {
  id: "ZP-BRW-007", title: "Provider Capability & Connector Console", area: "area.partners", scoped: false,
  generate: ({ now }) => {
    const list: [string, string, string, string][] = [
      ["conn_mockpsp_uk", "mockpsp", "cell_uk_01", "CERTIFIED"], ["conn_mockpsp_eu", "mockpsp", "cell_eu_01", "CERTIFIED"],
      ["conn_northbank_uk", "Northbank Acquiring (fixture)", "cell_uk_01", "PENDING"], ["conn_eurolink_eu", "EuroLink Payments (fixture)", "cell_eu_01", "EXPIRED"],
    ];
    return list.map(([id, provider, cell, status], i) => ({
      id, status, version: 1, legalEntityId: cell, environment: "TEST",
      requestedBySub: people.ops.sub, requestedByName: people.ops.name,
      fields: {
        provider, entity: cell, market: country(cell), env: "TEST", health: provider === "mockpsp" ? "live" : "not connected",
        accountFingerprint: `acct_…${(4821 + i * 137).toString(16)}`, webhookKeyRef: `whk_ref_${i + 1} (opaque)`,
        evidenceExpiry: iso(now + (status === "EXPIRED" ? -3 * DAY : 120 * DAY)).slice(0, 10),
        contractExpiry: iso(now + (status === "EXPIRED" ? -3 * DAY : 300 * DAY)).slice(0, 10),
        features: {
          authorize: "SUPPORTED", capture: "SUPPORTED", void: provider === "mockpsp" ? "TESTED" : "SIGNED",
          refund: "SUPPORTED", "3ds": provider === "mockpsp" ? "TESTED" : "DISABLED", recurring: "DISABLED",
        },
        certification: status === "CERTIFIED" ? "Contract tests passed · partner signed · statement format agreed" : status === "PENDING" ? "Contract tests passed · awaiting partner sign-off" : "Evidence expired",
        issues: status === "EXPIRED" ? ["Contract expired: critical scope blocked"] : [],
      },
      timeline: [{ at: iso(now - 40 * DAY), event: "Connector registered", actor: people.ops.name }],
      updatedAt: iso(now - 5 * DAY),
    }));
  },
  summary: (rows) => [
    { label: "Certified", value: count(rows, "CERTIFIED") },
    { label: "Pending certification", value: count(rows, "PENDING") },
    { label: "Expired", value: count(rows, "EXPIRED") },
  ],
  actions: {
    certify: { label: "Certify", from: ["PENDING"], to: "CERTIFIED", deciders: ["POR", "PSEC", "PCOMP"], separation: true, reasonRequired: false, stepUp: true,
      source: "ZP-BRW-007 certification: contract tests + partner signoff" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-008
const refunds: ScreenDef = {
  id: "ZP-BRW-008", title: "Refunds, Voids & Dispute Operations", area: "area.refunds_disputes", scoped: true,
  generate: ({ now, base }) => {
    const ok = base.payments.filter((p) => p.status === "SUCCEEDED").slice(0, 14);
    const auth = base.payments.filter((p) => p.status === "REQUIRES_CAPTURE").slice(0, 3);
    const out: ScreenRecord[] = [];
    ok.forEach((p, i) => {
      const type = i % 5 === 4 ? "DISPUTE" : "REFUND";
      const captured = BigInt(p.amountMinor);
      const refunded = i % 3 === 0 ? captured / 4n : 0n;
      const amount = type === "DISPUTE" ? captured : (captured - refunded) / 2n;
      const status = type === "DISPUTE" ? (i % 2 ? "EVIDENCE_DUE" : "OPEN") : ["REQUESTED", "REQUESTED", "APPROVED", "SUCCEEDED", "REJECTED"][i % 5]!;
      const by = i % 2 ? people.mops : people.owner;
      out.push({
        id: `${type === "DISPUTE" ? "dp" : "re"}_${p.id.slice(3, 23)}`, status, version: 1,
        tenantId: p.tenantId, merchantId: p.merchantId, legalEntityId: p.legalEntityId, environment: "TEST",
        requestedBySub: by.sub, requestedByName: by.name,
        fields: {
          caseType: type, paymentId: p.id, merchant: allMerchants().find((m) => m.id === p.merchantId)?.displayName ?? p.merchantId,
          captured: money(captured, p.currency), refunded: money(refunded, p.currency), availableToRefund: money(captured - refunded, p.currency),
          amount: money(amount, p.currency), reasonCode: type === "DISPUTE" ? "fraudulent (partner code 10.4)" : pick(rng(i + 8), ["requested_by_customer", "duplicate", "product_unavailable"]),
          deadline: iso(now + (3 + i) * DAY).slice(0, 10), pspStatus: status === "SUCCEEDED" ? "Provider confirmed" : "Not submitted",
          ledgerNote: "Ledger adjustments posted by BC-05 (not connected)",
        },
        timeline: [{ at: iso(Date.parse(p.updatedAt) + HOUR), event: `${type === "DISPUTE" ? "Dispute opened by partner" : "Refund requested"}`, actor: type === "DISPUTE" ? "mockpsp" : by.name }],
        updatedAt: iso(Date.parse(p.updatedAt) + HOUR),
      });
    });
    auth.forEach((p, i) => out.push({
      id: `vd_${p.id.slice(3, 23)}`, status: "REQUESTED", version: 1,
      tenantId: p.tenantId, merchantId: p.merchantId, legalEntityId: p.legalEntityId, environment: "TEST",
      requestedBySub: people.mops.sub, requestedByName: people.mops.name,
      fields: {
        caseType: "VOID", paymentId: p.id, merchant: allMerchants().find((m) => m.id === p.merchantId)?.displayName ?? p.merchantId,
        captured: money(0, p.currency), refunded: money(0, p.currency), availableToRefund: money(0, p.currency), amount: money(p.amountMinor, p.currency),
        reasonCode: "requested_by_customer", deadline: iso(now + (2 + i) * DAY).slice(0, 10), pspStatus: "Authorization held", ledgerNote: "No capture, no ledger effect",
      },
      timeline: [{ at: iso(Date.parse(p.updatedAt) + HOUR), event: "Pre-capture void requested", actor: people.mops.name }],
      updatedAt: iso(Date.parse(p.updatedAt) + HOUR),
    }));
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  summary: (rows) => [
    { label: "Awaiting approval", value: count(rows, "REQUESTED") },
    { label: "Disputes open", value: count(rows, "OPEN", "EVIDENCE_DUE") },
    { label: "Disputes under review", value: count(rows, "UNDER_REVIEW") },
    { label: "Succeeded", value: count(rows, "SUCCEEDED") },
  ],
  actions: {
    approve: { label: "Approve", from: ["REQUESTED"], to: "APPROVED", deciders: ["POR"], separation: true, reasonRequired: false, stepUp: true,
      guard: (r) => {
        const amt = r.fields.amount as Money;
        const avail = r.fields.availableToRefund as Money;
        return r.fields.caseType === "REFUND" && BigInt(amt.minor) > BigInt(avail.minor) ? "Refund amount exceeds the evidenced remaining refundable amount." : null;
      },
      // TEST: an approved refund counts as refunded on the payment (Transactions "Refunded" view and its timeline).
      effect: (f) => {
        if (f.caseType !== "REFUND") return f;
        const amt = f.amount as Money;
        const refunded = f.refunded as Money;
        const avail = f.availableToRefund as Money;
        return { ...f, refunded: money(BigInt(refunded.minor) + BigInt(amt.minor), amt.currency), availableToRefund: money(BigInt(avail.minor) - BigInt(amt.minor), amt.currency) };
      },
      notesPayment: (r) => (r.fields.paymentId ? {
        paymentId: String(r.fields.paymentId),
        type: r.fields.caseType === "VOID" ? "void.approved" : "refund.approved",
        note: `${r.fields.caseType === "VOID" ? "Void" : "Refund"} ${r.id} approved (${(r.fields.amount as Money).minor} ${(r.fields.amount as Money).currency} minor units). TEST only: no provider call.`,
      } : null),
      source: "ZP-BRW-008: step-up / dual control; amount ≤ remaining refundable" },
    reject: { label: "Reject", from: ["REQUESTED"], to: "REJECTED", deciders: ["POR"], separation: true, reasonRequired: true, stepUp: false, source: "ZP-BRW-008 review panel" },
    // Disputes (Stripe's needs_response → under_review → won/lost). The merchant answers; in
    // TEST, operations stands in for the card network's decision.
    submit_evidence: { label: "Submit evidence", from: ["OPEN", "EVIDENCE_DUE"], to: "UNDER_REVIEW", deciders: ["MOPS", "MFIN", "POR"], separation: false, reasonRequired: true, stepUp: false,
      guard: (r) => (r.fields.caseType === "DISPUTE" ? null : "Only a dispute takes evidence."),
      source: "Dispute response: describe the evidence (receipt, tracking, messages) in the reason. TEST: nothing is sent to a card network.",
      effect: (f) => ({ ...f, pspStatus: "Evidence submitted (TEST)", notice: "Evidence submitted. The card network decides; until then the amount stays held." }),
      notesPayment: (r) => (r.fields.paymentId ? { paymentId: String(r.fields.paymentId), type: "dispute.evidence_submitted", note: `Evidence submitted for dispute ${r.id} (TEST).` } : null) },
    accept_dispute: { label: "Accept dispute", from: ["OPEN", "EVIDENCE_DUE"], to: "LOST", deciders: ["MOPS", "MFIN", "POR"], separation: false, reasonRequired: true, stepUp: false,
      guard: (r) => (r.fields.caseType === "DISPUTE" ? null : "Only a dispute can be accepted."),
      source: "Dispute response: accepting gives up the disputed amount. TEST: no money moves.",
      effect: (f) => ({ ...f, pspStatus: "Accepted by merchant (TEST)", notice: "Dispute accepted: the disputed amount goes back to the customer (TEST)." }),
      event: (r) => ({ type: "charge.dispute.closed", resource: r.id }),
      notesPayment: (r) => (r.fields.paymentId ? { paymentId: String(r.fields.paymentId), type: "dispute.lost", note: `Dispute ${r.id} accepted by the merchant (TEST).` } : null) },
    simulate_won: { label: "Simulate dispute won", from: ["UNDER_REVIEW"], to: "WON", deciders: ["POR"], separation: false, reasonRequired: false, stepUp: false,
      source: "TEST fixture: the card network decides for the merchant; the held amount is released.",
      effect: (f) => ({ ...f, pspStatus: "Won (TEST)", notice: "Dispute won: the held amount is available again (TEST)." }),
      event: (r) => ({ type: "charge.dispute.closed", resource: r.id }),
      notesPayment: (r) => (r.fields.paymentId ? { paymentId: String(r.fields.paymentId), type: "dispute.won", note: `Dispute ${r.id} won (TEST).` } : null) },
    simulate_lost: { label: "Simulate dispute lost", from: ["UNDER_REVIEW"], to: "LOST", deciders: ["POR"], separation: false, reasonRequired: false, stepUp: false,
      source: "TEST fixture: the card network decides for the customer; the held amount goes back to them.",
      effect: (f) => ({ ...f, pspStatus: "Lost (TEST)", notice: "Dispute lost: the disputed amount goes back to the customer (TEST)." }),
      event: (r) => ({ type: "charge.dispute.closed", resource: r.id }),
      notesPayment: (r) => (r.fields.paymentId ? { paymentId: String(r.fields.paymentId), type: "dispute.lost", note: `Dispute ${r.id} lost (TEST).` } : null) },
    // TEST only: stands in for the partner sending the refund back to the customer's card.
    simulate_refunded: { label: "Simulate refund sent", from: ["APPROVED"], to: "SUCCEEDED", deciders: ["POR"], separation: false, reasonRequired: false, stepUp: false,
      guard: (r) => (r.fields.caseType === "DISPUTE" ? "Disputes are not refunded here." : null),
      source: "TEST fixture: marks the approved refund as sent to the customer's card. No provider is called and no money moves.",
      effect: (f) => ({ ...f, pspStatus: "Provider confirmed (TEST)", notice: "Refund sent to the customer's card (TEST). No money moved." }),
      event: (r) => ({ type: "charge.refunded", resource: r.id }),
      notesPayment: (r) => (r.fields.paymentId ? {
        paymentId: String(r.fields.paymentId), type: "refund.succeeded",
        note: `Refund ${r.id} sent to the customer's card (${(r.fields.amount as Money).minor} ${(r.fields.amount as Money).currency} minor units). TEST only: no provider call.`,
      } : null) },
  },
  // "Refund" from a payment (Stripe's payment page): raises a TEST refund case that
  // then follows the same review (another person approves, password re-entry).
  create: {
    label: "Request refund", deciders: ["MOPS", "MFIN", "POR"],
    source: "ZP-BRW-008: refund request; an independent reviewer approves with password re-entry. TEST fixture: no provider call, no money moves.",
    fields: [
      { key: "paymentId", label: "Payment", type: "text", required: true },
      { key: "amount", label: "Refund amount", type: "money", required: true },
      { key: "reason", label: "Reason", type: "select", required: true, options: ["requested_by_customer", "duplicate", "fraudulent", "product_unavailable"] },
    ],
    check: ({ values, merchant, base, rows }) => {
      const p = base.payments.find((x) => x.id === values.paymentId);
      if (!p || p.merchantId !== merchant.id || p.environment !== "TEST") return "No such payment for this merchant.";
      if (p.status !== "SUCCEEDED") return "Only a succeeded payment can be refunded.";
      if (rows.some((r) => r.fields.paymentId === p.id && r.fields.caseType === "DISPUTE" && r.status !== "WON")) {
        return "This payment is disputed. Answer the dispute instead of refunding it.";
      }
      const open = rows.filter((r) => r.fields.paymentId === p.id && r.fields.caseType === "REFUND" && !["REJECTED"].includes(r.status));
      const already = open.reduce((t, r) => t + BigInt((r.fields.amount as Money).minor), 0n);
      const available = BigInt(p.amountMinor) - already;
      return BigInt(values.amount ?? "0") > available ? `Refund amount is more than the remaining refundable amount (${available} minor units).` : null;
    },
    build: ({ values, merchant, now, seq, base, rowsOf }) => {
      const p = base.payments.find((x) => x.id === values.paymentId);
      const cur = p?.currency ?? merchant.currencies[0] ?? "GBP";
      const captured = BigInt(p?.amountMinor ?? "0");
      // Earlier refunds of this payment: approved or sent ones count as refunded; any not rejected reduce what is left.
      const earlier = rowsOf("ZP-BRW-008").filter((r) => r.fields.paymentId === values.paymentId && r.fields.caseType === "REFUND");
      const sum = (rows: ScreenRecord[]) => rows.reduce((t, r) => t + BigInt((r.fields.amount as Money).minor), 0n);
      const refunded = sum(earlier.filter((r) => r.status === "APPROVED" || r.status === "SUCCEEDED"));
      const pending = sum(earlier.filter((r) => r.status !== "REJECTED"));
      return {
        id: `re_${(values.paymentId ?? "").slice(3, 19)}_n${seq}`, status: "REQUESTED", requested: true, event: "Refund requested",
        fields: {
          caseType: "REFUND", paymentId: values.paymentId ?? "", merchant: merchant.displayName,
          captured: money(captured, cur), refunded: money(refunded, cur), availableToRefund: money(captured - pending, cur), amount: money(values.amount ?? "0", cur),
          reasonCode: values.reason ?? "", deadline: iso(now + 7 * DAY).slice(0, 10), pspStatus: "Not submitted", ledgerNote: "Ledger adjustments posted by BC-05 (not connected)",
        },
      };
    },
  },
};

// ---------------------------------------------------------------- ZP-BRW-009
const settlement: ScreenDef = {
  id: "ZP-BRW-009", title: "Settlement & Four-Way Reconciliation", area: "area.finance", scoped: true,
  generate: ({ now }) => {
    const out: ScreenRecord[] = [];
    MERCHANTS.forEach((m, i) => {
      for (let d = 1; d <= 3; d++) {
        const r = rng(9000 + i * 10 + d);
        const gross = BigInt(Math.round(400_000 + r() * 2_400_000));
        const ded = gross / 40n;
        const net = gross - ded;
        const residual = d === 1 && i % 3 === 0 ? BigInt(Math.round(r() * 5_000)) : 0n;
        const status = d === 1 ? (residual ? "EXCEPTIONS" : "READY_TO_CLOSE") : "CLOSED";
        const cur = m.currencies[0]!;
        out.push({
          id: `rec_${m.id.slice(4)}_${d}`, status, version: 1, ...scope(m),
          requestedBySub: people.finA.sub, requestedByName: people.finA.name,
          fields: {
            entity: m.legalEntityId, merchant: m.displayName, account: `stl_acct_…${(i + 11) * 7}`, settlementCurrency: cur,
            statementDate: iso(now - d * DAY).slice(0, 10), importedAt: iso(now - d * DAY + 6 * HOUR),
            gross: money(gross, cur), deductions: money(ded, cur), expectedNet: money(net, cur), bankReceived: money(net - residual, cur), residual: money(residual, cur),
            exceptions: residual ? [`TIMING: bank credit pending (${residual} minor units) · owner ${people.finA.name} · age 1 d`] : [],
            closeThreshold: `0 ${cur}`, nextRun: iso(now + 6 * HOUR),
          },
          timeline: [{ at: iso(now - d * DAY + 6 * HOUR), event: "Statement imported and matched", actor: people.finA.name }],
          updatedAt: iso(now - d * DAY + 6 * HOUR),
        });
      }
    });
    return out;
  },
  summary: (rows) => [
    { label: "Ready to close", value: count(rows, "READY_TO_CLOSE") },
    { label: "With exceptions", value: count(rows, "EXCEPTIONS") },
    { label: "Closed", value: count(rows, "CLOSED") },
  ],
  actions: {
    close: { label: "Approve period close", from: ["READY_TO_CLOSE"], to: "CLOSED", deciders: ["PFIN"], separation: true, reasonRequired: false, stepUp: true,
      guard: (r) => ((r.fields.residual as Money).minor !== "0" ? "Residual is above the close threshold." : null),
      source: "ZP-BRW-009: close authority independent Finance, never document author alone" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-010
const payouts: ScreenDef = {
  id: "ZP-BRW-010", title: "Payout Eligibility & Approval Queue", area: "area.payouts", scoped: true,
  generate: ({ base }) => base.payouts.map((p, i) => {
    const amount = BigInt(p.amountMinor);
    return {
      id: p.id, status: p.status, version: 1, tenantId: p.tenantId, merchantId: p.merchantId, legalEntityId: p.legalEntityId, environment: "TEST",
      requestedBySub: p.makerSub, requestedByName: p.makerName,
      fields: {
        merchant: allMerchants().find((m) => m.id === p.merchantId)?.displayName ?? p.merchantId, region: country(p.legalEntityId), partner: "mockpsp",
        amount: money(amount, p.currency), beneficiary: p.beneficiaryLabel, approvalStatus: p.approvalStatus,
        bankConfirmedAvailable: money(amount * 3n, p.currency), reserve: money(amount / 10n, p.currency), hold: money(i === 3 ? amount : 0n, p.currency),
        approvalDeadline: p.approvalDeadline,
        gates: Object.fromEntries(p.gates.map((g) => [g.name, g.state])),
        finality: { "Partner accepted": p.status === "PROVIDER_ACCEPTED" || p.status === "SUCCEEDED" ? "Yes" : "No", "Bank confirmed": p.status === "SUCCEEDED" ? "Yes" : "No" },
        notice: "Payout status is not proof of recipient bank-credit or final settlement.",
      },
      timeline: [{ at: p.createdAt, event: "Payout prepared", actor: p.makerName }, ...(p.decidedAt ? [{ at: p.decidedAt, event: `Approval ${p.approvalStatus.toLowerCase()}`, actor: p.checkerName ?? "" }] : [])],
      updatedAt: p.updatedAt,
    };
  }),
  summary: (rows) => [
    { label: "Awaiting approval", value: count(rows, "REQUIRES_APPROVAL") },
    { label: "Ready (not dispatched)", value: count(rows, "READY") },
    { label: "Outcome unknown", value: count(rows, "OUTCOME_UNKNOWN") },
  ],
  actions: {
    approve: { label: "Approve", from: ["REQUIRES_APPROVAL"], to: "READY", deciders: ["PFIN"], separation: true, reasonRequired: false, stepUp: true,
      guard: (r) => {
        if (Date.parse(String(r.fields.approvalDeadline)) <= Date.now()) return "The approval deadline has passed.";
        const gates = r.fields.gates as Record<string, string>;
        const held = (r.fields.hold as Money).minor !== "0";
        return held ? "Funds are on hold for this payout." : gates.funds === "PENDING" ? "The funds gate has not passed." : null;
      },
      source: "ZP-BRW-010 / 04-05 §8: distinct maker and checker, step-up",
      effect: (f) => ({ ...f, approvalStatus: "APPROVED", gates: { ...(f.gates as Record<string, string>), maker_checker: "PASSED" } }) },
    reject: { label: "Reject", from: ["REQUIRES_APPROVAL"], to: "CANCELED", deciders: ["PFIN"], separation: true, reasonRequired: true, stepUp: false,
      source: "04-05 §7: canceled before dispatch",
      effect: (f) => ({ ...f, approvalStatus: "REJECTED" }) },
    // TEST only: stands in for the partner sending the money and the bank confirming it.
    simulate_paid: { label: "Simulate bank payment", from: ["READY"], to: "SUCCEEDED", deciders: ["PFIN"], separation: false, reasonRequired: false, stepUp: false,
      source: "TEST fixture: marks the payout as paid. No partner or bank is called and no money moves.",
      effect: (f) => ({ ...f, finality: { "Partner accepted": "Yes", "Bank confirmed": "Yes (TEST)" }, notice: "Paid (TEST). No partner or bank was called and no money moved." }),
      event: (r) => ({ type: "payout.paid", resource: r.id }) },
  },
  // TEST: a merchant asks for its available balance to be paid to its verified bank account.
  create: {
    label: "Request payout", deciders: ["MFIN", "PFIN"],
    source: "ZP-BRW-010: payout to a verified bank account, at most the available balance; a finance controller approves it. TEST only, no money moves.",
    fields: [
      { key: "amount", label: "Amount", type: "money", required: true, hint: "At most the available balance (payments received minus fees and earlier payouts)" },
      { key: "description", label: "Description", type: "text", hint: "e.g. Weekly payout" },
    ],
    check: ({ values, merchant, base, rows, rowsOf }) => {
      if (!payoutAccount(merchant.id, rowsOf("ZP-STR-027"))) return `${merchant.displayName} has no verified bank account. Link one in Financial Connections and have it verified first.`;
      const available = availableBalance(merchant, base.payments, rows, rowsOf("ZP-BRW-008"));
      return BigInt(values.amount ?? "0") > available
        ? `Only ${(Number(available) / 100).toFixed(2)} ${payoutCurrency(merchant)} is available for ${merchant.displayName}.` : null;
    },
    build: ({ values, merchant, now, seq, base, rowsOf }) => {
      const rows = rowsOf("ZP-BRW-010");
      const account = payoutAccount(merchant.id, rowsOf("ZP-STR-027"));
      const amount = BigInt(values.amount ?? "0");
      return {
        id: `po_new_${seq}`, status: "REQUIRES_APPROVAL", event: "Payout requested", requested: true,
        fields: {
          merchant: merchant.displayName, region: country(merchant.legalEntityId), partner: "mockpsp",
          amount: money(amount, payoutCurrency(merchant)), beneficiary: account ? `${String(account.fields.institution)} •••• ${String(account.fields.last4)}` : "—",
          description: values.description || "Payout", approvalStatus: "PENDING",
          bankConfirmedAvailable: money(availableBalance(merchant, base.payments, rows, rowsOf("ZP-BRW-008")), payoutCurrency(merchant)), reserve: money(0n, payoutCurrency(merchant)), hold: money(0n, payoutCurrency(merchant)),
          approvalDeadline: iso(now + 2 * DAY),
          gates: { maker_checker: "PENDING", funds: "PASSED", sanctions: "PASSED", policy: "PASSED" },
          finality: { "Partner accepted": "No", "Bank confirmed": "No" },
          notice: "Payout status is not proof of recipient bank-credit or final settlement.",
        },
      };
    },
  },
};

const payoutCurrency = (m: Merchant) => m.currencies[0] ?? "GBP";

/** The merchant's most recent verified (ACTIVE) bank account from Financial Connections. */
function payoutAccount(merchantId: string, accounts: ScreenRecord[]): ScreenRecord | undefined {
  return accounts.find((a) => a.merchantId === merchantId && a.status === "ACTIVE");
}

/** TEST available balance for a payout: see balanceSummary. */
function availableBalance(m: Merchant, payments: { merchantId: string; currency: string; status: string; amountMinor: string }[], payouts: ScreenRecord[], cases: ScreenRecord[]): bigint {
  return BigInt(balanceSummary(m, payments, payouts, cases).availableMinor);
}

// ---------------------------------------------------------------- ZP-BRW-011
const investigations: ScreenDef = {
  id: "ZP-BRW-011", title: "Unknown Outcome & Break Investigation Center", area: "area.finance", scoped: true,
  generate: ({ now, base }) => {
    const reasons = ["AUTH_UNKNOWN", "REFUND_UNKNOWN", "WEBHOOK_CONFLICT", "CASH_BREAK", "PAYOUT_UNKNOWN"];
    return base.payments.filter((p) => p.status === "PROCESSING").slice(0, 10).map((p, i) => {
      const status = ["OPEN", "INQUIRY_SENT", "OPEN", "RESOLVED"][i % 4]!;
      return {
        id: `case_${p.id.slice(3, 23)}`, status, version: 1, tenantId: p.tenantId, merchantId: p.merchantId, legalEntityId: p.legalEntityId, environment: "TEST",
        requestedBySub: people.ops.sub, requestedByName: people.ops.name,
        fields: {
          reason: reasons[i % reasons.length]!, priority: i < 3 ? "P0" : "P1", paymentId: p.id, provider: p.connector,
          merchant: allMerchants().find((m) => m.id === p.merchantId)?.displayName ?? p.merchantId, amount: money(p.amountMinor, p.currency),
          age: `${Math.max(1, Math.round((now - Date.parse(p.createdAt)) / HOUR))} h`,
          blockedNextAction: "Capture, refund and retry blocked until resolved",
          inquiryCadence: "Every 15 min, max 8, then escalate", disposition: status === "RESOLVED" ? "Reconciled against provider statement" : "—",
        },
        timeline: [
          { at: p.createdAt, event: "Provider call timed out; outcome unknown", actor: p.connector },
          ...(status !== "OPEN" ? [{ at: iso(Date.parse(p.createdAt) + 30 * 60_000), event: "Status inquiry sent", actor: people.ops.name }] : []),
        ],
        updatedAt: p.updatedAt,
      };
    });
  },
  summary: (rows) => [
    { label: "P0 open", value: String(rows.filter((r) => r.fields.priority === "P0" && r.status !== "RESOLVED").length) },
    { label: "Inquiry sent", value: count(rows, "INQUIRY_SENT") },
    { label: "Resolved", value: count(rows, "RESOLVED") },
  ],
  actions: {
    inquire: { label: "Send provider inquiry", from: ["OPEN"], to: "INQUIRY_SENT", deciders: ["POR", "PFIN", "PRISK"], separation: false, reasonRequired: false, stepUp: false,
      source: "ZP-BRW-011: bounded inquiry cadence" },
    resolve: { label: "Resolve with evidence", from: ["OPEN", "INQUIRY_SENT"], to: "RESOLVED", deciders: ["POR", "PFIN", "PRISK"], separation: true, reasonRequired: true, stepUp: false,
      source: "ZP-BRW-011: disposition proof + verified reviewer; never manufacture success" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-012
const regulatory: ScreenDef = {
  id: "ZP-BRW-012", title: "Compliance & Market Enablement Workbench", area: "area.risk_compliance", scoped: false,
  generate: ({ now }) => {
    const cells: [string, string, string, string, string][] = [
      ["rc_uk_card_gbp", "cell_uk_01", "card", "GBP", "ENABLED"], ["rc_uk_bank_gbp", "cell_uk_01", "bank_transfer", "GBP", "PENDING_CHANGE"],
      ["rc_eu_card_eur", "cell_eu_01", "card", "EUR", "ENABLED"], ["rc_eu_card_usd", "cell_eu_01", "card", "USD", "SUSPENDED"],
    ];
    return cells.map(([id, cell, method, cur, status], i) => ({
      id, status, version: 1, legalEntityId: cell, environment: "TEST",
      requestedBySub: people.comp.sub, requestedByName: people.comp.name,
      fields: {
        legalEntity: LEGAL_ENTITIES.find((l) => l.id === cell)?.name ?? cell, country: country(cell), method, psp: "mockpsp", segment: "standard", currency: cur,
        authoritySource: `Regulated partner licence ${cell === "cell_uk_01" ? "FRN-fixture-001" : "EU-EMI-fixture-002"} · effective 2026-01-01`,
        dataResidency: cell === "cell_uk_01" ? "UK; retention class R7" : "EU; retention class R7",
        contractRight: `Features: authorize, capture, refund (${method})`,
        evidence: { License: "Current", Agreement: status === "SUSPENDED" ? "Expired" : "Current", "KYB/AML": "Current", "Privacy/residency": "Current" },
        gaps: status === "SUSPENDED" ? ["Partner agreement expired · owner Legal · due " + iso(now + 7 * DAY).slice(0, 10)] : status === "PENDING_CHANGE" ? ["Awaiting Finance approval"] : [],
        approvals: { Legal: "Signed", Risk: "Signed", Finance: status === "PENDING_CHANGE" ? "Pending" : "Signed", Security: "Signed" },
      },
      timeline: [{ at: iso(now - (15 + i) * DAY), event: "Cell reviewed", actor: people.comp.name }],
      updatedAt: iso(now - (3 + i) * DAY),
    }));
  },
  summary: (rows) => [
    { label: "Enabled cells", value: count(rows, "ENABLED") },
    { label: "Pending change", value: count(rows, "PENDING_CHANGE") },
    { label: "Suspended", value: count(rows, "SUSPENDED") },
  ],
  actions: {
    approve_change: { label: "Approve change", from: ["PENDING_CHANGE"], to: "ENABLED", deciders: ["PCOMP", "PRISK", "PFIN", "PSEC"], separation: true, reasonRequired: false, stepUp: true,
      source: "ZP-BRW-012: Legal + Risk + Finance + Security approvals" },
    suspend: { label: "Suspend cell", from: ["ENABLED", "PENDING_CHANGE"], to: "SUSPENDED", deciders: ["PCOMP", "PRISK"], separation: false, reasonRequired: true, stepUp: true,
      source: "ZP-BRW-012 action footer: suspend cell" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-013
/** A new TEST signing secret (whsec_…). The store returns it once (`revealOnce`) and keeps it to sign deliveries. */
const newSigningSecret = () => `whsec_${randomBytes(30).toString("base64url").replace(/[-_]/g, "x").slice(0, 32)}`;
const maskedSecret = (secret: string) => `whsec_••••${secret.slice(-4)}`;
/** https anywhere, or http on this computer only (to test with scripts/webhook-listener.mjs). */
const endpointUrlOk = (url: string) => deliverableUrl(url)
  && (/^https:\/\/[^\s/$.?#][^\s]{2,190}$/i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[^\s]{0,180})?$/i.test(url));

const developerHub: ScreenDef = {
  id: "ZP-BRW-013", title: "Merchant Developer Hub & Reporting", area: "area.developers", scoped: true,
  generate: ({ now }) => MERCHANTS.flatMap((m, i) => [
    {
      id: `key_${m.id.slice(4)}`, status: i % 4 === 3 ? "EXPIRED" : "ACTIVE", version: 1, ...scope(m),
      fields: { kind: "API key", merchant: m.displayName, name: "Server key", value: `sk_test_••••${(7311 + i * 91).toString().slice(-4)}`,
        scopes: ["payment_intents:write", "payments:read"], expires: iso(now + (i % 4 === 3 ? -DAY : 90 * DAY)).slice(0, 10), apiVersion: "2026-11-01" },
      timeline: [{ at: iso(now - 30 * DAY), event: "Key created (shown once)", actor: people.mops.name }], updatedAt: iso(now - 30 * DAY),
    },
    {
      id: `whe_${m.id.slice(4)}`, status: i % 3 === 2 ? "FAILING" : "ACTIVE", version: 1, ...scope(m),
      fields: { kind: "Webhook endpoint", merchant: m.displayName, name: "Payments events", value: `https://hooks.${m.id.slice(4).replace(/_/g, "-")}.example/zoiko`,
        scopes: ["payment.captured", "payment.failed", "refund.succeeded"], expires: "—", apiVersion: "2026-11-01" },
      timeline: [{ at: iso(now - 20 * DAY), event: "Endpoint verified (HTTPS, host ownership)", actor: people.mops.name }], updatedAt: iso(now - 2 * HOUR),
    },
    {
      id: `rpt_${m.id.slice(4)}`, status: "AVAILABLE", version: 1, ...scope(m),
      fields: { kind: "Report", merchant: m.displayName, name: "Payments report, last 30 days", value: `As of ${iso(now - 6 * HOUR)}; lineage: fixture dataset`,
        scopes: ["transactions", "refunds", "fees", "settlement status"], expires: "—", apiVersion: "—" },
      timeline: [{ at: iso(now - 6 * HOUR), event: "Report generated", actor: "reporting job" }], updatedAt: iso(now - 6 * HOUR),
    },
  ]),
  summary: (rows) => [
    { label: "Active keys", value: String(rows.filter((r) => r.fields.kind === "API key" && r.status === "ACTIVE").length) },
    { label: "Webhooks failing", value: String(rows.filter((r) => r.fields.kind === "Webhook endpoint" && r.status === "FAILING").length) },
    { label: "Reports", value: String(rows.filter((r) => r.fields.kind === "Report").length) },
  ],
  actions: {
    // Adds a payment_intent.succeeded sample to Developers → Events (ZP-STR-032), like Stripe's "Send test webhook".
    send_test: { label: "Send test event", from: ["ACTIVE", "FAILING"], to: "ACTIVE", deciders: ["MDEV", "MOWN", "MOPS"], separation: false, reasonRequired: false, stepUp: false, quiet: true,
      guard: (r) => (r.fields.kind === "Webhook endpoint" ? null : "Only webhook endpoints receive test events."),
      source: "Test event (TEST): an endpoint you added gets a real signed POST (see Developers → Events for the answer); sample endpoints are only recorded.",
      webhook: "test" },
    roll_secret: { label: "Roll signing secret", from: ["ACTIVE", "FAILING"], to: "ACTIVE", deciders: ["MDEV", "MOWN", "MOPS"], separation: false, reasonRequired: false, stepUp: true, quiet: true,
      guard: (r) => (r.fields.kind === "Webhook endpoint" ? null : "Only webhook endpoints have a signing secret."),
      source: "The old signing secret stops at once; password re-entry. The new whsec_ secret is shown once: your server checks the ZoikoPay-Signature header with it.",
      effect: (f) => { const secret = newSigningSecret(); return { ...f, signingSecret: maskedSecret(secret), revealOnce: secret }; } },
    disable: { label: "Disable endpoint", from: ["ACTIVE", "FAILING"], to: "DISABLED", deciders: ["MDEV", "MOWN", "MOPS"], separation: false, reasonRequired: false, stepUp: false, quiet: true,
      guard: (r) => (r.fields.kind === "Webhook endpoint" ? null : "Only webhook endpoints can be disabled here."), source: "Developer Hub (TEST fixture)" },
    enable: { label: "Enable endpoint", from: ["DISABLED"], to: "ACTIVE", deciders: ["MDEV", "MOWN", "MOPS"], separation: false, reasonRequired: false, stepUp: false, quiet: true,
      source: "Developer Hub (TEST fixture)" },
  },
  create: {
    label: "Add webhook endpoint", deciders: ["MDEV", "MOWN", "MOPS"],
    source: "Webhook endpoint (TEST): events are POSTed to it, signed with a whsec_ secret shown once. To test on this computer run `npm run webhooks:listen` in backend/ and use http://localhost:4242/webhooks.",
    fields: [
      { key: "url", label: "Endpoint URL", type: "text", required: true, hint: "https://…, or http://localhost:4242/webhooks to test on this computer" },
      { key: "name", label: "Description", type: "text", required: true },
      { key: "events", label: "Events to send", type: "select", required: true, options: ["payment.captured, payment.failed", "refund.succeeded", "All payment events"] },
    ],
    check: ({ values }) => (endpointUrlOk(values.url ?? "") ? null : "The endpoint must be an https:// address (or http://localhost for testing on this computer)."),
    build: ({ values, merchant, seq }) => {
      const secret = newSigningSecret();
      return {
        id: `whe_${merchant.id.slice(4)}_n${seq}`, status: "ACTIVE", requested: false, event: "Endpoint added; signing secret shown once",
        fields: { kind: "Webhook endpoint", merchant: merchant.displayName, name: values.name ?? "", value: values.url ?? "",
          scopes: (values.events ?? "").split(",").map((x) => x.trim()).filter(Boolean), expires: "—", apiVersion: "2026-11-01",
          signingSecret: maskedSecret(secret), revealOnce: secret },
      };
    },
  },
};

// ---------------------------------------------------------------- ZP-BRW-014
const GATES = ["G0 Authority and funds flow", "G1 Scope and architecture", "G2 Provider and security scope", "G3 Financial correctness",
  "G4 Integration and reconciliation", "G5 Security, resilience and operations", "G6 Merchant pilot launch", "G7 Expansion"];
const releases: ScreenDef = {
  id: "ZP-BRW-014", title: "Acceptance & Release Gate Control Room", area: "area.qa_release", scoped: false,
  generate: ({ now }) => [
    ["rel_2026_11_a", "0.1.0-rc1", "PENDING_DECISION", 8], ["rel_2026_11_b", "0.1.0-rc2", "PENDING_DECISION", 3], ["rel_2026_10_a", "0.0.9", "NO_GO", 2],
  ].map(([id, version, status, passed], i) => ({
    id: String(id), status: String(status), version: 1, legalEntityId: "cell_uk_01", environment: "TEST",
    requestedBySub: people.ops.sub, requestedByName: people.ops.name,
    fields: {
      candidate: String(version), legalCell: "cell_uk_01", cohort: "Pilot cohort A (fixture)", psp: "mockpsp", env: "TEST",
      changeWindow: iso(now + (i + 1) * 2 * DAY).slice(0, 10),
      gates: Object.fromEntries(GATES.map((g, gi) => [g, gi < Number(passed) ? "PASSED" : gi === Number(passed) ? "BLOCKED" : "PENDING"])),
      blockers: Number(passed) >= 8 ? [] : [`P0 open: ${GATES[Number(passed)]} evidence missing`],
      evidencePointer: `s3://zp-evidence/${id}/manifest.json · sha256:${(0xabc123 + i).toString(16)}…`,
      rollbackPlan: "Redeploy previous release; feature flags off",
    },
    timeline: [{ at: iso(now - (i + 2) * DAY), event: "Release candidate frozen", actor: people.ops.name }],
    updatedAt: iso(now - (i + 1) * DAY),
  })),
  summary: (rows) => [
    { label: "Awaiting decision", value: count(rows, "PENDING_DECISION") },
    { label: "Go", value: count(rows, "GO") },
    { label: "No-Go", value: count(rows, "NO_GO") },
  ],
  actions: {
    go: { label: "Sign GO", from: ["PENDING_DECISION"], to: "GO", deciders: ["PCOMP", "PFIN"], separation: true, reasonRequired: false, stepUp: true,
      guard: (r) => (Object.values(r.fields.gates as Record<string, string>).every((g) => g === "PASSED") ? null : "Every gate G0–G7 must pass; waivers are forbidden for P0 stop-ship."),
      source: "ZP-BRW-014: independent signatures; no waiver for P0" },
    no_go: { label: "Sign NO-GO", from: ["PENDING_DECISION"], to: "NO_GO", deciders: ["PCOMP", "PFIN"], separation: true, reasonRequired: true, stepUp: false,
      source: "ZP-BRW-014 decision footer" },
  },
};

// ---------------------------------------------------------------- ZP-BRW-001
const requirements: ScreenDef = {
  id: "ZP-BRW-001", title: "Business Requirement & Use-Case Control Center", area: "area.qa_release", scoped: false,
  generate: ({ now }) => {
    const domains = ["Payments", "Merchants", "Finance", "Security", "Compliance"];
    const tiers = ["P0", "P0", "P1", "P2"];
    return Array.from({ length: 16 }, (_, i) => {
      const status = ["IMPLEMENTED", "IN_PROGRESS", "DESIGNED", "IN_PROGRESS", "BLOCKED"][i % 5]!;
      return {
        id: `BR-${String(i + 1).padStart(3, "0")}`, status, version: 1, environment: "TEST" as const,
        requestedBySub: people.comp.sub, requestedByName: people.comp.name,
        fields: {
          domain: domains[i % domains.length]!, tier: tiers[i % tiers.length]!, gate: `G${i % 8}`, owner: pick(rng(i), [people.ops.name, people.finA.name, people.comp.name]),
          useCases: [`UC-${String(i * 2 + 1).padStart(3, "0")}`, `UC-${String(i * 2 + 2).padStart(3, "0")}`],
          implementationEvidence: status === "IMPLEMENTED" ? `commit sha … · TEST · verified by CI` : "None yet (design evidence only)",
          approval: status === "IMPLEMENTED" ? "Signed" : "Pending",
        },
        timeline: [{ at: iso(now - (20 - i) * DAY), event: "Requirement registered", actor: people.comp.name }],
        updatedAt: iso(now - (10 - (i % 10)) * DAY),
      };
    });
  },
  summary: (rows) => [
    { label: "Requirements", value: String(rows.length) },
    { label: "Implemented", value: count(rows, "IMPLEMENTED") },
    { label: "Blocked", value: count(rows, "BLOCKED") },
  ],
  actions: {},
};

// ------------------------------------------------- ZP-COM-001 … 006 (Stripe parity)
// Creates and actions below change in-memory TEST fixtures only and are audited;
// nothing reaches a PSP or a billing service, and no money moves (ADR 0003).
const COMMERCE: Persona[] = ["MOPS", "MFIN", "POR"];
const routine = (label: string, from: string[], to: string, extra: Partial<ActionRule> = {}): ActionRule =>
  ({ label, from, to, deciders: COMMERCE, separation: false, reasonRequired: false, stepUp: false, quiet: true, source: "Customers & Billing (TEST fixture)", ...extra });
const curOf = (m: Merchant) => m.currencies[0] ?? "GBP";
const maskEmail = (email: string) => `${email.slice(0, 1).toLowerCase()}••••@${(email.split("@")[1] ?? "").toLowerCase()}`;
const COUNTRIES = ["United Kingdom", "Germany", "France", "Ireland", "Netherlands", "Spain", "United States"];
// Customers, products, payment links, subscriptions, invoices and tax rates:
// the Stripe dashboard areas that the §07 rail does not cover. Read-only
// fixtures until a billing service owns them (OPEN_QUESTIONS: Zoiko Pay vs
// Zoiko Billing ownership). Emails are masked, as for payments.
const CATALOG: Record<string, [string, number][]> = {
  [FIXTURE_IDS.tenants.northwind]: [["Trail Jacket", 12_900], ["Summit Pack", 8_450], ["Outfitters Club (monthly)", 1_500]],
  [FIXTURE_IDS.tenants.alder]: [["Reader Plus (monthly)", 999], ["Gift Card", 2_500], ["Travel Insurance Add-on", 4_200]],
  [FIXTURE_IDS.tenants.kestrel]: [["Studio Pro (monthly)", 2_900], ["Studio Team (yearly)", 29_000], ["Brand Workshop", 45_000]],
};
const FIRST = ["Ava", "Liam", "Mia", "Noah", "Zara", "Omar", "Ella", "Theo", "Isla", "Ravi"];
const LAST = ["Clarke", "Moreau", "Novak", "Okoye", "Silva", "Brandt", "Kaur", "Rossi"];
const products = (m: Merchant) => (CATALOG[m.tenantId] ?? []).map(([name, minor], j) => ({ name, minor, j, recurring: /monthly|yearly/.test(name) }));
const customersOf = (m: Merchant, i: number) => Array.from({ length: 4 }, (_, k) => {
  const r = rng(11_000 + i * 10 + k);
  const first = pick(r, FIRST), last = pick(r, LAST);
  return { id: `cus_${m.id.slice(4)}_${k + 1}`, name: `${first} ${last}`, email: `${first[0]!.toLowerCase()}••••@example.com`, k };
});

const customers: ScreenDef = {
  id: "ZP-COM-001", title: "Customers", area: "area.payment_operations", scoped: true,
  generate: ({ now, base }) => MERCHANTS.flatMap((m, i) => {
    const cur = m.currencies[0]!;
    const succeeded = base.payments.filter((p) => p.merchantId === m.id && p.currency === cur && p.status === "SUCCEEDED");
    return customersOf(m, i).map((c) => {
      const r = rng(12_000 + i * 10 + c.k);
      // This customer's share of the merchant's TEST payments: count and total are the real sum of those payments.
      const mine = succeeded.filter((_, idx) => idx % 4 === c.k).slice(0, 1 + Math.floor(r() * 12));
      const total = mine.reduce((t, p) => t + BigInt(p.amountMinor), 0n);
      const status = (i + c.k) % 7 === 3 ? "DELINQUENT" : "ACTIVE";
      const created = now - (5 + c.k * 9 + i) * DAY;
      return {
        id: c.id, status, version: 1, ...scope(m),
        fields: { name: c.name, email: c.email, merchant: m.displayName, country: country(m.legalEntityId), currency: cur,
          payments: mine.length, totalSpent: money(total, cur), created: iso(created).slice(0, 10),
          note: status === "DELINQUENT" ? "Has an overdue invoice" : "—" },
        timeline: [{ at: iso(created), event: "Customer created", actor: "checkout" }],
        updatedAt: iso(created + 2 * DAY),
      };
    });
  }),
  summary: (rows) => [
    { label: "Customers", value: String(rows.length) },
    { label: "Active", value: count(rows, "ACTIVE") },
    { label: "Delinquent", value: count(rows, "DELINQUENT") },
  ],
  actions: {},
  create: {
    label: "Add customer", deciders: COMMERCE, source: "Customers (TEST fixture): the email is stored masked.",
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "email", label: "Email", type: "email", required: true, hint: "Stored masked, like every customer email." },
      { key: "country", label: "Country", type: "select", options: COUNTRIES },
      { key: "note", label: "Description", type: "text" },
    ],
    build: ({ values, merchant, now, seq }) => ({
      id: `cus_${merchant.id.slice(4)}_n${seq}`, status: "ACTIVE", requested: false, event: "Customer created",
      fields: { name: values.name ?? "", email: maskEmail(values.email ?? ""), merchant: merchant.displayName, country: values.country || country(merchant.legalEntityId),
        currency: curOf(merchant), payments: 0, totalSpent: money(0, curOf(merchant)), created: iso(now).slice(0, 10), note: values.note || "—" },
    }),
  },
};

const catalogue: ScreenDef = {
  id: "ZP-COM-002", title: "Product Catalogue", area: "area.payment_operations", scoped: true,
  generate: ({ now }) => MERCHANTS.flatMap((m, i) => products(m).map((p) => {
    const cur = m.currencies[0]!;
    const created = now - (40 - i * 3 - p.j) * DAY;
    return {
      id: `prod_${m.id.slice(4)}_${p.j + 1}`, status: (i + p.j) % 5 === 4 ? "ARCHIVED" : "ACTIVE", version: 1, ...scope(m),
      fields: { name: p.name, merchant: m.displayName, price: money(p.minor, cur), pricing: p.recurring ? "2 prices (monthly, yearly)" : "1 price (one-off)",
        billing: p.recurring ? (p.name.includes("yearly") ? "Recurring · yearly" : "Recurring · monthly") : "One-off",
        taxCode: p.recurring ? "txcd_10103001 (SaaS)" : "txcd_99999999 (General goods)", created: iso(created).slice(0, 10) },
      timeline: [{ at: iso(created), event: "Product created", actor: people.owner.name }],
      updatedAt: iso(created + DAY),
    };
  })),
  summary: (rows) => [
    { label: "Products", value: String(rows.length) },
    { label: "Active", value: count(rows, "ACTIVE") },
    { label: "Archived", value: count(rows, "ARCHIVED") },
  ],
  actions: {
    archive: routine("Archive product", ["ACTIVE"], "ARCHIVED"),
    unarchive: routine("Unarchive", ["ARCHIVED"], "ACTIVE"),
  },
  create: {
    label: "Create product", deciders: COMMERCE, source: "Product catalogue (TEST fixture)",
    fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "price", label: "Price", type: "money", required: true },
      { key: "billing", label: "Billing", type: "select", required: true, options: ["One-off", "Recurring · monthly", "Recurring · yearly"] },
      { key: "taxCode", label: "Tax code", type: "select", options: ["txcd_10103001 (SaaS)", "txcd_99999999 (General goods)", "txcd_10202000 (Downloadable software)"] },
    ],
    build: ({ values, merchant, now, seq }) => ({
      id: `prod_${merchant.id.slice(4)}_n${seq}`, status: "ACTIVE", requested: false, event: "Product created",
      fields: { name: values.name ?? "", merchant: merchant.displayName, price: money(values.price ?? "0", curOf(merchant)),
        pricing: values.billing === "One-off" ? "1 price (one-off)" : "1 price (recurring)", billing: values.billing ?? "",
        taxCode: values.taxCode || "txcd_99999999 (General goods)", created: iso(now).slice(0, 10) },
    }),
  },
};

const paymentLinks: ScreenDef = {
  id: "ZP-COM-003", title: "Payment Links", area: "area.payment_operations", scoped: true,
  generate: ({ now }) => MERCHANTS.flatMap((m, i) => products(m).filter((p) => !p.recurring || p.j === 2).map((p) => {
    const r = rng(13_000 + i * 10 + p.j);
    const cur = m.currencies[0]!;
    const paid = Math.floor(r() * 25);
    const created = now - (20 - p.j * 4) * DAY;
    return {
      id: `plink_${m.id.slice(4)}_${p.j + 1}`, status: (i + p.j) % 4 === 3 ? "DEACTIVATED" : "ACTIVE", version: 1, ...scope(m),
      fields: { url: `https://pay.zoiko.test/l/${m.id.slice(4, 10)}${p.j + 1}${(1000 + i * 37).toString(36)}`, product: p.name, merchant: m.displayName,
        price: money(p.minor, cur), payments: paid, collected: money(paid * p.minor, cur), created: iso(created).slice(0, 10) },
      timeline: [{ at: iso(created), event: "Payment link created", actor: people.mops.name }],
      updatedAt: iso(created + 3 * HOUR),
    };
  })),
  summary: (rows) => [
    { label: "Links", value: String(rows.length) },
    { label: "Active", value: count(rows, "ACTIVE") },
    { label: "Deactivated", value: count(rows, "DEACTIVATED") },
  ],
  actions: {
    deactivate: routine("Deactivate link", ["ACTIVE"], "DEACTIVATED"),
    activate: routine("Activate link", ["DEACTIVATED"], "ACTIVE"),
    simulate_payment: routine("Simulate customer payment", ["ACTIVE"], "ACTIVE", {
      source: "A test customer pays through this link: adds a TEST payment to Transactions. No money moves.",
      effect: (f) => {
        const price = f.price as Money;
        const collected = f.collected as Money;
        return { ...f, payments: Number(f.payments ?? 0) + 1, collected: money(BigInt(collected.minor) + BigInt(price.minor), price.currency) };
      },
      pays: (r) => ({ amount: r.fields.price as Money, source: `payment link ${r.id}` }) }),
  },
  create: {
    label: "Create payment link", deciders: COMMERCE, source: "Payment links (TEST fixture): the link is not reachable from the internet.",
    fields: [
      { key: "product", label: "Product", type: "text", required: true },
      { key: "price", label: "Price", type: "money", required: true },
    ],
    build: ({ values, merchant, now, seq }) => ({
      id: `plink_${merchant.id.slice(4)}_n${seq}`, status: "ACTIVE", requested: false, event: "Payment link created",
      fields: { url: `https://pay.zoiko.test/l/${merchant.id.slice(4, 10)}n${seq}`, product: values.product ?? "", merchant: merchant.displayName,
        price: money(values.price ?? "0", curOf(merchant)), payments: 0, collected: money(0, curOf(merchant)), created: iso(now).slice(0, 10) },
    }),
  },
};

/** The end of the next billing period: one interval after the current one ends (or after today, if that is later). */
const nextPeriodEnd = (f: ScreenRecord["fields"]) => {
  const end = Date.parse(String(f.currentPeriodEnd ?? ""));
  const from = Number.isNaN(end) ? Date.now() : Math.max(end, Date.now());
  return iso(from + (f.interval === "Yearly" ? 365 : 30) * DAY).slice(0, 10);
};
const LIVE_SUB = ["ACTIVE", "TRIALING", "PAST_DUE"];

const subscriptions: ScreenDef = {
  id: "ZP-COM-004", title: "Subscriptions", area: "area.payment_operations", scoped: true,
  generate: ({ now }) => MERCHANTS.flatMap((m, i) => {
    const plans = products(m).filter((p) => p.recurring);
    return customersOf(m, i).slice(0, 3).map((c) => {
      const plan = plans[c.k % plans.length]!;
      const yearly = plan.name.includes("yearly");
      const status = ["ACTIVE", "ACTIVE", "TRIALING", "PAST_DUE", "CANCELED"][(i + c.k) % 5]!;
      const started = now - (10 + c.k * 20 + i * 3) * DAY;
      return {
        id: `sub_${m.id.slice(4)}_${c.k + 1}`, status, version: 1, ...scope(m),
        fields: { customer: c.name, customerId: c.id, email: c.email, product: plan.name, merchant: m.displayName, amount: money(plan.minor, m.currencies[0]!), interval: yearly ? "Yearly" : "Monthly",
          started: iso(started).slice(0, 10), currentPeriodEnd: status === "CANCELED" ? "—" : iso(now + ((c.k + i) % 27 + 1) * DAY).slice(0, 10),
          collection: "Charge automatically", invoicesPaid: status === "TRIALING" ? 0 : 1 + c.k, failedAttempts: status === "PAST_DUE" ? 1 : 0,
          note: status === "PAST_DUE" ? "Latest invoice failed; retry scheduled" : status === "TRIALING" ? "Trial ends in 7 days" : "—" },
        timeline: [{ at: iso(started), event: status === "TRIALING" ? "Trial started" : "Subscription started", actor: "checkout" }],
        updatedAt: iso(started + DAY),
      };
    });
  }),
  summary: (rows) => [
    { label: "Active", value: count(rows, "ACTIVE") },
    { label: "Trialing", value: count(rows, "TRIALING") },
    { label: "Past due", value: count(rows, "PAST_DUE") },
    { label: "Paused", value: count(rows, "PAUSED") },
    { label: "Canceled", value: count(rows, "CANCELED") },
  ],
  actions: {
    // The billing date arrives and test card 4242 is charged: the period moves on and a paid invoice is added.
    renew: routine("Simulate next billing", LIVE_SUB, "ACTIVE", {
      source: "Moves this subscription to its next billing date and charges test card •••• 4242: adds a TEST payment, a paid invoice and the customer's total. No money moves.",
      effect: (f) => ({ ...f, currentPeriodEnd: nextPeriodEnd(f), invoicesPaid: Number(f.invoicesPaid ?? 0) + 1, failedAttempts: 0,
        note: `Renewed with test card •••• 4242. Next billing ${nextPeriodEnd(f)}.` }),
      pays: (r) => ({ amount: r.fields.amount as Money, customer: String(r.fields.customer ?? ""), email: String(r.fields.email ?? ""), source: `subscription ${r.id}` }),
      emits: (r, { at, seq }) => {
        const n = seq("ZP-COM-005");
        const mid = r.merchantId ?? "mer_unknown";
        return [{ screenId: "ZP-COM-005", record: {
          id: `in_${mid.slice(4)}_n${n}`, status: "PAID", version: 1, tenantId: r.tenantId, merchantId: r.merchantId, legalEntityId: r.legalEntityId, environment: "TEST",
          fields: { number: `${mid.slice(4, 8).toUpperCase()}-N${String(n).padStart(3, "0")}`, customer: r.fields.customer ?? "", customerId: r.fields.customerId ?? "—", email: r.fields.email ?? "—",
            description: `${String(r.fields.product)} · ${String(r.fields.interval).toLowerCase()} (${r.id})`, merchant: r.fields.merchant ?? "",
            amountDue: r.fields.amount ?? null, amountPaid: r.fields.amount ?? null, issued: at.slice(0, 10), dueDate: at.slice(0, 10), source: "Subscription",
            paymentId: r.fields.paymentId ?? "—", notice: "Paid automatically with test card •••• 4242." },
          timeline: [{ at, event: `Invoice created and paid for subscription ${r.id}`, actor: "billing (TEST)" }], updatedAt: at,
        } }];
      },
      event: (r) => ({ type: "invoice.paid", resource: r.id }) }),
    // Test card 4000 0000 0000 0002 at renewal: a FAILED payment; the subscription goes past due until a retry works.
    renew_declined: routine("Simulate failed renewal", LIVE_SUB, "PAST_DUE", {
      source: "The renewal is charged to test card 4000 0000 0000 0002, which is always declined: a FAILED TEST payment is recorded and the subscription goes past due. Use “Simulate next billing” to retry.",
      effect: (f) => ({ ...f, failedAttempts: Number(f.failedAttempts ?? 0) + 1,
        note: `Renewal declined (test card •••• 0002), ${Number(f.failedAttempts ?? 0) + 1} failed attempt(s). Retry with “Simulate next billing”.` }),
      pays: (r) => ({ amount: r.fields.amount as Money, email: String(r.fields.email ?? ""), source: `subscription ${r.id} renewal`, declined: true }),
      event: (r) => ({ type: "invoice.payment_failed", resource: r.id }) }),
    pause: routine("Pause collection", ["ACTIVE"], "PAUSED", {
      effect: (f) => ({ ...f, note: "Paused: no invoices until resumed" }),
      event: (r) => ({ type: "customer.subscription.paused", resource: r.id }) }),
    resume: routine("Resume", ["PAUSED"], "ACTIVE", {
      effect: (f) => ({ ...f, note: `Resumed. Next billing ${String(f.currentPeriodEnd)}.` }),
      event: (r) => ({ type: "customer.subscription.resumed", resource: r.id }) }),
    cancel: routine("Cancel subscription", [...LIVE_SUB, "PAUSED"], "CANCELED", { reasonRequired: true,
      effect: (f) => ({ ...f, currentPeriodEnd: "—", note: "Canceled; no further invoices" }),
      event: (r) => ({ type: "customer.subscription.deleted", resource: r.id }) }),
  },
  create: {
    label: "Create subscription", deciders: COMMERCE, source: "Subscriptions (TEST): no card is charged until a billing date is simulated.",
    fields: [
      { key: "customer", label: "Customer", type: "text", required: true, hint: "A name from Customers links the subscription to that customer" },
      { key: "email", label: "Customer email", type: "email", hint: "Needed only for a new customer" },
      { key: "product", label: "Product", type: "text", required: true, hint: "A recurring product from the Product Catalogue fills in its price and interval" },
      { key: "amount", label: "Amount per interval", type: "money", hint: "Leave empty to use the product's price" },
      { key: "interval", label: "Interval", type: "select", options: ["Monthly", "Yearly"] },
      { key: "trialDays", label: "Free trial (days)", type: "number" },
    ],
    check: ({ values, merchant, rowsOf }) => {
      if (!values.email && !customerNamed(rowsOf("ZP-COM-001"), merchant.id, values.customer ?? "")) return "Add the customer's email, or pick a customer that already exists in Customers.";
      const plan = productNamed(rowsOf("ZP-COM-002"), merchant.id, values.product ?? "");
      if (plan && !String(plan.fields.billing ?? "").startsWith("Recurring")) return `“${String(plan.fields.name)}” is a one-off product. Pick a recurring product, or type a new product name with an amount.`;
      if (!values.amount && !plan) return "Enter an amount, or pick a recurring product from the Product Catalogue.";
      if (Number(values.trialDays || "0") > 730) return "A free trial can be at most 730 days.";
      return null;
    },
    build: ({ values, merchant, now, seq, rowsOf }) => {
      const existing = customerNamed(rowsOf("ZP-COM-001"), merchant.id, values.customer ?? "");
      const plan = productNamed(rowsOf("ZP-COM-002"), merchant.id, values.product ?? "");
      const interval = values.interval || (String(plan?.fields.billing ?? "").includes("yearly") ? "Yearly" : "Monthly");
      const amount = values.amount ? money(values.amount, curOf(merchant)) : plan!.fields.price as Money;
      const trial = Number(values.trialDays || "0");
      const next = now + trial * DAY; // no trial: the first charge is due today
      return {
        id: `sub_${merchant.id.slice(4)}_n${seq}`, status: trial > 0 ? "TRIALING" : "ACTIVE", requested: false, event: trial > 0 ? "Trial started" : "Subscription started",
        fields: { customer: existing ? String(existing.fields.name) : values.customer ?? "", customerId: existing?.id ?? "— (added at first payment)",
          email: values.email ? maskEmail(values.email) : String(existing?.fields.email ?? "—"),
          product: plan ? String(plan.fields.name) : values.product ?? "", merchant: merchant.displayName, amount,
          interval, started: iso(now).slice(0, 10), currentPeriodEnd: iso(next).slice(0, 10), collection: "Charge automatically", invoicesPaid: 0, failedAttempts: 0,
          note: trial > 0 ? `Trial ends in ${trial} days; first charge then` : "First charge due today: use “Simulate next billing”" },
      };
    },
  },
};

/** The merchant's active product with this name (case and spaces ignored). */
function productNamed(rows: ScreenRecord[], merchantId: string, name: string): ScreenRecord | undefined {
  const key = name.trim().toLowerCase();
  return key ? rows.find((p) => p.merchantId === merchantId && p.status === "ACTIVE" && String(p.fields.name).trim().toLowerCase() === key) : undefined;
}

const invoices: ScreenDef = {
  id: "ZP-COM-005", title: "Invoices", area: "area.payment_operations", scoped: true,
  generate: ({ now }) => MERCHANTS.flatMap((m, i) => customersOf(m, i).map((c) => {
    const r = rng(15_000 + i * 10 + c.k);
    const cur = m.currencies[0]!;
    const due = BigInt(Math.round(2_000 + r() * 40_000));
    const status = ["PAID", "OPEN", "PAID", "DRAFT", "VOID", "UNCOLLECTIBLE", "OPEN"][(i * 4 + c.k) % 7]!;
    const issued = now - (3 + c.k * 6 + i) * DAY;
    return {
      id: `in_${m.id.slice(4)}_${c.k + 1}`, status, version: 1, ...scope(m),
      fields: { number: `${m.id.slice(4, 8).toUpperCase()}-${String(1001 + i * 10 + c.k)}`, customer: c.name, email: c.email, merchant: m.displayName,
        amountDue: money(due, cur), amountPaid: money(status === "PAID" ? due : 0n, cur), issued: status === "DRAFT" ? "—" : iso(issued).slice(0, 10),
        dueDate: iso(issued + 14 * DAY).slice(0, 10), source: c.k % 2 ? "Subscription" : "One-off invoice" },
      timeline: [{ at: iso(issued), event: status === "DRAFT" ? "Draft created" : "Invoice finalised and sent", actor: people.owner.name }],
      updatedAt: iso(issued + (status === "PAID" ? 2 * DAY : HOUR)),
    };
  })),
  summary: (rows) => [
    { label: "Open", value: count(rows, "OPEN") },
    { label: "Paid", value: count(rows, "PAID") },
    { label: "Draft", value: count(rows, "DRAFT") },
    { label: "Void / uncollectible", value: count(rows, "VOID", "UNCOLLECTIBLE") },
  ],
  actions: {
    finalize: routine("Finalise and send", ["DRAFT"], "OPEN", {
      effect: (f) => ({ ...f, issued: iso(Date.now()).slice(0, 10), notice: "Finalised and sent (TEST: nothing is emailed)." }) }),
    pay_by_card: routine("Simulate card payment", ["OPEN"], "PAID", {
      source: "The customer pays the invoice with a test card: adds a TEST payment to Transactions and to the customer's total. No money moves.",
      effect: (f) => ({ ...f, amountPaid: f.amountDue ?? null, notice: "Paid with test card •••• 4242." }),
      pays: (r) => ({ amount: r.fields.amountDue as Money, customer: String(r.fields.customer ?? ""), email: String(r.fields.email ?? ""), source: `invoice ${String(r.fields.number)}` }) }),
    // Test card 4000 0000 0000 0002: a FAILED payment is recorded; the invoice stays open for another try.
    pay_declined: routine("Simulate declined card", ["OPEN"], "OPEN", {
      source: "The customer tries test card 4000 0000 0000 0002, which is always declined: a FAILED TEST payment is recorded and the invoice stays open. No money moves.",
      effect: (f) => ({ ...f, notice: "Last payment attempt declined (test card •••• 0002). The invoice is still open." }),
      pays: (r) => ({ amount: r.fields.amountDue as Money, email: String(r.fields.email ?? ""), source: `invoice ${String(r.fields.number)}`, declined: true }) }),
    mark_paid: routine("Mark as paid", ["OPEN"], "PAID", { reasonRequired: true, source: "Records a payment received outside the platform (TEST fixture)",
      effect: (f) => ({ ...f, amountPaid: f.amountDue ?? null }) }),
    void: routine("Void invoice", ["OPEN"], "VOID", { reasonRequired: true }),
    mark_uncollectible: routine("Mark uncollectible", ["OPEN"], "UNCOLLECTIBLE", { reasonRequired: true }),
  },
  create: {
    label: "Create invoice", deciders: COMMERCE, source: "Invoices (TEST fixture): starts as a draft; finalise it to send. Nothing is emailed.",
    fields: [
      { key: "customer", label: "Customer", type: "text", required: true, hint: "A name from Customers links the invoice to that customer" },
      { key: "email", label: "Customer email", type: "email", hint: "Optional for an existing customer: their email is used" },
      { key: "description", label: "What is it for", type: "text", hint: "e.g. 3 × Children's books" },
      { key: "amountDue", label: "Amount due", type: "money", required: true },
      { key: "dueDate", label: "Due date", type: "date", required: true },
    ],
    check: ({ values, merchant, rowsOf }) => (values.email || customerNamed(rowsOf("ZP-COM-001"), merchant.id, values.customer ?? "")
      ? null : "Add the customer's email, or pick a customer that already exists in Customers."),
    build: ({ values, merchant, seq, rowsOf }) => {
      const existing = customerNamed(rowsOf("ZP-COM-001"), merchant.id, values.customer ?? "");
      return {
        id: `in_${merchant.id.slice(4)}_n${seq}`, status: "DRAFT", requested: false, event: "Draft created",
        fields: { number: `${merchant.id.slice(4, 8).toUpperCase()}-N${String(seq).padStart(3, "0")}`, customer: existing ? String(existing.fields.name) : values.customer ?? "",
          email: values.email ? maskEmail(values.email) : String(existing?.fields.email ?? "—"), customerId: existing?.id ?? "— (added when paid)",
          description: values.description || "—",
          merchant: merchant.displayName, amountDue: money(values.amountDue ?? "0", curOf(merchant)), amountPaid: money(0, curOf(merchant)), issued: "—",
          dueDate: values.dueDate ?? "", source: "One-off invoice" },
      };
    },
  },
};

/** The merchant's customer with this name (case and spaces ignored), as Customers stores it. */
function customerNamed(rows: ScreenRecord[], merchantId: string, name: string): ScreenRecord | undefined {
  const key = name.trim().toLowerCase();
  return key ? rows.find((c) => c.merchantId === merchantId && String(c.fields.name).trim().toLowerCase() === key) : undefined;
}

const taxRates: ScreenDef = {
  id: "ZP-COM-006", title: "Tax Rates", area: "area.payment_operations", scoped: false,
  generate: ({ now }) => [
    ["txr_uk_vat_std", "cell_uk_01", "United Kingdom", "VAT", "20%", "ACTIVE"], ["txr_uk_vat_red", "cell_uk_01", "United Kingdom", "VAT (reduced)", "5%", "ACTIVE"],
    ["txr_de_vat", "cell_eu_01", "Germany", "MwSt", "19%", "ACTIVE"], ["txr_fr_vat", "cell_eu_01", "France", "TVA", "20%", "ACTIVE"],
    ["txr_ie_vat", "cell_eu_01", "Ireland", "VAT", "23%", "ACTIVE"], ["txr_nl_vat_old", "cell_eu_01", "Netherlands", "BTW", "21%", "ARCHIVED"],
  ].map(([id, cell, jurisdiction, name, rate, status], i) => ({
    id: id!, status: status!, version: 1, legalEntityId: cell, environment: "TEST" as const,
    fields: { name: name!, jurisdiction: jurisdiction!, rate: rate!, inclusive: i % 2 === 0 ? "Inclusive" : "Exclusive", legalEntity: cell!,
      appliesTo: "Products and invoices of merchants in this legal cell", source: "Fixture rate table (not tax advice)" },
    timeline: [{ at: iso(now - (60 - i) * DAY), event: "Tax rate created", actor: people.finA.name }],
    updatedAt: iso(now - (60 - i) * DAY),
  })),
  summary: (rows) => [
    { label: "Active rates", value: count(rows, "ACTIVE") },
    { label: "Archived", value: count(rows, "ARCHIVED") },
  ],
  actions: {
    archive: routine("Archive tax rate", ["ACTIVE"], "ARCHIVED", { deciders: ["MFIN", "POR"] }),
    unarchive: routine("Unarchive", ["ARCHIVED"], "ACTIVE", { deciders: ["MFIN", "POR"] }),
  },
  create: {
    label: "Create tax rate", deciders: ["MFIN", "POR"],
    source: "Tax rate for the chosen merchant's legal cell (TEST fixture, not tax advice).",
    fields: [
      { key: "name", label: "Name", type: "text", required: true, hint: "For example VAT" },
      { key: "jurisdiction", label: "Jurisdiction", type: "select", required: true, options: COUNTRIES },
      { key: "rate", label: "Rate (%)", type: "text", required: true, hint: "For example 20 or 7.25" },
      { key: "inclusive", label: "Inclusive or exclusive", type: "select", required: true, options: ["Inclusive", "Exclusive"] },
    ],
    check: ({ values }) => (/^\d{1,2}(\.\d{1,2})?$/.test(values.rate ?? "") && Number(values.rate) > 0 ? null : "Enter a rate between 0 and 100, for example 20 or 7.25."),
    build: ({ values, merchant, now, seq }) => ({
      id: `txr_${merchant.legalEntityId.replace("cell_", "")}_n${seq}`, status: "ACTIVE", requested: false, event: "Tax rate created",
      fields: { name: values.name ?? "", jurisdiction: values.jurisdiction ?? "", rate: `${values.rate ?? ""}%`, inclusive: values.inclusive ?? "", legalEntity: merchant.legalEntityId,
        appliesTo: "Products and invoices of merchants in this legal cell", source: `Created ${iso(now).slice(0, 10)} (TEST fixture, not tax advice)` },
    }),
  },
};

export const SCREEN_DEFS: ScreenDef[] = [
  requirements, merchantApplications, capabilities, routing, connectors, refunds, settlement, payouts, investigations, regulatory, developerHub, releases,
  customers, catalogue, paymentLinks, subscriptions, invoices, taxRates,
  ...FINANCE_SCREENS,
  ...BILLING_SCREENS,
  ...DEVELOPER_SCREENS,
  ...PRODUCT_SCREENS,
];
