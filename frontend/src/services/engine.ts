import { http, request } from './http';
export interface EngineSession { connected: boolean; tenant?: string; subject?: string; role?: string; expiresAt?: string; authentication?:string }
export const engine = {
 capabilities: (signal?:AbortSignal)=>http.get<{unavailable:Record<string,string>}>('/api/v1/engine/capabilities',signal),
 session: (signal?:AbortSignal)=>http.get<EngineSession>('/api/v1/engine/session',signal),
 connect: (body:{username:string;password:string;tenant:string})=>http.post<EngineSession>('/api/v1/engine/connect',body),
 selectWorkspace:(tenant:string)=>http.post<EngineSession>('/api/v1/engine/connect',{tenant}),
 disconnect: ()=>http.post<EngineSession>('/api/v1/engine/disconnect',{}),
 get: (path:string,signal?:AbortSignal)=>http.get<Record<string,unknown>>('/api/v1/engine/proxy?path='+encodeURIComponent(path),signal),
 command: (method:string,path:string,body:unknown,key?:string)=>request<Record<string,unknown>>(method,'/api/v1/engine/proxy?path='+encodeURIComponent(path),body,undefined,key?{'Idempotency-Key':key}:{}),
};
