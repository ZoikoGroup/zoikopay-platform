import request from "supertest";
import { describe, expect, it } from "vitest";
import { makeTestApp, ORIGIN } from "./helpers.js";
import { FIXTURE_IDS } from "../src/database/fixtures.js";

const M = FIXTURE_IDS.merchants.northwindUk;

function setup() {
  const t = makeTestApp();
  let n = 0;
  const intent = async (cookie: string, capture = "automatic") => {
    const res = await request(t.app).post("/api/v1/sandbox/payment-intents").set("Cookie", cookie).set("Origin", ORIGIN)
      .set("Idempotency-Key", `idem_test_${++n}_abcdef`).send({ merchantId: M, amount_minor: "1999", currency: "GBP", capture_mode: capture, order_ref: `ORDER-${n}` });
    expect(res.status).toBe(201);
    return res.body.data.id as string;
  };
  const pay = (cookie: string, id: string, card_number: string, expiry = "12/34") =>
    request(t.app).post(`/api/v1/sandbox/payment-intents/${id}/confirm`).set("Cookie", cookie).set("Origin", ORIGIN).send({ card_number, expiry, cvc: "123" });
  return { ...t, intent, pay };
}

describe("Create Payment → Pay with test card (TEST)", () => {
  it("accepts only test cards, retries after a decline and pays once", async () => {
    const t = setup();
    const fin = t.loginAs("merchant.finance");
    const id = await t.intent(fin);

    const real = await t.pay(fin, id, "4111 1111 1111 1111");
    expect(real.status).toBe(400);
    expect(real.body.detail).toContain("Never enter a real card");
    expect((await t.pay(fin, id, "4242 4242 4242 4242", "01/20")).body.title).toBe("Card expired");
    expect((await t.pay(t.loginAs("ops.agent"), id, "4242424242424242")).status).toBe(404); // someone else's intent

    const declined = (await t.pay(fin, id, "4000 0000 0000 9995")).body.data;
    expect(declined).toMatchObject({ status: "REQUIRES_PAYMENT_METHOD", payment: { status: "FAILED", last4: "9995" }, last_payment_error: { code: "insufficient_funds" } });

    const ok = (await t.pay(fin, id, "4242-4242-4242-4242")).body.data;
    expect(ok).toMatchObject({ status: "SUCCEEDED", payment: { status: "SUCCEEDED", brand: "visa", last4: "4242" } });
    expect((await t.pay(fin, id, "4242424242424242")).status).toBe(409); // already paid

    const tx = (await request(t.app).get(`/api/v1/payments/${ok.payment.id}`).set("Cookie", fin)).body.data;
    expect(tx).toMatchObject({ status: "SUCCEEDED", amountMinor: "1999", merchantId: M });
    // The card number is never stored: only brand and last four.
    expect(JSON.stringify(t.services.data.payments("TEST").slice(0, 5))).not.toContain("4242424242424242");
    expect(JSON.stringify(t.services.audit)).not.toContain("4242424242424242");
  });

  it("opens a dispute with 0259 and authorizes only with manual capture", async () => {
    const t = setup();
    const fin = t.loginAs("merchant.finance");
    const disputed = (await t.pay(fin, await t.intent(fin), "4000000000000259")).body.data;
    expect(disputed.payment.status).toBe("SUCCEEDED");
    const cases = (await request(t.app).get("/api/v1/screens/ZP-BRW-008").set("Cookie", fin)).body.data.items as { id: string; status: string; fields: { paymentId: string } }[];
    expect(cases.find((c) => c.id === disputed.dispute_id)).toMatchObject({ status: "OPEN", fields: { paymentId: disputed.payment.id } });

    const auth = (await t.pay(fin, await t.intent(fin, "manual"), "5555555555554444")).body.data;
    expect(auth).toMatchObject({ status: "REQUIRES_CAPTURE", payment: { status: "REQUIRES_CAPTURE", brand: "mastercard" } });
  });
});
