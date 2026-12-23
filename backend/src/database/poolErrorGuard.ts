import { EventEmitter } from 'node:events';
import { Pool } from 'pg';

// Found by the full-stack SANDBOX verification (2026-12-23): when PostgreSQL restarts, every idle pooled client emits
// 'error' ("Connection terminated unexpectedly") on its pool. No pool in the console backend listened for it, so Node
// threw the unhandled 'error' event and the whole backend exited. pg already discards the broken client and the next
// query opens a fresh connection, so the right response is to log and carry on. Installed once at startup; it covers
// every pg Pool (payments, passkeys, onboarding) without changing their modules, and never hides an error a pool's own
// listener handles.
interface Logger { warn(obj: object, msg: string): void }
const installed = Symbol.for('zoiko.pgPoolErrorGuard');

export function installPgPoolErrorGuard(log: Logger): void {
  const proto = Pool.prototype as unknown as EventEmitter & { [installed]?: true };
  if (proto[installed]) return;
  const emit = proto.emit;
  proto.emit = function guardedEmit(this: EventEmitter, event: string | symbol, ...args: unknown[]): boolean {
    if (event === 'error' && this.listenerCount('error') === 0) {
      const err = args[0] as Error | undefined;
      log.warn({ err: { message: err?.message, code: (err as { code?: string } | undefined)?.code } }, 'PostgreSQL pooled connection lost; it will be replaced on next use');
      return false;
    }
    return emit.call(this, event, ...args);
  };
  proto[installed] = true;
}
