import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
const {chromium}=await import('/private/tmp/zoiko-kyc-browser/node_modules/playwright/index.mjs');
const base='http://localhost:5173',api='http://localhost:4000',directory='.sandbox/dynamic-onboarding-browser';
await mkdir(directory,{recursive:true,mode:0o700});
const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[],results=[];
page.on('pageerror',error=>errors.push(error.message));
const proxy=async path=>{const r=await context.request.get(api+'/api/v1/engine/proxy?path='+encodeURIComponent(path));assert.equal(r.status(),200);return (await r.json()).data;};
try{
 assert.equal((await context.request.post(api+'/auth/login',{headers:{Origin:base},data:{username:'merchant.owner',password:'Zoiko@123'}})).status(),200);
 const session=(await (await context.request.get(api+'/api/v1/engine/session')).json()).data;
 assert.equal(session.authentication,'console-session');
 if(session.tenant!=='ten_northwind')assert.equal((await context.request.post(api+'/api/v1/engine/connect',{headers:{Origin:base},data:{tenant:'ten_northwind'}})).status(),200);
 for(const entity of ['INDIVIDUAL','SOLE_PROPRIETOR','PARTNERSHIP','LLP','COMPANY','TRUST']){
  await page.goto(base+'/merchants?screen=ZP-BRW-002');await page.getByRole('button',{name:'Start application',exact:true}).click();await page.getByRole('button',{name:'Fill optional sandbox test details'}).click();
  const name=await page.getByLabel('Legal name',{exact:true}).inputValue(),tag=name.split(' ').at(-1);
  await page.getByLabel('Entity type',{exact:true}).selectOption(entity);
  assert.equal(await page.getByRole('navigation',{name:'Merchant onboarding steps'}).getByRole('link').count(),6);
  if(entity==='SOLE_PROPRIETOR'){await page.getByLabel('Business registration reference',{exact:true}).fill('');assert.equal(await page.getByLabel('Business registration reference',{exact:true}).getAttribute('aria-required'),'false');}
  if(entity==='INDIVIDUAL')assert.equal(await page.getByLabel('Business registration reference',{exact:true}).count(),0);
  if(['PARTNERSHIP','LLP','COMPANY','TRUST'].includes(entity))assert.equal(await page.getByLabel('Business registration reference',{exact:true}).getAttribute('aria-required'),'true');
  const gst=['PARTNERSHIP','COMPANY'].includes(entity);if(gst){await page.getByRole('checkbox',{name:/GST applies/}).check();await page.getByLabel('GSTIN',{exact:true}).fill('TESTGST_'+tag);assert.equal(await page.getByLabel('GSTIN',{exact:true}).getAttribute('aria-required'),'true');}
  if(entity==='COMPANY'){await page.getByRole('checkbox',{name:'Website checkout',exact:true}).check();assert.equal(await page.getByLabel('Business website (HTTPS)',{exact:true}).getAttribute('aria-required'),'true');await page.getByLabel('Business website (HTTPS)',{exact:true}).fill('https://fictional.example.test');}
  const people=entity==='TRUST'?[['TRUSTEE',0],['SETTLOR',0],['BENEFICIARY',10]]:['PARTNERSHIP','LLP'].includes(entity)?[['PARTNER',60],['PARTNER',40]]:entity==='COMPANY'?[['DIRECTOR',70],['OTHER',30]]:[['PROPRIETOR',100]];
  for(let i=0;i<people.length;i++){
   if(i)await page.getByRole('button',{name:'Add person',exact:true}).click();
   await page.getByLabel('Name',{exact:true}).nth(i).fill('Fictional '+entity+' person '+i+' '+tag);
   await page.getByLabel('Entity relationship',{exact:true}).nth(i).selectOption(people[i][0]);
   await page.getByLabel('Ownership %',{exact:true}).nth(i).fill(String(people[i][1]));
   await page.getByLabel('Personal PAN',{exact:true}).nth(i).fill('TESTPAN_PERSON_'+i+'_'+tag);
   await page.getByLabel('Residential address',{exact:true}).nth(i).fill('Fictional residential street '+i+', India');
   await page.getByLabel('Identity document reference',{exact:true}).nth(i).fill('TESTID_PERSON_'+i+'_'+tag);
  }
  await page.getByRole('checkbox',{name:/I am authorized/}).check();await page.getByRole('button',{name:'Review submission requirements'}).click();
  assert.equal(await page.getByLabel('Fields needing attention').count(),0,'Fictional '+entity+' submission fields must be complete');
  await page.locator('#kyc-business').screenshot({path:directory+'/'+entity.toLowerCase()+'-business.png'});
  const saved=page.waitForResponse(r=>r.url().includes('/engine/proxy')&&r.request().method()==='POST');await page.getByRole('button',{name:'Save application',exact:true}).click();assert.equal((await saved).status(),201);
  await page.getByRole('region',{name:'Verification center'}).waitFor();
  const found=(await proxy('/v1/merchant_applications')).items.find(a=>a.legal_name===name);assert.ok(found);
  const app=await proxy('/v1/merchant_applications/'+found.id);
  assert.equal(app.profile.entity_type,entity);assert.equal(app.status,'DRAFT');assert.equal(app.jobs.length,0);assert.equal(app.onboarding_policy.version,'IN_ONBOARDING_1');assert.equal(app.live_enabled,false);
  assert.equal(app.requirements.some(r=>r.kind==='GST'),gst);assert.equal(app.requirements.some(r=>r.kind==='CONSTITUTION'),['PARTNERSHIP','LLP','COMPANY','TRUST'].includes(entity));assert.ok(app.payment_capabilities.every(c=>!c.sandbox_enabled&&!c.live_enabled));
  await page.getByRole('link',{name:'Continue to documents',exact:true}).click();await page.getByRole('heading',{name:'Documents and evidence',exact:true}).waitFor();
  assert.ok(await page.getByLabel('Upload document',{exact:true}).count()>0);if(entity==='SOLE_PROPRIETOR')assert.ok(await page.getByRole('button',{name:'Use labelled synthetic test document',exact:true}).count()>0);await page.locator('#kyc-document-collection').screenshot({path:directory+'/'+entity.toLowerCase()+'-documents.png'});
  results.push({entity,application_id:found.id,status:app.status,requirements:app.requirements.map(r=>({kind:r.kind,subject_id:r.subject_id})),policy:app.onboarding_policy.version,live_enabled:false});
 }
 assert.deepEqual(errors,[]);await writeFile(directory+'/result.json',JSON.stringify({passed:true,environment:'sandbox',fictional_data_only:true,external_verification:false,checked_at:new Date().toISOString(),results},null,2),{mode:0o600});console.log('PASS: six entity paths, dynamic fields, persisted drafts and document upload controls. Evidence: '+directory);
}catch(error){await page.screenshot({path:directory+'/failure.png',fullPage:true});console.error(await page.getByRole('alert').allTextContents());throw error;}finally{await context.request.post(api+'/auth/logout',{headers:{Origin:base},data:{}}).catch(()=>{});await context.close();await browser.close();}
