// Standalone ESM entry point referencing Zoiko Pay's Clumsy Demo Express app (`backend/dist/payments/clumsyDemo.js`).
// Run after building `backend`: `npm --prefix zoikopay-platform/backend run build`
import { createClumsyDemoApp } from '../../backend/dist/payments/clumsyDemo.js';
export { createClumsyDemoApp };
