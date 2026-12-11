/**
 * Stripe-parity developer workbench (ZP-STR-032 events, 033 request logs,
 * 034 API keys), for the TEST environment.
 *
 * DEVELOPMENT FIXTURES ONLY (ADR 0003). Generated events and logs are derived
 * from the TEST payment fixtures. Events raised in the console are POSTed, signed,
 * to webhook endpoints the merchant added (services/webhooks.ts, TEST only). Keys are
 * fictional and always shown masked: a new or rolled secret is returned in
 * full once (the create/roll response) and never stored or returned again.
 */
import { randomBytes } from "node:crypto";
import { allMerchants, MERCHANTS } from "../database/fixtures.js";
import type { Persona } from "../authorization/permissions.js";
import type { Merchant } from "../types/domain.js";
import { DAY, HOUR, count, iso, people, scope } from "./fixtureKit.js";
import type { ActionRule, ScreenDef, ScreenRecord } from "./types.js";

const AREA = "area.developers" as const;
const DEVS: Persona[] = ["MDEV", "MOWN", "MOPS"];
const short = (m: Merchant) => m.id.slice(4);
const routine = (label: string, from: string[], to: string, extra: Partial<ActionRule> = {}): ActionRule =>
  ({ label, from, to, deciders: DEVS, separation: false, reasonRequired: false, stepUp: false, quiet: true, source: "Developer workbench (TEST fixture)", ...extra });
/** A masked token: prefix, dots, last four. Never the full secret. */
const masked = (prefix: string, seed: string) => `${prefix}••••${seed.replace(/[^a-z0-9]/gi, "").slice(-4).padStart(4, "0")}`;
/** A new fictional TEST key. The store returns it once in the response (`revealOnce`) and keeps only the masked token. */
const newTestKey = (prefix: string) => prefix + randomBytes(18).toString("base64url").replace(/[-_]/g, "x").slice(0, 24);

const EVENT_BY_STATUS: Record<string, string> = {
  SUCCEEDED: "payment_intent.succeeded", FAILED: "payment_intent.payment_failed", CANCELED: "payment_intent.canceled",
  REQUIRES_CAPTURE: "payment_intent.amount_capturable_updated", PROCESSING: "payment_intent.processing",
};

const events: ScreenDef = {
  id: "ZP-STR-032", title: "Events", area: AREA, scoped: true,
  generate: ({ base }) => base.payments.filter((p) => p.environment === "TEST").slice(0, 60).map((p, i) => {
    const m = allMerchants().find((x) => x.id === p.merchantId);
    const failed = i % 11 === 7;
    return {
      id: `evt_${p.id.slice(3, 23)}`, status: failed ? "FAILED" : "DELIVERED", version: 1, tenantId: p.tenantId, merchantId: p.merchantId, legalEntityId: p.legalEntityId, environment: "TEST" as const,
      fields: { merchant: m?.displayName ?? p.merchantId, type: EVENT_BY_STATUS[p.status] ?? "payment_intent.created", resource: p.id, delivered: failed ? "500 from endpoint" : "200 OK" },
      timeline: [{ at: p.updatedAt, event: failed ? "Delivery failed; retry scheduled" : "Delivered to endpoint", actor: "event relay (TEST)" }],
      updatedAt: p.updatedAt,
    } satisfies ScreenRecord;
  }),
  summary: (rows) => [{ label: "Delivered", value: count(rows, "DELIVERED") }, { label: "Failed", value: count(rows, "FAILED") }, { label: "No endpoint", value: count(rows, "NO_ENDPOINT") }],
  // An event for an endpoint with a signing secret is really sent again (store.resend); others are only marked resent.
  actions: { resend: routine("Resend", ["FAILED"], "DELIVERED", { effect: (f) => ({ ...f, delivered: "200 OK (resent)" }), webhook: "resend" }) },
};

const logs: ScreenDef = {
  id: "ZP-STR-033", title: "Logs", area: AREA, scoped: true,
  generate: ({ base }) => base.payments.filter((p) => p.environment === "TEST").slice(0, 60).map((p, i) => {
    const m = allMerchants().find((x) => x.id === p.merchantId);
    const code = p.status === "FAILED" ? "402" : i % 13 === 5 ? "400" : "200";
    return {
      id: `req_${p.id.slice(3, 19)}`, status: code === "200" ? "SUCCEEDED" : "FAILED", version: 1, tenantId: p.tenantId, merchantId: p.merchantId, legalEntityId: p.legalEntityId, environment: "TEST" as const,
      fields: { merchant: m?.displayName ?? p.merchantId, method: "POST", path: "/v1/payment_intents", code },
      timeline: [{ at: p.createdAt, event: `POST /v1/payment_intents → ${code}`, actor: "API (TEST)" }],
      updatedAt: p.createdAt,
    } satisfies ScreenRecord;
  }),
  summary: (rows) => [{ label: "Requests", value: String(rows.length) }, { label: "Errors", value: count(rows, "FAILED") }],
  actions: {},
};

const apiKeys: ScreenDef = {
  id: "ZP-STR-034", title: "API Keys", area: AREA, scoped: true,
  generate: ({ now }) => MERCHANTS.flatMap((m, i) => {
    const mk = (id: string, status: string, name: string, token: string, used: number): ScreenRecord => ({
      id, status, version: 1, ...scope(m), fields: { merchant: m.displayName, name, token, lastUsed: iso(now - used).slice(0, 10) },
      timeline: [{ at: iso(now - 30 * DAY), event: "Key created (secret shown once)", actor: people.mops.name }], updatedAt: iso(now - used),
    });
    return [
      mk(`pk_${short(m)}`, "ACTIVE", "Publishable key", `pk_test_${short(m).slice(0, 8)}${(4821 + i * 97) % 10000}`, HOUR),
      mk(`sk_${short(m)}`, "ACTIVE", "Secret key", masked("sk_test_", `${7311 + i * 91}`), 2 * HOUR),
      ...(i % 2 ? [] : [mk(`rk_${short(m)}`, "ACTIVE", "Analytics read-only", masked("rk_test_", `${5520 + i * 13}`), DAY)]),
    ];
  }),
  summary: (rows) => [{ label: "Active keys", value: count(rows, "ACTIVE") }, { label: "Revoked", value: count(rows, "REVOKED") }],
  actions: {
    roll: routine("Roll key", ["ACTIVE"], "ACTIVE", { stepUp: true, quiet: true, source: "Rolling a key stops the old one at once; password re-entry. The new secret is shown once: use it as the Bearer token for the TEST API (http://localhost:4000/v1).",
      guard: (r) => (String(r.fields.name) === "Publishable key" ? "Publishable keys are rolled together with their secret key." : null),
      effect: (f) => {
        const prefix = String(f.token).split("••••")[0] || "sk_test_";
        const full = newTestKey(prefix);
        return { ...f, token: masked(prefix, full), lastUsed: "—", revealOnce: full };
      } }),
    revoke: routine("Revoke", ["ACTIVE"], "REVOKED", { reasonRequired: true,
      guard: (r) => (String(r.fields.name) === "Restricted key" || String(r.fields.token).startsWith("rk_") ? null : "Only restricted keys can be revoked here.") }),
  },
  create: {
    label: "Create restricted key", deciders: DEVS, source: "Restricted key (TEST): the secret is shown once. Read-only keys work with GET on the TEST API (http://localhost:4000/v1).",
    fields: [
      { key: "name", label: "Key name", type: "text", required: true },
      { key: "permissions", label: "Permissions", type: "select", required: true, options: ["Charges: read", "Customers: write", "All resources: read"] },
    ],
    build: ({ values, merchant, seq }) => {
      const full = newTestKey("rk_test_");
      return {
        id: `rk_${short(merchant)}_n${seq}`, status: "ACTIVE", requested: false, event: `Restricted key created (${values.permissions ?? ""}; secret shown once)`,
        fields: { merchant: merchant.displayName, name: values.name ?? "", permissions: values.permissions ?? "", token: masked("rk_test_", full), lastUsed: "—", revealOnce: full },
      };
    },
  },
};

export const DEVELOPER_SCREENS: ScreenDef[] = [events, logs, apiKeys];
