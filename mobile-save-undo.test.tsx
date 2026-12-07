// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DescriptionDraft } from "@/lib/description-sync";
const store=vi.hoisted(()=>new Map<string,DescriptionDraft>());
vi.mock("@/lib/description-draft-store",()=>({
  listDrafts:async()=>[...store.values()],listHistory:async()=>[],
  changeDraft:async(key:string,change:(old?:DescriptionDraft)=>DescriptionDraft|undefined)=>{const next=change(store.get(key));if(next)store.set(key,next);return next;},
}));
vi.mock("@/contexts/encryption-context",()=>({useEncryptionContext:()=>({isE2EEEnabled:false,isUnlocked:false})}));
vi.mock("@/lib/api-fetch",()=>({apiFetch:(...args:Parameters<typeof fetch>)=>fetch(...args),togglRetryAt:()=>0}));
vi.mock("@/lib/sync-diagnostics",()=>({recordSyncDiagnostic:vi.fn(),setSyncDiagnosticAccount:vi.fn(),downloadSyncDiagnostics:vi.fn(),draftDiagnostic:()=>({fields:{},texts:{}})}));
vi.mock("@/lib/toast-diagnostics",()=>({recordToastDiagnostic:vi.fn()}));
import { DescriptionDraftsProvider,useDescriptionDrafts } from "@/contexts/description-drafts-context";
import { MobileEntryCard } from "@/components/mobile-entry-card";
import { MobileUndo } from "@/components/mobile-undo";
import { KeyboardShortcutProvider } from "@/components/keyboard-shortcut-provider";
import { clearUndoAction,toast } from "@/lib/toast";
import type { TimeEntry } from "@/types";
const entry:TimeEntry={id:41,description:"Example notes",start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:00:00Z",duration:3600,project_id:null,project_name:"",project_color:"#aaaaaa",tags:[],tag_ids:[]};
const time=vi.fn(),snap=vi.fn();
let remote=entry.description,context:ReturnType<typeof useDescriptionDrafts>;
let host:HTMLDivElement,root:ReturnType<typeof createRoot>;
function Harness(){
  context=useDescriptionDrafts();
  return <><KeyboardShortcutProvider/><MobileUndo/><MobileEntryCard entry={entry} projects={[]} tags={[]} timeZone="UTC" selected={false} selectionMode={false} descriptionLocked={false} onSelect={()=>{}} onDescription={(text,notify,undo)=>{void context!.save(entry.id,entry.description,text,notify,undo,entry.start);}} onTime={time} onTimeSnap={snap} onDuration={()=>{throw Error("Unexpected duration write");}} onProject={()=>{}} onTags={()=>{}} onStart={()=>{}} onStop={()=>{}} onEditing={()=>{}} actions={null} status={null}/></>;
}
async function until(check:()=>void){await vi.waitFor(async()=>{await React.act(async()=>{});check();},{timeout:5000,interval:25});}
beforeEach(()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);vi.stubGlobal("crypto",webcrypto);vi.stubGlobal("BroadcastChannel",undefined);
  vi.stubGlobal("matchMedia",()=>({matches:true,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  localStorage.clear();store.clear();clearUndoAction();remote=entry.description;time.mockClear();snap.mockClear();
  localStorage.setItem("toggl_session_token","invented-session-a");
  Object.defineProperty(navigator,"locks",{configurable:true,value:{request:async(...args:unknown[])=>(args.at(-1) as (lock:object)=>unknown)({})}});
  Object.defineProperty(navigator,"onLine",{configurable:true,value:true});
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
    if(url.endsWith("validate-session-token"))return Response.json({user:{id:17},workspace:{id:31}});
    if(url.endsWith("/description")){const body=JSON.parse(String(init.body));if(!body.reviewOnly)remote=body.local;return Response.json({description:remote});}
    throw Error("Unexpected network operation");
  }));
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await React.act(async()=>root.unmount());host.remove();clearUndoAction();toast.dismiss();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each([false,true])("edits, keyboard-saves and Cmd+Z restores the description after upload=%s without time writes",async uploaded=>{
  await React.act(async()=>root.render(<DescriptionDraftsProvider><Harness/></DescriptionDraftsProvider>));
  await until(()=>expect(context?.account).toBe("17:31"));
  await React.act(async()=>window.dispatchEvent(new Event("deeplog-timeline-ready")));
  const row=host.querySelector<HTMLButtonElement>('[aria-label="Edit entry"]')!;row.focus();
  await React.act(async()=>row.click());
  const input=document.querySelector<HTMLTextAreaElement>('[aria-label="Activity description"]')!;
  await React.act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"Example notesg");input.dispatchEvent(new Event("input",{bubbles:true}));});
  await React.act(async()=>input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",metaKey:true,bubbles:true,cancelable:true})));
  await until(()=>expect(store.get("17:31:41")?.local).toBe("Example notesg"));
  await until(()=>expect(document.querySelector('[aria-label="Undo last change"]')).not.toBeNull());
  if(uploaded)await until(()=>expect(remote).toBe("Example notesg"));
  const undo=new KeyboardEvent("keydown",{key:"z",code:"KeyZ",metaKey:true,bubbles:true,cancelable:true});
  await React.act(async()=>document.body.dispatchEvent(undo));
  expect(undo.defaultPrevented).toBe(true);
  await until(()=>expect(store.get("17:31:41")?.local).toBe(entry.description));
  await until(()=>expect(store.get("17:31:41")?.status).toBe("synced"));
  expect(remote).toBe(entry.description);expect(time).not.toHaveBeenCalled();expect(snap).not.toHaveBeenCalled();
});
