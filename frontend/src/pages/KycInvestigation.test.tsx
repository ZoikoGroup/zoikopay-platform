import {it,expect,vi} from 'vitest';import {render,screen,fireEvent,waitFor} from '@testing-library/react';import {KycInvestigation} from './KycInvestigation';import {engine} from '../services/engine';
vi.mock('../services/engine',()=>({engine:{get:vi.fn(),command:vi.fn()}}));
it('records a versioned proposal and explicitly preserves payment holds',async()=>{
 vi.mocked(engine.get).mockResolvedValue({data:{items:[{id:'case_test',version:3,status:'ASSIGNED',owner:'reviewer',context:{application_version:5}}],history:[]},meta:{}} as never);vi.mocked(engine.command).mockResolvedValue({data:{payment_hold_released:false},meta:{}} as never);
 render(<KycInvestigation applicationId="ka_test" applicationVersion={5}/>);await screen.findByText(/case_test/);const propose=screen.getByRole('button',{name:'propose'});expect(propose).toBeDisabled();fireEvent.change(screen.getByLabelText('Investigation reason'),{target:{value:'Fictional related identity requires independent review'}});fireEvent.change(screen.getByLabelText('Proposed disposition'),{target:{value:'RELATED_LEGITIMATE_IDENTITY'}});fireEvent.click(propose);
 await waitFor(()=>expect(engine.command).toHaveBeenCalledWith('POST','/v1/merchant_applications/ka_test/investigations',{action:'propose',reason:'Fictional related identity requires independent review',version:3,disposition:'RELATED_LEGITIMATE_IDENTITY'},expect.any(String)));
 expect(screen.getByText(/never converts verification into Passed/)).toBeInTheDocument();
});

it('loads older investigation events with the server cursor and retains the current page',async()=>{
 const row={id:'case_test',version:3,status:'ASSIGNED',owner:'reviewer',context:{application_version:5}};
 vi.mocked(engine.get).mockResolvedValueOnce({data:{items:[row],history:[{id:'new',action:'propose',actor:'reviewer',at:'2026-12-03T01:00:00Z',detail:{reason:'Newer fictional proposal'}}],next_cursor:'cursor_safe'},meta:{}} as never).mockResolvedValueOnce({data:{items:[row],history:[{id:'old',action:'open',actor:'reviewer',at:'2026-12-03T00:00:00Z',detail:{reason:'Older fictional opening'}}],next_cursor:null},meta:{}} as never);
 render(<KycInvestigation applicationId="ka_test" applicationVersion={5}/>);fireEvent.click(await screen.findByRole('button',{name:'Load older investigation events'}));await screen.findByText('Older fictional opening',{exact:false});expect(screen.getByText('Newer fictional proposal',{exact:false})).toBeInTheDocument();expect(engine.get).toHaveBeenLastCalledWith('/v1/merchant_applications/ka_test/investigations?cursor=cursor_safe');
});
