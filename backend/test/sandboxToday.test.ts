import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerTestMerchant } from "../src/database/fixtures.js";
import { midnight, safeTimeZone } from "../src/services/sandboxToday.js";
import { makeTestApp } from "./helpers.js";
import { LOCAL_USERS } from "./memberships.js";

/**
 * "Today" on a TEST sandbox dashboard (OPEN_QUESTIONS Q42, decisions E and F):
 * real figures from the sandbox's own TEST payments only, 0.00 until there
 * are some; calendar days in the viewer's time zone.
 */
const OWNER = LOCAL_USERS.find((u) => u.username === "merchant.owner")!.sub;
let n = 0;

// The session store checks cookie expiry against the real clock, so the system
// clock follows the test clock (Date only; timers stay real). Without this the
// fixed December 2026 dates expire once that day has passed.
afterEach(() => { vi.useRealTimers(); });

function setup(start: string) {
  let clock = Date.parse(start);
  vi.useFakeTimers({ toFake: ["Date"], now: clock });
  const t = makeTestApp({ now: () => clock });
  n += 1;
  const sandbox = { tenantId: `ten_today_${n}`, merchantId: `mer_today_${n}`, environment: "TEST" as const, businessName: `Today ${n}`,
    products: [], createdAt: start, grantExpiresAt: new Date(clock + 90 * 86_400_000).toISOString() };
  t.services.onboarding.rememberSandbox(OWNER, sandbox);
  const merchant = registerTestMerchant({ id: sandbox.merchantId, tenantId: sandbox.tenantId, legalEntityId: "cell_uk_01",
    displayName: sandbox.businessName, currencies: ["GBP"], environment: "TEST" });
  const secret = t.services.screens.sandboxKeys(merchant, start).secret!;
  // Signed in at the test clock's current time (the clock jumps by hours between payments).
  const cookie = () => t.loginAs("merchant.owner");
  const pay = async (amount: number, card = "4242424242424242") => {
    const made = await request(t.app).post("/v1/payment_intents").set("Authorization", `Bearer ${secret}`).send({ amount_minor: amount });
    expect(made.status).toBe(201);
    const paid = await request(t.app).post(`/v1/payment_intents/${String(made.body.id)}/confirm`).set("Authorization", `Bearer ${secret}`)
      .send({ card_number: card, expiry: "12/34", cvc: "123" });
    expect(paid.status).toBe(200);
  };
  const today = async (tz = "Europe/London") => request(t.app).get(`/api/v1/sandbox/today?tz=${encodeURIComponent(tz)}`).set("Cookie", cookie());
  return { t, pay, today, merchant, setClock: (iso: string) => { clock = Date.parse(iso); vi.setSystemTime(clock); } };
}

describe("Today on the TEST sandbox dashboard", () => {
  it("starts at 0.00 with a real (empty) source for every figure", async () => {
    const { today } = setup("2026-12-15T10:30:00Z");
    const res = await today();
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      currency: "GBP", timeZone: "Europe/London",
      today: { grossMinor: "0", payments: 0 }, yesterday: { grossMinor: "0", payments: 0 },
      balance: { availableMinor: "0" },
    });
    expect(res.body.data.hourly).toHaveLength(24);
    expect(res.body.data.hourly.every((h: string) => h === "0")).toBe(true);
    expect(res.body.data.balance.note).toMatch(/Not a ledger balance/);
  });

  it("fills in from the sandbox's TEST payments: today, yesterday, the hour, and the balance after fees", async () => {
    const { pay, today, setClock } = setup("2026-12-14T15:10:00Z");
    await pay(2000); // yesterday, as seen on the 15th
    setClock("2026-12-15T09:20:00Z");
    await pay(1200);
    await pay(800);
    await pay(500, "4000000000000002"); // declined: not gross volume
    const d = (await today()).body.data;
    expect(d.today).toEqual({ grossMinor: "2000", payments: 2 });
    expect(d.yesterday).toEqual({ grossMinor: "2000", payments: 1 });
    expect(d.hourly[9]).toBe("2000");
    expect(d.hourly.filter((h: string) => h !== "0")).toHaveLength(1);
    // Balance: the Reports balance calculation (1.5% + 0.20 per payment), not the gross.
    expect(Number(d.balance.availableMinor)).toBeGreaterThan(0);
    expect(Number(d.balance.availableMinor)).toBeLessThan(4000);
  });

  it("uses calendar days in the viewer's time zone; an unknown zone falls back to UTC", async () => {
    const { pay, today, setClock } = setup("2026-12-15T19:00:00Z"); // 16 Dec 00:30 in Kolkata, still 15 Dec in London
    await pay(1500);
    setClock("2026-12-15T20:00:00Z");
    expect((await today("Asia/Kolkata")).body.data.today.grossMinor).toBe("1500");
    expect((await today("Asia/Kolkata")).body.data.hourly[0]).toBe("1500");
    expect((await today("Europe/London")).body.data.today.grossMinor).toBe("1500");
    expect((await today("America/New_York")).body.data.today.grossMinor).toBe("1500");
    const odd = (await today("Not/AZone")).body.data;
    expect(odd.timeZone).toBe("UTC");
    expect(safeTimeZone("../../etc")).toBe("UTC");
    expect(safeTimeZone(undefined)).toBe("UTC");
  });

  it("counts only this sandbox's merchant", async () => {
    const a = setup("2026-12-15T10:00:00Z");
    await a.pay(999);
    const b = setup("2026-12-15T10:00:00Z"); // the same owner gets a fresh sandbox in a new app
    expect((await b.today()).body.data.today.grossMinor).toBe("0");
  });

  it("is for the owner of a sandbox made at Register, in TEST, signed in", async () => {
    const { t } = setup("2026-12-15T10:00:00Z");
    expect((await request(t.app).get("/api/v1/sandbox/today")).status).toBe(401);
    expect((await request(t.app).get("/api/v1/sandbox/today").set("Cookie", t.loginAs("merchant.ops"))).status).toBe(404);
    const live = await request(t.app).get("/api/v1/sandbox/today").set("Cookie", t.loginAs("merchant.owner", { environment: "LIVE" }));
    expect(live.status).not.toBe(200);
  });

  it("finds local midnight across a clock change", () => {
    // 29 Mar 2026: London moves to BST at 01:00 UTC. Midnight that day is still 00:00 UTC; the next day starts at 23:00 UTC.
    expect(new Date(midnight("Europe/London", 2026, 3, 29)).toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(new Date(midnight("Europe/London", 2026, 3, 30)).toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(new Date(midnight("Asia/Kolkata", 2026, 12, 16)).toISOString()).toBe("2026-12-15T18:30:00.000Z");
  });
});
