import { useEffect, useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { AppShell } from './AppShell';
import { SessionProvider } from '../hooks/useSession';
import { me } from '../test/fixtures';
vi.mock('./Header',()=>({Header:()=>null,ScopeBar:()=>null}));
vi.mock('./ShellExtras',()=>({DeveloperBar:()=>null,SandboxBanner:()=>null}));
vi.mock('../navigation/Sidebar',()=>({Sidebar:()=>null}));
const originalShow=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal'), originalClose=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close');
afterEach(()=>{vi.restoreAllMocks();for(const [key,value] of [['showModal',originalShow],['close',originalClose]] as const){if(value)Object.defineProperty(HTMLDialogElement.prototype,key,value);else Reflect.deleteProperty(HTMLDialogElement.prototype,key);}});
function DeferredRegistration(){const [ready,setReady]=useState(false);useEffect(()=>{const timer=setTimeout(()=>setReady(true),0);return()=>clearTimeout(timer);},[]);return ready?<div><img alt="Zoiko Pay" src="/brand/logo.svg"/><h1>Business registration</h1><button>Continue registration</button></div>:<p>Loading registration</p>;}
it('focuses a late-loading dialog heading without a skip link covering the logo',async()=>{
 Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:vi.fn(function(this:HTMLDialogElement){this.open=true;})});
 Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:vi.fn(function(this:HTMLDialogElement){this.open=false;})});
 const router=createMemoryRouter([{path:'/merchants',element:<AppShell/>,children:[{index:true,element:<DeferredRegistration/>}]}],{initialEntries:['/merchants?screen=ZP-BRW-002']});
 const view=render(<SessionProvider initial={{status:'ready',me:me(['area.merchants'],{personas:['MOWN']})}}><RouterProvider router={router}/></SessionProvider>);
 const dialog=await screen.findByRole('dialog',{name:'Business onboarding'});
 const heading=await screen.findByRole('heading',{name:'Business registration'});
 await waitFor(()=>expect(heading).toHaveFocus());
 expect(heading).toHaveAttribute('tabindex','-1');expect(dialog.querySelector('.skip-link')).toBeNull();
 expect(screen.getByRole('button',{name:'Continue registration'})).toBeEnabled();
 expect(document.body.style.overflow).toBe('hidden');view.unmount();expect(document.body.style.overflow).not.toBe('hidden');
});
