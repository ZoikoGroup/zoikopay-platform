// A tiny webhook receiver for local TEST use, like a shop's server would have.
// It checks each event's ZoikoPay-Signature with your signing secret and prints it.
//
// PowerShell:
//   $env:WEBHOOK_SECRET="whsec_..."   # shown once when you add the endpoint
//   npm run webhooks:listen
// Then add the endpoint http://localhost:4242/webhooks in Developers → Webhooks.
// Optional: $env:LISTEN_PORT="4243"; $env:FAIL="1" answers 500 to test retries.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const secret = process.env.WEBHOOK_SECRET ?? "";
const port = Number(process.env.LISTEN_PORT ?? 4242);
const fail = process.env.FAIL === "1";
if (!/^whsec_[A-Za-z0-9]{24,64}$/.test(secret)) {
  console.error('Set your signing secret first, e.g.  $env:WEBHOOK_SECRET="whsec_..."  (shown once when you add the endpoint).');
  process.exit(1);
}

function verify(header, body) {
  const parts = Object.fromEntries(String(header ?? "").split(",").map((p) => { const i = p.indexOf("="); return [p.slice(0, i).trim(), p.slice(i + 1).trim()]; }));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > 300 || !/^[a-f0-9]{64}$/.test(parts.v1 ?? "")) return false;
  const want = createHmac("sha256", secret).update(`${t}.${body}`, "utf8").digest();
  return timingSafeEqual(Buffer.from(parts.v1, "hex"), want);
}

createServer((req, res) => {
  if (req.method !== "POST") { res.writeHead(405).end(); return; }
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { body += chunk; if (body.length > 65536) req.destroy(); });
  req.on("end", () => {
    const time = new Date().toLocaleTimeString();
    if (!verify(req.headers["zoikopay-signature"], body)) {
      console.log(`${time}  REJECTED: signature does not match (wrong secret, or not from ZoikoPay)`);
      res.writeHead(400).end("bad signature");
      return;
    }
    let event = {};
    try { event = JSON.parse(body); } catch { /* signed but not JSON: shown as unknown */ }
    console.log(`${time}  OK  ${event.type ?? "unknown"}  ${event.id ?? ""}  -> ${event.data?.object?.id ?? ""}${fail ? "  (answering 500 because FAIL=1)" : ""}`);
    res.writeHead(fail ? 500 : 200, { "Content-Type": "application/json" }).end(JSON.stringify({ received: !fail }));
  });
}).listen(port, "127.0.0.1", () => {
  console.log(`Listening for ZoikoPay TEST webhooks on http://localhost:${port}/webhooks  (Ctrl+C to stop)`);
});
