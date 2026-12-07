import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

/** Read local configuration without logging credentials or changing identity settings. */
export async function consoleIssuer(root, env = process.env) {
  let file = {};
  try { file = parseEnv(await readFile(new URL('backend/.env', root), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return env.OIDC_ISSUER ?? file.OIDC_ISSUER;
}

export async function verifyIdentityReady(issuer, request = fetch) {
  if (!issuer) throw new Error('Set OIDC_ISSUER in backend/.env before starting the console.');
  try {
    const response = await request(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    if (!response.ok) throw new Error('Discovery unavailable');
    const discovery = await response.json();
    if (discovery.issuer !== issuer.replace(/\/$/, '') || !discovery.token_endpoint) throw new Error('Invalid discovery');
  } catch {
    throw new Error('The configured identity server is unavailable. Start Docker Desktop and the configured Keycloak service, then retry npm run dev. For the default local console: docker compose -f deploy/compose/compose.yaml up -d keycloak. Existing sessions and records have not been reset.');
  }
}
