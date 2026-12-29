// One-step local TEST setup for the free US checks: local OCR (with the licence barcode reader), and the
// sanctions, address and micro-deposit switches in backend/.env. TEST only; downloads public software and
// models, never documents or credentials. Run from backend/: npm run setup:us-verification
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const US_SWITCHES = {
  ONBOARDING_SANCTIONS_SCREENING: ['Free self-hosted TEST sanctions screening (official OFAC, UK and UN lists)', 'enabled'],
  ONBOARDING_ADDRESS_CHECK: ['Free TEST US address check (US Census geocoder)', 'enabled'],
  ONBOARDING_MICRODEPOSITS: ['Simulated TEST micro-deposits for US bank accounts', 'enabled'],
};

/** Sets each KEY=value in an .env text: replaces an active line, otherwise appends it with a comment. Keeps everything else. */
export function withSettings(text, settings) {
  let out = text;
  for (const [key, [comment, value]] of Object.entries(settings)) {
    const line = new RegExp('^' + key + '=.*$', 'm');
    if (line.test(out)) out = out.replace(line, () => key + '=' + value);
    else out = out.replace(/\s*$/, '') + (out.trim() ? '\n\n' : '') + '# ' + comment + '\n' + key + '=' + value + '\n';
  }
  return out;
}

function run(command, args, label) {
  console.log('> ' + label);
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(label + ' failed. Fix the message above and run the setup again.');
}

/** A Python 3.12 (PaddleOCR's tested version) or, failing that, any python 3 on PATH. PYTHON overrides. */
function findPython() {
  const candidates = process.env.PYTHON ? [[process.env.PYTHON, []]]
    : process.platform === 'win32' ? [['py', ['-3.12']], ['python', []]] : [['python3.12', []], ['python3', []]];
  for (const [command, args] of candidates) {
    const probe = spawnSync(command, [...args, '-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8' });
    if (probe.status === 0 && /^3\.\d+/.test(probe.stdout.trim())) return [command, args, probe.stdout.trim()];
  }
  throw new Error('Python 3.12 was not found. Install it from https://www.python.org/downloads/ and run the setup again.');
}

export function main(backend = resolve(dirname(fileURLToPath(import.meta.url)), '..')) {
  if (process.env.NODE_ENV === 'production' || (process.env.ZP_ENVIRONMENT && process.env.ZP_ENVIRONMENT !== 'TEST')) throw new Error('This setup is for local TEST only.');
  const ocr = join(backend, '.data', 'ocr');
  const venv = join(ocr, 'venv');
  const venvPython = process.platform === 'win32' ? join(venv, 'Scripts', 'python.exe') : join(venv, 'bin', 'python');
  const config = join(ocr, 'models', 'config.json');

  if (!existsSync(venvPython)) {
    const [command, args, version] = findPython();
    if (version !== '3.12') console.log('Note: Python ' + version + ' found; the OCR packages are tested with 3.12.');
    run(command, [...args, '-m', 'venv', venv], 'Create the private OCR Python environment');
  } else console.log('OCR Python environment already exists.');
  run(venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', join(backend, 'scripts', 'ocr', 'requirements.lock')], 'Install the pinned OCR and barcode packages');

  if (!existsSync(config)) run(venvPython, [join(backend, 'scripts', 'ocr', 'setup_local.py'), '--directory', join(ocr, 'models')], 'Download the public OCR models');
  else console.log('OCR models already downloaded.');

  const envFile = join(backend, '.env');
  const before = existsSync(envFile) ? readFileSync(envFile, 'utf8') : '';
  const after = withSettings(before, { ONBOARDING_OCR_CONFIG_FILE: ['Private local TEST OCR models; no cloud egress.', config], ...US_SWITCHES });
  if (after !== before) { writeFileSync(envFile, after); console.log('Updated backend/.env (OCR path and the three US switches).'); }
  else console.log('backend/.env already has the US settings.');

  console.log(`
Done. Next (once, with the databases running):
  1. Add the screening tables:   bash ../deploy/compose/sandbox/upgrade.sh
  2. Load the sanctions lists:   npm run sanctions:refresh
  3. Check document reading:     npm run test:ocr
Then restart the backend.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error(error.message); process.exit(1); }
}
