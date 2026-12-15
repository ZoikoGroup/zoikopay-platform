import { readFileSync, lstatSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const backend = fileURLToPath(new URL('../', import.meta.url));
const path = resolve(backend, '.data/onboarding-local/runtime.json');
function pgCtlFor(databaseDirectory) {
 const version=readFileSync(resolve(databaseDirectory,'PG_VERSION'),'utf8').trim();
 if (!/^\d+$/.test(version)) throw Error('Invalid local PostgreSQL version');
 const binary=`/opt/homebrew/opt/postgresql@${version}/bin/pg_ctl`;
 if (!existsSync(binary)) throw Error(`PostgreSQL ${version} is required for this local database`);
 return binary;
}
let cfg;
if (existsSync(path)) {
const stat = lstatSync(path);
if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw Error('Private onboarding runtime configuration required');
cfg = JSON.parse(readFileSync(path, 'utf8'));
mkdirSync(cfg.socket, { recursive: true, mode: 0o700 });
try { execFileSync(pgCtlFor(cfg.databaseDirectory), ['-D', cfg.databaseDirectory, 'status'], {stdio:'ignore'}); }
catch { execFileSync(pgCtlFor(cfg.databaseDirectory), ['-D', cfg.databaseDirectory, '-l', resolve(backend,'.data/onboarding-local/postgres.log'), '-o', `-h '' -k ${cfg.socket} -p 55481`, '-w', 'start'], {stdio:'inherit'}); }
}
const passkeyPath = resolve(backend, '.data/passkeys-local/runtime.json');
let passkeyCfg;
if (existsSync(passkeyPath)) {
 const st=lstatSync(passkeyPath);
 if (!st.isFile() || st.isSymbolicLink() || (st.mode & 0o077) || st.uid !== process.getuid()) throw Error('Private passkey runtime configuration required');
 passkeyCfg=JSON.parse(readFileSync(passkeyPath,'utf8'));
 mkdirSync(passkeyCfg.socket,{recursive:true,mode:0o700});
 try {execFileSync(pgCtlFor(passkeyCfg.databaseDirectory),['-D',passkeyCfg.databaseDirectory,'status'],{stdio:'ignore'});}
 catch {execFileSync(pgCtlFor(passkeyCfg.databaseDirectory),['-D',passkeyCfg.databaseDirectory,'-l',resolve(backend,'.data/passkeys-local/postgres.log'),'-o',`-h '' -k ${passkeyCfg.socket} -p 55490`,'-w','start'],{stdio:'inherit'});}
}
const child=spawn(process.execPath,['node_modules/tsx/dist/cli.mjs','watch','--env-file-if-exists=.env','src/server.ts'],{cwd:backend,stdio:'inherit',env:{...process.env,NODE_ENV:'development',...(passkeyCfg ? {PASSKEY_DATABASE_URL:passkeyCfg.runtimeUrl} : {}),...(cfg ? {ONBOARDING_DATABASE_URL:cfg.runtimeUrl,ONBOARDING_DATA_KEY_FILE:cfg.keyFile} : {})}});
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>child.kill(signal));
child.on('exit',code=>process.exit(code ?? 1));
