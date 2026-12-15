import { it, expect } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadHostedGateway } from '../src/onboarding/hostedProvider.js';
async function setup(run: (file: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), 'zoiko-hosted-contract-'));
    try {
        for (const [file, value] of [['token','sbx:fictional-token-only'],['secret','fictional-signing-secret'],['webhook','fictional-webhook-secret']]) await writeFile(join(dir,file!),value!,{mode:0o600});
        const configuration={environment:'sandbox',tokenFile:join(dir,'token'),secretFile:join(dir,'secret'),webhookSecretFile:join(dir,'webhook'),tenants:['fictional'],approvedFictionalApplications:[randomUUID()],individualLevel:'identity',businessLevel:'business',coverage:{business:['BUSINESS']},policyApprovalReference:'FICTIONAL-APPROVAL',hostedOrigins:['https://in.sumsub.com'],biometricCapture:true};
        await writeFile(join(dir,'config'),JSON.stringify(configuration),{mode:0o600}); await run(join(dir,'config'));
    } finally { await rm(dir,{recursive:true}); }
}
it('uses official hosted request contract and discloses no profile or media', async()=>setup(async file=>{
    const transport=(async(url, options)=>{ expect(url).toBe('https://api.sumsub.com/resources/sdkIntegrations/levels/-/websdkLink'); expect(JSON.parse(String(options?.body))).toEqual({userId:'fictional-bound-reference',levelName:'business',ttlInSecs:600}); expect(options?.headers).toHaveProperty('X-App-Access-Sig'); return new Response(JSON.stringify({url:'https://in.sumsub.com/websdk/p/fictional'})); }) as typeof fetch;
    const gateway=await loadHostedGateway(file,transport); expect(await gateway.create('fictional-bound-reference','business')).toBe('https://in.sumsub.com/websdk/p/fictional');
}));
it('rejects bearer links to another origin',async()=>setup(async file=>{
    const gateway=await loadHostedGateway(file,(async()=>new Response(JSON.stringify({url:'https://attacker.example.test/steal'}))) as typeof fetch);
    await expect(gateway.create('fictional','business')).rejects.toThrow('Untrusted');
}));
it('normalizes completed status only after exact external identity and level match',async()=>setup(async file=>{
    const transport=(async url=>new Response(JSON.stringify(String(url).endsWith('/status')?{levelName:'business',reviewStatus:'completed',reviewId:'fictional-review',reviewResult:{reviewAnswer:'GREEN'}}:{id:'aaaaaaaaaaaaaaaaaaaaaaaa',externalUserId:'fictional',info:{companyInfo:{companyName:'Fictional Shoes',registrationNumber:'FICTIONAL'}}}))) as typeof fetch;
    const gateway=await loadHostedGateway(file,transport); const result=await gateway.refresh('fictional','business');expect(result.state).toBe('COMPLETED');expect(result.identity?.registration).toBe('FICTIONAL');await expect(gateway.refresh('fictional','different-level')).rejects.toThrow('level');
}));
it('keeps non-completed GREEN response pending',async()=>setup(async file=>{
    const transport=(async url=>new Response(JSON.stringify(String(url).endsWith('/status')?{levelName:'business',reviewStatus:'pending',reviewResult:{reviewAnswer:'GREEN'}}:{id:'aaaaaaaaaaaaaaaaaaaaaaaa',externalUserId:'fictional'}))) as typeof fetch;
    const gateway=await loadHostedGateway(file,transport);expect((await gateway.refresh('fictional','business')).state).toBe('PENDING');
}));
