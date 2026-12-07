import {loadSandboxKycKey,loadCashfreeSandboxConfig} from '@zoiko/control';
import { createApp } from './app.js';
import { tracing } from './tracing.js';
if (process.env.NODE_ENV === 'production' || (process.env.PILOT_MODE && process.env.PILOT_MODE !== 'sandbox'))
    throw new Error('Live mode is disabled');
const kycKeys=await loadSandboxKycKey(process.env.PILOT_KYC_DATA_KEY,process.env.PILOT_KYC_DATA_KEY_FILE);
const bridgeKey=process.env.PILOT_CONSOLE_BRIDGE_KEY_FILE?(await loadSandboxKycKey(undefined,process.env.PILOT_CONSOLE_BRIDGE_KEY_FILE)).dataKey:undefined;
const runtime = await createApp({
    consoleBridgeKey:bridgeKey,
    mode: 'sandbox',
    cashfree:loadCashfreeSandboxConfig(process.env.PILOT_CASHFREE_SANDBOX_CONFIG_FILE),
    controlUrl: process.env.PILOT_CONTROL_URL ?? 'postgres://zp_control:local-dev-only-control@localhost:55433/zoikopay_pilot',
    executionUrl: process.env.PILOT_EXECUTION_URL ?? 'postgres://zp_execution_ts:local-dev-only-execution@localhost:55433/zoikopay_pilot',
    governanceUrl: process.env.PILOT_GOVERNANCE_URL ?? 'postgres://zp_governance_ts:local-dev-only-governance@localhost:55433/zoikopay_pilot',
    issuer: process.env.PILOT_OIDC_ISSUER ?? 'http://localhost:8181/realms/zoikopay-pilot',
    audience: 'zoikopay-pilot-api',
    financeUrl: process.env.PILOT_FINANCE_URL,
    simulatorUrl: process.env.PILOT_SIMULATOR_ENDPOINT,
    simSecret: process.env.PILOT_SIM_SECRET,
    providerWebhookSecret: process.env.PILOT_PROVIDER_WEBHOOK_SECRET,
    corexUrl: process.env.PILOT_COREX_ENDPOINT,
    corexSecret: process.env.PILOT_COREX_SECRET,
    dataKey: process.env.PILOT_DATA_KEY,
    kycDataKey:kycKeys.dataKey,
    kycLegacyDataKey:kycKeys.legacyDataKey,
    kycCallbackSecret:process.env.PILOT_KYC_CALLBACK_SECRET,
    jwksUrl: process.env.PILOT_OIDC_JWKS_URL,
});
await runtime.app.listen(Number(process.env.PILOT_PORT ?? 4100), process.env.PILOT_BIND_ADDRESS ?? '127.0.0.1');
const timer = setInterval(() => void runtime.control.processingTenants().then(tenants=>Promise.all(tenants.map(tenant=>runtime.relay(tenant)))).catch(() => console.error('Pilot outbox delivery deferred')), 1000);
timer.unref();
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => { if (stopping)
        return; stopping = true; clearInterval(timer); void runtime.close().then(() => tracing.shutdown()); });
console.info('Sandbox Stage 1 API listening on http://localhost:4100');
