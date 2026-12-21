/**
 * The receiver sample shown on the event catalogue: how a merchant's server
 * checks a Zoiko Pay webhook (signature profile ZP-WH-HMAC-V1, 04-07 §6;
 * internal/notify/domain/signature.go). receiver.test.ts runs RECEIVER_CHECK
 * against the 04-07 §6.2 test vector, so the code we show is code that works.
 */
export const SIGNATURE_PROFILE = "ZP-WH-HMAC-V1";
export const TOLERANCE_SECONDS = 300;

export const RECEIVER_HEADERS: { name: string; meaning: string }[] = [
  { name: "ZoikoPay-Signature", meaning: "v1,t=<unix seconds>,kid=<signing key ID>,sig=<signature>" },
  { name: "ZoikoPay-Event-Id", meaning: "The event (evt_…). The same event can arrive more than once: record it and ignore repeats." },
  { name: "ZoikoPay-Delivery-Id", meaning: "This delivery (dlv_…). A resend has a new delivery ID and the same event ID." },
  { name: "ZoikoPay-Endpoint-Id", meaning: "The endpoint (we_…). Compare it with the ID you stored; sign with your stored value." },
];

/** Node.js 18 or later, no packages. Kept as plain JavaScript so it can be pasted as it is. */
export const RECEIVER_CHECK = `// Check a Zoiko Pay webhook (ZP-WH-HMAC-V1). Node.js 18 or later.
const crypto = require("node:crypto");

const TOLERANCE_SECONDS = ${TOLERANCE_SECONDS};
const ID = /^[A-Za-z0-9_]{1,64}$/;

// The exact text that is signed: six lines, each ending with a line feed.
function signingBase(t, endpointId, eventId, deliveryId, bodySha256Hex) {
  return ["zoikopay.webhook.v1", String(t), endpointId, eventId, deliveryId, bodySha256Hex]
    .map((line) => line + "\\n").join("");
}

// HMAC-SHA256 with the whole signing secret (whsec_...), base64url without padding.
function signatureFor(secret, t, endpointId, eventId, deliveryId, bodySha256Hex) {
  return crypto.createHmac("sha256", secret)
    .update(signingBase(t, endpointId, eventId, deliveryId, bodySha256Hex))
    .digest("base64url");
}

// "v1,t=...,kid=...,sig=..." exactly: anything else is refused.
function parseSignature(header) {
  if (typeof header !== "string" || header.length === 0 || header.length > 256) return null;
  const parts = header.split(",");
  if (parts.length !== 4 || parts[0] !== "v1") return null;
  const values = new Map();
  for (const part of parts.slice(1)) {
    const at = part.indexOf("=");
    if (at < 1 || at === part.length - 1 || values.has(part.slice(0, at))) return null;
    values.set(part.slice(0, at), part.slice(at + 1));
  }
  const t = values.get("t") ?? "", kid = values.get("kid") ?? "", sig = values.get("sig") ?? "";
  if (!/^[1-9][0-9]{0,11}$/.test(t) || !ID.test(kid) || !/^[A-Za-z0-9_-]{43}$/.test(sig)) return null;
  return { t: Number(t), kid, sig };
}

// True only for a genuine, fresh request.
// rawBody: the exact bytes received (a Buffer), before any JSON parsing.
// endpointId: the endpoint ID you stored for this URL (we_...).
// secrets: a Map from each signing key ID you accept (kid_...) to its secret.
//          Keep both during a secret roll.
function verifyZoikoPaySignature({ header, endpointId, eventId, deliveryId, rawBody, secrets,
                                   nowSeconds = Math.floor(Date.now() / 1000) }) {
  const p = parseSignature(header);
  if (!p) return false;
  if (Math.abs(nowSeconds - p.t) > TOLERANCE_SECONDS) return false;
  if (![endpointId, eventId, deliveryId].every((id) => typeof id === "string" && ID.test(id))) return false;
  const secret = secrets.get(p.kid);
  if (!secret) return false;
  const bodySha256Hex = crypto.createHash("sha256").update(rawBody).digest("hex");
  const expected = signatureFor(secret, p.t, endpointId, eventId, deliveryId, bodySha256Hex);
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(p.sig));
}`;

/** How the check is used in an Express route; shown under RECEIVER_CHECK, not run by the tests. */
export const RECEIVER_USAGE = `// In an Express app: keep the raw body for this route.
app.post("/zoikopay/webhooks", express.raw({ type: "application/json" }), (req, res) => {
  const ok = verifyZoikoPaySignature({
    header: req.get("ZoikoPay-Signature"),
    endpointId: process.env.ZOIKOPAY_ENDPOINT_ID,
    eventId: req.get("ZoikoPay-Event-Id"),
    deliveryId: req.get("ZoikoPay-Delivery-Id"),
    rawBody: req.body,
    secrets: new Map([[process.env.ZOIKOPAY_SIGNING_KEY_ID, process.env.ZOIKOPAY_SIGNING_SECRET]]),
  });
  if (!ok) return res.status(400).end();
  // Answer quickly with any 2xx, then do the work. Skip event IDs you have already handled.
  res.status(204).end();
});`;
