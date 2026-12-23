/**
 * Apple Pay on the web configuration (TEST only).
 *
 * Every secret comes from a file, never from an environment value: the Merchant Identity certificate and key
 * (merchant validation, mutual TLS) and the domain association file. Key files must be private (no group/other
 * permission bits) and owned by the server's user. Anything missing keeps Apple Pay disabled with a stated reason.
 */
import { lstatSync, readFileSync } from 'node:fs';

export interface ApplePayConfig {
  merchantIdentifier: string;
  displayName: string;
  /** Fully qualified domain the checkout page is served from; also Apple's initiativeContext. */
  domain: string;
  countryCode: string;
  supportedNetworks: string[];
  merchantCapabilities: string[];
  identityCertPem: string;
  identityKeyPem: string;
}

export interface ApplePayConfigState {
  config?: ApplePayConfig;
  domainAssociation?: string;
  /** Why Apple Pay cannot run; empty when fully configured. */
  missing: string[];
}

const NETWORKS = new Set(['amex', 'cartesBancaires', 'chinaUnionPay', 'discover', 'eftpos', 'electron', 'elo', 'interac', 'jcb', 'mada', 'maestro', 'masterCard', 'privateLabel', 'visa', 'vPay']);

export function readPrivateFile(file: string, label: string, opts: { requirePrivate: boolean }): string {
  let st;
  try {
    st = lstatSync(file);
  } catch {
    throw new Error(`${label} not found.`);
  }
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(`${label} must be a regular file.`);
  if (opts.requirePrivate && (st.mode & 0o077)) throw new Error(`${label} must not be readable by group or others (chmod 600).`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new Error(`${label} must be owned by the server user.`);
  return readFileSync(file, 'utf8');
}

export function loadApplePayConfig(env: NodeJS.ProcessEnv = process.env, production = false): ApplePayConfigState {
  const missing: string[] = [];
  if (production) return { missing: ['Apple Pay is TEST-only in this build; LIVE is disabled.'] };

  let domainAssociation: string | undefined;
  if (env.ZP_APPLE_PAY_DOMAIN_ASSOC_FILE) {
    try {
      domainAssociation = readPrivateFile(env.ZP_APPLE_PAY_DOMAIN_ASSOC_FILE, 'Apple Pay domain association file', { requirePrivate: false }).trim();
    } catch (err) {
      missing.push((err as Error).message);
    }
  } else if (env.ZP_APPLE_PAY_DOMAIN_ASSOC_TOKEN?.trim()) {
    domainAssociation = env.ZP_APPLE_PAY_DOMAIN_ASSOC_TOKEN.trim();
  }

  const merchantIdentifier = env.ZP_APPLE_PAY_MERCHANT_ID?.trim() ?? '';
  const displayName = env.ZP_APPLE_PAY_DISPLAY_NAME?.trim() ?? '';
  const domain = env.ZP_APPLE_PAY_DOMAIN?.trim().toLowerCase() ?? '';
  const countryCode = env.ZP_APPLE_PAY_COUNTRY_CODE?.trim().toUpperCase() ?? '';
  const supportedNetworks = (env.ZP_APPLE_PAY_SUPPORTED_NETWORKS ?? 'visa,masterCard,amex').split(',').map(s => s.trim()).filter(Boolean);

  if (!/^merchant\.[A-Za-z0-9.-]{3,200}$/.test(merchantIdentifier)) missing.push('ZP_APPLE_PAY_MERCHANT_ID (Apple Merchant ID, e.g. merchant.com.example.test) is not set.');
  // Apple: displayName is 64 or fewer UTF-8 characters.
  if (!displayName || [...displayName].length > 64) missing.push('ZP_APPLE_PAY_DISPLAY_NAME (1-64 characters) is not set.');
  if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) missing.push('ZP_APPLE_PAY_DOMAIN (verified checkout domain) is not set.');
  if (!/^[A-Z]{2}$/.test(countryCode)) missing.push('ZP_APPLE_PAY_COUNTRY_CODE (merchant country, ISO 3166-1 alpha-2) is not set.');
  const badNet = supportedNetworks.find(n => !NETWORKS.has(n));
  if (badNet || supportedNetworks.length === 0) missing.push(`ZP_APPLE_PAY_SUPPORTED_NETWORKS has an unknown network${badNet ? ` (${badNet})` : ''}.`);

  let identityCertPem = '';
  let identityKeyPem = '';
  if (!env.ZP_APPLE_PAY_MERCHANT_CERT_FILE || !env.ZP_APPLE_PAY_MERCHANT_KEY_FILE) {
    missing.push('Apple Pay Merchant Identity certificate and key files (ZP_APPLE_PAY_MERCHANT_CERT_FILE, ZP_APPLE_PAY_MERCHANT_KEY_FILE) are not configured.');
  } else {
    try {
      identityCertPem = readPrivateFile(env.ZP_APPLE_PAY_MERCHANT_CERT_FILE, 'Apple Pay Merchant Identity certificate', { requirePrivate: false });
      identityKeyPem = readPrivateFile(env.ZP_APPLE_PAY_MERCHANT_KEY_FILE, 'Apple Pay Merchant Identity key', { requirePrivate: true });
      if (!identityCertPem.includes('BEGIN CERTIFICATE')) missing.push('Apple Pay Merchant Identity certificate must be PEM.');
      if (!/BEGIN (RSA |EC )?PRIVATE KEY/.test(identityKeyPem)) missing.push('Apple Pay Merchant Identity key must be an unencrypted PEM private key.');
    } catch (err) {
      missing.push((err as Error).message);
    }
  }

  if (missing.length > 0) return { missing, ...(domainAssociation ? { domainAssociation } : {}) };
  return {
    missing,
    ...(domainAssociation ? { domainAssociation } : {}),
    config: {
      merchantIdentifier,
      displayName,
      domain,
      countryCode,
      supportedNetworks,
      merchantCapabilities: ['supports3DS'],
      identityCertPem,
      identityKeyPem,
    },
  };
}
