import {startAuthentication,startRegistration} from '@simplewebauthn/browser';
import {http} from './http';
/** Duplicate registration is not success: require a fresh signed assertion instead. */
export async function createOrVerifyPasskey(requestName?:()=>Promise<string>):Promise<'created'|'verified'> {
 const {data}=await http.post<{options:Parameters<typeof startRegistration>[0]['optionsJSON']}>('/auth/passkeys/options',{});
 let response;
 try{response=await startRegistration({optionsJSON:data.options});}
 catch(error){
  if(!(error instanceof Error)||!((('code' in error)&&error.code==='ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED')||error.name==='InvalidStateError'))throw error;
  const authentication=await http.post<{options:Parameters<typeof startAuthentication>[0]['optionsJSON']}>('/auth/passkeys/options',{kind:'authenticate'});
  const assertion=await startAuthentication({optionsJSON:authentication.data.options});
  await http.post('/auth/passkeys/verify',{response:assertion});
  return 'verified';
 }
 const name=requestName?await requestName():'My passkey';
 await http.post('/auth/passkeys/verify',{response,name});
 return 'created';
}
