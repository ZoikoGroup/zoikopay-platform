import { defineConfig } from 'vitest/config';
export default defineConfig({test:{include:['packages/**/*.test.ts','modules/**/*.test.ts','apps/worker/test/**/*.test.ts','scripts/pilot/**/*.test.mjs'],testTimeout:10000}});
