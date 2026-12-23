/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

/**
 * The frontend runs on its own Node server (Vite dev server, or `vite preview`
 * for a production build) on port 5173. API and auth calls go to the separate
 * backend through this proxy, so the browser sees one origin and the session
 * cookie stays first-party.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "CONSOLE_");
  const backend = env.CONSOLE_BACKEND_URL ?? "http://localhost:4000";
  // Sign-in forms post to /auth/* and are redirected to Zoiko iD's page, so the
  // identity provider must be an allowed form target (ADR 0008).
  const idpOrigin = new URL(env.CONSOLE_IDP_URL ?? "http://localhost:8180").origin;
  const proxy = {
    "/api": { target: backend, changeOrigin: false },
    "/auth": { target: backend, changeOrigin: false },
    // TEST API and the hosted payment page's calls (backend/src/routes/publicApi.ts).
    "/v1": { target: backend, changeOrigin: false },
    // Apple Pay domain verification file, served by the backend on the checkout origin.
    "/.well-known/apple-developer-merchantid-domain-association": { target: backend, changeOrigin: false },
  };
  const securityHeaders = {
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' " + idpOrigin,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  };
  return {
    plugins: [react()],
    server: { port: 5173, strictPort: true, proxy },
    preview: { port: 5173, strictPort: true, proxy, headers: securityHeaders },
    build: {
      sourcemap: true,
      target: "es2022",
      // Never inline fonts as data: URIs; the CSP allows fonts from 'self' only.
      assetsInlineLimit: (file: string) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
    },
    test: {
      environment: "jsdom",
      setupFiles: ["./src/test/setup.ts"],
      include: ["src/**/*.test.{ts,tsx}"],
      css: false,
    },
  };
});
