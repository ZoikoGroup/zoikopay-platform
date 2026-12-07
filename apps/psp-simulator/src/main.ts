import { TenantDatabase, assertRuntimeDatabase } from '@zoiko/shared-kernel';
import { createSimulator, deliverSimulatorWebhooks } from './server.js';
if (process.env.NODE_ENV === 'production'||(process.env.PILOT_MODE&&process.env.PILOT_MODE!=='sandbox'))
    throw new Error('Simulator is sandbox only');
const db = new TenantDatabase('simulator', process.env.PILOT_SIMULATOR_URL ?? 'postgres://zp_simulator:local-dev-only-simulator@localhost:55433/zoikopay_pilot');
await assertRuntimeDatabase(db);
const server = createSimulator(db, process.env.PILOT_SIM_SECRET ?? 'local-dev-only-sim');
server.listen(Number(process.env.PILOT_SIM_PORT ?? 4101), process.env.PILOT_BIND_ADDRESS ?? '127.0.0.1');
const timer = setInterval(() => void Promise.all(['ten_demo', 'ten_negative'].map(tenant => deliverSimulatorWebhooks(db, tenant, process.env.PILOT_API_WEBHOOK_URL ?? 'http://127.0.0.1:4100/webhooks/providers/sim', process.env.PILOT_PROVIDER_WEBHOOK_SECRET ?? 'local-dev-only-provider-webhook'))).catch(() => console.error('Simulator webhook delivery deferred')), 1000);
timer.unref();
for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => { clearInterval(timer); server.close(() => void db.close()); });
