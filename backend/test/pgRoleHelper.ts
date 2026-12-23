import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Create a least-privilege disposable runtime role (`NOSUPERUSER NOBYPASSRLS`) without
 * interpolating passwords into SQL strings or reusing admin credentials.
 * Supports both local `trust` auth URLs and password-authenticated (`scram-sha-256`) URLs.
 */
export async function createDisposableRuntimeRole(
  admin: Pool,
  runtimeName: string,
  adminUrl: string,
): Promise<string> {
  const target = new URL(adminUrl);
  const usePassword = target.password.length > 0;
  const runtimePassword = usePassword ? randomBytes(18).toString('hex') : '';

  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('test.role_name', $1, true)", [runtimeName]);
    if (usePassword) {
      await c.query("SELECT set_config('test.role_pw', $1, true)", [runtimePassword]);
      await c.query(
        `DO $$ BEGIN EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %L', current_setting('test.role_name'), current_setting('test.role_pw')); END $$`,
      );
    } else {
      await c.query(
        `DO $$ BEGIN EXECUTE format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE', current_setting('test.role_name')); END $$`,
      );
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    c.release();
  }

  target.username = runtimeName;
  target.password = runtimePassword;
  return target.toString();
}
