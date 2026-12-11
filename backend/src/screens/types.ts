import type { Permission, Persona } from "../authorization/permissions.js";
import type { FixtureDataset } from "../database/fixtures.js";
import type { Environment, Merchant } from "../types/domain.js";

export interface Money {
  minor: string;
  currency: string;
}

export type FieldValue = string | number | boolean | null | Money | string[] | Record<string, string>;

/** One row on a console screen. Mock data until the owning Go service exists. */
export interface ScreenRecord {
  id: string;
  status: string;
  version: number;
  /** Ownership for scope checks. Platform-level records (routing, connectors, releases) leave these empty. */
  tenantId?: string;
  merchantId?: string;
  legalEntityId?: string;
  environment: Environment;
  /** Who raised it; used for "requester cannot final-approve". Never sent to the browser. */
  requestedBySub?: string;
  requestedByName?: string;
  fields: Record<string, FieldValue>;
  timeline: { at: string; event: string; actor: string; note?: string }[];
  updatedAt: string;
}

/**
 * A state-changing action, with the rule the spec gives for it. The server
 * enforces every condition; the UI only explains them.
 */
export interface ActionRule {
  label: string;
  /** Statuses the action may start from. */
  from: string[];
  /** Resulting status. */
  to: string;
  /** Personas (02-02 codes) allowed to perform it. */
  deciders: Persona[];
  /** The requester of the record may not perform it (maker-checker). */
  separation: boolean;
  /** A written reason is mandatory. */
  reasonRequired: boolean;
  /** A fresh password re-entry is mandatory (money-affecting decisions). */
  stepUp: boolean;
  /** Extra precondition; returns a refusal message, or null when allowed. */
  guard?: (r: ScreenRecord) => string | null;
  /** Spec reference shown with the action. */
  source: string;
  /** Field changes that follow from the decision (e.g. a gate passing). */
  effect?: (fields: ScreenRecord["fields"]) => ScreenRecord["fields"];
  /** A routine action (archive, pause, …): never a notification or a "next step" prompt. */
  quiet?: boolean;
  /**
   * Records this action adds to other screens, e.g. a webhook test adding an
   * Events entry. `seq` numbers new ids per target screen. TEST records only.
   */
  emits?: (r: ScreenRecord, c: { at: string; actor: string; seq: (screenId: string) => number }) => { screenId: string; record: ScreenRecord }[];
  /**
   * TEST only: a simulated customer payment this action records in Transactions
   * (checkout completed, invoice paid by card, payment link paid). The new
   * payment id is written back as `paymentId`; a named customer's totals update.
   */
  pays?: (r: ScreenRecord) => TestPaymentSpec | null;
  /**
   * TEST only: the Stripe-style event this action raises (e.g. "charge.refunded"),
   * recorded in Developers → Events and delivered to the merchant's webhook endpoint.
   */
  event?: (r: ScreenRecord) => { type: string; resource: string } | null;
  /**
   * TEST only: "test" sends a sample event to this webhook endpoint; "resend"
   * sends this Events entry again. Endpoints with a signing secret get a real,
   * signed POST (when delivery is on); others are only recorded.
   */
  webhook?: "test" | "resend";
  /** TEST only: an evidence entry this action adds to an existing payment's timeline (e.g. refund approved). */
  notesPayment?: (r: ScreenRecord) => { paymentId: string; type: string; note: string } | null;
}

/** What a simulated TEST payment is for. No provider is called and no money moves. */
export interface TestPaymentSpec {
  amount: Money;
  /** Customer name, to update that customer's payments and total spent. */
  customer?: string;
  email?: string;
  /** Where it came from, e.g. "checkout session cs_…". */
  source: string;
  /** Test card 4000 0000 0000 0002: the payment is recorded as FAILED (declined). */
  declined?: boolean;
}

/** One input on a "create" form. Validated on the server; the UI only renders it. */
export interface CreateField {
  key: string;
  label: string;
  /** money: a positive amount in major units ("12.50"), converted exactly to minor units. */
  type: "text" | "email" | "money" | "number" | "select" | "date";
  options?: string[];
  required?: boolean;
  hint?: string;
}

/**
 * Creates one TEST record on a screen ("Add funds", "Transfer", …). Like
 * actions, it changes in-memory fixtures only and is audited; nothing reaches
 * a PSP, a bank or the ledger, and no money moves (ADR 0003).
 */
export interface CreateRule {
  label: string;
  /** Personas (02-02 codes) allowed to create. */
  deciders: Persona[];
  fields: CreateField[];
  source: string;
  /**
   * Extra precondition checked on the server before anything is created (for
   * example "amount <= remaining refundable"). Returns a refusal message, or null.
   */
  check?: (input: { values: Record<string, string>; merchant: Merchant; base: FixtureDataset; rows: ScreenRecord[]; rowsOf: (screenId: string) => ScreenRecord[] }) => string | null;
  /** Builds the record from validated values. Money values arrive as minor-unit strings. */
  build: (input: { values: Record<string, string>; merchant: Merchant; now: number; seq: number; base: FixtureDataset; rowsOf: (screenId: string) => ScreenRecord[] }) => {
    id: string;
    status: string;
    fields: ScreenRecord["fields"];
    event: string;
    /** The creator becomes the requester, so maker-checker applies to later approval. */
    requested: boolean;
  };
}

export interface ScreenDef {
  id: string;
  title: string;
  /** Side-rail permission required to see the screen at all. */
  area: Permission;
  /** Whether records belong to a tenant/merchant (scope-checked) or to the platform. */
  scoped: boolean;
  /** Mock records for TEST, derived from the same dataset as the dashboard. */
  generate: (ctx: { now: number; base: FixtureDataset }) => ScreenRecord[];
  summary: (rows: ScreenRecord[]) => { label: string; value: string }[];
  actions: Record<string, ActionRule>;
  /** On a platform-level screen the record belongs to the chosen merchant's legal cell. */
  create?: CreateRule;
}
