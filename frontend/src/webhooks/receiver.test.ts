import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { RECEIVER_CHECK, RECEIVER_USAGE } from "./receiver";

/**
 * The receiver sample on the event catalogue must be code that works: run it
 * against the 04-07 §6.2 deterministic vector (fictional, the same values as
 * internal/notify/domain/signature_test.go) and against requests it must refuse.
 */
const VEC = {
  endpoint: "we_demo_001", event: "evt_demo_001", delivery: "dlv_demo_001", kid: "kid_demo_001", t: 1794020400,
  secret: "whsec_TEST_ONLY_NOT_FOR_PRODUCTION_2026", // the published, fictional 04-07 §6.2 test value, not a credential
  bodySha: "964c26cc3ae8b940c229457eddcc634d850db62eb0b5779bbd4362b6dd595df5",
  sig: "7UnJkkqiu2UUNVUm1BB7jhyG_1b2uvW6W2-LURilZ1c",
};

interface Sample {
  signingBase: (t: number, endpointId: string, eventId: string, deliveryId: string, bodySha256Hex: string) => string;
  signatureFor: (secret: string, t: number, endpointId: string, eventId: string, deliveryId: string, bodySha256Hex: string) => string;
  verifyZoikoPaySignature: (r: {
    header: unknown; endpointId: unknown; eventId: unknown; deliveryId: unknown; rawBody: Buffer; secrets: Map<string, string>; nowSeconds?: number;
  }) => boolean;
}

function load(): Sample {
  const requireStub = (id: string) => {
    if (id !== "node:crypto") throw new Error(`the sample may only use node:crypto, not ${id}`);
    return crypto;
  };
  // Runs the sample text shown to merchants, nothing else.
  return new Function("require", `${RECEIVER_CHECK}\nreturn { signingBase, signatureFor, verifyZoikoPaySignature };`)(requireStub) as Sample;
}

describe("webhook receiver sample (ZP-WH-HMAC-V1)", () => {
  const s = load();
  const body = Buffer.from(`{"id":"evt_demo_001","status":"PROCESSING"}\n`);
  const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
  const header = (t = VEC.t, kid = VEC.kid, b = body) => `v1,t=${t},kid=${kid},sig=${s.signatureFor(VEC.secret, t, VEC.endpoint, VEC.event, VEC.delivery, sha(b))}`;
  const check = (over: Partial<Parameters<Sample["verifyZoikoPaySignature"]>[0]> = {}) => s.verifyZoikoPaySignature({
    header: header(), endpointId: VEC.endpoint, eventId: VEC.event, deliveryId: VEC.delivery, rawBody: body,
    secrets: new Map([[VEC.kid, VEC.secret]]), nowSeconds: VEC.t + 10, ...over,
  });

  it("signs the 04-07 §6.2 vector exactly", () => {
    const base = "zoikopay.webhook.v1\n1794020400\nwe_demo_001\nevt_demo_001\ndlv_demo_001\n" + VEC.bodySha + "\n";
    expect(s.signingBase(VEC.t, VEC.endpoint, VEC.event, VEC.delivery, VEC.bodySha)).toBe(base);
    expect(s.signatureFor(VEC.secret, VEC.t, VEC.endpoint, VEC.event, VEC.delivery, VEC.bodySha)).toBe(VEC.sig);
    // An independent HMAC over the same base gives the published value too.
    expect(crypto.createHmac("sha256", VEC.secret).update(base).digest("base64url")).toBe(VEC.sig);
  });

  it("accepts a genuine, fresh request, also at the edge of the 300 second window", () => {
    expect(check()).toBe(true);
    expect(check({ nowSeconds: VEC.t + 300 })).toBe(true);
    expect(check({ nowSeconds: VEC.t - 300 })).toBe(true);
  });

  it("refuses changed bodies, stale times, unknown keys and other endpoints", () => {
    expect(check({ rawBody: Buffer.from(`{"id":"evt_demo_001","status":"SUCCEEDED"}\n`) })).toBe(false);
    expect(check({ rawBody: Buffer.from(`{"id":"evt_demo_001","status":"PROCESSING"}`) })).toBe(false); // trailing LF removed
    expect(check({ nowSeconds: VEC.t + 301 })).toBe(false);
    expect(check({ nowSeconds: VEC.t - 301 })).toBe(false);
    expect(check({ secrets: new Map([["kid_other", VEC.secret]]) })).toBe(false);
    expect(check({ secrets: new Map([[VEC.kid, "whsec_another"]]) })).toBe(false);
    expect(check({ endpointId: "we_demo_002" })).toBe(false);
    expect(check({ deliveryId: "dlv_demo_002" })).toBe(false);
  });

  it("refuses malformed headers and identifiers that could change the signed lines", () => {
    const good = header();
    const sig = good.split("sig=")[1] ?? "";
    for (const h of [
      undefined, "", good.replace("v1,", "v2,"), `${good},x=1`, `v1,t=${VEC.t},t=${VEC.t},sig=${sig}`, `v1,t=${VEC.t},kid=${VEC.kid}`,
      good.replace(`t=${VEC.t}`, "t=0179402040"), good.replace(`sig=${sig}`, `sig=${sig}=`), `v1,t=${VEC.t},kid=,sig=${sig}`, "v1," + "a".repeat(300),
    ]) expect(check({ header: h }), String(h)).toBe(false);
    expect(check({ eventId: "evt_demo_001\nevt_x" })).toBe(false);
    expect(check({ endpointId: undefined })).toBe(false);
  });

  it("shows only placeholders for secrets in the usage text", () => {
    expect(`${RECEIVER_CHECK}\n${RECEIVER_USAGE}`).not.toMatch(/whsec_[A-Za-z0-9_-]{8,}/);
    expect(RECEIVER_USAGE).toContain("process.env.ZOIKOPAY_SIGNING_SECRET");
  });
});
