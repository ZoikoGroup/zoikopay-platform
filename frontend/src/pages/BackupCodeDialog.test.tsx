import {beforeEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {BackupCodeDialog} from './BackupCodeDialog';
import {http} from '../services/http';
vi.mock('../services/http',()=>({http:{post:vi.fn()}}));
beforeEach(()=>{cleanup();vi.clearAllMocks();HTMLDialogElement.prototype.showModal=vi.fn(function(this:HTMLDialogElement){this.setAttribute('open','');});});
describe('backup code dialog',()=>{
 it('shows a supplied code with explicit save acknowledgement',()=>{const close=vi.fn();const view=render(<BackupCodeDialog code="synthetic-code" onClose={close} onRecovered={vi.fn()}/>);expect(screen.getByRole('dialog',{name:'Save your backup code'})).toBeVisible();expect(screen.getByText('synthetic-code')).toBeVisible();expect(screen.getByRole('button',{name:'Download'})).toBeEnabled();fireEvent.click(screen.getByRole('button',{name:'I have saved my backup code'}));expect(close).toHaveBeenCalledOnce();view.unmount();expect(screen.queryByText('synthetic-code')).toBeNull();});
 it('requires password and code for recovery and reports success only after API confirmation',async()=>{vi.mocked(http.post).mockResolvedValue({data:{recovered:true},meta:{}} as never);const done=vi.fn();render(<BackupCodeDialog onClose={vi.fn()} onRecovered={done}/>);fireEvent.change(screen.getByLabelText('Backup code'),{target:{value:'fictional-code'}});fireEvent.change(screen.getByLabelText('Password'),{target:{value:'test-password'}});fireEvent.click(screen.getByRole('button',{name:'Replace lost passkeys'}));await waitFor(()=>expect(done).toHaveBeenCalledOnce());expect(http.post).toHaveBeenCalledWith('/auth/passkeys/recover',{code:'fictional-code',password:'test-password'});});
 it('does not claim recovery when API fails',async()=>{vi.mocked(http.post).mockRejectedValue(Error('unavailable'));const done=vi.fn();render(<BackupCodeDialog onClose={vi.fn()} onRecovered={done}/>);fireEvent.submit(screen.getByRole('button',{name:'Replace lost passkeys'}).closest('form')!);expect(await screen.findByRole('alert')).toHaveTextContent('Recovery could not be completed');expect(done).not.toHaveBeenCalled();});
});

import {PasskeyFlowDialog} from './PasskeyFlowDialog';
it('requests a device name before saving and shows truthful confirmation',()=>{
 const save=vi.fn(),close=vi.fn();const view=render(<PasskeyFlowDialog stage="name" existing={false} onSave={save} onClose={close}/>);
 fireEvent.change(screen.getByLabelText('Device name'),{target:{value:' My laptop '}});fireEvent.click(screen.getByRole('button',{name:'Save'}));expect(save).toHaveBeenCalledWith('My laptop');
 view.rerender(<PasskeyFlowDialog stage="complete" existing={false} onSave={save} onClose={close}/>);expect(screen.getByRole('dialog',{name:'Passkey added'})).toBeVisible();fireEvent.click(screen.getByRole('button',{name:'Close'}));expect(close).toHaveBeenCalledOnce();
});
it('does not report success while waiting for native verification',()=>{render(<PasskeyFlowDialog stage="waiting" existing={false} onSave={vi.fn()} onClose={vi.fn()}/>);expect(screen.getByRole('status')).toHaveTextContent('Follow the browser prompts');expect(screen.queryByText('Passkey added')).toBeNull();});

it('requires explicit replacement before revealing a new backup code',()=>{const replace=vi.fn(),close=vi.fn();render(<PasskeyFlowDialog stage="replace" existing={true} onSave={vi.fn()} onClose={close} onReplace={replace}/>);expect(replace).not.toHaveBeenCalled();expect(screen.getByRole('dialog',{name:'Save your backup code'})).toHaveTextContent('previous code will stop working');fireEvent.click(screen.getByRole('button',{name:'Create new backup code'}));expect(replace).toHaveBeenCalledOnce();});
