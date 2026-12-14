import {beforeEach,describe,it,expect,vi} from 'vitest';
import {startRegistration,startAuthentication} from '@simplewebauthn/browser';
import {http} from './http';
import {createOrVerifyPasskey} from './passkeys';
vi.mock('@simplewebauthn/browser',()=>({startRegistration:vi.fn(),startAuthentication:vi.fn()}));
vi.mock('./http',()=>({http:{post:vi.fn()}}));
beforeEach(()=>{vi.resetAllMocks();vi.mocked(http.post).mockResolvedValue({data:{options:{}},meta:{}} as never);vi.mocked(startAuthentication).mockResolvedValue({id:'fictional-assertion'} as never);});
describe('duplicate passkey registration recovery',()=>{
 it('verifies an existing passkey with a fresh challenge and backend signature verification',async()=>{vi.mocked(startRegistration).mockRejectedValue(Object.assign(new Error('already registered'),{code:'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED'}));expect(await createOrVerifyPasskey()).toBe('verified');expect(http.post).toHaveBeenCalledWith('/auth/passkeys/options',{kind:'authenticate'});expect(http.post).toHaveBeenCalledWith('/auth/passkeys/verify',{response:{id:'fictional-assertion'}});});
 it('never treats a duplicate message as verified if authentication is cancelled',async()=>{vi.mocked(startRegistration).mockRejectedValue(Object.assign(new Error('duplicate'),{name:'InvalidStateError'}));vi.mocked(startAuthentication).mockRejectedValue(new Error('cancelled'));await expect(createOrVerifyPasskey()).rejects.toThrow('cancelled');expect(http.post).not.toHaveBeenCalledWith('/auth/passkeys/verify',expect.anything());});
 it('does not report success if backend rejects the assertion',async()=>{vi.mocked(startRegistration).mockRejectedValue(Object.assign(new Error('duplicate'),{name:'InvalidStateError'}));vi.mocked(http.post).mockImplementation(async path=>{if(path.endsWith('/verify'))throw Error('signature rejected');return {data:{options:{}},meta:{}} as never;});await expect(createOrVerifyPasskey()).rejects.toThrow('signature rejected');});
 it('preserves normal enrollment',async()=>{vi.mocked(startRegistration).mockResolvedValue({id:'fictional-new-key'} as never);expect(await createOrVerifyPasskey()).toBe('created');expect(startAuthentication).not.toHaveBeenCalled();expect(http.post).toHaveBeenCalledWith('/auth/passkeys/verify',{response:{id:'fictional-new-key'},name:'My passkey'});});
});
