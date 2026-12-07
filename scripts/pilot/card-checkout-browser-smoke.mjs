/* global document,window */
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
const {chromium}=await import(process.env.KYC_PLAYWRIGHT_MODULE??'/private/tmp/zoiko-kyc-browser/node_modules/playwright/index.mjs');
const base='http://localhost:5173',api='http://localhost:4000',directory='.sandbox/card-checkout-browser';
const aid=process.env.CARD_BROWSER_APPLICATION??JSON.parse(await readFile(directory+'/failure.json','utf8')).application_id;
assert.match(aid,/^ka_[a-f0-9]{32}$/);
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),problems=[],results=[];
page.on('pageerror',e=>problems.push(e.message));await mkdir(directory,{recursive:true,mode:0o700});
try{
 assert.equal((await context.request.post(api+'/auth/login',{headers:{Origin:base},data:{username:'ops.agent',password:'Zoiko@123'}})).status(),200);
 assert.equal((await context.request.post(api+'/api/v1/engine/connect',{headers:{Origin:base},data:{tenant:'ten_northwind'}})).status(),200);
 const response=await context.request.get(api+'/api/v1/engine/proxy?path='+encodeURIComponent('/v1/merchant_applications/'+aid));assert.equal(response.status(),200);const app=(await response.json()).data;
 assert.ok(app.profile.legal_name.startsWith('Sandbox test business '));assert.ok(app.profile.tax_pan.startsWith('TESTPAN_'));assert.equal(app.simulated,true);assert.equal(app.status,'APPROVED');assert.equal(app.live_enabled,false);
 for(const capability of ['CARD_PAYMENTS','WEB_CHECKOUT'])assert.ok(app.payment_capabilities.some(c=>c.capability===capability&&c.sandbox_enabled&&!c.live_enabled&&!c.provider_authorized));
 await page.goto(base+'/payments?view=checkout');await page.getByRole('heading',{name:'Card checkout integration test',exact:true}).waitFor();
 for(const [preset,expected] of [['credit_success','Test payment succeeded'],['debit_success','Test payment succeeded'],['decline','Test payment failed'],['authentication','Test payment succeeded']]){
  await page.getByLabel('Merchant ID',{exact:true}).fill(app.merchant_id);await page.getByLabel('Order / invoice reference',{exact:true}).fill('FICTIONAL-BROWSER-'+preset+'-'+Date.now());await page.getByLabel('Test payment method',{exact:true}).selectOption(preset);await page.getByRole('button',{name:'Pay test payment',exact:true}).click();
  if(preset==='authentication')await page.getByRole('button',{name:'Complete test authentication',exact:true}).click({timeout:60000});
  await page.getByRole('heading',{name:expected,exact:true}).waitFor({timeout:60000});const record=await page.getByRole('status').innerText();assert.match(record,/pi_[a-f0-9]{32}/);results.push({preset,outcome:expected,payment_id:record.match(/pi_[a-f0-9]{32}/)[0]});await page.screenshot({path:directory+'/checkout-'+preset+'.png',fullPage:true});await page.getByRole('button',{name:'Start another test purchase',exact:true}).click();
 }
 await page.setViewportSize({width:390,height:844});await page.waitForTimeout(500);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+2));await page.screenshot({path:directory+'/checkout-mobile.png',fullPage:true});assert.deepEqual(problems,[]);
 await writeFile(directory+'/checkout-result.json',JSON.stringify({passed:true,application_id:aid,checkout_results:results,actor:'authorized sandbox payment operations',environment:'sandbox',provider:'SIM',genuine_provider_sandbox_verified:false,live_enabled:false,checked_at:new Date().toISOString()},null,2),{mode:0o600});console.info('PASS: credit, debit, decline, test authentication and responsive simulator checkout; no external provider connectivity claimed.');
}catch(error){await page.screenshot({path:directory+'/checkout-failure.png',fullPage:true});console.error('Checkout alerts:',await page.getByRole('alert').allTextContents());throw error;}
finally{await context.request.post(api+'/auth/logout',{headers:{Origin:base},data:{}}).catch(()=>{});await context.close();await browser.close();}
