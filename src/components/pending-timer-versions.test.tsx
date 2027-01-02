// @vitest-environment jsdom
import { LocalSavesContext } from "@/contexts/sync-activity-context";
import { useLocalSaves } from "@/hooks/use-local-saves";
import { SyncActivityContext } from "@/contexts/sync-activity-context";
import { SyncStatusBadge } from "./sync-status-badge";
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {PendingTimerVersions} from "./pending-timer-versions";
import {acknowledgeEntries,captureProtection,localProtections,putProtection,resolveLocal,selectBaselineAccount} from "@/lib/device-sync/local";
import {entryVersion,sharedMetadata,type ProtectedVersion} from "@/lib/device-sync/model";
import {publishSaveFeedback,entrySaveFeedback,setSaveFeedbackScope} from "@/lib/save-feedback";
vi.mock("@/contexts/encryption-context",()=>({useEncryptionContext:()=>({getSessionKey:()=>null,isUnlocked:false})}));
const api=vi.hoisted(()=>vi.fn());vi.mock("@/lib/api-fetch",()=>({apiFetch:api}));
const saved=entryVersion({id:41,description:"Saved activity",start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:00:00Z",duration:3600});
const value={...saved,description:"Local activity"};
const current={...saved,id:90,stop:null,duration:-1,description:"Current activity"};
let namespace="toggl:17:31";
let root:Root,node:HTMLDivElement;
beforeEach(()=>{namespace="toggl:17:31";Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});node=document.createElement("div");document.body.append(node);root=createRoot(node);api.mockReset();api.mockImplementation(async(url,init)=>Response.json(init?.method?value:url.endsWith("/current")?{entry:current}:saved));});
afterEach(async()=>{await act(async()=>root.unmount());node.remove();localStorage.clear();selectBaselineAccount(crypto.randomUUID());setSaveFeedbackScope(crypto.randomUUID());});
function state(){return {account:"17:31",versions:[] as ProtectedVersion[],remoteVersions:[] as ProtectedVersion[],claim:vi.fn(async(row:ProtectedVersion)=>row),resolveRemote:vi.fn(async()=>{}),remote:[] as ReturnType<typeof sharedMetadata>[],waitingFor:0,error:"",busy:false,device:"",checking:false,checkSync:vi.fn(async()=>{}),resolve:vi.fn(async(row:ProtectedVersion)=>resolveLocal(namespace,row)),discardSaved:vi.fn(async(id:string)=>{const row=localProtections(namespace).find(row=>row.id===id);if(row)resolveLocal(namespace,row);})};}
function draft(local=value,base:typeof saved|null=saved){return captureProtection(namespace,local.id,local,base);}
async function mount(rows=[draft()],table=true,apply?:React.ComponentProps<typeof PendingTimerVersions>["onApply"]){
 const sync=state();sync.versions=rows;sync.device=rows[0]?.device??"";
 const refresh=vi.fn();
 const render=()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onApply={apply} onRestored={refresh} timeZone="UTC">{renderRow=>table?<table><tbody>{sync.versions.map(row=><React.Fragment key={row.id}>{renderRow(row,{fullscreen:false})}</React.Fragment>)}</tbody></table>:<section>{sync.versions.map(row=><React.Fragment key={row.id}>{renderRow(row)}</React.Fragment>)}</section>}</PendingTimerVersions>);
 await act(async()=>render());return {sync,refresh,render};
}
const desktop=()=>[...node.querySelectorAll<HTMLTableRowElement>('[data-desktop-pending-timer-row]')];
async function choose(index=0){const button=desktop()[index].querySelector<HTMLButtonElement>('button')!;expect(button.disabled).toBe(false);await act(async()=>button.click());}
const writes=()=>api.mock.calls.filter(([,init])=>init?.method);
it("keeps a successful choice hidden through metadata changes and stale shared echoes",async()=>{
 const row=draft(),other={...row,id:crypto.randomUUID(),value:{...value,description:"Competing alternative"}};
 putProtection(namespace,other);let echo:ProtectedVersion|undefined;
 api.mockImplementation(async(url,init)=>{
  if(init?.method){
   const id=new Headers(init.headers).get("x-deeplog-protection-id");
   // The real save acknowledgement advances protection metadata without an edit.
   selectBaselineAccount(namespace);acknowledgeEntries([value]);
   echo=localProtections(namespace).find(item=>item.id===id)!;
   return Response.json(value);
  }
  return Response.json(url.endsWith("/current")?{entry:current}:saved);
 });
 const {sync}=await mount([row,other],true,()=>({rollback:()=>{},commit:()=>{}}));
 await choose();
 expect(desktop()).toHaveLength(0);
 expect(localProtections(namespace).some(copy=>copy.id===other.id&&copy.state==="active")).toBe(false);
 // Local settlement has completed, but the shared snapshot is one poll behind.
 sync.versions=[];sync.remoteVersions=[echo!];
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onApply={()=>({rollback:()=>{},commit:()=>{}})} onRestored={()=>{}}>{render=><table><tbody>{sync.remoteVersions.map(row=><React.Fragment key={row.id}>{render(row,{fullscreen:false})}</React.Fragment>)}</tbody></table>}</PendingTimerVersions>));
 expect(desktop()).toHaveLength(0);
 // A genuine later edit must still appear, even beside the hidden stale copy.
 const edited={...echo!,id:crypto.randomUUID(),value:{...value,description:"A genuinely new edit"}};
 sync.remoteVersions=[echo!,edited];
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>{render=><table><tbody>{sync.remoteVersions.map(row=><React.Fragment key={row.id}>{render(row,{fullscreen:false})}</React.Fragment>)}</tbody></table>}</PendingTimerVersions>));
 expect(desktop().some(row=>row.textContent?.includes("A genuinely new edit"))).toBe(true);
 expect(node.querySelectorAll('[data-conflict-group-heading]')).toHaveLength(1);
});
it.each([0,1,2])("keeps conflict choice %i after a failed timer creation",async(index)=>{
 const {entryMutations}=await import("@/lib/entry-mutations");
 const tempId=-700-index;
 const local={...value,id:tempId,stop:null,duration:-1};
 const stopped={...saved,description:"Stopped alternative",stop:"2026-01-01T10:30:00Z",duration:1800};
 const rows=[draft(local,null),draft(stopped)];
 await expect(entryMutations.run([tempId],async()=>{throw new DOMException("signal timed out","TimeoutError");},{kind:"start",creates:[tempId]})).rejects.toThrow("signal timed out");
 api.mockImplementation(async(url,init)=>Response.json(init?.method?url.endsWith("/reconcile")?{createdEntry:{...local,id:700+index}}:stopped:url.endsWith("/current")?{entry:{...current,id:41}}:saved));
 const {sync}=await mount(rows);
 expect(desktop()).toHaveLength(4);
 const label=["Local activity","Stopped alternative","Current activity"][index];
 await choose(desktop().findIndex(row=>row.textContent?.includes(label)));
 expect(node.textContent).not.toContain("dependent action was not sent");
 expect(desktop()).toHaveLength(2);
 expect(writes()).toHaveLength(index===2?0:1);
 expect(api.mock.calls.filter(([url,init])=>!init?.method&&url.endsWith("/current")).length).toBeGreaterThanOrEqual(index===1?1:2);
 expect(sync.resolve).not.toHaveBeenCalledWith(rows[index===1?0:1]);
 if(index===0){
  expect(writes()[0][0]).toBe("/api/time-entries/reconcile");
  await expect(entryMutations.run([tempId],async()=>"editable")).resolves.toBe("editable");
 }else{
  // Choosing another version does not invent the discarded timer's identity.
  await expect(entryMutations.run([tempId],async()=>"phantom")).rejects.toThrow("dependent action was not sent");
 }
});
it.each([["toggl","invented-session"], ["deeplog","deeplog-storage"]])("authenticates saved and current timer comparisons for %s",async(backend,token)=>{
 localStorage.setItem("toggl_session_token",token);
 const local={...value,stop:null,duration:-1};
 api.mockImplementation(async(url,init)=>{
  if(new Headers(init?.headers).get("x-toggl-session-token")!==token)return Response.json({error:"Missing session credential"},{status:503});
  return Response.json(init?.method?{createdEntry:local}:url.endsWith("/current")?{entry:current}:saved);
 });
 await mount([draft(local)]);
 expect(node.textContent).not.toContain("Missing session credential");
 expect(desktop()[1].textContent).toContain("Current activity");
 await choose();
 expect(writes()).toHaveLength(1);
 for(const url of ["/api/time-entries/41","/api/time-entries/current"]){
  const reads=api.mock.calls.filter(([input])=>input===url);
  expect(reads).toHaveLength(2);
  for(const [,init] of reads){
   expect(new Headers(init.headers).get("x-deeplog-backend")).toBe(backend);
   expect(init.cache).toBe("no-store");
  }
 }
});
it("authenticates private uncertain creation checks before inspecting and restoring the saved entry",async()=>{
 namespace="deeplog:17:31";const token="deeplog-storage";localStorage.setItem("toggl_session_token",token);
 const row={...draft({...value,id:-41},null),dispatched:true,creationUncertain:true,createRequestId:crypto.randomUUID()};putProtection(namespace,row);
 api.mockImplementation(async(url,init)=>{
  if(new Headers(init?.headers).get("x-toggl-session-token")!==token)return Response.json({error:"Missing session credential"},{status:503});
  return Response.json(init?.method?value:url.includes("/requests?")?{entry:saved}:saved);
 });
 await mount([row]);expect(node.textContent).not.toContain("Missing session credential");await choose();
 expect(writes()).toHaveLength(1);
 expect(writes()[0][0]).toBe("/api/time-entries/41");
 expect(api.mock.calls.filter(([url])=>url.includes("/requests?"))).toHaveLength(2);
});
it("shows the actual saved and pending entries together with one quiet outline",async()=>{
 await mount();expect(desktop()).toHaveLength(2);expect(desktop()[0].textContent).toContain("Local activity");expect(desktop()[1].textContent).toContain("Saved activity");
 expect(node.querySelector("[data-conflict-group-heading]")?.getAttribute("data-conflict-edge")).toBe("first");expect(desktop()[1].dataset.conflictEdge).toBe("last");
 expect(node.textContent).not.toMatch(/Use this row|Discard this row|Compare versions|Save details/);
 expect(desktop().every(row=>row.querySelector('button')?.getAttribute('aria-label')==="Keep this entry")).toBe(true);
 expect(node.querySelector('[role="dialog"]')).toBeNull();
});
it.each([false,true])("aligns full entries with all nine header columns (fullscreen %s)",async fullscreen=>{
 const {sync}=await mount();await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} timeZone="UTC" onRestored={()=>{}}>{render=><table><tbody>{render(sync.versions[0],{fullscreen})}</tbody></table>}</PendingTimerVersions>));
 for(const row of desktop()){expect(row.cells).toHaveLength(9);expect(row.cells[2].textContent).toBe("2026-01-01");expect(row.cells[fullscreen?4:3].textContent).toContain("activity");expect(row.cells[7].textContent).toBe("01:00:00");}
});
it("shows both choices immediately on mobile with touch and keyboard actions",async()=>{
 await mount(undefined,false);const group=node.querySelector('[data-entry-conflict-group]')!;
 expect(group.getAttribute('aria-label')).toBe("Conflicting time entries");expect(group.querySelectorAll('[data-conflict-candidate]')).toHaveLength(2);
 expect(group.querySelectorAll('button[aria-label="Keep this entry"]')).toHaveLength(2);
});
it("saves the selected pending entry and clears its obsolete warning",async()=>{
 const row=draft();await act(async()=>publishSaveFeedback({entryId:41,phase:"conflict",code:"DEEPLOG_PROTECTION_RELEASED",message:"Internal warning"}));
 const {sync}=await mount([row]);await choose();expect(writes()).toHaveLength(1);expect(writes()[0][1].method).toBe("PATCH");expect(JSON.parse(writes()[0][1].body).description).toBe(value.description);expect(sync.discardSaved).toHaveBeenCalledOnce();expect(entrySaveFeedback(41)).toBeNull();
});
it("keeps the saved entry in one click without rewriting it",async()=>{
 const row=draft(),{sync}=await mount([row]);await choose(1);expect(writes()).toHaveLength(0);expect(sync.resolve).toHaveBeenCalledWith(row);expect(desktop()).toHaveLength(0);
});
it("places three competing copies in one group and settles all after choosing",async()=>{
 const first=draft(),second={...first,id:crypto.randomUUID(),writer:crypto.randomUUID(),value:{...value,description:"Second choice"}},third={...first,id:crypto.randomUUID(),writer:crypto.randomUUID(),value:{...value,description:"Third choice"}};putProtection(namespace,second);putProtection(namespace,third);
 const {sync}=await mount([first,second,third]);expect(desktop()).toHaveLength(4);await choose();expect(writes()).toHaveLength(1);expect(sync.resolve).toHaveBeenCalledTimes(2);expect([first,second,third].every(row=>localProtections(namespace).find(copy=>copy.id===row.id)?.state==="resolved")).toBe(true);
});
it("settles every competing copy when the saved entry is chosen",async()=>{
 const first=draft(),second={...first,id:crypto.randomUUID(),writer:crypto.randomUUID(),value:{...value,description:"Second choice"}};putProtection(namespace,second);
 const {sync}=await mount([first,second]);await choose(2);expect(sync.resolve).toHaveBeenCalledTimes(2);expect(writes()).toHaveLength(0);
});
it("preserves completed entry boundaries when choosing a pending entry",async()=>{
 await mount();await choose();expect(JSON.parse(writes()[0][1].body)).toMatchObject({start:value.start,stop:value.stop,duration:3600});
});
it("shows competing running timers together and preserves the explicit selection boundary",async()=>{
 const local={...value,id:-41,stop:null,duration:-1};api.mockImplementation(async(url,init)=>Response.json(init?.method?{createdEntry:{...local,id:43},stoppedEntry:{...current,stop:"2026-01-01T12:00:00Z"}}:url.endsWith("/current")?{entry:current}:saved));
 await mount([draft(local,null)]);expect(desktop()[1].textContent).toContain("Current activity");await choose();
 expect(writes()[0][0]).toBe("/api/time-entries/reconcile");expect(JSON.parse(writes()[0][1].body)).toMatchObject({entry_id:null,start:local.start,stop:null,_deeplog_current:{id:90,start:current.start,stop:null}});
});
it("auto-clears an already saved copy without presenting a conflict",async()=>{
 const row=draft(saved);const {sync}=await mount([row]);expect(sync.resolve).toHaveBeenCalledWith(row);expect(desktop()).toHaveLength(0);expect(writes()).toHaveLength(0);
});
it("refreshes changed choices instead of overwriting an unseen edit",async()=>{
 await mount();const newer={...saved,description:"Newer saved activity"};api.mockImplementation(async()=>Response.json(newer));await choose();
 expect(writes()).toHaveLength(0);expect(node.textContent).toContain("choose again");expect(desktop().some(row=>row.textContent?.includes(newer.description))).toBe(true);
});
it.each([409,503])("retains local contents and restores choices after an HTTP %i rejection",async status=>{
 const row=draft();await mount([row]);api.mockImplementation(async(_url,init)=>Response.json(init?.method?{error:"Save rejected"}:saved,init?.method?{status}:undefined));await choose();
 expect(localProtections(namespace).some(row=>row.state==="active"&&row.value?.description===value.description)).toBe(true);expect(node.textContent).toContain("Save rejected");expect(desktop()[0].querySelector('button')?.disabled).toBe(false);
});
it.each([204,502])("retains pending contents after an unreadable HTTP %i save",async status=>{
 await mount();api.mockImplementation(async(_url,init)=>init?.method?new Response(status===204?null:"<html>Error</html>",{status}):Response.json(saved));await choose();
 expect(node.textContent).toContain(`HTTP ${status}`);expect(localProtections(namespace).some(row=>row.state==="active"&&row.value?.description===value.description)).toBe(true);
});
it.each([404,503])("does not recreate an entry after an unverified HTTP %i read",async status=>{
 api.mockResolvedValue(Response.json({error:"Read unavailable"},{status}));await mount();expect(desktop()[0].querySelector('button')?.disabled).toBe(true);expect(writes()).toHaveLength(0);expect(node.textContent).toContain("Read unavailable");
});
it("recovers a confirmed deleted saved entry only by explicit choice",async()=>{
 api.mockImplementation(async(_url,init)=>init?.method?Response.json({...value,id:43}):Response.json({code:"DEEPLOG_ENTRY_MISSING",error:"Deleted"},{status:404}));await mount();expect(writes()).toHaveLength(0);await choose();expect(writes()[0][0]).toBe("/api/time-entries");expect(JSON.parse(writes()[0][1].body).id).toBeLessThan(0);
});
it("verifies an uncertain private creation before showing the choices and never duplicates it",async()=>{
 namespace="deeplog:17:31";localStorage.setItem("toggl_session_token","deeplog-storage");
 const row={...draft({...value,id:-41},null),dispatched:true,creationUncertain:true,createRequestId:crypto.randomUUID()};putProtection(namespace,row);
 api.mockImplementation(async(url,init)=>Response.json(init?.method?{...value,id:41}:url.includes('/requests?')?{entry:saved}:saved));await mount([row]);expect(api.mock.calls[0][0]).toContain('/requests?');await choose();expect(writes()[0][0]).toBe('/api/time-entries/41');expect(writes()[0][1].method).toBe('PATCH');
});
it("shows an optimistic choice immediately and rolls it back after a failed save",async()=>{
 const rollback=vi.fn(),commit=vi.fn(),apply=vi.fn(()=>({rollback,commit}));await mount(undefined,true,apply);let finish!:(r:Response)=>void;
 api.mockImplementation(async(_url,init)=>init?.method?new Promise<Response>(resolve=>{finish=resolve;}):Response.json(saved));await choose();expect(apply).toHaveBeenCalledOnce();expect(desktop()).toHaveLength(0);
 await act(async()=>finish(Response.json({error:"Save rejected"},{status:503})));expect(rollback).toHaveBeenCalledOnce();expect(commit).not.toHaveBeenCalled();expect(desktop()).toHaveLength(2);
});
it("does not erase a newer local edit made while a choice is saving",async()=>{
 const original=draft();const {sync,render}=await mount([original]);let finish!:(r:Response)=>void;
 api.mockImplementation(async(_url,init)=>init?.method?new Promise<Response>(resolve=>{finish=resolve;}):Response.json(saved));await choose();const newer=captureProtection(namespace,41,{...value,description:"A later edit"},saved);
 await act(async()=>finish(Response.json(value)));expect(localProtections(namespace).find(row=>row.id===newer.id)).toMatchObject({state:"active",value:{description:"A later edit"}});
 sync.versions=localProtections(namespace).filter(row=>row.state==="active");await act(async()=>render());expect(desktop().some(row=>row.textContent?.includes("A later edit"))).toBe(true);
});
it("queues the choice behind an overlapping mutation and preserves its verified baseline",async()=>{
 const {entryMutations}=await import('@/lib/entry-mutations');await mount();let release!:()=>void;
 const earlier=entryMutations.run([41],()=>new Promise<void>(resolve=>{release=resolve;}));api.mockClear();await choose();expect(writes()).toHaveLength(0);
 await act(async()=>{release();await earlier;});expect(writes()).toHaveLength(1);expect(JSON.parse(writes()[0][1].body)._deeplog_expected.description).toBe(saved.description);
});
it("keeps unrelated completed entries out of the same conflict group",async()=>{
 const first=draft(),second=draft({...value,id:42,description:"Unrelated change"},{...saved,id:42});api.mockImplementation(async(url,init)=>{const id=Number(url.split('/').at(-1));return Response.json(init?.method?{...value,id}:{...saved,id});});
 await mount([first,second]);expect(desktop()).toHaveLength(4);expect(desktop().map(row=>row.dataset.conflictEdge)).toEqual([undefined,"last",undefined,"last"]);
});
it("claims all reviewed remote alternatives before saving and leaves their contents recoverable on failure",async()=>{
 const local=draft(),remote={...local,id:crypto.randomUUID(),updatedAt:local.updatedAt+1,device:crypto.randomUUID(),value:{...value,description:"Other device change"}};
 const sync=state();sync.versions=[local];sync.remoteVersions=[remote];sync.device=local.device;
 sync.claim.mockImplementation(async row=>{const claimed={...row,id:crypto.randomUUID(),device:local.device};putProtection(namespace,claimed);return claimed;});
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>{render=><table><tbody>{render(local,{fullscreen:false})}</tbody></table>}</PendingTimerVersions>));
 api.mockImplementation(async(_url,init)=>Response.json(init?.method?{error:"Save rejected"}:saved,init?.method?{status:503}:undefined));await choose();
 expect(sync.claim).toHaveBeenCalledWith(remote);expect(sync.resolveRemote).not.toHaveBeenCalled();expect(localProtections(namespace).some(row=>row.state==="active"&&row.value?.description===remote.value.description)).toBe(true);
});
it("allows the saved entry to settle remote alternatives without claiming or rewriting them",async()=>{
 const foreign={...draft(),device:crypto.randomUUID()},sync=state();sync.remoteVersions=[foreign];
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>{render=><table><tbody>{render(foreign,{fullscreen:false})}</tbody></table>}</PendingTimerVersions>));
 await choose(1);expect(sync.resolveRemote).toHaveBeenCalledWith(foreign);expect(sync.claim).not.toHaveBeenCalled();expect(writes()).toHaveLength(0);
});

it("keeps starts and pending stops independently recoverable",async()=>{
 const stopping=draft({...value,id:90},current);
 const first={...draft({...value,id:-41,stop:null,duration:-1,start:"2026-01-01T11:05:01Z"},null),runningBase:current};
 const second={...draft({...value,id:-42,stop:null,duration:-1,start:"2026-01-01T11:05:03Z"},null),runningBase:current};
 putProtection(namespace,first);putProtection(namespace,second);
 api.mockImplementation(async url=>Response.json(url.endsWith("/current")?{entry:current}:current));
 await mount([stopping,first,second]);
 expect(node.querySelectorAll('[data-conflict-group-heading]')).toHaveLength(3);
 expect(desktop()).toHaveLength(6);
 await choose(1);
 expect(desktop()).toHaveLength(4);
 expect(localProtections(namespace).filter(copy=>copy.entryId<0&&copy.state==="active")).toHaveLength(2);
 expect(node.textContent).not.toContain("Pending change");
});
it("combines identical pending copies into a single visible choice without deleting their journals",async()=>{
 const first=draft(),second={...first,id:crypto.randomUUID(),writer:crypto.randomUUID()};putProtection(namespace,second);
 await mount([first,second]);expect(desktop()).toHaveLength(2);
 expect(localProtections(namespace).filter(row=>row.state==="active")).toHaveLength(2);
});
it("does not put a lone unsaved entry inside a conflict outline",async()=>{
 await mount([draft({...value,id:-41},null)]);
 expect(node.querySelector('[data-conflict-group-heading]')).toBeNull();
 expect(desktop()[0].className).not.toContain("conflict-entry");
 expect(desktop()[0].querySelector('button')?.getAttribute('aria-label')).toBe("Save entry");
});

it.each([["pending","success"],["pending","failure"],["saved","success"],["saved","failure"]] as const)("keeps the chosen %s entry stable through %s while the journal forks",async(choice,outcome)=>{
 const {timerHistoryRows}=await import("@/lib/device-sync/history");
 const {previewRecovery,recoveredEntry}=await import("@/lib/device-sync/recovery-preview");
 const originalCurrent=recoveredEntry(current);
 const local={...value,id:-41,description:"Chosen activity",stop:null,duration:-1};
 const first={...draft(local,null),runningBase:current,createRequestId:crypto.randomUUID()};
 const second={...first,id:crypto.randomUUID(),value:{...local,description:"Other activity"}};
 putProtection(namespace,first);putProtection(namespace,second);
 const sync=state();sync.device=first.device;
 api.mockImplementation(async url=>Response.json(url.endsWith("/current")?{entry:current}:current));
 function Harness(){
  const [entries,setEntries]=React.useState([originalCurrent,recoveredEntry(first.value!)]);
  const [live,setLive]=React.useState(new Map<number,string>());
  const [,redraw]=React.useReducer(n=>n+1,0);
  React.useEffect(()=>{const changed=()=>redraw();window.addEventListener("deeplog-protections-dirty",changed);return()=>window.removeEventListener("deeplog-protections-dirty",changed);},[]);
  sync.versions=localProtections(namespace).filter(row=>row.state==="active");
  sync.resolve.mockImplementation(async row=>{resolveLocal(namespace,row);if(row.entryId<0)setEntries(previous=>previous.filter(entry=>entry.id!==row.entryId));});
  return <PendingTimerVersions sync={sync} liveIds={live} loadedEntries={entries} onRestored={()=>{}} onApply={(row,at,kind)=>{
   const before=entries;
   setEntries(previewRecovery(entries,[{at,stopCurrent:kind!=="saved",entry:recoveredEntry(row.value!)}]));
   setLive(new Map([[row.entryId,"syncing"]]));
   return {rollback:()=>{setEntries(before);setLive(new Map());},commit:(confirmed,stopped)=>{
    setEntries(previous=>previous.map(entry=>entry.id===row.entryId&&confirmed?{...recoveredEntry(confirmed),tempId:row.entryId}:entry.id===stopped?.id?recoveredEntry(stopped):entry));setLive(new Map());
   }};
  }}>{(render,versions,hiddenEntries)=><table><tbody>{timerHistoryRows(entries,versions,live,sync.device,hiddenEntries).map(item=>item.kind==="local"?<React.Fragment key={item.version.id}>{render(item.version,{fullscreen:false})}</React.Fragment>:<tr key={item.entry.tempId??item.entry.id} data-ordinary-entry={item.entry.id}><td>{item.entry.description}</td></tr>)}</tbody></table>}</PendingTimerVersions>;
 }
 await act(async()=>root.render(<Harness/>));
 expect(node.querySelectorAll('[data-conflict-group-heading]')).toHaveLength(1);
 let finish!:(response:Response)=>void;let heldUrl="";
 if(choice==="pending"){
  api.mockImplementation(async(url,init)=>init?.method?new Promise<Response>(resolve=>{finish=resolve;}):Response.json(url.endsWith("/current")?{entry:current}:current));
  const selected=desktop().find(row=>row.textContent?.includes("Chosen activity"))!;
  await act(async()=>selected.querySelector<HTMLButtonElement>('button')!.click());
 }else{
  let held=false;
  api.mockImplementation(async url=>{if(!held){held=true;heldUrl=url;return new Promise<Response>(resolve=>{finish=resolve;});}return Response.json(url.endsWith("/current")?{entry:current}:current);});
  await choose(desktop().length-1);
 }
 expect(node.querySelector('[data-conflict-group-heading]')).toBeNull();
 expect(node.querySelector('[data-desktop-pending-timer-row]')).toBeNull();
 expect(node.textContent).not.toContain("Loading entries");expect(node.textContent).not.toContain("Other activity");
 const selectedId=choice==="pending"?first.entryId:current.id;
 const selected=node.querySelector(`[data-ordinary-entry="${selectedId}"]`);
 expect(selected).not.toBeNull();
 if(outcome==="failure"){
  await act(async()=>finish(Response.json({error:"Could not save choice"},{status:503})));
  expect(node.querySelectorAll('[data-conflict-group-heading]')).toHaveLength(choice==="pending"?2:1);
  expect(node.textContent).not.toContain("Loading entries");expect(node.textContent).toContain("Could not save choice");
 }else{
  const response=choice==="pending"?{createdEntry:{...local,id:143},stoppedEntry:{...current,stop:new Date().toISOString()}}:heldUrl.endsWith("/current")?{entry:current}:current;
  await act(async()=>finish(Response.json(response)));
  expect(node.querySelector('[data-conflict-group-heading]')).toBeNull();
  expect(node.querySelector('[data-desktop-pending-timer-row]')).toBeNull();
  expect(node.querySelector(`[data-ordinary-entry="${choice==="pending"?143:current.id}"]`)).toBe(selected);
  expect(node.textContent).not.toContain("Loading entries");expect(node.textContent).not.toContain("Other activity");
 }
});

it("lets a session-key user keep the current Toggl timer without private receipts",async()=>{
 localStorage.setItem("toggl_session_token","invented-session");
 const row={...draft({...value,id:-41,stop:null,duration:-1},null),dispatched:true,creationUncertain:true,createRequestId:crypto.randomUUID()};putProtection(namespace,row);
 const {sync}=await mount([row]);
 expect(node.textContent).not.toContain("requires DeepLog storage");
 expect(api.mock.calls.some(([url])=>url.includes("/requests?"))).toBe(false);
 expect(desktop()).toHaveLength(2);await choose(1);
 expect(writes()).toHaveLength(0);expect(sync.resolve).toHaveBeenCalled();
});
it("requires explicit confirmation to recreate an uncertain Toggl timer and permits canceling",async()=>{
 localStorage.setItem("toggl_session_token","invented-session");
 const row={...draft({...value,id:-41,stop:null,duration:-1},null),dispatched:true,creationUncertain:true,createRequestId:crypto.randomUUID()};putProtection(namespace,row);
 api.mockImplementation(async(url,init)=>Response.json(init?.method?{createdEntry:{...value,id:43,stop:null,duration:-1},stoppedEntry:current}:url.endsWith("/current")?{entry:current}:saved));
 await mount([row]);await choose();
 expect(writes()).toHaveLength(0);expect(document.body.textContent).toContain("may duplicate that earlier save");
 await act(async()=>[...document.querySelectorAll('button')].find(button=>button.textContent==="Cancel")!.click());
 expect(writes()).toHaveLength(0);expect(localProtections(namespace).find(copy=>copy.id===row.id)?.state).toBe("active");
 await choose();await act(async()=>[...document.querySelectorAll('button')].find(button=>button.textContent==="Create another timer")!.click());
 expect(writes()).toHaveLength(1);expect(writes()[0][0]).toBe("/api/time-entries/reconcile");
 expect(api.mock.calls.some(([url])=>url.includes("/requests?"))).toBe(false);
});
it("uses an acknowledged Toggl creation identity without a private receipt or another creation",async()=>{
 localStorage.setItem("toggl_session_token","invented-session");
 const row={...draft({...value,id:-41},null),base:saved,dispatched:true,creationUncertain:true,createRequestId:crypto.randomUUID()};putProtection(namespace,row);
 await mount([row]);expect(desktop()).toHaveLength(2);await choose();
 expect(writes()).toHaveLength(1);expect(writes()[0][0]).toBe("/api/time-entries/41");
 expect(api.mock.calls.some(([url])=>url.includes("/requests?"))).toBe(false);
});

it("rejects an account switch while recreation confirmation is open",async()=>{
 localStorage.setItem("toggl_session_token","invented-session");
 const row={...draft({...value,id:-41,stop:null,duration:-1},null),dispatched:true,creationUncertain:true};putProtection(namespace,row);
 await mount([row]);await choose();localStorage.setItem("toggl_session_token","different-session");
 await act(async()=>[...document.querySelectorAll('button')].find(button=>button.textContent==="Create another timer")!.click());
 expect(writes()).toHaveLength(0);expect(node.textContent).toContain("tracking account changed");
});
it("rechecks an acknowledged Toggl identity before keeping its saved version",async()=>{
 localStorage.setItem("toggl_session_token","invented-session");
 const row={...draft({...value,id:-41},null),base:saved,dispatched:true};putProtection(namespace,row);
 await mount([row]);api.mockResolvedValue(Response.json({...saved,description:"Changed after review"}));await choose(1);
 expect(writes()).toHaveLength(0);expect(localProtections(namespace).find(copy=>copy.id===row.id)?.state).toBe("active");
 expect(node.textContent).toContain("entry changed");
});

it("automatically clears a creation when the verified saved identity and contents match",async()=>{
 namespace="deeplog:17:31";localStorage.setItem("toggl_session_token","deeplog-storage");
 const row={...draft({...value,id:-42},null),createRequestId:crypto.randomUUID()};
 putProtection(namespace,row);
 api.mockImplementation(async url=>Response.json(url.includes("/requests?")?{entry:value}:value));
 const {sync}=await mount([row]);
 expect(sync.resolve).toHaveBeenCalledWith(row);
 expect(desktop()).toHaveLength(0);expect(writes()).toHaveLength(0);
});

it("recovers a description after a lost start response without reactivating the stopped timer",async()=>{
 namespace="deeplog:17:31";
 localStorage.setItem("toggl_session_token","deeplog-storage");
 const original={...saved,stop:null,duration:-1};
 const row={...draft({...original,id:-41,description:"Updated"},null),dispatched:true,createRequestId:crypto.randomUUID()};
 putProtection(namespace,row);
 api.mockImplementation(async(url,init)=>Response.json(init?.method?{...saved,description:"Updated"}:
   url.includes("/requests?")?{entry:saved,original}:url.endsWith("/current")?{entry:current}:saved));
 await mount([row]);await choose();
 expect(writes()).toHaveLength(1);
 expect(writes()[0][0]).toBe("/api/time-entries/41");
 expect(JSON.parse(writes()[0][1].body)).toEqual({description:"Updated"});
});

it("distinguishes cleanup failure from a rejected save and never rolls back a confirmed choice",async()=>{
 const rollback=vi.fn(),commit=vi.fn();
 const {sync}=await mount([draft()],true,()=>({rollback,commit}));
 sync.discardSaved.mockRejectedValueOnce(new Error("Unable to release"));
 await choose();
 expect(writes()).toHaveLength(1);
 expect(commit).toHaveBeenCalledOnce();
 expect(rollback).not.toHaveBeenCalled();
 expect(node.textContent).toContain("The timer was saved.");
});

it.each([true,false])("discards a lone unsaved entry below Save entry without writing upstream (table %s)",async table=>{
 const row=draft({...value,id:-41},null),{sync}=await mount([row],table);
 const scope=table?desktop()[0]:node.querySelector('[data-entry-conflict-group]')!;
 const actions=[...scope.querySelectorAll<HTMLButtonElement>('button')];
 expect(actions.map(button=>button.getAttribute('aria-label')??button.textContent)).toEqual(["Save entry","Discard"]);
 await act(async()=>actions[1].click());
 expect(sync.resolve).toHaveBeenCalledWith(row);
 expect(localProtections(namespace).find(copy=>copy.id===row.id)?.state).toBe("resolved");
 expect(writes()).toHaveLength(0);
 expect(node.querySelector('[data-desktop-pending-timer-row], [data-entry-conflict-group]')).toBeNull();
});
it("retains the unsaved entry when discard fails",async()=>{
 const row=draft({...value,id:-41},null),{sync}=await mount([row]);
 sync.resolve.mockRejectedValueOnce(new Error("Could not discard"));
 await act(async()=>desktop()[0].querySelectorAll<HTMLButtonElement>('button')[1].click());
 expect(desktop()).toHaveLength(1);
 expect(node.textContent).toContain("Could not discard");
 expect(localProtections(namespace).find(copy=>copy.id===row.id)?.state).toBe("active");
 expect(writes()).toHaveLength(0);
});

it("shows a pending stop and subsequent start without competing against their unchanged predecessor",async()=>{
 const stop=draft({...saved,id:current.id,description:current.description},current);
 const start={...draft({...current,id:-12,start:"2026-01-01T11:02:00Z"},null),runningBase:current};
 api.mockImplementation(async url=>Response.json(url.endsWith("/current")?{entry:current}:current));
 await mount([stop,start]);
 expect(desktop()).toHaveLength(2);
 expect(node.querySelector("[data-conflict-group-heading]")).toBeNull();
 expect(writes()).toHaveLength(0);
});
it("shows the updated predecessor alongside the new start without discarding it",async()=>{
 const start={...draft({...current,id:-12,start:"2026-01-01T11:02:00Z"},null),runningBase:{...current,description:"Earlier"}};
 await mount([start]);
 expect(desktop()).toHaveLength(2);
 expect(desktop()[1].textContent).toContain("Current activity");
 expect(desktop()[1].querySelector("button")).toBeNull();
});
it("recovers a single unsent switch at its original boundary",async()=>{
 const local={...current,id:-12,start:"2026-01-01T11:02:00Z"};
 const start={...draft(local,null),runningBase:current};
 putProtection(namespace,start);
 api.mockImplementation(async(_url,init)=>Response.json(init?.method
   ?{createdEntry:{...local,id:91},stoppedEntry:{...current,stop:local.start,duration:3720}}
   :{entry:current}));
 await mount([start]);
 await choose();
 expect(JSON.parse(writes()[0][1].body).stopped_at).toBe(local.start);
});

it("keeps recovered timers quiet until a server comparison is possible", async () => {
  const row = draft();
  const sync = { ...state(), versions: [row], device: row.device };
  function Tracker({ offline }: { offline: boolean }) {
    const local = useLocalSaves(sync.versions, sync.device, new Map(), undefined, offline);
    return <LocalSavesContext.Provider value={local}>
      <SyncActivityContext.Provider value={local.ids.size ? "local" : null}>
        <SyncStatusBadge status="synced"/>
      </SyncActivityContext.Provider>
      <PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={vi.fn()}>
        {render => <table><tbody>{render(row, { fullscreen: false })}</tbody></table>}
      </PendingTimerVersions>
    </LocalSavesContext.Provider>;
  }
  await act(async () => root.render(<Tracker offline/>));
  expect(api).not.toHaveBeenCalled();
  expect(node.textContent).toContain("Local activity");
  expect(node.textContent).toContain("Saved locally");
  expect(node.textContent).not.toMatch(/Loading entries|Discard|Save entry|Not saved/);
  expect(node.querySelector(".animate-spin")).toBeNull();
  await act(async () => root.render(<Tracker offline={false}/>));
  expect(api).toHaveBeenCalled();
  expect(node.textContent).toContain("Conflict");
});

it("keeps mobile Toggl saves out of idle desktop history while allowing explicit recovery",async()=>{
 const sync=state();
 sync.device=crypto.randomUUID();
 const phone=crypto.randomUUID();
 const stopped={...draft({...saved,stop:"2026-01-01T10:59:56Z",duration:3596}),device:phone};
 const running={...draft({...current,id:-90},null),device:phone,dispatched:true};
 sync.remoteVersions=[stopped,running];
 sync.remote=sync.remoteVersions.map(sharedMetadata);
 const render=()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>
   {(renderRow,rows)=><section>{rows.map(row=>renderRow(row))}</section>}
 </PendingTimerVersions>);
 await act(async()=>render());
 expect(node.textContent).not.toContain("Conflict");
 expect(node.textContent).toContain("View sync details");
 expect(api).not.toHaveBeenCalled();
 await act(async()=>node.querySelector<HTMLButtonElement>("[data-timer-sync-notice] button")!.click());
 expect(document.querySelectorAll("[data-entry-conflict-group]")).toHaveLength(2);
 expect(sync.claim).not.toHaveBeenCalled();
 expect(sync.resolveRemote).not.toHaveBeenCalled();
 expect(writes()).toHaveLength(0);
 sync.remoteVersions=[];sync.remote=[];
 await act(async()=>render());
 expect(node.querySelector("[data-timer-sync-notice]")).toBeNull();
 expect(document.querySelector("[data-entry-conflict-group]")).toBeNull();
});

it("automatically retires clock and fractional stop overlays after reading the stopped Toggl entry",async()=>{
 const running={...saved,stop:null,duration:-1};
 const clock=draft(running,{...running,duration:-Math.floor(Date.parse(saved.start)/1000)});
 const stop={...clock,id:crypto.randomUUID(),base:saved,value:{...saved,stop:"2026-01-01T11:00:00.321Z"}};
 putProtection(namespace,stop);
 const {sync}=await mount([clock,stop]);
 expect(sync.resolve).toHaveBeenCalledTimes(2);
 expect(writes()).toHaveLength(0);
 expect(localProtections(namespace).filter(r=>r.state==="active")).toHaveLength(0);
});
it("retains a real change alongside a fractional stop",async()=>{
 const {sync}=await mount([draft({...value,stop:"2026-01-01T11:00:00.321Z"})]);
 expect(sync.resolve).not.toHaveBeenCalled();
 expect(writes()).toHaveLength(0);
});

it("keeps duplicate interrupted starts off the timeline and settles all copies with one discard", async()=>{
 api.mockImplementation(async()=>Response.json({entry:null}));
 const sync=state();
 const first=draft({...current,id:-91,description:""},null);
 sync.device=first.device;
 sync.versions=[first,{...first,id:crypto.randomUUID(),createRequestId:crypto.randomUUID()},
   {...first,id:crypto.randomUUID(),createRequestId:crypto.randomUUID(),dispatched:false,creationUncertain:false}];
 for(const copy of sync.versions)putProtection(namespace,copy);
 const render=()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>
   {(renderRow,rows)=><section>{rows.map(row=>renderRow(row))}</section>}
 </PendingTimerVersions>);
 await act(async()=>render());
 expect(node.textContent).toContain("Interrupted timer start");
 expect(node.textContent).not.toMatch(/Conflict|Save entry|Discard/);
 expect(api).not.toHaveBeenCalled();
 expect(localProtections(namespace).filter(r=>r.state==="active")).toHaveLength(3);
 await act(async()=>node.querySelector<HTMLButtonElement>("[data-timer-sync-notice] button")!.click());
 const actions=[...document.querySelectorAll("button")].filter(b=>b.textContent==="Discard");
 expect(actions).toHaveLength(1);
 await act(async()=>actions[0].click());
 expect(localProtections(namespace).filter(r=>r.state==="active")).toHaveLength(0);
 expect(writes()).toHaveLength(0);
});

it.each([true,false])("retires a verified 59ms creation across reload without recreating it (still present: %s)",async present=>{
 namespace="deeplog:17:31";localStorage.setItem("toggl_session_token","deeplog-storage");
 const receipt={...saved,start:"2026-01-01T10:00:00.100Z",stop:"2026-01-01T10:00:00.159Z",duration:0};
 const row={...draft({...receipt,id:-81,duration:-1},receipt),dispatched:true,creationUncertain:false,createRequestId:crypto.randomUUID()};
 putProtection(namespace,row);
 api.mockImplementation(async url=>url.includes("/requests?")?Response.json({entry:present?receipt:null,original:receipt}):
   present?Response.json(receipt):Response.json({code:"DEEPLOG_ENTRY_MISSING"},{status:404}));
 const {sync,render}=await mount([row]);
 expect(sync.resolve).toHaveBeenCalledWith(row);
 await act(async()=>render());
 expect(desktop()).toHaveLength(0);
 expect(writes()).toHaveLength(0);
});

it("allows explicit recovery of a later edit to a confirmed missing creation with a fresh key",async()=>{
 namespace="deeplog:17:31";localStorage.setItem("toggl_session_token","deeplog-storage");
 const row={...draft({...value,id:-81,duration:-1},saved),dispatched:true,creationUncertain:false,createRequestId:crypto.randomUUID()};
 putProtection(namespace,row);
 api.mockImplementation(async(url,init)=>init?.method?Response.json({...value,id:83}):url.includes("/requests?")?Response.json({entry:null}):Response.json({code:"DEEPLOG_ENTRY_MISSING"},{status:404}));
 await mount([row]);
 expect(document.body.textContent).toContain("The saved entry is missing");
 expect(writes()).toHaveLength(0);
 await choose();
 expect(writes()).toHaveLength(1);
 expect(writes()[0][0]).toBe("/api/time-entries");
 expect(new Headers(writes()[0][1].headers).get("x-deeplog-request-id")).not.toBe(row.createRequestId);
 expect(JSON.parse(writes()[0][1].body)).toMatchObject({description:value.description,duration:3600});
 expect(desktop()).toHaveLength(0);
});

it.each(["toggl","deeplog"])("preserves the first eleven minutes when the newer timer is already running on %s",async backend=>{
 namespace=backend+":17:31";
 localStorage.setItem("toggl_session_token",backend==="deeplog"?"deeplog-storage":"invented-session");
 const older={...current,id:-41,description:"Earlier work"};
 const newer={...current,start:"2026-01-01T10:11:00Z"};
 const apply=vi.fn(()=>({commit:vi.fn(),rollback:vi.fn()}));
 api.mockImplementation(async(_url,init)=>Response.json(init?.method?{...older,id:43,stop:newer.start,duration:660}:{entry:newer}));
 await mount([draft(older,null)],true,apply);
 expect(node.textContent).not.toContain("Choose one entry to keep");
 expect(node.querySelector("[data-mobile-pending-timer-row]")?.textContent).toContain("0:11:00");
 expect(desktop()[0].textContent).toContain("0:11:00");
 expect(desktop()[1].querySelector("button")).toBeNull();
 expect(writes()).toHaveLength(0);
 await choose();
 expect(writes()).toHaveLength(1);
 expect(writes()[0][0]).toBe("/api/time-entries");
 expect(JSON.parse(writes()[0][1].body)).toMatchObject({stop:newer.start,duration:660,start:older.start});
 expect(apply).toHaveBeenCalledWith(expect.objectContaining({value:{...older,stop:newer.start,duration:660}}),newer.start);
});

it("stops the older live timer at the pending start even without a recorded predecessor",async()=>{
 const newer={...current,id:-41,start:"2026-01-01T10:11:00Z"};
 api.mockImplementation(async(_url,init)=>Response.json(init?.method?
   {createdEntry:{...newer,id:43},stoppedEntry:{...current,stop:newer.start,duration:660}}:{entry:current}));
 await mount([draft(newer,null)]);
 expect(desktop()[1].textContent).toContain("0:11:00");
 await choose();
 expect(writes()[0][0]).toBe("/api/time-entries/reconcile");
 expect(JSON.parse(writes()[0][1].body)).toMatchObject({start:newer.start,stop:null,stopped_at:newer.start});
});

it("does not restart an already stopped timer when its stale backup has no edits",async()=>{
 const old={...saved,stop:null,duration:-1};
 const newer={...current,start:saved.stop};
 api.mockImplementation(async url=>Response.json(url.endsWith("/current")?{entry:newer}:saved));
 const row=draft(old,old);
 const {sync}=await mount([row]);
 expect(sync.resolve).toHaveBeenCalledWith(row);
 expect(writes()).toHaveLength(0);
 expect(desktop()).toHaveLength(0);
});

it("rechecks the newer start before saving the earlier interval",async()=>{
 const newer={...current,start:"2026-01-01T10:11:00Z"};
 api.mockImplementation(async()=>Response.json({entry:newer}));
 await mount([draft({...current,id:-41},null)]);
 newer.start="2026-01-01T10:12:00Z";
 await choose();
 expect(writes()).toHaveLength(0);
 expect(node.textContent).toContain("choose again");
 expect(desktop()[0].textContent).toContain("0:12:00");
});

it("preserves a recorded stop and server project when saving a stale timer description",async()=>{
 const old={...saved,stop:null,duration:-1};
 const newer={...current,start:"2026-01-01T10:11:00Z"};
 const recorded={...saved,stop:"2026-01-01T10:09:00Z",duration:540,project_id:72};
 api.mockImplementation(async(url,init)=>Response.json(init?.method?
   {...recorded,description:value.description}:url.endsWith("/current")?{entry:newer}:recorded));
 await mount([draft({...old,description:value.description},old)]);
 expect(desktop()[0].textContent).toContain("0:09:00");
 await choose();
 expect(writes()).toHaveLength(1);
 expect(writes()[0][0]).toBe("/api/time-entries/41");
 expect(JSON.parse(writes()[0][1].body)).toMatchObject({...recorded,description:value.description});
});

it("keeps the duplicate warning for an uncertain older Toggl creation",async()=>{
 localStorage.setItem("toggl_session_token","invented-session");
 const newer={...current,start:"2026-01-01T10:11:00Z"};
 const row={...draft({...current,id:-41},null),creationUncertain:true,dispatched:true};
 putProtection(namespace,row);
 api.mockImplementation(async()=>Response.json({entry:newer}));
 await mount([row]);
 expect(desktop()[0].textContent).toContain("0:11:00");
 await choose();
 expect(document.body.textContent).toContain("Create another timer");
 expect(writes()).toHaveLength(0);
});

it("previews eleven completed minutes before the current read and corrects the interval before enabling save",async()=>{
 const row=draft({...current,id:-41},null);
 const sync={...state(),device:row.device,versions:[row]};
 const live={...current,start:"2026-01-01T10:11:00Z",stop:"",tags:[],project_name:"Example",project_color:"#123456"};
 let finish!:(response:Response)=>void;
 api.mockReturnValue(new Promise<Response>(resolve=>{finish=resolve;}));
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} loadedEntries={[live]} onRestored={()=>{}}>
   {renderRow=><table><tbody>{renderRow(row,{fullscreen:false})}</tbody></table>}
 </PendingTimerVersions>));
 expect(node.querySelector("[data-mobile-pending-timer-row]")?.textContent).toContain("0:11:00");
 expect(desktop()[0].textContent).toContain("0:11:00");
 expect(desktop()[0].querySelector("button")?.disabled).toBe(true);
 await act(async()=>finish(Response.json({entry:{...current,start:"2026-01-01T10:12:00Z"}})));
 expect(desktop()[0].textContent).toContain("0:12:00");
 expect(desktop()[0].querySelector("button")?.disabled).toBe(false);
 expect(writes()).toHaveLength(0);
});
