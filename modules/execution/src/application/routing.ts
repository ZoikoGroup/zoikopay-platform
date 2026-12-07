import {id,sql,Problem,type Database,type RequestContext} from '@zoiko/shared-kernel';
import {routeConfig,routeMatch,type RouteConfig} from '../domain/routing.js';
export function routePermission(ctx:RequestContext,approve=false){if(ctx.actor.credential!=='oidc'||!(approve?['payops_approver']:['merchant_admin','payops_approver']).includes(ctx.actor.role))throw new Problem(403,'routing_forbidden','An authorized sandbox routing operator is required');}
export async function routingHistory(tx:Database,ctx:RequestContext,row:Record<string,unknown>,reason:string){await tx.execute(sql`INSERT INTO execution.routing_history(id,tenant_id,policy_id,version,status,config,actor,reason,trace_id) VALUES(${id('rh')},${ctx.actor.tenantId},${String(row.id)},${Number(row.version)},${String(row.status)},${JSON.stringify(row.config)}::jsonb,${ctx.actor.sub},${reason},${ctx.traceId})`);}
export async function decideRoute(tx:Database,ctx:RequestContext,input:{merchant_id:string;amount_minor:string;currency:string},intent:string|null=null,healthy=true){
 const rows=(await tx.execute(sql`SELECT * FROM execution.routing_policies WHERE status='ACTIVE' ORDER BY (config->>'priority')::int DESC,id FOR SHARE`)).rows;
 const explanation=rows.map(row=>({policy_id:row.id,version:row.version,reasons:routeMatch(row.config as RouteConfig,input)}));const chosen=rows.find((_,i)=>explanation[i]!.reasons.length===0),config=chosen?.config as RouteConfig|undefined;
 const decision=!healthy?'DENY':config?.block?'DENY':'ALLOW',key=id('rd'),version=chosen?Number(chosen.version):1,snapshot=config??{id:'BUILTIN_SIM_V1',provider:'SIM',method:'card',currency:'USD',country:'DEMO',fallback_providers:[],risk_restrictions:'CONTROL_ELIGIBILITY_REQUIRED'};
 const reason=!healthy?'simulator_unavailable':config?.block?'policy_restricted':chosen?'highest_priority_matching_policy':'builtin_authorized_sim_only';
 await tx.execute(sql`INSERT INTO execution.routing_decisions(id,tenant_id,intent_id,policy_id,policy_version,policy_snapshot,decision,provider,explanation,actor,trace_id) VALUES(${key},${ctx.actor.tenantId},${intent},${chosen?.id??null},${version},${JSON.stringify(snapshot)}::jsonb,${decision},'SIM',${JSON.stringify({reason,alternatives:explanation,unavailable_fallback:'Only SIM is registered; unknown outcomes never trigger a second provider'})}::jsonb,${ctx.actor.sub},${ctx.traceId})`);
 return {id:key,policy_id:chosen?.id??'BUILTIN_SIM_V1',policy_version:version,provider:'SIM',decision,reason,explanation,livemode:false};
}
export {routeConfig};
