import { TenantDatabase, assertRuntimeDatabase } from '@zoiko/shared-kernel';
import { createCorexStub } from './server.js';
if (process.env.NODE_ENV === 'production'||(process.env.PILOT_MODE&&process.env.PILOT_MODE!=='sandbox'))
    throw new Error('CoreX stub is sandbox only');
const db = new TenantDatabase('corex_stub', process.env.PILOT_COREX_DB_URL ?? 'postgres://zp_corex_stub:local-dev-only-corex@localhost:55433/zoikopay_pilot');
await assertRuntimeDatabase(db);
const server = createCorexStub(db, process.env.PILOT_COREX_SECRET ?? 'local-dev-only-corex');
server.listen(Number(process.env.PILOT_COREX_PORT ?? 4102), process.env.PILOT_BIND_ADDRESS ?? '127.0.0.1');
for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => server.close(() => void db.close()));
