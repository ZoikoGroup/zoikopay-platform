import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { localOnboardingEnv } from './local-onboarding-env.mjs';
const backend = fileURLToPath(new URL('../', import.meta.url));
const child = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'watch', 'src/server.ts'], {
  cwd: backend, stdio: 'inherit', env: localOnboardingEnv(backend),
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', () => { process.stderr.write('Unable to start the local backend. Run npm ci and make up first.\n'); process.exitCode = 1; });
child.on('exit', code => process.exit(code ?? 1));
