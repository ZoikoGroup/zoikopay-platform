import {createRequire} from 'node:module';
import {writeFileSync} from 'node:fs';
const root=process.cwd();
const require=createRequire(root+'/frontend/package.json');const {chromium}=require('playwright-core');
const {makeTestApp}=await import(root+'/backend/test/helpers.ts');
const {PasskeyStore}=await import(root+'/backend/src/security/passkeys.ts');
const url=process.env.PASSKEY_TEST_DATABASE_URL;if(!url)throw Error('Set PASSKEY_TEST_DATABASE_URL to an approved disposable database only');
const t=makeTestApp({config:{publicOrigin:'http://localhost:49231',passkeyDatabaseUrl:url}});
t.app.get('/passkey-test',(_q,r)=>r.type('html').send('<h1>Passkey browser test</h1>'));
const server=t.app.listen(49231);const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
const page=await browser.newPage({bypassCSP:true});const cookie=t.loginAs('ops.agent').split(';')[0];const split=cookie.indexOf('=');await page.context().addCookies([{name:cookie.slice(0,split),value:cookie.slice(split+1),url:'http://localhost:49231'}]);
const cdp=await page.context().newCDPSession(page);await cdp.send('WebAuthn.enable');await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
await page.addInitScript('window.__name = (fn) => fn');
try{await page.goto('http://localhost:49231/passkey-test');const result=await page.evaluate(async()=>{
 const post=async(path:string,body:unknown)=>{const r=await fetch('/auth/passkeys/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,body:await r.json()};};
 const options=await post('options',{});if(options.status!==200)throw Error(JSON.stringify(options));
 const credential=await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options.body.data.options)}) as PublicKeyCredential;
 const response=credential.toJSON();const verified=await post('verify',{response,name:'Virtual browser fixture'});const replay=await post('verify',{response,name:'Replay'});
 const auth=await post('options',{kind:'authenticate'});const assertion=await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(auth.body.data.options)}) as PublicKeyCredential;
 const authenticated=await post('verify',{response:assertion.toJSON()});
 const backup=await post('recovery-code',{});if(backup.status!==200||!backup.body.data.code)throw Error('Backup issuance failed');
 const repeat=await post('recovery-code',{});if(repeat.body.data.code||!repeat.body.data.alreadyConfigured)throw Error('Code revealed twice');
 const outcomes=await Promise.all([post('recover',{code:backup.body.data.code,password:'Zoiko@123'}),post('recover',{code:backup.body.data.code,password:'Zoiko@123'})]);
 const recovery=outcomes.map(r=>r.status).sort();if(JSON.stringify(recovery)!=='[200,400]')throw Error('Concurrent recovery failed');
 return {registered:verified.status,replay:replay.status,authenticated:authenticated.status,recovery};});
 if(result.registered!==200||result.replay!==400||result.authenticated!==200)throw Error(JSON.stringify(result));
 writeFileSync('/private/tmp/zoiko-backup-browser-evidence.json',JSON.stringify(result,null,2));process.stdout.write(JSON.stringify(result)+'\n');
}finally{await browser.close();server.close();const store=new PasskeyStore(url);await store.pool.end();setTimeout(()=>process.exit(),500);}
