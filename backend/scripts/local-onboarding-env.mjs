import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export function localOnboardingEnv(backend, inherited = process.env) {
  const root = resolve(backend, '..');
  const read = file => existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  const compose = read(resolve(root, 'deploy/compose/.env'));
  const env = { ...read(resolve(backend, '.env.example')), ...read(resolve(backend, '.env')), ...inherited };
  if (env.NODE_ENV === 'production' || (env.ZP_ENVIRONMENT && env.ZP_ENVIRONMENT !== 'TEST')) throw Error('Local onboarding defaults are TEST only');
  const settings = { ...compose, ...inherited };
  const password = encodeURIComponent(settings.ZP_SANDBOX_PASSWORD ?? 'local-only-sandbox-runtime');
  const url = port => `postgresql://zp_sandbox_runtime:${password}@127.0.0.1:${port}/zoikopay_sandbox`;
  env.ONBOARDING_DATABASE_URL ??= url(settings.ZP_ONBOARDING_PORT ?? 55481);
  env.PASSKEY_DATABASE_URL ??= url(settings.ZP_PASSKEYS_PORT ?? 55490);
  env.ONBOARDING_CLAMAV_HOST ??= '127.0.0.1';
  env.ONBOARDING_CLAMAV_PORT ??= settings.ZP_CLAMAV_PORT ?? '3310';
  if (!env.ONBOARDING_DATA_KEY && !env.ONBOARDING_DATA_KEY_FILE) {
    if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(env.ONBOARDING_DATABASE_URL).hostname)) throw Error('Automatic development keys are for local TEST databases only');
    const directory = resolve(backend, '.data/compose-onboarding');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const directoryStat = lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || (process.platform !== 'win32' && (directoryStat.mode & 0o077))) throw Error('Private development key directory required');
    const file = resolve(directory, 'data.key');
    try { writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && (stat.mode & 0o077))) throw Error('Private development key file required');
    if (!/^[a-f0-9]{64}$/.test(readFileSync(file, 'utf8').trim())) throw Error('Invalid development data key');
    env.ONBOARDING_DATA_KEY_FILE = file;
  }
  return { ...env, NODE_ENV: 'development' };
}
