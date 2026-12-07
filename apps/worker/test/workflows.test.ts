import {beforeEach,describe,it,expect,vi} from 'vitest';
const activities=vi.hoisted(()=>({execute:vi.fn(),inquire:vi.fn(),escalate:vi.fn()}));
vi.mock('@temporalio/workflow',()=>({proxyActivities:()=>activities,sleep:vi.fn(async()=>undefined)}));
import {PaymentOperationWorkflow,RecoveryWorkflow} from '../src/workflows.js';
beforeEach(()=>{vi.resetAllMocks();activities.escalate.mockResolvedValue(undefined);});
describe('sandbox recovery workflow logic',()=>{
 it('re-enters safe execution recovery after an interrupted initial activity',async()=>{activities.execute.mockRejectedValueOnce(new Error('worker interrupted')).mockResolvedValue('SUCCEEDED');expect(await PaymentOperationWorkflow({tenant:'ten_demo',operation:'op_stable'})).toBe('SUCCEEDED');expect(activities.execute).toHaveBeenCalledTimes(2);expect(activities.execute).toHaveBeenLastCalledWith('ten_demo','op_stable');expect(activities.escalate).not.toHaveBeenCalled();});
 it('preserves inquiry after eligibility denial and escalates a bounded unresolved operation',async()=>{activities.execute.mockRejectedValue(new Error('eligibility denied'));activities.inquire.mockResolvedValue('UNKNOWN');expect(await RecoveryWorkflow({tenant:'ten_demo',operation:'op_stable'})).toBe('UNKNOWN');expect(activities.inquire).toHaveBeenCalledTimes(30);expect(activities.escalate).toHaveBeenCalledExactlyOnceWith('ten_demo','op_stable');});
 it('does not continue polling a proven final outcome',async()=>{activities.execute.mockResolvedValue('FAILED');expect(await PaymentOperationWorkflow({tenant:'ten_demo',operation:'op_stable'})).toBe('FAILED');expect(activities.execute).toHaveBeenCalledTimes(1);expect(activities.inquire).not.toHaveBeenCalled();});
});
