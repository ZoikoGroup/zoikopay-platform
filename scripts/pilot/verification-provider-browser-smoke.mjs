// Read-only verification-center check using a previously created fictional browser fixture.
/* global document, window */
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
const {chromium}=await import(process.env.KYC_PLAYWRIGHT_MODULE??'/private/tmp/zoiko-kyc-browser/node_modules/playwright/index.mjs');
const fixture=JSON.parse(await readFile('.sandbox/kyc-validity/result.json','utf8'));
assert.match(fixture.name,/^Sandbox test business /);assert.match(fixture.application_id,/^ka_[a-f0-9]{32}$/);
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const context=await browser.newContext({viewport:{width:1440,height:1000}}),api='http://localhost:4000',base='http://localhost:5173',headers={Origin:base},dir='.sandbox/verification-provider-access';
try{
 assert.equal((await context.request.post(api+'/auth/login',{headers,data:{username:'merchant.owner',password:'Zoiko@123'}})).status(),200);
 const session=(await (await context.request.get(api+'/api/v1/engine/session')).json()).data;
 if(session.tenant!=='ten_northwind')assert.equal((await context.request.post(api+'/api/v1/engine/connect',{headers,data:{tenant:'ten_northwind'}})).status(),200);
 const response=await context.request.get(api+'/api/v1/engine/proxy?path='+encodeURIComponent('/v1/merchant_applications/'+fixture.application_id));assert.equal(response.status(),200);
 const app=(await response.json()).data;assert.equal(app.profile.legal_name,fixture.name);assert.equal(app.live_enabled,false);assert.equal(app.verification_readiness.real_verified,false);
 assert.ok(app.verification_readiness.checks.length>0);for(const check of app.verification_readiness.checks){assert.equal(check.real_verified,false);assert.equal(check.authorized_provider_connected,false);assert.equal(check.configured,false);assert.ok(check.blockers.some(b=>b.code==='PROVIDER_ACCOUNT_AND_CREDENTIALS_REQUIRED'));}
 const errors=[],page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(base+'/merchants?screen=ZP-BRW-002&application='+fixture.application_id);
 await page.getByText('Verification providers & availability',{exact:true}).click();await page.getByText('Production verification is not established.',{exact:true}).waitFor();
 await page.getByText('CKYCR retrieval · Blocked not authorized',{exact:true}).click();await page.getByText(/Ckycr current api contract required/).first().waitFor();
 assert.ok(await page.getByText(/Provider account and credentials required/).count()>0);
 await mkdir(dir,{recursive:true,mode:0o700});await page.screenshot({path:dir+'/desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});await page.waitForTimeout(300);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2));await page.screenshot({path:dir+'/mobile.png',fullPage:true});assert.deepEqual(errors,[]);
 await writeFile(dir+'/result.json',JSON.stringify({passed:true,application_id:fixture.application_id,checked_at:new Date().toISOString(),tests:['per-subject blockers from backend','configuration distinguished from connectivity','CKYCR contract blocker visible','no real verification claimed','expanded provider table fits mobile','no browser exceptions'],environment:'sandbox',external_provider_calls:0,live_enabled:false},null,2),{mode:0o600});console.log('PASS: provider access blockers and sandbox-only assurance in desktop/mobile verification center.');
}finally{await context.request.post(api+'/auth/logout',{headers,data:{}}).catch(()=>{});await browser.close();}
