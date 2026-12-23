/**
 * Apple Pay merchant validation ("Requesting an Apple Pay payment session", developer.apple.com).
 *
 * The browser's `onvalidatemerchant` event supplies a validation URL. The server POSTs
 * { merchantIdentifier, displayName, initiative: "web", initiativeContext: <domain> } to it over mutual TLS
 * with the Merchant Identity certificate and hands the opaque merchant session back to the browser
 * (it expires after five minutes). Apple publishes four gateway hosts; in TEST only the two sandbox hosts
 * are accepted, so a production Apple Pay sheet (real cards) can never be validated from this build.
 */
import { request } from 'node:https';
import type { ApplePayConfig } from './config.js';

export const APPLE_PAY_SANDBOX_GATEWAYS = ['apple-pay-gateway-cert.apple.com', 'cn-apple-pay-gateway-cert.apple.com'] as const;
export const APPLE_PAY_PRODUCTION_GATEWAYS = ['apple-pay-gateway.apple.com', 'cn-apple-pay-gateway.apple.com'] as const;

export class MerchantValidationError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'MerchantValidationError';
  }
}

/** Returns the parsed URL when it is an HTTPS URL on an allowed Apple sandbox gateway; throws otherwise. */
export function checkValidationUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || raw.length > 512) throw new MerchantValidationError(400, 'validationURL is required.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new MerchantValidationError(400, 'validationURL is not a valid URL.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) {
    throw new MerchantValidationError(400, 'validationURL must be a plain HTTPS URL.');
  }
  const host = url.hostname.toLowerCase();
  if ((APPLE_PAY_PRODUCTION_GATEWAYS as readonly string[]).includes(host)) {
    throw new MerchantValidationError(403, 'Production Apple Pay gateways are refused in TEST mode. Use an Apple Pay sandbox tester account.');
  }
  if (!(APPLE_PAY_SANDBOX_GATEWAYS as readonly string[]).includes(host)) {
    throw new MerchantValidationError(400, 'validationURL is not an Apple Pay gateway.');
  }
  if (!url.pathname.startsWith('/paymentservices/')) throw new MerchantValidationError(400, 'validationURL has an unexpected path.');
  return url;
}

export type MerchantSessionTransport = (url: URL, body: string, cfg: ApplePayConfig) => Promise<{ status: number; body: string }>;

const httpsTransport: MerchantSessionTransport = (url, body, cfg) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: 'POST',
        cert: cfg.identityCertPem,
        key: cfg.identityKeyPem,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        timeout: 15_000,
        minVersion: 'TLSv1.2',
      },
      res => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > 64 * 1024) {
            req.destroy(new Error('Apple Pay merchant session response too large.'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Apple Pay merchant validation timed out.')));
    req.on('error', reject);
    req.end(body);
  });

export async function requestMerchantSession(
  validationUrl: string,
  requestOrigin: string,
  cfg: ApplePayConfig,
  transport: MerchantSessionTransport = httpsTransport,
): Promise<Record<string, unknown>> {
  const url = checkValidationUrl(validationUrl);
  let originHost: string;
  try {
    originHost = new URL(requestOrigin).hostname.toLowerCase();
  } catch {
    throw new MerchantValidationError(403, 'A valid Origin is required for Apple Pay merchant validation.');
  }
  // initiativeContext must be the verified domain the Apple Pay sheet was opened on.
  if (originHost !== cfg.domain) {
    throw new MerchantValidationError(403, 'Apple Pay is not enabled for this checkout domain.');
  }
  const body = JSON.stringify({
    merchantIdentifier: cfg.merchantIdentifier,
    displayName: cfg.displayName,
    initiative: 'web',
    initiativeContext: cfg.domain,
  });
  let res: { status: number; body: string };
  try {
    res = await transport(url, body, cfg);
  } catch {
    throw new MerchantValidationError(502, 'Apple Pay merchant validation could not reach Apple.');
  }
  if (res.status !== 200) throw new MerchantValidationError(502, `Apple Pay merchant validation was refused by Apple (HTTP ${res.status}).`);
  let session: unknown;
  try {
    session = JSON.parse(res.body);
  } catch {
    throw new MerchantValidationError(502, 'Apple Pay merchant validation returned invalid JSON.');
  }
  if (!session || typeof session !== 'object' || Array.isArray(session)) {
    throw new MerchantValidationError(502, 'Apple Pay merchant validation returned an unexpected payload.');
  }
  return session as Record<string, unknown>;
}
