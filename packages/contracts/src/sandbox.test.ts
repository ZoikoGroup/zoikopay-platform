import {describe,it,expect} from 'vitest';
import {providerDescriptor,simulatorDescriptor,testScenarios,testTokens} from './sandbox.js';
describe('own-provider capability and environment registry',()=>{
 it('never resolves the simulator as a live provider',()=>{expect(providerDescriptor('SIM','sandbox')).toEqual(simulatorDescriptor);expect(providerDescriptor('SIM','live')).toBeUndefined();expect(providerDescriptor('unregistered','sandbox')).toBeUndefined();});
 it('does not advertise unimplemented money operations',()=>{expect(simulatorDescriptor.capabilities).toEqual(['automatic_capture','refund','inquire','authentication']);for(const operation of ['manual_capture','payouts','disputes','void'])expect(simulatorDescriptor.capabilities).not.toContain(operation);});
 it('gives every deterministic scenario a unique identity and token',()=>{expect(new Set(testScenarios.map(s=>s.id)).size).toBe(testScenarios.length);expect(new Set(testTokens).size).toBe(testScenarios.length);expect(testScenarios.find(s=>s.id==='provider_unavailable')?.outcome).toBe('FAILED');});
});
