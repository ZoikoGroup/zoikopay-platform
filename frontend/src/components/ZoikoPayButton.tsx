import { useState } from 'react';

export interface ZoikoPayButtonProps {
  label?: string;
  createSession: () => Promise<{ checkoutUrl?: string; url?: string }>;
  onRedirect?: (checkoutUrl: string) => void;
  className?: string;
}

/**
 * Reusable React "Pay with Zoiko Pay" button.
 * `createSession` MUST invoke your merchant backend (never pass secret keys in React code).
 */
export function ZoikoPayButton({
  label = 'Pay with Zoiko Pay',
  createSession,
  onRedirect,
  className = '',
}: ZoikoPayButtonProps) {
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState('');

  async function handleClick() {
    setState('loading');
    setError('');
    try {
      const res = await createSession();
      const target = res.checkoutUrl ?? res.url ?? '';
      const parsed = new URL(target);
      const isSafe =
        parsed.protocol === 'https:' ||
        (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase()));
      if (!isSafe) {
        throw new Error('Blocked unsafe checkout redirect URL.');
      }
      if (onRedirect) onRedirect(target);
      else window.location.assign(target);
    } catch (err) {
      setState('error');
      setError(err instanceof Error ? err.message : 'Unable to start Zoiko Pay checkout.');
    }
  }

  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', gap: 8, maxWidth: '100%' }}>
      <button
        type="button"
        className={className || 'btn btn-primary'}
        disabled={state === 'loading'}
        aria-busy={state === 'loading'}
        onClick={() => void handleClick()}
        style={{ minHeight: 44 }}
      >
        {state === 'loading' ? 'Connecting to Zoiko Pay…' : state === 'error' ? `Retry · ${label}` : label}
      </button>
      {state === 'error' && error && (
        <div role="alert" style={{ color: '#b91c1c', fontSize: 13 }}>
          {error}
        </div>
      )}
    </div>
  );
}
