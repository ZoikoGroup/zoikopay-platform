import { it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadTruliooGateway } from '../src/onboarding/trulioo.js';
it.each(['global','us','eu','apac','ca'])('requests Normalized API v3 scope in region %s without sending network traffic',async(region)=>{
const d=await fs.mkdtemp(path.join(os.tmpdir(),'zoiko-contract-no-network-'));
await fs.writeFile(path.join(d,'id'),'fictional-unissued-client-id',{mode:0o600});await fs.writeFile(path.join(d,'secret'),'fictional-unissued-client-secret',{mode:0o600});
await fs.writeFile(path.join(d,'config.json'),JSON.stringify({environment:'sandbox',sandboxConfirmation:{confirmedBy:'FICTIONAL TEST NOT AUTHORISATION',confirmedAt:'2026-12-16'},region,clientIdFile:path.join(d,'id'),clientSecretFile:path.join(d,'secret'),packageId:'11111111-1111-4111-8111-111111111111',verificationType:'Demo',countries:['GB'],tenants:['fictional-contract-test'],approvedFictionalApplications:['11111111-1111-4111-8111-111111111111'],policyApprovalReference:'FICTIONAL CONTRACT TEST ONLY'}),{mode:0o600});
let actualScope: string|null|undefined;
const transport:typeof fetch=async(_url,init)=>{actualScope=new URLSearchParams(String(init?.body)).get('scope');throw new Error('NETWORK DELIBERATELY DISABLED: request inspection only');};
const g=await loadTruliooGateway(path.join(d,'config.json'),transport);try{await g.request('GET','/v3/business/countryJOI/GB');}catch{/* Expected: no response is invented and no network is sent. */}
expect(actualScope).toBe('napi.api');
await fs.rm(d,{recursive:true,force:true});
});
