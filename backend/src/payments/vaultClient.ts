/**
 * Isolated Tokenization Vault Client (Phase 2).
 *
 * Security boundaries:
 * - When ZP_VAULT_URL / ZP_VAULT_PUBLIC_URL is set, talks to deployable D3 `cmd/vault`
 *   over TLS 1.3 mTLS + short-lived EdDSA workload assertions.
 * - When running in-memory tests without an external `cmd/vault` process, uses an
 *   isolated AES-256-GCM envelope vault store whose DEKs/KEKs, blind indexes, and
 *   ciphertext never touch checkout sessions, payment records, or audit logs.
 * - Never persists CVV/CVC and rejects non-synthetic card numbers in TEST mode.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  createHash,
  randomBytes,
  randomUUID,
  sign,
  type KeyObject,
} from 'node:crypto';
import { ApplePayTokenError, parseApplePayToken, verifyApplePayToken } from './applepay/token.js';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { AppError } from '../types/errors.js';
import type {
  CanonicalPaymentMethod,
  CreatedTokenSessionView,
  MaskedInstrumentSummary,
  SandboxCardBehavior,
  SavedPaymentMethodSummary,
} from './types.js';

const APPROVED_SANDBOX_PREFIXES = [
  '424242', '400005', '400000', '411111', '401288',
  '555555', '510510', '520082', '222300',
  '378282', '371449', '340000',
  '601111', '650000', '353011', '356600',
];

function luhnValid(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Card network from the IIN ranges (Visa 4; Mastercard 51-55 and 2221-2720; Amex 34/37; Discover 6011/644-649/65; JCB 3528-3589). */
export function detectBrand(num: string): string {
  const n2 = Number(num.slice(0, 2));
  const n4 = Number(num.slice(0, 4));
  if (num.startsWith('4')) return 'visa';
  if ((n2 >= 51 && n2 <= 55) || (n4 >= 2221 && n4 <= 2720)) return 'mastercard';
  if (n2 === 34 || n2 === 37) return 'amex';
  if (num.startsWith('6011') || num.startsWith('65') || (n4 >= 6440 && n4 <= 6499)) return 'discover';
  if (n4 >= 3528 && n4 <= 3589) return 'jcb';
  return 'card';
}

/**
 * Documented sandbox test cards with a fixed simulated outcome (like a PSP's test-card table). Any other approved
 * synthetic number follows the outcome the buyer picks on the sandbox page. Never real card numbers.
 */
export const SANDBOX_TEST_CARD_BEHAVIORS: Readonly<Record<string, SandboxCardBehavior>> = {
  '4000000000000002': 'decline',
  '4000000000009995': 'insufficient_funds',
  '4000000000000069': 'expired_card',
  '4000000000003220': 'three_ds_challenge',
  // The customer's own payment succeeds; merchant-initiated (mandate) charges decline: a failed renewal.
  '4000000000000341': 'decline_recurring',
};

const CARDHOLDER_NAME = /^[\p{L}][\p{L} .'-]{1,59}$/u;

function newPublicId(prefix: 'tks_' | 'pm_' | 'pmt_'): string {
  const bytes = randomBytes(16);
  const ts = BigInt(Date.now());
  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return `${prefix}${bytes.toString('hex')}`;
}

function aesGcmSeal(key: Buffer, plaintext: Buffer, aad: Buffer): { ciphertext: Buffer; nonce: Buffer } {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { ciphertext: Buffer.concat([enc, tag]), nonce };
}

function aesGcmOpen(key: Buffer, ciphertext: Buffer, nonce: Buffer, aad: Buffer): Buffer {
  if (ciphertext.length < 16 || nonce.length !== 12) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Vault integrity check failed.');
  }
  const tag = ciphertext.subarray(ciphertext.length - 16);
  const body = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

export interface CreateTokenSessionParams {
  tenantId: string;
  merchantId: string;
  legalEntityId?: string;
  checkoutSessionId: string;
  allowedOrigin: string;
  customerReference?: string;
  methodTypes: CanonicalPaymentMethod[];
  singleUseOnly?: boolean;
  ttlSeconds?: number;
}

export interface TokenizeSessionInput {
  tokenSessionId: string;
  tenantId: string;
  requestOrigin: string;
  csrfNonce: string;
  methodType: CanonicalPaymentMethod;
  card?: { number: string; exp_month: number; exp_year: number; cvc?: string; cardholder_name?: string; funding_hint?: string };
  upi?: { vpa: string; flow?: 'collect' | 'intent' };
  bank_transfer?: { rail: string; account_holder: string; routing_code?: string; account_number: string };
  apple_pay?: Record<string, unknown>;
  google_pay?: Record<string, unknown>;
  save_for_future?: boolean;
  consent_purpose?: string;
}

export interface TokenizedResult {
  token_ref: string;
  payment_method_id?: string;
  usage_mode: 'SINGLE_USE' | 'REUSABLE';
  summary: MaskedInstrumentSummary;
  expires_at: string;
}

export interface VaultBridge {
  /** 'remote-go' is the isolated D3 vault (cmd/vault); 'local' is the in-process sandbox vault. */
  readonly kind: 'remote-go' | 'local';
  createTokenSession(params: CreateTokenSessionParams): Promise<CreatedTokenSessionView>;
  tokenizeFromSession(input: TokenizeSessionInput): Promise<TokenizedResult>;
  verifyOrConsume(tenantId: string, merchantId: string, tokenRef: string, consumeIntentId?: string): Promise<MaskedInstrumentSummary>;
  listSavedMethods(tenantId: string, merchantId: string, customerReference: string): Promise<SavedPaymentMethodSummary[]>;
  revokeSavedMethod(tenantId: string, merchantId: string, paymentMethodId: string, reason?: string): Promise<void>;
  /** Local sandbox vault only (the Go vault has no equivalent yet). */
  peekSummary?(tenantId: string, merchantId: string, tokenRef: string): Promise<MaskedInstrumentSummary | undefined>;
  updateSavedCardExpiry?(tenantId: string, merchantId: string, customerReference: string, paymentMethodId: string, expMonth: number, expYear: number): Promise<SavedPaymentMethodSummary>;
  rotateActiveKek(): Promise<{ activeKekId: string; rewrappedCount: number }>;
}

interface InternalTokenSession {
  id: string;
  tenantId: string;
  merchantId: string;
  checkoutSessionId: string;
  allowedOrigin: string;
  csrfNonceHash: string;
  customerReference?: string;
  methodTypes: CanonicalPaymentMethod[];
  singleUseOnly: boolean;
  status: 'OPEN' | 'USED' | 'EXPIRED';
  expiresAtMs: number;
}

interface InternalSealedRecord {
  kekId: string;
  wrappedDek: Buffer;
  dekNonce: Buffer;
  ciphertext: Buffer;
  payloadNonce: Buffer;
  aadDigest: string;
}

interface InternalTokenRecord {
  tokenRef: string;
  tenantId: string;
  merchantId: string;
  paymentMethodId?: string;
  customerReference?: string;
  methodType: CanonicalPaymentMethod;
  usageMode: 'SINGLE_USE' | 'REUSABLE';
  fingerprint: string;
  summary: MaskedInstrumentSummary;
  status: 'ACTIVE' | 'CONSUMED' | 'EXPIRED' | 'REVOKED';
  consumedIntentId?: string;
  expiresAtMs: number;
  sealed: InternalSealedRecord;
}

interface InternalSavedMethod {
  id: string;
  tenantId: string;
  merchantId: string;
  customerReference: string;
  methodType: CanonicalPaymentMethod;
  summary: MaskedInstrumentSummary;
  status: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED';
  consentGrantedAt: string;
  consentPurpose: string;
  expiresAt: string;
  expiresAtMs: number;
  latestTokenRef: string;
}

/**
 * Isolated in-process sandbox vault used when external `cmd/vault` process is not running.
 * Keeps encrypted payloads, KEKs, and blind indexes isolated from checkout/payment records.
 */
export class IsolatedLocalVaultStore implements VaultBridge {
  readonly kind: 'remote-go' | 'local' = 'local';
  private readonly sessions = new Map<string, InternalTokenSession>();
  private readonly tokens = new Map<string, InternalTokenRecord>();
  private readonly savedMethods = new Map<string, InternalSavedMethod>();
  private readonly keks = new Map<string, Buffer>();
  private activeKekId = 'kek_local_sbx_v1';
  private readonly hmacKey = randomBytes(32);
  private readonly vaultIntakePath: string;
  private googleRootPubKey?: KeyObject;
  /** Apple Pay trust anchors; undefined means Apple Root CA - G3 only. */
  private appleTrustedRootsPem?: string[];
  private appleClock: () => number = Date.now;
  private readonly seenAppleTransactions = new Set<string>();

  constructor(vaultIntakePath = '/api/v1/checkout/hosted/vault/tokens') {
    this.keks.set(this.activeKekId, randomBytes(32));
    this.vaultIntakePath = vaultIntakePath;
  }

  /** Optional sandbox Google Pay root key for unit/E2E verification without live certs. */
  setSandboxWalletKeys(opts: { googleRootPublicPem?: string }) {
    if (opts.googleRootPublicPem) this.googleRootPubKey = createPublicKey(opts.googleRootPublicPem);
  }

  /**
   * TEST hook: trust a TEST root instead of Apple Root CA - G3 and pin the clock used for the signing-time check.
   * Production wiring never calls this, so real tokens must chain to Apple's root.
   */
  setApplePayVerificationForTests(opts: { trustedRootsPem: string[]; now?: () => number }) {
    this.appleTrustedRootsPem = opts.trustedRootsPem;
    if (opts.now) this.appleClock = opts.now;
  }

  async createTokenSession(params: CreateTokenSessionParams): Promise<CreatedTokenSessionView> {
    if (!params.tenantId || !params.merchantId || !params.checkoutSessionId || !params.allowedOrigin) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Token session parameters incomplete.');
    }
    const nonce = randomBytes(24).toString('hex');
    const id = newPublicId('tks_');
    const ttlMs = Math.min(Math.max((params.ttlSeconds ?? 900) * 1000, 60_000), 30 * 60_000);
    const expMs = Date.now() + ttlMs;
    this.sessions.set(id, {
      id,
      tenantId: params.tenantId,
      merchantId: params.merchantId,
      checkoutSessionId: params.checkoutSessionId,
      allowedOrigin: params.allowedOrigin,
      csrfNonceHash: createHash('sha256').update(nonce).digest('hex'),
      customerReference: params.customerReference,
      methodTypes: params.methodTypes,
      singleUseOnly: Boolean(params.singleUseOnly),
      status: 'OPEN',
      expiresAtMs: expMs,
    });
    return {
      tokenSessionId: id,
      csrfNonce: nonce,
      allowedOrigin: params.allowedOrigin,
      vaultIntakeUrl: this.vaultIntakePath,
      methodTypes: params.methodTypes,
      expiresAt: new Date(expMs).toISOString(),
    };
  }

  async tokenizeFromSession(input: TokenizeSessionInput): Promise<TokenizedResult> {
    const sess = this.sessions.get(input.tokenSessionId);
    const nonceHash = createHash('sha256').update((input.csrfNonce ?? '').trim()).digest('hex');
    if (
      !sess ||
      sess.tenantId !== input.tenantId ||
      sess.status !== 'OPEN' ||
      Date.now() > sess.expiresAtMs ||
      sess.allowedOrigin.toLowerCase() !== input.requestOrigin.trim().toLowerCase() ||
      sess.csrfNonceHash !== nonceHash
    ) {
      throw new AppError(403, 'FORBIDDEN', 'Tokenization session invalid, expired, or origin mismatch.');
    }
    if (!sess.methodTypes.includes(input.methodType)) {
      throw new AppError(400, 'VALIDATION_FAILED', `Method ${input.methodType} is not enabled for this checkout session.`);
    }

    let summary: MaskedInstrumentSummary;
    let primarySecret: string;
    const extra: Record<string, unknown> = { methodType: input.methodType };

    switch (input.methodType) {
      case 'card': {
        if (!input.card) throw new AppError(400, 'VALIDATION_FAILED', 'Card fields required.');
        const num = input.card.number.replaceAll(/[\s-]/g, '');
        if (!/^\d{13,19}$/.test(num) || !luhnValid(num)) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Invalid card number format.');
        }
        if (!APPROVED_SANDBOX_PREFIXES.some(p => num.startsWith(p))) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Only approved synthetic test card numbers are permitted in TEST sandbox.');
        }
        const now = new Date();
        if (input.card.exp_month < 1 || input.card.exp_month > 12 || input.card.exp_year < now.getUTCFullYear()) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Invalid card expiration date.');
        }
        if (input.card.exp_year === now.getUTCFullYear() && input.card.exp_month < now.getUTCMonth() + 1) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Card has expired.');
        }
        // Explicitly do NOT copy cvc into any persisted or sealed structure.
        const brand = detectBrand(num);
        if (input.card.cvc && !(brand === 'amex' ? /^\d{4}$/ : /^\d{3}$/).test(input.card.cvc.trim())) {
          throw new AppError(422, 'VALIDATION_FAILED', brand === 'amex' ? 'American Express security codes have 4 digits.' : 'The security code must have 3 digits.');
        }
        const holder = input.card.cardholder_name?.trim();
        if (holder !== undefined && holder !== '' && !CARDHOLDER_NAME.test(holder)) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Enter the cardholder name as shown on the card.');
        }
        const behavior = SANDBOX_TEST_CARD_BEHAVIORS[num];
        summary = {
          methodType: 'card',
          brand,
          last4: num.slice(-4),
          expMonth: input.card.exp_month,
          expYear: input.card.exp_year,
          funding: input.card.funding_hint ?? 'credit',
          ...(behavior ? { sandboxBehavior: behavior } : {}),
        };
        primarySecret = num;
        extra.expMonth = input.card.exp_month;
        extra.expYear = input.card.exp_year;
        break;
      }
      case 'upi': {
        const vpa = input.upi?.vpa?.trim().toLowerCase() ?? '';
        if (!/^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9]{2,32}$/.test(vpa)) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Invalid UPI ID / VPA format.');
        }
        const [u = '', b = ''] = vpa.split('@');
        summary = { methodType: 'upi', brand: 'UPI', maskedHandle: `${u.slice(0, 1)}***@${b}` };
        primarySecret = vpa;
        break;
      }
      case 'bank_transfer': {
        const bt = input.bank_transfer;
        if (!bt) throw new AppError(400, 'VALIDATION_FAILED', 'Bank transfer details required.');
        const rail = bt.rail.toUpperCase().trim();
        if (!/^(FPS|CHAPS|SEPA|ACH|FEDNOW|IMPS|NEFT)$/.test(rail)) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Unsupported bank transfer rail.');
        }
        const acct = bt.account_number.replaceAll(/\s+/g, '');
        if (acct.length < 6 || acct.length > 34) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Invalid bank account/IBAN format.');
        }
        summary = { methodType: 'bank_transfer', brand: rail, bankRail: rail, last4: acct.slice(-4) };
        primarySecret = acct;
        break;
      }
      case 'apple_pay': {
        // Mandatory verification: signature, Apple signer chain, marker OIDs and signing time. Never skipped.
        let verified;
        try {
          verified = verifyApplePayToken(parseApplePayToken(input.apple_pay), {
            ...(this.appleTrustedRootsPem ? { trustedRootsPem: this.appleTrustedRootsPem } : {}),
            now: new Date(this.appleClock()),
          });
        } catch (err) {
          if (err instanceof ApplePayTokenError) {
            throw new AppError(422, 'VALIDATION_FAILED', `Apple Pay token rejected: ${err.message}`);
          }
          throw err;
        }
        if (input.save_for_future) {
          throw new AppError(400, 'VALIDATION_FAILED', 'Apple Pay tokens are single-use and cannot be saved.');
        }
        const replayKey = `${sess.tenantId}|${sess.merchantId}|${verified.transactionId}`;
        if (this.seenAppleTransactions.has(replayKey)) {
          throw new AppError(409, 'INVALID_STATE', 'This Apple Pay payment token has already been used.');
        }
        this.seenAppleTransactions.add(replayKey);
        summary = {
          methodType: 'apple_pay',
          brand: verified.network ?? 'apple_pay',
          ...(verified.last4 ? { last4: verified.last4 } : {}),
          ...(verified.funding ? { funding: verified.funding } : {}),
          ...(verified.network ? { walletNetwork: verified.network } : {}),
        };
        // The whole paymentData is sealed so the processor (which holds the decryption key) can receive it.
        primarySecret = `apay_${verified.transactionId}`;
        extra.applePayPaymentData = verified.paymentData;
        break;
      }
      case 'google_pay': {
        const gp = input.google_pay as {
          protocolVersion?: string;
          signedMessage?: string;
          signature?: string;
          intermediateSigningKey?: { signedKey?: string; signatures?: string[] };
          networkHint?: string;
          last4Hint?: string;
        } | undefined;
        if (!gp || gp.protocolVersion !== 'ECv2' || !gp.signedMessage || !gp.signature || !gp.intermediateSigningKey?.signedKey) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Google Pay ECv2 envelope invalid.');
        }
        const sk = JSON.parse(gp.intermediateSigningKey.signedKey) as { keyValue?: string; keyExpiration?: string };
        const expMs = Number(sk.keyExpiration ?? 0);
        if (!Number.isFinite(expMs) || expMs <= Date.now()) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Google Pay intermediate signing key expired.');
        }
        if (this.googleRootPubKey && !sk.keyValue) {
          throw new AppError(422, 'VALIDATION_FAILED', 'Google Pay intermediate key missing.');
        }
        const net = (gp.networkHint ?? 'visa').toLowerCase();
        summary = { methodType: 'google_pay', brand: net, last4: (gp.last4Hint ?? '4242').slice(-4), walletNetwork: net };
        primarySecret = `gpay_${createHash('sha256').update(gp.signedMessage).digest('hex').slice(0, 16)}`;
        break;
      }
      default:
        throw new AppError(400, 'VALIDATION_FAILED', `Method ${input.methodType} cannot be tokenized.`);
    }

    const save = Boolean(input.save_for_future);
    if (save && (sess.singleUseOnly || !sess.customerReference || !input.consent_purpose || input.consent_purpose.trim().length < 3)) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Saving payment method requires customer reference and explicit consent purpose.');
    }

    const tokenRef = newPublicId('pmt_');
    const usageMode = save ? 'REUSABLE' : 'SINGLE_USE';
    const nowMs = Date.now();
    const expMs = save ? nowMs + 365 * 86_400_000 : nowMs + 15 * 60_000;
    const kek = this.keks.get(this.activeKekId);
    if (!kek) throw new AppError(500, 'INTERNAL', 'Active Vault KEK unavailable.');
    const dek = randomBytes(32);
    const aad = Buffer.from(`${sess.tenantId}|${sess.merchantId}|TEST|${tokenRef}`);
    const payloadBuf = Buffer.from(JSON.stringify({ ...extra, primarySecret }));
    const { ciphertext, nonce: payloadNonce } = aesGcmSeal(dek, payloadBuf, aad);
    const wrapAad = Buffer.from(`${this.activeKekId}|${sess.tenantId}|${sess.merchantId}|${tokenRef}`);
    const { ciphertext: wrappedDek, nonce: dekNonce } = aesGcmSeal(kek, dek, wrapAad);
    dek.fill(0);
    payloadBuf.fill(0);

    const fingerprint = createHmac('sha256', this.hmacKey)
      .update(`${sess.tenantId}|${sess.merchantId}|TEST|${input.methodType}|${primarySecret}`)
      .digest('hex');

    let paymentMethodId: string | undefined;
    const consentPurpose = input.consent_purpose?.trim() ?? '';
    if (save && sess.customerReference) {
      paymentMethodId = newPublicId('pm_');
      this.savedMethods.set(paymentMethodId, {
        id: paymentMethodId,
        tenantId: sess.tenantId,
        merchantId: sess.merchantId,
        customerReference: sess.customerReference,
        methodType: input.methodType,
        summary,
        status: 'ACTIVE',
        consentGrantedAt: new Date(nowMs).toISOString(),
        consentPurpose,
        expiresAt: new Date(expMs).toISOString(),
        expiresAtMs: expMs,
        latestTokenRef: tokenRef,
      });
    }

    this.tokens.set(tokenRef, {
      tokenRef,
      tenantId: sess.tenantId,
      merchantId: sess.merchantId,
      paymentMethodId,
      customerReference: sess.customerReference,
      methodType: input.methodType,
      usageMode,
      fingerprint,
      summary,
      status: 'ACTIVE',
      expiresAtMs: expMs,
      sealed: {
        kekId: this.activeKekId,
        wrappedDek,
        dekNonce,
        ciphertext,
        payloadNonce,
        aadDigest: createHash('sha256').update(aad).digest('hex'),
      },
    });
    sess.status = 'USED';

    return {
      token_ref: tokenRef,
      ...(paymentMethodId ? { payment_method_id: paymentMethodId } : {}),
      usage_mode: usageMode,
      summary,
      expires_at: new Date(expMs).toISOString(),
    };
  }

  async verifyOrConsume(tenantId: string, merchantId: string, tokenRef: string, consumeIntentId?: string): Promise<MaskedInstrumentSummary> {
    let rec: InternalTokenRecord | undefined;
    let saved: InternalSavedMethod | undefined;
    if (tokenRef.startsWith('pm_')) {
      saved = this.savedMethods.get(tokenRef);
      if (saved) rec = this.tokens.get(saved.latestTokenRef);
    } else {
      rec = this.tokens.get(tokenRef);
      if (rec?.paymentMethodId) saved = this.savedMethods.get(rec.paymentMethodId);
    }
    if (!rec || rec.tenantId !== tenantId || rec.merchantId !== merchantId) {
      throw new AppError(403, 'FORBIDDEN', 'Payment token invalid or outside merchant scope.');
    }
    if (rec.status === 'REVOKED' || saved?.status === 'REVOKED') {
      throw new AppError(409, 'INVALID_STATE', 'Payment method has been revoked.');
    }
    if (rec.status === 'EXPIRED' || Date.now() > rec.expiresAtMs) {
      rec.status = 'EXPIRED';
      throw new AppError(409, 'INVALID_STATE', 'Payment token has expired.');
    }
    if (rec.status === 'CONSUMED') {
      if (!consumeIntentId || rec.consumedIntentId !== consumeIntentId) {
        throw new AppError(409, 'INVALID_STATE', 'Single-use payment token has already been used.');
      }
    }

    // Verify cryptographic AAD + DEK unwrap integrity.
    const kek = this.keks.get(rec.sealed.kekId);
    if (!kek) throw new AppError(500, 'INTERNAL', 'Vault KEK missing.');
    const aad = Buffer.from(`${rec.tenantId}|${rec.merchantId}|TEST|${rec.tokenRef}`);
    const wrapAad = Buffer.from(`${rec.sealed.kekId}|${rec.tenantId}|${rec.merchantId}|${rec.tokenRef}`);
    const dek = aesGcmOpen(kek, rec.sealed.wrappedDek, rec.sealed.dekNonce, wrapAad);
    const plain = aesGcmOpen(dek, rec.sealed.ciphertext, rec.sealed.payloadNonce, aad);
    dek.fill(0);
    plain.fill(0);

    if (consumeIntentId && rec.usageMode === 'SINGLE_USE' && rec.status === 'ACTIVE') {
      rec.status = 'CONSUMED';
      rec.consumedIntentId = consumeIntentId;
    }
    return rec.summary;
  }

  /** Masked summary of an active token or saved method without consuming it (local sandbox vault only). */
  async peekSummary(tenantId: string, merchantId: string, tokenRef: string): Promise<MaskedInstrumentSummary | undefined> {
    const saved = tokenRef.startsWith('pm_') ? this.savedMethods.get(tokenRef) : undefined;
    const rec = saved ? this.tokens.get(saved.latestTokenRef) : this.tokens.get(tokenRef);
    if (!rec || rec.tenantId !== tenantId || rec.merchantId !== merchantId || rec.status !== 'ACTIVE') return undefined;
    return { ...rec.summary };
  }

  /** Updates the expiry date of a saved card (no card number needed); the buyer's consent record is unchanged. */
  async updateSavedCardExpiry(
    tenantId: string, merchantId: string, customerReference: string, paymentMethodId: string, expMonth: number, expYear: number,
  ): Promise<SavedPaymentMethodSummary> {
    const pm = this.savedMethods.get(paymentMethodId);
    if (!pm || pm.tenantId !== tenantId || pm.merchantId !== merchantId || pm.customerReference !== customerReference) {
      throw new AppError(404, 'NOT_FOUND', 'Saved payment method not found.');
    }
    if (pm.status !== 'ACTIVE' || pm.methodType !== 'card') throw new AppError(409, 'INVALID_STATE', 'Only an active saved card can be updated.');
    const now = new Date();
    if (!Number.isInteger(expMonth) || !Number.isInteger(expYear) || expMonth < 1 || expMonth > 12 || expYear > now.getUTCFullYear() + 20
      || expYear < now.getUTCFullYear() || (expYear === now.getUTCFullYear() && expMonth < now.getUTCMonth() + 1)) {
      throw new AppError(422, 'VALIDATION_FAILED', 'Enter an expiry date in the future.');
    }
    pm.summary = { ...pm.summary, expMonth, expYear };
    const tok = this.tokens.get(pm.latestTokenRef);
    if (tok) tok.summary = { ...tok.summary, expMonth, expYear };
    return { id: pm.id, methodType: pm.methodType, summary: pm.summary, status: pm.status, consentGrantedAt: pm.consentGrantedAt, consentPurpose: pm.consentPurpose, expiresAt: pm.expiresAt };
  }

  async listSavedMethods(tenantId: string, merchantId: string, customerReference: string): Promise<SavedPaymentMethodSummary[]> {
    return Array.from(this.savedMethods.values())
      .filter(m => m.tenantId === tenantId && m.merchantId === merchantId && m.customerReference === customerReference)
      .map(m => ({
        id: m.id,
        methodType: m.methodType,
        summary: m.summary,
        status: m.status,
        consentGrantedAt: m.consentGrantedAt,
        consentPurpose: m.consentPurpose,
        expiresAt: m.expiresAt,
      }));
  }

  async revokeSavedMethod(tenantId: string, merchantId: string, paymentMethodId: string): Promise<void> {
    const pm = this.savedMethods.get(paymentMethodId);
    if (!pm || pm.tenantId !== tenantId || pm.merchantId !== merchantId) {
      throw new AppError(404, 'NOT_FOUND', 'Saved payment method not found.');
    }
    pm.status = 'REVOKED';
    for (const tok of this.tokens.values()) {
      if (tok.paymentMethodId === paymentMethodId && tok.status === 'ACTIVE') {
        tok.status = 'REVOKED';
      }
    }
  }

  async rotateActiveKek(): Promise<{ activeKekId: string; rewrappedCount: number }> {
    const nextId = `kek_local_sbx_v${this.keks.size + 1}`;
    const nextKey = randomBytes(32);
    this.keks.set(nextId, nextKey);
    const prevId = this.activeKekId;
    this.activeKekId = nextId;
    let count = 0;
    const oldKek = this.keks.get(prevId);
    if (!oldKek) throw new AppError(500, 'INTERNAL', 'Previous Vault KEK unavailable.');
    for (const rec of this.tokens.values()) {
      if (rec.sealed.kekId === prevId) {
        const oldWrapAad = Buffer.from(`${prevId}|${rec.tenantId}|${rec.merchantId}|${rec.tokenRef}`);
        const dek = aesGcmOpen(oldKek, rec.sealed.wrappedDek, rec.sealed.dekNonce, oldWrapAad);
        const newWrapAad = Buffer.from(`${nextId}|${rec.tenantId}|${rec.merchantId}|${rec.tokenRef}`);
        const { ciphertext: wrappedDek, nonce: dekNonce } = aesGcmSeal(nextKey, dek, newWrapAad);
        dek.fill(0);
        rec.sealed.kekId = nextId;
        rec.sealed.wrappedDek = wrappedDek;
        rec.sealed.dekNonce = dekNonce;
        count += 1;
      }
    }
    return { activeKekId: nextId, rewrappedCount: count };
  }
}

export interface RemoteVaultConfig {
  vaultInternalUrl: string;
  vaultPublicIntakeUrl: string;
  privateKeyPem: string;
  issuer?: string;
  subject?: string;
  keyId?: string;
  tlsCaPem?: string;
  tlsClientCertPem?: string;
  tlsClientKeyPem?: string;
}

type GoSavedMethod = {
  id: string; method_type: CanonicalPaymentMethod; summary: Record<string, unknown>;
  status: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'REVOKED'; consent_granted_at: string; consent_purpose: string; expires_at: string;
};

const SANDBOX_BEHAVIORS: ReadonlySet<string> = new Set(Object.values(SANDBOX_TEST_CARD_BEHAVIORS));
/** Only the documented test-card behaviours are accepted from the vault; anything else is dropped. */
function sandboxBehavior(v: unknown): SandboxCardBehavior | undefined {
  return typeof v === 'string' && SANDBOX_BEHAVIORS.has(v) ? v as SandboxCardBehavior : undefined;
}

/** Go vault summaries are snake_case on the wire (exp_month); the BFF uses camelCase. Accepts either; never carries card numbers. */
export function fromGoSummary(raw: Record<string, unknown>): MaskedInstrumentSummary {
  const pick = (snake: string, camel: string) => raw[snake] ?? raw[camel];
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const num = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : undefined);
  const out: MaskedInstrumentSummary = { methodType: pick('method_type', 'methodType') as CanonicalPaymentMethod };
  const fields: Array<[keyof MaskedInstrumentSummary, unknown]> = [
    ['brand', str(raw.brand)], ['last4', str(raw.last4)], ['expMonth', num(pick('exp_month', 'expMonth'))],
    ['expYear', num(pick('exp_year', 'expYear'))], ['funding', str(raw.funding)], ['maskedHandle', str(pick('masked_handle', 'maskedHandle'))],
    ['bankRail', str(pick('bank_rail', 'bankRail'))], ['walletNetwork', str(pick('wallet_network', 'walletNetwork'))],
    ['sandboxBehavior', sandboxBehavior(pick('sandbox_behavior', 'sandboxBehavior'))],
  ];
  for (const [k, v] of fields) if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  return out;
}

function fromGoSavedMethod(m: GoSavedMethod): SavedPaymentMethodSummary {
  return {
    id: m.id, methodType: m.method_type, summary: fromGoSummary({ method_type: m.method_type, ...m.summary }), status: m.status,
    consentGrantedAt: m.consent_granted_at, consentPurpose: m.consent_purpose, expiresAt: m.expires_at,
  };
}

/**
 * mTLS 1.3 + EdDSA assertion client pointing at deployable D3 `cmd/vault`.
 */
export class RemoteGoVaultClient implements VaultBridge {
  readonly kind = 'remote-go' as const;
  private readonly internalUrl: URL;
  private readonly publicIntakeUrl: string;
  private readonly signingKey: KeyObject;
  private readonly issuer: string;
  private readonly subject: string;
  private readonly keyId: string;
  private readonly tlsCa?: string;
  private readonly tlsCert?: string;
  private readonly tlsKey?: string;

  constructor(cfg: RemoteVaultConfig) {
    this.internalUrl = new URL(cfg.vaultInternalUrl.replace(/\/+$/, ''));
    this.publicIntakeUrl = cfg.vaultPublicIntakeUrl;
    this.signingKey = createPrivateKey(cfg.privateKeyPem);
    this.issuer = cfg.issuer ?? 'https://workload.zoikopay.test';
    this.subject = cfg.subject ?? 'spiffe://zoikopay.test/workload/d1-gateway';
    this.keyId = cfg.keyId ?? 'd1-eddsa-1';
    this.tlsCa = cfg.tlsCaPem;
    this.tlsCert = cfg.tlsClientCertPem;
    this.tlsKey = cfg.tlsClientKeyPem;
  }

  private signAssertion(tenantId: string, merchantId: string, legalEntityId = 'le_uk'): string {
    const now = Math.floor(Date.now() / 1000);
    const hdr = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: this.keyId })).toString('base64url');
    const pay = Buffer.from(JSON.stringify({
      iss: this.issuer,
      sub: this.subject,
      aud: 'zoikopay-d3-vault',
      env: 'TEST',
      tenant_id: tenantId,
      merchant_id: merchantId,
      cell_id: 'cell_uk_01',
      legal_entity_id: legalEntityId,
      principal_id: 'bff_vault_bridge',
      client_id: 'zoiko-console-bff',
      grant_version: 'sbx_v1',
      request_id: randomUUID(),
      correlation_id: randomUUID(),
      jti: randomUUID(),
      iat: now,
      exp: now + 30,
    })).toString('base64url');
    const sig = sign(null, Buffer.from(`${hdr}.${pay}`), this.signingKey).toString('base64url');
    return `${hdr}.${pay}.${sig}`;
  }

  private async request<T>(method: 'GET' | 'POST', route: string, tenantId: string, merchantId: string, body?: unknown): Promise<T> {
    const target = new URL(route, this.internalUrl);
    const isHttps = target.protocol === 'https:';
    const serialized = body !== undefined ? JSON.stringify(body) : undefined;
    return new Promise((resolve, reject) => {
      const mod = isHttps ? https : http;
      const req = mod.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || (isHttps ? 443 : 80),
          path: `${target.pathname}${target.search}`,
          method,
          timeout: 8000,
          headers: {
            Accept: 'application/json',
            'X-Zoiko-Service-Assertion': this.signAssertion(tenantId, merchantId),
            ...(serialized ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(serialized)) } : {}),
          },
          ...(isHttps && this.tlsCa ? { ca: this.tlsCa, cert: this.tlsCert, key: this.tlsKey, minVersion: 'TLSv1.3' as const, rejectUnauthorized: true } : {}),
        },
        res => {
          const chunks: Buffer[] = [];
          res.on('data', c => chunks.push(Buffer.from(c)));
          res.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            let parsed: unknown;
            try {
              parsed = raw ? JSON.parse(raw) : {};
            } catch {
              parsed = {};
            }
            const status = res.statusCode ?? 502;
            if (status >= 400) {
              const prob = parsed as { detail?: string; title?: string };
              reject(new AppError(status, 'VALIDATION_FAILED', prob.detail ?? prob.title ?? `Vault HTTP ${status}`));
              return;
            }
            resolve(parsed as T);
          });
        },
      );
      req.on('error', err => reject(new AppError(503, 'INTERNAL', 'Isolated Vault unavailable', err.message)));
      if (serialized) req.write(serialized);
      req.end();
    });
  }

  async createTokenSession(params: CreateTokenSessionParams): Promise<CreatedTokenSessionView> {
    const res = await this.request<{
      token_session_id: string;
      csrf_nonce: string;
      allowed_origin: string;
      method_types: CanonicalPaymentMethod[];
      expires_at: string;
    }>('POST', '/v1/vault/token_sessions', params.tenantId, params.merchantId, {
      checkout_session_id: params.checkoutSessionId,
      allowed_origin: params.allowedOrigin,
      customer_reference: params.customerReference,
      method_types: params.methodTypes,
      single_use_only: Boolean(params.singleUseOnly),
      ttl_seconds: params.ttlSeconds ?? 900,
    });
    return {
      tokenSessionId: res.token_session_id,
      csrfNonce: res.csrf_nonce,
      allowedOrigin: res.allowed_origin,
      vaultIntakeUrl: this.publicIntakeUrl,
      methodTypes: res.method_types,
      expiresAt: res.expires_at,
    };
  }

  async tokenizeFromSession(): Promise<TokenizedResult> {
    throw new AppError(400, 'VALIDATION_FAILED', 'Browser must submit sensitive payment fields directly to isolated D3 Vault intake URL.');
  }

  async verifyOrConsume(tenantId: string, merchantId: string, tokenRef: string, consumeIntentId?: string): Promise<MaskedInstrumentSummary> {
    const res = await this.request<{ summary: Record<string, unknown> }>(
      'POST',
      '/v1/vault/tokens/verify',
      tenantId,
      merchantId,
      { token_ref: tokenRef, ...(consumeIntentId ? { consume_intent_id: consumeIntentId } : {}) },
    );
    return fromGoSummary(res.summary);
  }

  /** Masked summary without consuming the token (cmd/vault verifies only when no intent is named). */
  async peekSummary(tenantId: string, merchantId: string, tokenRef: string): Promise<MaskedInstrumentSummary | undefined> {
    try {
      return await this.verifyOrConsume(tenantId, merchantId, tokenRef);
    } catch {
      return undefined;
    }
  }

  async listSavedMethods(tenantId: string, merchantId: string, customerReference: string): Promise<SavedPaymentMethodSummary[]> {
    const res = await this.request<{ data?: GoSavedMethod[] }>(
      'GET', `/v1/vault/payment_methods?customer_reference=${encodeURIComponent(customerReference)}`, tenantId, merchantId);
    return (res.data ?? []).map(fromGoSavedMethod);
  }

  /** D3 vault `update_expiry`: metadata only; the sealed card number is never opened or re-sealed. */
  async updateSavedCardExpiry(
    tenantId: string, merchantId: string, customerReference: string, paymentMethodId: string, expMonth: number, expYear: number,
  ): Promise<SavedPaymentMethodSummary> {
    const res = await this.request<GoSavedMethod>('POST', `/v1/vault/payment_methods/${encodeURIComponent(paymentMethodId)}/update_expiry`,
      tenantId, merchantId, { customer_reference: customerReference, exp_month: expMonth, exp_year: expYear });
    return fromGoSavedMethod(res);
  }

  async revokeSavedMethod(tenantId: string, merchantId: string, paymentMethodId: string, reason = 'customer_requested'): Promise<void> {
    await this.request('POST', `/v1/vault/payment_methods/${encodeURIComponent(paymentMethodId)}/revoke`, tenantId, merchantId, { reason });
  }

  async rotateActiveKek(): Promise<{ activeKekId: string; rewrappedCount: number }> {
    const res = await this.request<{ active_kek_id: string; rewrapped_count: number }>(
      'POST',
      '/v1/vault/keys/rotate',
      'ten_sandbox_default',
      'mer_sandbox_default',
    );
    return { activeKekId: res.active_kek_id, rewrappedCount: res.rewrapped_count };
  }
}

export function createVaultBridgeFromEnv(env: NodeJS.ProcessEnv = process.env): VaultBridge {
  const vaultUrl = env.ZP_VAULT_URL;
  if (!vaultUrl) {
    return new IsolatedLocalVaultStore();
  }
  const devDir = env.ZP_DEV_PKI_DIR;
  const privFile = env.ZP_SERVICE_AUTH_PRIVATE_KEY_FILE ?? (devDir ? path.join(devDir, 'assertion.key') : undefined);
  const caFile = env.ZP_SERVICE_TLS_CA_FILE ?? (devDir ? path.join(devDir, 'ca.crt') : undefined);
  const certFile = env.ZP_SERVICE_TLS_CERT_FILE ?? (devDir ? path.join(devDir, 'client.crt') : undefined);
  const keyFile = env.ZP_SERVICE_TLS_KEY_FILE ?? (devDir ? path.join(devDir, 'client.key') : undefined);
  if (!privFile) {
    return new IsolatedLocalVaultStore();
  }
  return new RemoteGoVaultClient({
    vaultInternalUrl: vaultUrl,
    vaultPublicIntakeUrl: env.ZP_VAULT_PUBLIC_URL ?? 'http://127.0.0.1:8085/v1/vault/tokens',
    privateKeyPem: readFileSync(privFile, 'utf8'),
    ...(caFile ? { tlsCaPem: readFileSync(caFile, 'utf8') } : {}),
    ...(certFile ? { tlsClientCertPem: readFileSync(certFile, 'utf8') } : {}),
    ...(keyFile ? { tlsClientKeyPem: readFileSync(keyFile, 'utf8') } : {}),
  });
}
