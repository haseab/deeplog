// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {PendingTimerVersions} from "./pending-timer-versions";
import {captureProtection,localProtections,putProtection} from "@/lib/device-sync/local";
import {entryVersion,sharedMetadata} from "@/lib/device-sync/model";
vi.mock("@/contexts/encryption-context",()=>({useEncryptionContext:()=>({getSessionKey:()=>null,isUnlocked:false})}));
const api=vi.hoisted(()=>vi.fn());vi.mock("@/lib/api-fetch",()=>({apiFetch:api}));
const value=entryVersion({id:41,description:"Example local activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
const current={...value,id:90,start:"2026-01-01T11:00:00Z",description:"Current activity"};
let root:Root,node:HTMLDivElement;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});node=document.createElement("div");document.body.append(node);root=createRoot(node);api.mockReset();});
afterEach(async()=>{await act(async()=>root.unmount());node.remove();localStorage.clear();});
async function click(text:string){const button=[...document.querySelectorAll("button")].find(b=>b.textContent===text||b.getAttribute("aria-label")===text);expect(button).toBeTruthy();await act(async()=>button!.click());}
function state(){return {account:"17:31",versions:[] as ReturnType<typeof localProtections>,remoteVersions:[] as ReturnType<typeof localProtections>,claim:vi.fn(async(row:ReturnType<typeof localProtections>[number])=>row),resolveRemote:vi.fn(async()=>{}),remote:[] as ReturnType<typeof sharedMetadata>[],waitingFor:0,error:"",busy:false,device:"00000000-0000-4000-8000-000000000092",checking:false,checkSync:vi.fn(async()=>{}),resolve:vi.fn(async()=>{}),discardSaved:vi.fn(async()=>{})};}
async function mount(local={...value,id:-41},existing=false){
 const sync=state(),row=captureProtection("toggl:17:31",local.id,local,existing?value:null);sync.versions=[row];sync.device=row.device;const restored=vi.fn();
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={restored} timeZone="UTC"/>));
 await click("Review pending timers (1)");return {sync,row,restored};
}
function respond(result:()=>Response){api.mockImplementation(async(url,init)=>init?result():Response.json(url.endsWith("/current")?{entry:current}:value));}
it("shows remote metadata without exposing another device's contents",async()=>{
 const sync=state();sync.remote=[{id:"00000000-0000-4000-8000-000000000093",device:"00000000-0000-4000-8000-000000000091",entryId:41,version:1,scope:"timer",state:"active"}];
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
 await click("View changes on other browsers");expect(document.body.textContent).toContain("unsaved timer");expect(document.body.textContent).not.toContain(value.description);expect(api).not.toHaveBeenCalled();
});
it("uses entry rows and atomically activates a running local timer with the observed current baseline",async()=>{
 respond(()=>Response.json({createdEntry:{...value,id:43},stoppedEntry:{...current,stop:"2026-01-01T12:00:00Z"}}));
 const {sync,restored}=await mount();expect(document.querySelector('[data-pending-timer-rows]')?.textContent).toContain("Running locally");
 await click(`Review local timer: ${value.description}`);expect(document.body.textContent).toContain("Current timer will stop");await click("Use local timer");
 const [url,init]=api.mock.calls.find(call=>call[1]?.method==="POST")!;expect(url).toBe("/api/time-entries/reconcile");
 expect(JSON.parse(init.body)).toMatchObject({entry_id:null,start:value.start,stop:null,_deeplog_current:{id:90,start:current.start,stop:null}});
 expect(sync.discardSaved).toHaveBeenCalledOnce();expect(restored).toHaveBeenCalledWith(-41);
});
it("preserves a completed local timer's original boundaries",async()=>{
 const completed={...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600};respond(()=>Response.json({...completed,id:43}));
 const {sync}=await mount(completed);await click(`Review local timer: ${value.description}`);await click("Use local changes");
 const [url,init]=api.mock.calls.find(call=>call[1])!;expect(url).toBe("/api/time-entries");expect(JSON.parse(init.body).stop).toBe(completed.stop);expect(sync.discardSaved).toHaveBeenCalledOnce();
});
it("retains local changes on conflict and permits another explicit retry",async()=>{
 respond(()=>Response.json({error:"Timer changed elsewhere"},{status:409}));const {sync}=await mount(value,true);
 await click(`Review local timer: ${value.description}`);await click("Use local timer");expect(document.body.textContent).toContain("Timer changed elsewhere");await click("Use local timer");
 expect(api.mock.calls.filter(call=>call[1]?.method==="POST")).toHaveLength(2);expect(sync.discardSaved).not.toHaveBeenCalled();expect(localProtections("toggl:17:31").some(row=>row.value?.description===value.description)).toBe(true);
});
it.each([502,204])("retains pending contents after an unreadable HTTP %i save",async(status)=>{
 respond(()=>new Response(status===204?null:"<html>Error</html>",{status}));const {sync}=await mount();
 await click(`Review local timer: ${value.description}`);await click("Use local timer");expect(document.body.textContent).toContain(`HTTP ${status}`);expect(sync.discardSaved).not.toHaveBeenCalled();
});
it("rejects a completed response to a running-timer recovery",async()=>{
 respond(()=>Response.json({createdEntry:{...value,id:43,stop:"2026-01-01T12:00:00Z"}}));const {sync}=await mount();await click(`Review local timer: ${value.description}`);await click("Use local timer");expect(document.body.textContent).toContain("did not confirm");expect(sync.discardSaved).not.toHaveBeenCalled();
});
it("requires confirmation before keeping saved and discarding local changes",async()=>{
 respond(()=>Response.json(value));const {sync,row}=await mount();await click("Keep saved");expect(sync.resolve).not.toHaveBeenCalled();await click("Cancel");expect(sync.resolve).not.toHaveBeenCalled();await click("Keep saved");await click("Discard local changes");expect(sync.resolve).toHaveBeenCalledWith(row);
});
it.each([true,false])("verifies an uncertain creation and applies local directly (saved=%s)",async(saved)=>{
 const sync=state(),original=captureProtection("toggl:17:31",-41,{...value,id:-41},null),row={...original,dispatched:true,creationUncertain:true,createRequestId:crypto.randomUUID()};putProtection("toggl:17:31",row);sync.versions=[row];sync.device=row.device;
 api.mockImplementation(async(url,init)=>init?Response.json({createdEntry:{...value,id:43}}):Response.json(url.includes("/requests?")?{entry:saved?{...value,id:43}:null}:url.endsWith("/current")?{entry:current}:{...value,id:43}));
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));await click("Review pending timers (1)");
 const action=document.querySelector('[data-desktop-recovery-actions] button') as HTMLButtonElement;expect(action.disabled).toBe(false);expect(action.textContent).toBe("Use local");await act(async()=>action.click());
 expect(api.mock.calls[0][0]).toBe(`/api/time-entries/requests?requestId=${row.createRequestId}`);
 const write=api.mock.calls.find(call=>call[1]);expect(write?.[0]).toBe("/api/time-entries/reconcile");expect(JSON.parse(write?.[1].body).entry_id).toBe(saved?43:null);expect(sync.discardSaved).toHaveBeenCalledOnce();expect(document.body.textContent).not.toContain("Save a separate entry");
});
it("retains uncertain local contents when verification is unavailable and allows retry",async()=>{
 const sync=state(),row={...captureProtection("toggl:17:31",-41,{...value,id:-41},null),dispatched:true,createRequestId:crypto.randomUUID()};putProtection("toggl:17:31",row);sync.versions=[row];sync.device=row.device;api.mockResolvedValue(Response.json({error:"Verification unavailable"},{status:503}));
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));await click("Review pending timers (1)");const action=document.querySelector('[data-desktop-recovery-actions] button') as HTMLButtonElement;await act(async()=>action.click());expect(action.disabled).toBe(false);expect(sync.discardSaved).not.toHaveBeenCalled();expect(localProtections("toggl:17:31").find(d=>d.id===row.id)?.value).toEqual(row.value);expect(api.mock.calls.some(call=>call[1])).toBe(false);
});

it("shares the existing bottom-right recovery dock and keeps device details out of the timeline",async()=>{
 const {DescriptionDraftsProvider}=await import("@/contexts/description-drafts-context");
 const sync=state();sync.waitingFor=1;const row=captureProtection("toggl:17:31",-41,{...value,id:-41},null);sync.versions=[row];sync.device=row.device;
 await act(async()=>root.render(<DescriptionDraftsProvider><main data-timeline style={{transform:"scale(1)",overflow:"hidden"}}><PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/><p>Timeline entries</p></main></DescriptionDraftsProvider>));
 const dock=document.querySelector('[aria-label="Local changes and recovery"]')!;
 expect(node.contains(dock)).toBe(false);expect(document.body.contains(dock)).toBe(true);
 expect(dock.className).toContain("md:bottom-16");expect(dock.className).toContain("env(safe-area-inset-bottom)");expect(dock.textContent).toContain("Review 1 timer");expect(dock.querySelector('[aria-label="Description recovery history"]')).not.toBeNull();
 expect(document.querySelector('[data-pending-timer-fallback]')).toBeNull();expect(document.querySelector('[data-timeline]')!.textContent).toBe("Timeline entries");expect(document.body.textContent).not.toContain("waiting for confirmation");
 await click("Review pending timers (1)");expect(document.body.textContent).not.toContain("waiting for confirmation");
 expect(document.querySelector("details")?.open).toBe(false);
});

it("groups remote timers by browser without local-only instructions or repeated notices",async()=>{
 const sync=state();sync.waitingFor=4;
 sync.remote=[1,2,3].map((n)=>({id:`00000000-0000-4000-8000-00000000009${n}`,device:"00000000-0000-4000-8000-000000000081",entryId:null,version:1,scope:"timer" as const,state:"active" as const}));
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
 expect(document.body.textContent).toContain("Changes on other browsers");await click("View changes on other browsers");
 expect(document.querySelector('[role="dialog"]')?.textContent).toContain("3 unsaved timers on 1 other browser");
 expect(document.querySelector('[aria-label="Changes on other browsers"] ul')?.children).toHaveLength(1);
 expect(document.body.textContent).not.toContain("Swipe a row");expect(document.body.textContent).not.toContain("Pending contents stay on this device");expect(document.querySelector('[data-pending-timer-rows]')).toBeNull();
 expect(document.querySelector("details")?.open).toBe(false);await click("Check sync");expect(sync.checkSync).toHaveBeenCalledOnce();expect(sync.resolve).not.toHaveBeenCalled();expect(sync.discardSaved).not.toHaveBeenCalled();
});
it("keeps acknowledgments for already-saved changes out of the recovery dock",async()=>{
 const sync=state();sync.waitingFor=4;
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
 expect(document.body.textContent).toBe("Device sync");await click("Open device sync");expect(document.querySelector('[role="dialog"]')).not.toBeNull();expect(document.querySelector("details")?.open).toBe(false);
});

it("shows direct desktop actions for ordinary local changes",async()=>{
 respond(()=>Response.json({...value,id:43}));await mount({...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600});
 const actions=document.querySelector('[data-desktop-recovery-actions]')!;expect(actions.className).toContain("sm:flex");expect([...actions.querySelectorAll('button')].map(b=>b.textContent)).toEqual(["Use local","Keep saved"]);
 await act(async()=>actions.querySelector<HTMLButtonElement>('button')!.click());expect(api.mock.calls.some(call=>call[0]==="/api/time-entries"&&call[1]?.method==="POST")).toBe(true);
});

it("renders recovered local copies directly in time history after remount without a floating review button",async()=>{
 const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600},null);sync.versions=[row];sync.device=row.device;
 const render=()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>{renderRow=><section aria-label="Time history">{sync.versions.map(row=>renderRow(row))}</section>}</PendingTimerVersions>);
 await act(async()=>render());
 const history=document.querySelector('[aria-label="Time history"]')!;
 expect(history.textContent).toContain(value.description);expect(history.textContent).toContain("Not saved");expect(history.textContent).toContain("Use local");
 expect(document.querySelector('[data-pending-timer-fallback]')).toBeNull();expect(document.querySelector('[aria-label="Review pending timers (1)"]')).toBeNull();
 await act(async()=>root.render(null));await act(async()=>render());
 expect(document.querySelector('[aria-label="Time history"]')?.textContent).toContain(value.description);
 respond(()=>Response.json({...value,id:43,stop:"2026-01-01T11:00:00Z",duration:3600}));
 const action=document.querySelector<HTMLButtonElement>('[data-desktop-recovery-actions] button')!;
 await act(async()=>action.click());expect(sync.discardSaved).toHaveBeenCalledOnce();
});

async function mountInline() {
 const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600},null);
 sync.versions=[row];sync.device=row.device;
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>{renderRow=><section aria-label="Time history">{sync.versions.map(row=>renderRow(row))}</section>}</PendingTimerVersions>));
 return {sync,row};
}
it("optimistically applies a local timer inline and rolls back failed saves without a modal",async()=>{
 let finish!:(response:Response)=>void;
 api.mockImplementation(()=>new Promise<Response>(resolve=>{finish=resolve;}));
 await mountInline();
 const action=document.querySelector<HTMLButtonElement>('[data-desktop-recovery-actions] button')!;
 await act(async()=>action.click());
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect(document.querySelector('[aria-label="Time history"]')?.textContent).toContain("Saving local changes…");
 expect(document.querySelector('[data-desktop-recovery-actions]')).toBeNull();
 await act(async()=>finish(Response.json({error:"Save failed. Try again."},{status:503})));
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect(document.querySelector('[aria-label="Time history"] [role="alert"]')?.textContent).toContain("Save failed");
 expect(document.querySelector('[data-desktop-recovery-actions]')).not.toBeNull();
 expect(localProtections("toggl:17:31").some(row=>row.state==="active"&&row.value?.description===value.description)).toBe(true);
});
it("optimistically removes an inline local version and restores it if keeping saved fails",async()=>{
 const {sync}=await mountInline();let fail!:(error:Error)=>void;
 sync.resolve.mockImplementation(()=>new Promise<void>((_,reject)=>{fail=reject;}));
 const action=document.querySelectorAll<HTMLButtonElement>('[data-desktop-recovery-actions] button')[1];
 await act(async()=>action.click());
 expect(document.querySelector('[role="dialog"]')).toBeNull();expect(document.querySelector('[aria-label="Time history"]')?.textContent).not.toContain(value.description);
 await act(async()=>fail(new Error("Could not keep saved. Try again.")));
 expect(document.querySelector('[role="dialog"]')).toBeNull();expect(document.querySelector('[aria-label="Time history"]')?.textContent).toContain(value.description);
 expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not keep saved");
});
it("compares a recovered timer inline when its row is tapped",async()=>{
 api.mockResolvedValue(Response.json(current));await mountInline();
 await click(`Review local timer: ${value.description}`);
 expect(document.querySelector('[role="dialog"]')).toBeNull();expect(document.querySelector('[aria-label="Compare local timer"]')).not.toBeNull();
});

it("shows a desktop comparison for a shared change in the loaded history and settles it inline",async()=>{
 const sync=state(),foreign={...captureProtection("toggl:17:31",41,{...value,description:"Proposed device activity",stop:"2026-01-01T11:00:00Z",duration:3600},value),device:"00000000-0000-4000-8000-000000000091"};
 sync.remoteVersions=[foreign];
 sync.claim.mockImplementation(async row=>{const owned={...row,id:crypto.randomUUID(),device:sync.device,version:1};putProtection("toggl:17:31",owned);return owned;});
 api.mockImplementation(async(_url,init)=>Response.json(init?{...foreign.value,id:41}:value));
 const loaded={...value,stop:"",project_name:"No Project",project_color:"#666666",tags:[]};
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} loadedEntries={[loaded]} onRestored={()=>{}}>{renderRow=><section>{sync.remoteVersions.map(row=>renderRow(row))}</section>}</PendingTimerVersions>));
 expect(document.querySelector('[data-inline-timer-comparison]')?.textContent).toContain("Saved version");
 expect(document.querySelector('[data-inline-timer-comparison]')?.textContent).toContain("Proposed device activity");
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-desktop-recovery-actions] button')!.click());
 expect(sync.claim).toHaveBeenCalledWith(foreign);expect(sync.discardSaved).toHaveBeenCalledOnce();expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("lets this device keep the saved version of another device's pending change",async()=>{
 const sync=state(),foreign={...captureProtection("toggl:17:31",41,value,value),device:"00000000-0000-4000-8000-000000000091"};sync.remoteVersions=[foreign];
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}>{renderRow=><section>{sync.remoteVersions.map(row=>renderRow(row))}</section>}</PendingTimerVersions>));
 await act(async()=>document.querySelectorAll<HTMLButtonElement>('[data-desktop-recovery-actions] button')[1].click());
 expect(sync.resolveRemote).toHaveBeenCalledWith(foreign);expect(sync.resolve).not.toHaveBeenCalled();expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it.each([false,true])("aligns pending desktop cells with the normal table header (fullscreen %s)",async fullscreen=>{
 const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600},null);sync.versions=[row];sync.device=row.device;
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} projects={[{id:7,name:"Example project",color:"#123456"}]} onRestored={()=>{}} timeZone="UTC">{render=><table><tbody>{render({...row,value:{...row.value!,project_id:7}},{fullscreen})}</tbody></table>}</PendingTimerVersions>));
 const desktop=document.querySelector<HTMLTableRowElement>('[data-desktop-pending-timer-row]')!;
 expect(desktop.cells).toHaveLength(9);expect(desktop.cells[2].textContent).toBe("2026-01-01");
 expect(desktop.cells[fullscreen?4:3].textContent).toContain(value.description);expect(desktop.cells[fullscreen?3:4].textContent).toContain("Example project");
 expect(desktop.cells[5].textContent).toContain("No tags");expect(desktop.cells[7].textContent).toBe("01:00:00");expect(desktop.querySelector('.rounded-xl')).toBeNull();
});
it("immediately applies a display overlay and restores pending actions after a rejected request",async()=>{
 const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600},null);sync.versions=[row];sync.device=row.device;
 const rollback=vi.fn(),commit=vi.fn(),apply=vi.fn(()=>({rollback,commit}));let finish!:(response:Response)=>void;
 api.mockImplementation(()=>new Promise<Response>(resolve=>{finish=resolve;}));
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onApply={apply} onRestored={()=>{}}>{render=><table><tbody>{render(row,{fullscreen:false})}</tbody></table>}</PendingTimerVersions>));
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-desktop-pending-timer-row] [data-desktop-recovery-actions] button')!.click());
 expect(apply).toHaveBeenCalledWith(row,expect.any(String));expect(document.querySelector('[data-desktop-pending-timer-row]')).toBeNull();expect(commit).not.toHaveBeenCalled();
 await act(async()=>finish(Response.json({error:"Save rejected"},{status:503})));
 expect(rollback).toHaveBeenCalledOnce();
 sync.versions=localProtections("toggl:17:31").filter(row=>row.state==="active");
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onApply={apply} onRestored={()=>{}}>{render=><table><tbody>{sync.versions.map(row=>render(row,{fullscreen:false}))}</tbody></table>}</PendingTimerVersions>));
 expect(document.querySelector('[data-desktop-pending-timer-row]')).not.toBeNull();expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it("commits the acknowledged entry directly instead of waiting for a history refresh",async()=>{
 const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41,stop:"2026-01-01T11:00:00Z",duration:3600},null);sync.versions=[row];sync.device=row.device;
 const rollback=vi.fn(),commit=vi.fn(),refresh=vi.fn();respond(()=>Response.json({...row.value,id:43}));
 await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onApply={()=>({rollback,commit})} onRestored={refresh}>{render=><table><tbody>{render(row,{fullscreen:false})}</tbody></table>}</PendingTimerVersions>));
 await act(async()=>document.querySelector<HTMLButtonElement>('[data-desktop-pending-timer-row] [data-desktop-recovery-actions] button')!.click());
 expect(commit).toHaveBeenCalledWith(expect.objectContaining({id:43,description:value.description}),null);expect(refresh).not.toHaveBeenCalled();expect(rollback).not.toHaveBeenCalled();
});
it("does not flash a duplicate recovery card while another device's version is handed off",async()=>{
 const sync=state(),foreign={...captureProtection("toggl:17:31",41,{...value,stop:"2026-01-01T11:00:00Z",duration:3600},value),device:"00000000-0000-4000-8000-000000000091"};sync.remoteVersions=[foreign];
 let handoff!:(row:typeof foreign)=>void;sync.claim.mockImplementation(()=>new Promise(resolve=>{handoff=resolve;}));
 const apply=()=>({rollback:vi.fn(),commit:vi.fn()});
 const render=()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onApply={apply} onRestored={()=>{}}>{row=><table><tbody>{[...sync.versions,...sync.remoteVersions].map(version=>row(version,{fullscreen:false}))}</tbody></table>}</PendingTimerVersions>);
 await act(async()=>render());await act(async()=>document.querySelector<HTMLButtonElement>('[data-desktop-pending-timer-row] [data-desktop-recovery-actions] button')!.click());
 const owned={...foreign,id:crypto.randomUUID(),device:sync.device};sync.versions=[owned];sync.remoteVersions=[];
 await act(async()=>render());expect(document.querySelector('[data-desktop-pending-timer-row]')).toBeNull();expect(document.querySelector('[data-mobile-pending-timer-row]')).toBeNull();
 putProtection("toggl:17:31",owned);api.mockResolvedValue(Response.json({error:"Try again"},{status:503}));
 await act(async()=>handoff(owned));
});
