import { useMemo, useState, type FormEvent } from 'react';

type FrameMethod = 'card' | 'upi' | 'bank_transfer';

interface TokenizedMessage {
  type: 'ZOIKO_HOSTED_TOKENIZED';
  sessionNonce: string;
  tokenRef: string;
  paymentMethodId?: string;
  summary: {
    methodType: string;
    brand?: string;
    last4?: string;
    maskedHandle?: string;
    bankRail?: string;
  };
}

/** Card network from IIN ranges (display only; the vault decides). */
export function cardNetwork(digits: string): 'visa' | 'mastercard' | 'amex' | 'discover' | 'jcb' | undefined {
  const n2 = Number(digits.slice(0, 2));
  const n4 = Number(digits.slice(0, 4));
  if (digits.startsWith('4')) return 'visa';
  if ((n2 >= 51 && n2 <= 55) || (n4 >= 2221 && n4 <= 2720)) return 'mastercard';
  if (n2 === 34 || n2 === 37) return 'amex';
  if (digits.startsWith('6011') || digits.startsWith('65') || (n4 >= 6440 && n4 <= 6499)) return 'discover';
  if (n4 >= 3528 && n4 <= 3589) return 'jcb';
  return undefined;
}

const NETWORK_LABEL: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', jcb: 'JCB' };

export function luhn(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Client-side card checks before anything is sent to the vault (the vault repeats them). */
export function cardProblems(input: { number: string; expMonth: string; expYear: string; cvc: string; holder: string }, now = new Date()): string[] {
  const digits = input.number.replace(/[\s-]/g, '');
  const network = cardNetwork(digits);
  const out: string[] = [];
  if (!/^\d{13,19}$/.test(digits) || !luhn(digits)) out.push('Enter a valid card number.');
  const m = Number(input.expMonth);
  const y = Number(input.expYear.length === 2 ? `20${input.expYear}` : input.expYear);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < now.getUTCFullYear() || y > now.getUTCFullYear() + 20
    || (y === now.getUTCFullYear() && m < now.getUTCMonth() + 1)) out.push('Enter an expiry date in the future.');
  if (!(network === 'amex' ? /^\d{4}$/ : /^\d{3}$/).test(input.cvc.trim())) out.push(network === 'amex' ? 'Enter the 4-digit security code.' : 'Enter the 3-digit security code.');
  if (!/^[\p{L}][\p{L} .'-]{1,59}$/u.test(input.holder.trim())) out.push('Enter the cardholder name as shown on the card.');
  return out;
}

/**
 * Isolated Hosted Payment Fields document (`/embed/hosted-fields/:tokenSessionId`).
 *
 * Security controls:
 * - CSP `frame-ancestors` restricts framing to verified merchant origin.
 * - CSRF nonce is read strictly from URL fragment (`#nonce=...`) so it stays out of server logs/Referer.
 * - Card number and CVC are posted solely to the isolated Vault tokenization endpoint (`vaultUrl`)
 *   and are NEVER transmitted via `postMessage` back to the parent checkout page.
 */
export function HostedFieldsFrame({ tokenSessionId }: { tokenSessionId: string }) {
  const params = useMemo(() => {
    const q = new URLSearchParams(window.location.search);
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const parentOrig = q.get('origin') ?? window.location.origin;
    const safeOrigin = /^https?:\/\/[^/\s]+$/i.test(parentOrig) ? parentOrig : window.location.origin;
    return {
      tenantId: q.get('tenant') ?? '',
      method: ((q.get('method') ?? 'card') as FrameMethod),
      parentOrigin: safeOrigin,
      vaultUrl: q.get('vaultUrl') ?? '/api/v1/checkout/hosted/vault/tokens',
      saveAllowed: q.get('saveAllowed') === 'true',
      /** Recurring authorization text from the server; when present, saving with this consent is required. */
      recurringTerms: (q.get('terms') ?? '').slice(0, 2000),
      nonce: hash.get('nonce') ?? '',
    };
  }, []);

  const [number, setNumber] = useState('');
  const [expMonth, setExpMonth] = useState('12');
  const [expYear, setExpYear] = useState('2028');
  const [cvc, setCvc] = useState('');
  const [holder, setHolder] = useState('');
  const [vpa, setVpa] = useState('');
  const [bankRail, setBankRail] = useState('FPS');
  const [accountNumber, setAccountNumber] = useState('');
  const [routingCode, setRoutingCode] = useState('040004');
  const [saveForFuture, setSaveForFuture] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [doneRef, setDoneRef] = useState<string>();

  async function handleTokenize(e: FormEvent) {
    e.preventDefault();
    if (!params.nonce || !params.tenantId) {
      setError('Tokenization session context is incomplete.');
      return;
    }
    if (params.method === 'card') {
      const problems = cardProblems({ number, expMonth, expYear, cvc, holder });
      if (problems.length > 0) {
        setError(problems.join(' '));
        return;
      }
    }
    if (params.recurringTerms && !saveForFuture) {
      setError('Accept the recurring payment authorization to continue.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const payload: Record<string, unknown> = {
        token_session_id: tokenSessionId,
        method_type: params.method,
        ...(saveForFuture ? { save_for_future: true, consent_purpose: params.recurringTerms || 'Customer opted into saving payment method during checkout' } : {}),
      };
      if (params.method === 'card') {
        payload.card = {
          number,
          exp_month: Number(expMonth),
          exp_year: Number(expYear.length === 2 ? `20${expYear}` : expYear),
          ...(cvc ? { cvc } : {}),
          ...(holder.trim() ? { cardholder_name: holder.trim() } : {}),
        };
      } else if (params.method === 'upi') {
        payload.upi = { vpa: vpa.trim(), flow: 'collect' };
      } else {
        payload.bank_transfer = {
          rail: bankRail,
          account_holder: holder.trim() || 'Sandbox Buyer',
          routing_code: routingCode.trim(),
          account_number: accountNumber.trim(),
        };
      }

      const res = await fetch(params.vaultUrl, {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          'X-Zoiko-Token-Nonce': params.nonce,
          'X-Zoiko-Tenant-Id': params.tenantId,
        },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        token_ref?: string;
        payment_method_id?: string;
        summary?: TokenizedMessage['summary'];
        detail?: string;
        title?: string;
      };
      if (!res.ok || !json.token_ref) {
        throw new Error(json.detail ?? json.title ?? 'Vault tokenization rejected.');
      }

      // Immediately clear sensitive inputs from frame state.
      setNumber('');
      setCvc('');
      setDoneRef(json.token_ref);

      const msg: TokenizedMessage = {
        type: 'ZOIKO_HOSTED_TOKENIZED',
        sessionNonce: params.nonce,
        tokenRef: json.payment_method_id ?? json.token_ref,
        ...(json.payment_method_id ? { paymentMethodId: json.payment_method_id } : {}),
        summary: json.summary ?? { methodType: params.method },
      };
      window.parent.postMessage(msg, params.parentOrigin);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to tokenize instrument.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ padding: 14, fontFamily: 'inherit', background: '#fff' }}>
      <form className="stack" style={{ gap: 10 }} onSubmit={e => void handleTokenize(e)} noValidate>
        <div className="row-between">
          <strong style={{ fontSize: 13 }}>Isolated Vault Fields (TEST ONLY)</strong>
          <span className="badge">PCI BOUNDARY</span>
        </div>

        {params.method === 'card' && (
          <>
            <label className="field">Synthetic test card number
              <input aria-label="Synthetic card number" className="input mono" inputMode="numeric" placeholder="4242 4242 4242 4242" value={number} onChange={e => setNumber(e.target.value)} autoComplete="off" />
            </label>
            {(() => {
              const net = cardNetwork(number.replace(/[\s-]/g, ''));
              return net ? <span className="subtle" data-testid="card-network" style={{ fontSize: 12 }}>Detected network: {NETWORK_LABEL[net]}</span> : null;
            })()}
            <div className="row" style={{ gap: 8 }}>
              <label className="field" style={{ flex: 1 }}>Exp month
                <input aria-label="Expiration month" className="input mono" value={expMonth} onChange={e => setExpMonth(e.target.value)} />
              </label>
              <label className="field" style={{ flex: 1 }}>Exp year
                <input aria-label="Expiration year" className="input mono" value={expYear} onChange={e => setExpYear(e.target.value)} />
              </label>
              <label className="field" style={{ flex: 1 }}>CVC (transient)
                <input aria-label="Transient CVC" className="input mono" placeholder={cardNetwork(number.replace(/[\s-]/g, '')) === 'amex' ? '1234' : '123'} inputMode="numeric" value={cvc} onChange={e => setCvc(e.target.value)} autoComplete="off" />
              </label>
            </div>
            <label className="field">Cardholder name
              <input aria-label="Cardholder name" className="input" placeholder="Ada Lovelace" value={holder} onChange={e => setHolder(e.target.value)} />
            </label>
          </>
        )}

        {params.method === 'upi' && (
          <label className="field">UPI ID / VPA (India INR sandbox)
            <input aria-label="UPI VPA" className="input mono" placeholder="buyer@okaxis" value={vpa} onChange={e => setVpa(e.target.value)} />
          </label>
        )}

        {params.method === 'bank_transfer' && (
          <>
            <div className="row" style={{ gap: 8 }}>
              <label className="field" style={{ flex: 1 }}>Rail
                <select aria-label="Bank rail" className="select" value={bankRail} onChange={e => setBankRail(e.target.value)}>
                  <option value="FPS">FPS (UK)</option>
                  <option value="SEPA">SEPA (EUR)</option>
                  <option value="ACH">ACH (US)</option>
                  <option value="IMPS">IMPS (INR)</option>
                </select>
              </label>
              <label className="field" style={{ flex: 1 }}>Routing / Sort code
                <input aria-label="Routing code" className="input mono" value={routingCode} onChange={e => setRoutingCode(e.target.value)} />
              </label>
            </div>
            <label className="field">Sandbox account / IBAN
              <input aria-label="Bank account number" className="input mono" placeholder="12345678" value={accountNumber} onChange={e => setAccountNumber(e.target.value)} />
            </label>
            <label className="field">Account holder name
              <input aria-label="Account holder" className="input" placeholder="Sandbox Buyer" value={holder} onChange={e => setHolder(e.target.value)} />
            </label>
          </>
        )}

        {params.saveAllowed && (
          <label className="row" style={{ gap: 8, fontSize: 12 }}>
            <input type="checkbox" checked={saveForFuture} onChange={e => setSaveForFuture(e.target.checked)} />
            <span>{params.recurringTerms || 'Save payment method securely for future merchant checkouts'}</span>
          </label>
        )}

        {error && <div className="banner" data-tone="strong" role="alert"><span>{error}</span></div>}
        {doneRef && <div className="banner" role="status"><span>Tokenized reference <code className="mono">{doneRef}</code></span></div>}

        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Tokenizing…' : 'Securely Tokenize Instrument'}
        </button>
      </form>
    </main>
  );
}
