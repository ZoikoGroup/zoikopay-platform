import {createServer} from 'node:http';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {mkdir,readFile,writeFile,appendFile} from 'node:fs/promises';
import {call,oidc} from './sandbox-client.mjs';
await mkdir('.sandbox',{recursive:true,mode:0o700});const file='.sandbox/merchant-webhook.json';let config;
try{config=JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;config=await call('/v1/webhook_endpoints',{token:await oidc(),method:'POST',body:{url:'http://host.docker.internal:4200/events'}});await writeFile(file,JSON.stringify(config,null,2)+'\n',{mode:0o600});}
const server=createServer(async(req,res)=>{
 let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>100000){res.writeHead(413);res.end();return;}}
 const match=req.headers['x-zoiko-signature']?.match(/^t=(\d{10}),v1=([a-f0-9]{64})$/);
 if(!match||Math.abs(Math.floor(Date.now()/1000)-Number(match[1]))>300){res.writeHead(400);res.end();return;}
 const expected=createHmac('sha256',config.signing_secret).update(`${match[1]}.${raw}`).digest();
 if(!timingSafeEqual(expected,Buffer.from(match[2],'hex'))){res.writeHead(400);res.end();return;}
 const event=JSON.parse(raw);await appendFile('.sandbox/merchant-events.ndjson',JSON.stringify(event)+'\n',{mode:0o600});
 console.info(`Verified sandbox event: ${event.event_type} ${event.event_id}`);res.writeHead(200);res.end();
});
server.listen(4200,'0.0.0.0',()=>console.info('Local test webhook receiver ready on port 4200; signing secret is stored privately in .sandbox/'));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close());
