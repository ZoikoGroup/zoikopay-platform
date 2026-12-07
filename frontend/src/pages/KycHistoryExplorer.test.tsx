import {render,screen,fireEvent} from '@testing-library/react';
import {it,expect,vi} from 'vitest';
import {KycHistoryExplorer} from './KycHistoryExplorer';
import {engine} from '../services/engine';
vi.mock('../services/engine',()=>({engine:{get:vi.fn()}}));
it('loads filtered history and appends older events using the server cursor',async()=>{
 vi.mocked(engine.get).mockResolvedValueOnce({data:{items:[{id:'1',action:'review.claim',actor:'reviewer',at:'2026-12-02T00:00:00Z',application_version:5,detail:{reason:'Masked note'}}],next_cursor:'safe_cursor'},meta:{}} as never).mockResolvedValueOnce({data:{items:[{id:'2',action:'application.created',actor:'maker',at:'2026-12-01T00:00:00Z',application_version:1,detail:{}}],next_cursor:null},meta:{}} as never);
 render(<KycHistoryExplorer applicationId="ka_test" canViewInternal/>);fireEvent.click(screen.getByText(/Search complete/));fireEvent.change(screen.getByLabelText('History category'),{target:{value:'decisions'}});fireEvent.change(screen.getByLabelText('Search history'),{target:{value:'review'}});fireEvent.click(screen.getByRole('button',{name:'Search history'}));expect(await screen.findByText('review.claim')).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Load older events'}));expect(await screen.findByText('application.created')).toBeInTheDocument();expect(engine.get).toHaveBeenLastCalledWith(expect.stringContaining('category=decisions&q=review&cursor=safe_cursor'));
});

it('hides private notes and attempt diagnostics from merchant history while retaining public decisions',async()=>{
 vi.mocked(engine.get).mockResolvedValue({data:{items:[{id:'private',action:'review.note',detail:{reason:'PRIVATE_INVESTIGATION'}},{id:'public',action:'review.request_information',actor:'reviewer',at:'2026-12-02T00:00:00Z',application_version:5,detail:{reason:'PRIVATE_INVESTIGATION',correction_document_ids:['kd_pan']}}],next_cursor:null},meta:{}} as never);
 render(<KycHistoryExplorer applicationId="ka_test"/>);
 expect(screen.queryByRole('option',{name:'Verification attempts'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Search history'}));
 expect(await screen.findByText('review.request_information')).toBeInTheDocument();
 expect(screen.queryByText('review.note')).toBeNull();expect(screen.queryByText('PRIVATE_INVESTIGATION')).toBeNull();
 expect(screen.getByText(/Please update the requested information/)).toBeInTheDocument();
});
