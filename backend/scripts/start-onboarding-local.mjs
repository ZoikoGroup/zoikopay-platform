import { readFileSync, lstatSync, mkdirSync, existsSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { localOnboardingEnv } from './local-onboarding-env.mjs';
const backend = fileURLToPath(new URL('../', import.meta.url));

// One local backend at a time: `npm run dev` in both the backend and frontend terminals would otherwise start two
// servers that race for port 4000. frontend/scripts/dev.mjs reads the same file to wait instead of starting another.
const instanceFile = resolve(backend, '.data/dev-backend.pid');

function processAlive(pid) {
 try {
  process.kill(pid, 0);
  return true;
 } catch (err) {
  return Boolean(err && err.code === 'EPERM');
 }
}

function claimInstance() {
 mkdirSync(resolve(backend, '.data'), { recursive: true });
 for (let attempt = 0; attempt < 3; attempt++) {
  try {
   writeFileSync(instanceFile, String(process.pid), { flag: 'wx', mode: 0o600 });
   return undefined;
  } catch (err) {
   if (!err || err.code !== 'EEXIST') throw err;
   const owner = Number(readFileSync(instanceFile, 'utf8').trim());
   if (Number.isInteger(owner) && owner > 1 && owner !== process.pid && processAlive(owner)) return owner;
   try { unlinkSync(instanceFile); } catch { /* another starter replaced it */ }
  }
 }
 throw Error(`Could not claim ${instanceFile}`);
}

const existingOwner = claimInstance();
if (existingOwner) {
 console.log(`Zoiko Pay backend is already starting or running (pid ${existingOwner}); not starting a second one.`);
 console.log('It can take several minutes to come up after a reboot. Stop it with Ctrl+C in its own terminal first if you want to restart it here.');
 process.exit(0);
}
process.on('exit', () => {
 try {
  if (readFileSync(instanceFile, 'utf8').trim() === String(process.pid)) unlinkSync(instanceFile);
 } catch { /* already gone */ }
});

function pgCtlFor(databaseDirectory) {
 const version = readFileSync(resolve(databaseDirectory, 'PG_VERSION'), 'utf8').trim();
 if (!/^\d+$/.test(version)) throw Error('Invalid local PostgreSQL version');
 const binary = `/opt/homebrew/opt/postgresql@${version}/bin/pg_ctl`;
 if (!existsSync(binary)) throw Error(`PostgreSQL ${version} is required for this local database`);
 return binary;
}

function readPrivateRuntime(file) {
 if (!existsSync(file)) return undefined;
 const st = lstatSync(file);
 if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) || st.uid !== process.getuid()) {
  throw Error(`Private runtime configuration required: ${file}`);
 }
 return JSON.parse(readFileSync(file, 'utf8'));
}

function isRunning(pgCtl, databaseDirectory) {
 try {
  execFileSync(pgCtl, ['-D', databaseDirectory, 'status'], { stdio: 'ignore' });
  return true;
 } catch {
  return false;
 }
}

function clearStalePidFile(databaseDirectory) {
 const pidFile = resolve(databaseDirectory, 'postmaster.pid');
 if (!existsSync(pidFile)) return;
 const firstLine = readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]?.trim() ?? '';
 if (!firstLine) {
  unlinkSync(pidFile);
  return;
 }
 const pid = Number(firstLine);
 if (!Number.isInteger(pid) || pid <= 1) return;
 try {
  process.kill(pid, 0);
 } catch (err) {
  if (err && err.code === 'ESRCH') unlinkSync(pidFile);
 }
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function ensurePostgres(cfg, port, logFile) {
 if (!cfg) return;
 const pgCtl = pgCtlFor(cfg.databaseDirectory);
 mkdirSync(cfg.socket, { recursive: true, mode: 0o700 });
 if (isRunning(pgCtl, cfg.databaseDirectory)) return;

 // Serialize concurrent `pg_ctl start` attempts (e.g. frontend + backend terminals started together).
 const lockDir = resolve(cfg.socket, '.pg-start.lock');
 const deadline = Date.now() + 90_000;
 let acquired = false;
 while (!acquired) {
  try {
   mkdirSync(lockDir, { mode: 0o700 });
   acquired = true;
  } catch (err) {
   if (!err || err.code !== 'EEXIST') throw err;
   try {
    if (Date.now() - statSync(lockDir).mtimeMs > 120_000) rmdirSync(lockDir);
   } catch { /* another starter cleared it */ }
   if (isRunning(pgCtl, cfg.databaseDirectory)) return;
   if (Date.now() > deadline) throw Error(`Timed out waiting for PostgreSQL lock on port ${port}`, { cause: err });
   sleepSync(250);
  }
 }

 try {
  if (isRunning(pgCtl, cfg.databaseDirectory)) return;
  clearStalePidFile(cfg.databaseDirectory);
  try {
   execFileSync(pgCtl, ['-D', cfg.databaseDirectory, '-l', logFile, '-o', `-h '' -k ${cfg.socket} -p ${port}`, '-t', '90', '-w', 'start'], { stdio: 'inherit' });
  } catch (err) {
   if (!isRunning(pgCtl, cfg.databaseDirectory)) throw err;
  }
 } finally {
  try { rmdirSync(lockDir); } catch { /* ignore */ }
 }
}

const cfg = readPrivateRuntime(resolve(backend, '.data/onboarding-local/runtime.json'));
ensurePostgres(cfg, 55481, resolve(backend, '.data/onboarding-local/postgres.log'));

const passkeyCfg = readPrivateRuntime(resolve(backend, '.data/passkeys-local/runtime.json'));
ensurePostgres(passkeyCfg, 55490, resolve(backend, '.data/passkeys-local/postgres.log'));

// An existing private runtime (Homebrew PostgreSQL under .data/*-local) keeps serving its encrypted records; without
// one, main's portable Compose defaults apply (local-onboarding-env.mjs). Explicit environment values win in both.
const env = localOnboardingEnv(backend, {
 ...process.env,
 ...(passkeyCfg ? { PASSKEY_DATABASE_URL: passkeyCfg.runtimeUrl } : {}),
 ...(cfg ? { ONBOARDING_DATABASE_URL: cfg.runtimeUrl, ONBOARDING_DATA_KEY_FILE: cfg.keyFile } : {}),
});

// Exclude `.data/`, `test/`, `dist/`, `scripts/`, `sql/` so DB writes and test artifacts never restart the server.
const child = spawn(
 process.execPath,
 [
  'node_modules/tsx/dist/cli.mjs',
  'watch',
  '--clear-screen=false',
  '--exclude', '.data/**',
  '--exclude', 'test/**',
  '--exclude', 'dist/**',
  '--exclude', 'scripts/**',
  '--exclude', 'sql/**',
  '--env-file-if-exists=.env',
  'src/server.ts',
 ],
 {
  cwd: backend,
  stdio: 'inherit',
  env,
 },
);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', () => { process.stderr.write('Unable to start the local backend. Run npm ci and make up first.\n'); process.exitCode = 1; });
child.on('exit', code => process.exit(code ?? 1));
