// Refreshes the official sanctions lists into the local TEST onboarding database (Q44), or imports
// official files you downloaded yourself. Run with: npm run sanctions:refresh [-- --file UK=path ...]
// Prints list status only: never the database address, keys or applicant data.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { localOnboardingEnv } from './local-onboarding-env.mjs';
import { PgScreeningStore } from '../src/onboarding/sanctions/store.ts';
import { SanctionsLists } from '../src/onboarding/sanctions/lists.ts';
import { LIST_SOURCES } from '../src/onboarding/sanctions/types.ts';

const backend = fileURLToPath(new URL('../', import.meta.url));
const env = localOnboardingEnv(backend);
const files = [];
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] !== '--file') { process.stderr.write(`Unknown option ${args[i]}. Use --file SOURCE=path (SOURCE: ${LIST_SOURCES.join(', ')}).\n`); process.exit(2); }
  const [source, path] = (args[++i] ?? '').split(/=(.*)/s);
  if (!LIST_SOURCES.includes(source) || !path) { process.stderr.write(`Use --file SOURCE=path (SOURCE: ${LIST_SOURCES.join(', ')}).\n`); process.exit(2); }
  files.push({ source, path });
}

const store = new PgScreeningStore(env.ONBOARDING_DATABASE_URL);
const lists = new SanctionsLists(store);
try {
  await lists.load();
  const results = files.length
    ? await Promise.all(files.map(f => lists.importFile(f.source, readFileSync(f.path))))
    : await lists.refreshAll();
  for (const r of results) process.stdout.write(`${r.source.padEnd(9)} ${r.status}${r.reason ? ' — ' + r.reason : ''}${r.change ? ` (${r.change.changed.length} new or changed, ${r.change.removed.length} removed)` : ''}\n`);
  process.stdout.write('\n');
  for (const s of lists.status()) process.stdout.write(`${s.source.padEnd(9)} ${String(s.entryCount).padStart(6)} entries  confirmed ${s.verifiedAt ?? 'never'}  ${s.fresh ? 'fresh' : 'STALE'}\n`);
  if (!lists.fresh()) process.exitCode = 1;
} catch {
  process.stderr.write('Refresh failed. Is the onboarding database up and upgraded (make up, then make sandbox-upgrade)?\n');
  process.exitCode = 1;
} finally {
  await store.close();
}
