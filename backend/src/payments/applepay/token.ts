/**
 * Apple Pay payment token (PKPaymentToken) signature verification.
 *
 * Follows Apple's "Payment token format reference" (developer.apple.com, PassKit):
 * - `paymentData.signature` is a detached PKCS #7 (CMS SignedData) signature, Base64.
 * - The signer chain is leaf -> intermediate -> Apple Root CA - G3. The leaf carries the marker OID
 *   1.2.840.113635.100.6.29 and the intermediate 1.2.840.113635.100.6.2.14 (only their presence matters).
 * - EC_v1: the signed content is ephemeralPublicKey || data || transactionId || applicationData
 *   (RSA_v1 uses wrappedKey in place of ephemeralPublicKey). Base64 fields are decoded to bytes and the
 *   hex fields (transactionId, applicationData) are hex-decoded, as in established reference implementations;
 *   Apple's page lists the order but not the decoding.
 * - The CMS signing time must be within five minutes of the transaction (replay protection).
 *
 * Decryption of `paymentData.data` is NOT done here: it needs the merchant's Payment Processing Certificate
 * private key. The sealed token is forwarded to the payment processor, which decrypts it.
 */
import { createHash, verify as cryptoVerify, X509Certificate } from 'node:crypto';

export const APPLE_ROOT_CA_G3_SHA256 = '63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79';

/**
 * Apple Root CA - G3, from https://www.apple.com/certificateauthority/AppleRootCA-G3.cer.
 * Checked 2026-12-22 against the copy in macOS's SystemRootCertificates keychain (same SHA-256 as above).
 */
export const APPLE_ROOT_CA_G3_PEM = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----
`;

export const APPLE_LEAF_MARKER_OID = '1.2.840.113635.100.6.29';
export const APPLE_INTERMEDIATE_MARKER_OID = '1.2.840.113635.100.6.2.14';
const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_DATA = '1.2.840.113549.1.7.1';
const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';
const OID_EC_PUBLIC_KEY = '1.2.840.10045.2.1';
const OID_RSA_SHA256 = '1.2.840.113549.1.1.11';
const OID_RSA = '1.2.840.113549.1.1.1';

export const APPLE_PAY_SIGNING_TIME_TOLERANCE_MS = 5 * 60_000;

export interface ApplePayPaymentData {
  version: 'EC_v1' | 'RSA_v1';
  data: string;
  signature: string;
  header: {
    ephemeralPublicKey?: string;
    wrappedKey?: string;
    publicKeyHash: string;
    transactionId: string;
    applicationData?: string;
  };
}

export interface ApplePayPaymentToken {
  paymentData: ApplePayPaymentData;
  paymentMethod?: { displayName?: string; network?: string; type?: string };
  transactionIdentifier: string;
}

export interface VerifiedApplePayToken {
  paymentData: ApplePayPaymentData;
  transactionId: string;
  signingTime: Date;
  network?: string;
  last4?: string;
  funding?: string;
}

export class ApplePayTokenError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
    this.name = 'ApplePayTokenError';
  }
}

function fail(reason: string, message: string): never {
  throw new ApplePayTokenError(reason, message);
}

function present(el: Der | undefined, what: string): Der {
  if (!el) fail('malformed_signature', `Missing CMS element at ${what}.`);
  return el;
}

// ---- Minimal DER reader (definite lengths only, as DER requires) ----

interface Der {
  tag: number;
  start: number; // first byte of the element (tag)
  contentStart: number;
  end: number; // exclusive
  buf: Buffer;
}

function readDer(buf: Buffer, offset: number, limit = buf.length): Der {
  if (offset + 2 > limit) fail('malformed_signature', 'Truncated DER element.');
  const tag = buf.readUInt8(offset);
  if ((tag & 0x1f) === 0x1f) fail('malformed_signature', 'High-tag-number DER is not supported.');
  let len = buf.readUInt8(offset + 1);
  let p = offset + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || p + n > limit) fail('malformed_signature', 'Unsupported DER length.');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf.readUInt8(p + i);
    p += n;
  }
  if (p + len > limit) fail('malformed_signature', 'DER element overruns its container.');
  return { tag, start: offset, contentStart: p, end: p + len, buf };
}

function children(el: Der): Der[] {
  const out: Der[] = [];
  let p = el.contentStart;
  while (p < el.end) {
    const c = readDer(el.buf, p, el.end);
    out.push(c);
    p = c.end;
  }
  return out;
}

const raw = (el: Der) => el.buf.subarray(el.start, el.end);
const content = (el: Der) => el.buf.subarray(el.contentStart, el.end);

function expectTag(el: Der | undefined, tag: number, what: string): Der {
  if (!el || el.tag !== tag) fail('malformed_signature', `Unexpected CMS structure at ${what}.`);
  return el;
}

function decodeOid(el: Der | undefined): string {
  const b = content(expectTag(el, 0x06, 'OID'));
  if (b.length === 0) fail('malformed_signature', 'Empty OID.');
  const parts: number[] = [];
  const first = b.readUInt8(0);
  parts.push(first < 80 ? Math.floor(first / 40) : 2, first < 80 ? first % 40 : first - 80);
  let v = 0;
  for (let i = 1; i < b.length; i++) {
    v = v * 128 + (b.readUInt8(i) & 0x7f);
    if (!(b.readUInt8(i) & 0x80)) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join('.');
}

function encodeOidContent(oid: string): Buffer {
  const nums = oid.split('.').map(Number);
  const bytes: number[] = [40 * (nums[0] ?? 0) + (nums[1] ?? 0)];
  for (const n of nums.slice(2)) {
    const stack: number[] = [n & 0x7f];
    let rest = Math.floor(n / 128);
    while (rest > 0) {
      stack.unshift((rest & 0x7f) | 0x80);
      rest = Math.floor(rest / 128);
    }
    bytes.push(...stack);
  }
  return Buffer.from(bytes);
}

/** True when the certificate's DER contains the extension OID (Apple: value irrelevant, presence only). */
function hasExtensionOid(cert: X509Certificate, oid: string): boolean {
  const body = encodeOidContent(oid);
  const needle = Buffer.concat([Buffer.from([0x06, body.length]), body]);
  return cert.raw.includes(needle);
}

function decodeTime(el: Der): Date {
  const s = content(el).toString('ascii');
  let m: RegExpExecArray | null;
  if (el.tag === 0x17 && (m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s))) {
    const yy = Number(m[1]);
    return new Date(Date.UTC(yy >= 50 ? 1900 + yy : 2000 + yy, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
  }
  if (el.tag === 0x18 && (m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s))) {
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
  }
  return fail('malformed_signature', 'Unsupported CMS signing time encoding.');
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
const HEX = /^(?:[0-9a-fA-F]{2})+$/;

function b64(value: unknown, field: string): Buffer {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 || !B64.test(value)) {
    fail('malformed_token', `${field} must be Base64.`);
  }
  return Buffer.from(value as string, 'base64');
}

function hex(value: unknown, field: string): Buffer {
  if (typeof value !== 'string' || !HEX.test(value)) fail('malformed_token', `${field} must be hexadecimal.`);
  return Buffer.from(value as string, 'hex');
}

/** Shape-checks an untrusted PKPaymentToken object (from the browser) into a typed token. */
export function parseApplePayToken(input: unknown): ApplePayPaymentToken {
  if (!input || typeof input !== 'object') fail('malformed_token', 'Apple Pay token must be an object.');
  const tok = input as Record<string, unknown>;
  const pd = tok.paymentData as Record<string, unknown> | undefined;
  if (!pd || typeof pd !== 'object') fail('malformed_token', 'paymentData is required.');
  const header = pd.header as Record<string, unknown> | undefined;
  if (!header || typeof header !== 'object') fail('malformed_token', 'paymentData.header is required.');
  const version = pd.version;
  if (version !== 'EC_v1' && version !== 'RSA_v1') fail('malformed_token', 'Unsupported Apple Pay token version.');
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const pm = (tok.paymentMethod && typeof tok.paymentMethod === 'object' ? tok.paymentMethod : {}) as Record<string, unknown>;
  const token: ApplePayPaymentToken = {
    paymentData: {
      version: version as 'EC_v1' | 'RSA_v1',
      data: str(pd.data) ?? '',
      signature: str(pd.signature) ?? '',
      header: {
        ...(str(header.ephemeralPublicKey) ? { ephemeralPublicKey: str(header.ephemeralPublicKey) } : {}),
        ...(str(header.wrappedKey) ? { wrappedKey: str(header.wrappedKey) } : {}),
        publicKeyHash: str(header.publicKeyHash) ?? '',
        transactionId: str(header.transactionId) ?? '',
        ...(str(header.applicationData) ? { applicationData: str(header.applicationData) } : {}),
      },
    },
    paymentMethod: {
      ...(str(pm.displayName) ? { displayName: str(pm.displayName) } : {}),
      ...(str(pm.network) ? { network: str(pm.network) } : {}),
      ...(str(pm.type) ? { type: str(pm.type) } : {}),
    },
    transactionIdentifier: str(tok.transactionIdentifier) ?? '',
  };
  return token;
}

export interface VerifyOptions {
  /** Trust anchors (PEM). Defaults to Apple Root CA - G3 only. Tests pass their own TEST root. */
  trustedRootsPem?: string[];
  now?: Date;
  toleranceMs?: number;
}

/** Verifies the signature, signer chain, marker OIDs and signing time of an Apple Pay token. Throws on any failure. */
export function verifyApplePayToken(token: ApplePayPaymentToken, opts: VerifyOptions = {}): VerifiedApplePayToken {
  const pd = token.paymentData;
  const now = opts.now ?? new Date();
  const tolerance = opts.toleranceMs ?? APPLE_PAY_SIGNING_TIME_TOLERANCE_MS;

  // 1. Field encodings and the signed content.
  const keyField = pd.version === 'EC_v1' ? pd.header.ephemeralPublicKey : pd.header.wrappedKey;
  const keyBytes = b64(keyField, pd.version === 'EC_v1' ? 'header.ephemeralPublicKey' : 'header.wrappedKey');
  const dataBytes = b64(pd.data, 'data');
  b64(pd.header.publicKeyHash, 'header.publicKeyHash');
  const txBytes = hex(pd.header.transactionId, 'header.transactionId');
  const appData = pd.header.applicationData ? hex(pd.header.applicationData, 'header.applicationData') : Buffer.alloc(0);
  if (!token.transactionIdentifier || token.transactionIdentifier.toLowerCase() !== pd.header.transactionId.toLowerCase()) {
    fail('malformed_token', 'transactionIdentifier does not match header.transactionId.');
  }
  const signedContent = Buffer.concat([keyBytes, dataBytes, txBytes, appData]);

  // 2. CMS SignedData structure.
  const sig = b64(pd.signature, 'signature');
  const contentInfo = expectTag(readDer(sig, 0), 0x30, 'ContentInfo');
  if (contentInfo.end !== sig.length) fail('malformed_signature', 'Trailing bytes after CMS ContentInfo.');
  const [ciType, ciExplicit] = children(contentInfo);
  if (decodeOid(expectTag(ciType, 0x06, 'contentType')) !== OID_SIGNED_DATA) fail('malformed_signature', 'Signature is not CMS SignedData.');
  const signedData = expectTag(children(expectTag(ciExplicit, 0xa0, 'content'))[0], 0x30, 'SignedData');
  const sdParts = children(signedData);
  const encap = expectTag(sdParts[2], 0x30, 'encapContentInfo');
  const encapParts = children(encap);
  if (decodeOid(encapParts[0]) !== OID_DATA) fail('malformed_signature', 'Unexpected encapsulated content type.');
  if (encapParts.length > 1) fail('malformed_signature', 'Signature must be detached.');
  let idx = 3;
  let certs: X509Certificate[] = [];
  const certSet = sdParts[idx];
  if (certSet?.tag === 0xa0) {
    certs = children(certSet).map(c => {
      try {
        return new X509Certificate(raw(c));
      } catch {
        return fail('malformed_signature', 'Unreadable certificate in signature.');
      }
    });
    idx++;
  }
  if (sdParts[idx]?.tag === 0xa1) idx++; // CRLs, unused
  const signerInfos = children(expectTag(sdParts[idx], 0x31, 'signerInfos'));
  if (signerInfos.length !== 1) fail('malformed_signature', 'Exactly one signer is required.');
  const si = children(expectTag(signerInfos[0], 0x30, 'SignerInfo'));

  // 3. Signer chain: leaf (marker) -> intermediate (marker) -> trusted root.
  const leaf = certs.find(c => hasExtensionOid(c, APPLE_LEAF_MARKER_OID));
  const intermediate = certs.find(c => hasExtensionOid(c, APPLE_INTERMEDIATE_MARKER_OID));
  if (!leaf) fail('untrusted_chain', 'Leaf certificate with the Apple Pay marker OID is missing.');
  if (!intermediate) fail('untrusted_chain', 'Intermediate certificate with the Apple Pay marker OID is missing.');
  if (!leaf.checkIssued(intermediate) || !leaf.verify(intermediate.publicKey)) {
    fail('untrusted_chain', 'Leaf certificate is not issued by the Apple Pay intermediate.');
  }
  if (!intermediate.ca) fail('untrusted_chain', 'Intermediate certificate is not a CA.');
  const roots = (opts.trustedRootsPem ?? [APPLE_ROOT_CA_G3_PEM]).map(p => new X509Certificate(p));
  const root = roots.find(r => intermediate.checkIssued(r) && intermediate.verify(r.publicKey));
  if (!root) fail('untrusted_chain', 'Intermediate certificate does not chain to a trusted Apple Pay root.');

  // The SignerInfo must name the leaf (issuerAndSerialNumber).
  const sid = expectTag(si[1], 0x30, 'SignerIdentifier');
  const sidSerial = children(sid)[1];
  const serialHex = content(expectTag(sidSerial, 0x02, 'serialNumber')).toString('hex').replace(/^(00)+(?=.)/, '').toUpperCase();
  if (serialHex !== leaf.serialNumber.replace(/^(00)+(?=.)/, '').toUpperCase()) {
    fail('untrusted_chain', 'Signer is not the Apple Pay leaf certificate.');
  }

  // 4. Algorithms, signed attributes, message digest and signing time.
  if (decodeOid(children(expectTag(si[2], 0x30, 'digestAlgorithm'))[0]) !== OID_SHA256) {
    fail('malformed_signature', 'Digest algorithm must be SHA-256.');
  }
  const signedAttrs = expectTag(si[3], 0xa0, 'signedAttrs');
  const attrs = new Map<string, Der>();
  for (const a of children(signedAttrs)) {
    const [type, values] = children(expectTag(a, 0x30, 'Attribute'));
    const v = children(expectTag(values, 0x31, 'AttributeValues'));
    if (v.length !== 1) fail('malformed_signature', 'Signed attribute must have one value.');
    attrs.set(decodeOid(type), present(v[0], 'AttributeValue'));
  }
  const ct = attrs.get(OID_CONTENT_TYPE);
  if (!ct || decodeOid(ct) !== OID_DATA) fail('malformed_signature', 'Signed contentType attribute missing.');
  const md = attrs.get(OID_MESSAGE_DIGEST);
  if (!md || md.tag !== 0x04) fail('malformed_signature', 'Signed messageDigest attribute missing.');
  if (!content(md).equals(createHash('sha256').update(signedContent).digest())) {
    fail('signature_invalid', 'Apple Pay token content does not match the signed digest.');
  }
  const st = attrs.get(OID_SIGNING_TIME);
  if (!st) fail('malformed_signature', 'Signed signingTime attribute missing.');
  const signingTime = decodeTime(st);
  if (Math.abs(now.getTime() - signingTime.getTime()) > tolerance) {
    fail('signing_time', 'Apple Pay token signing time is outside the allowed window (possible replay).');
  }
  for (const cert of [leaf, intermediate]) {
    if (signingTime < new Date(cert.validFrom) || signingTime > new Date(cert.validTo)) {
      fail('untrusted_chain', 'Signer certificate was not valid at the signing time.');
    }
  }

  const sigAlg = decodeOid(children(expectTag(si[4], 0x30, 'signatureAlgorithm'))[0]);
  const keyType = leaf.publicKey.asymmetricKeyType;
  const algOk = (sigAlg === OID_ECDSA_SHA256 || sigAlg === OID_EC_PUBLIC_KEY) ? keyType === 'ec'
    : (sigAlg === OID_RSA_SHA256 || sigAlg === OID_RSA) ? keyType === 'rsa' : false;
  if (!algOk) fail('malformed_signature', 'Unsupported signature algorithm.');
  const sigValue = content(expectTag(si[5], 0x04, 'signature'));
  // Signed attributes are signed as a DER SET (tag 0x31), not with their [0] IMPLICIT tag.
  const attrsDer = Buffer.from(raw(signedAttrs));
  attrsDer[0] = 0x31;
  if (!cryptoVerify('sha256', attrsDer, leaf.publicKey, sigValue)) {
    fail('signature_invalid', 'Apple Pay token signature is invalid.');
  }

  const digits = (token.paymentMethod?.displayName ?? '').replaceAll(/\D+/g, '');
  return {
    paymentData: pd,
    transactionId: pd.header.transactionId.toLowerCase(),
    signingTime,
    ...(token.paymentMethod?.network ? { network: token.paymentMethod.network.toLowerCase() } : {}),
    ...(digits.length >= 4 ? { last4: digits.slice(-4) } : {}),
    ...(token.paymentMethod?.type ? { funding: token.paymentMethod.type.toLowerCase() } : {}),
  };
}
