import {it,expect,vi} from 'vitest';
import {createHmac} from 'node:crypto';
import {StripeCheckoutConnector,type StripeCheckoutInput} from './stripe-checkout.js';
const config={secretKey:'sk_test_FICTIONAL',webhookSecret:'whsec_FICTIONAL',returnOrigins:['https://merchant.example.test']};
const input:StripeCheckoutInput={payment_id:'pi_'+'a'.repeat(32),tenant_id:'ten_demo',amount_minor:'4900',currency:'USD',success_url:'https://merchant.example.test/success',cancel_url:'https://merchant.example.test/cancel',idempotency_key:'checkout_command_001'};
const session=()=>({object:'checkout.session',id:'cs_test_FICTIONAL',livemode:false,mode:'payment',client_reference_id:input.payment_id,metadata:{zoiko_tenant_id:input.tenant_id,zoiko_payment_id:input.payment_id},amount_total:4900,currency:'usd',payment_status:'unpaid',status:'open',url:'https://checkout.stripe.com/c/pay/cs_test_FICTIONAL'});
const signature=(raw:Buffer,t=1000)=>`t=${t},v1=${createHmac('sha256',config.webhookSecret).update(t+'.').update(raw).digest('hex')}`;
it('refuses live keys, publishable keys and unsafe return origins before any network call',()=>{
 for(const secretKey of ['sk_live_FICTIONAL','pk_test_FICTIONAL','rk_live_FICTIONAL'])expect(()=>new StripeCheckoutConnector({...config,secretKey})).toThrow();
 for(const origin of ['http://example.com','https://user:pass@example.com','https://merchant.example.test/path'])expect(()=>new StripeCheckoutConnector({...config,returnOrigins:[origin]})).toThrow();
});
it('creates hosted test Checkout with exact server money and a stable idempotency key',async()=>{
 const transport=vi.fn<typeof fetch>(async()=>new Response(JSON.stringify(session()))),connector=new StripeCheckoutConnector(config,transport);
 const result=await connector.create(input);expect(result).toMatchObject({livemode:false,simulated:false,payment_status:'unpaid',provider:'STRIPE'});
 await connector.create(input);expect(transport.mock.calls[0]?.[1]?.headers).toMatchObject({'Idempotency-Key':input.idempotency_key});expect(transport.mock.calls[0]?.[1]?.body).toBe(transport.mock.calls[1]?.[1]?.body);
 const body=new URLSearchParams(String(transport.mock.calls[0]?.[1]?.body));expect(body.get('line_items[0][price_data][unit_amount]')).toBe('4900');expect(body.get('metadata[zoiko_tenant_id]')).toBe('ten_demo');expect(body.has('card[number]')).toBe(false);
});
it('rejects mismatched mode, money, tenant, payment and checkout host',async()=>{
 for(const patch of [{livemode:true},{amount_total:4901},{currency:'eur'},{client_reference_id:'pi_other'},{metadata:{zoiko_tenant_id:'ten_other',zoiko_payment_id:input.payment_id}},{url:'https://attacker.example/checkout'}]){
  const connector=new StripeCheckoutConnector(config,async()=>new Response(JSON.stringify({...session(),...patch})));await expect(connector.create(input)).rejects.toThrow();
 }
});
it('refuses arbitrary return URLs without sending a request',async()=>{const transport=vi.fn<typeof fetch>(),connector=new StripeCheckoutConnector(config,transport);await expect(connector.create({...input,success_url:'https://attacker.example'})).rejects.toThrow();expect(transport).not.toHaveBeenCalled();});
it('keeps network failures uncertain without automatically creating another session',async()=>{const transport=vi.fn<typeof fetch>(async()=>{throw Error('offline');}),connector=new StripeCheckoutConnector(config,transport);await expect(connector.create(input)).rejects.toMatchObject({code:'stripe_result_unknown'});expect(transport).toHaveBeenCalledTimes(1);});
it('authenticates exact raw webhook bytes and rejects tampering, old/future signatures and live events',()=>{
 const connector=new StripeCheckoutConnector(config),raw=Buffer.from(JSON.stringify({id:'evt_FICTIONAL',type:'checkout.session.completed',livemode:false,data:{object:session()}}));
 expect(connector.verifyWebhook(raw,signature(raw),1000000)).toMatchObject({event_id:'evt_FICTIONAL',livemode:false});
 expect(()=>connector.verifyWebhook(Buffer.concat([raw,Buffer.from(' ')]),signature(raw),1000000)).toThrow();
 for(const timestamp of [699,1301])expect(()=>connector.verifyWebhook(raw,signature(raw,timestamp),1000000)).toThrow();
 const live=Buffer.from(JSON.stringify({id:'evt_LIVE',type:'checkout.session.completed',livemode:true,data:{}}));expect(()=>connector.verifyWebhook(live,signature(live),1000000)).toThrow();
 expect(()=>connector.verifyWebhook(raw,'t=1000,t=1000,v1='+'0'.repeat(64),1000000)).toThrow();
});
it('retrieves and binds the exact requested test checkout session',async()=>{const connector=new StripeCheckoutConnector(config,async()=>new Response(JSON.stringify(session())));expect(await connector.retrieve('cs_test_FICTIONAL',input)).toMatchObject({payment_status:'unpaid'});await expect(connector.retrieve('cs_test_OTHER',input)).rejects.toMatchObject({code:'stripe_evidence_conflict'});});
