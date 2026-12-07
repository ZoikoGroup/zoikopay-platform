import {createPublicKey,publicEncrypt,constants} from 'node:crypto';
export type CashfreeTwoFactor={mode:'IP_WHITELIST'}|{mode:'PUBLIC_KEY';publicKey:string};
export function validateCashfreeTwoFactor(value:unknown):CashfreeTwoFactor{
 const v=value as Record<string,unknown>;
 if(!v||typeof v!=='object'||Array.isArray(v)||!['IP_WHITELIST','PUBLIC_KEY'].includes(String(v.mode)))throw new Error('cashfree_two_factor_invalid');
 if(v.mode==='IP_WHITELIST'){if(Object.keys(v).some(k=>k!=='mode'))throw new Error('cashfree_two_factor_invalid');return {mode:'IP_WHITELIST'};}
 if(typeof v.publicKey!=='string'||v.publicKey.length>16384||!/^-----BEGIN (RSA )?PUBLIC KEY-----/.test(v.publicKey)||Object.keys(v).some(k=>!['mode','publicKey'].includes(k)))throw new Error('cashfree_public_key_invalid');
 try{const key=createPublicKey(v.publicKey);if(key.asymmetricKeyType!=='rsa'||!key.asymmetricKeyDetails?.modulusLength||key.asymmetricKeyDetails.modulusLength<2048||key.asymmetricKeyDetails.modulusLength>4096)throw new Error('key');}catch{throw new Error('cashfree_public_key_invalid');}
 return {mode:'PUBLIC_KEY',publicKey:v.publicKey};
}
/** Cashfree Secure ID mandates RSA-OAEP/SHA1 for this encrypted 2FA header. */
export function cashfreeAuthHeaders(clientId:string,twoFactor?:CashfreeTwoFactor,now=Date.now()):Record<string,string>{
 if(!twoFactor||twoFactor.mode==='IP_WHITELIST')return {};
 const key=validateCashfreeTwoFactor(twoFactor);if(key.mode!=='PUBLIC_KEY')throw new Error('cashfree_public_key_invalid');
 if(!Number.isFinite(now)||now<0||!clientId||/[\r\n]/.test(clientId))throw new Error('cashfree_auth_context_invalid');
 const payload=Buffer.from(clientId+'.'+Math.floor(now/1000));
 return {'x-cf-signature':publicEncrypt({key:key.publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha1'},payload).toString('base64')};
}
