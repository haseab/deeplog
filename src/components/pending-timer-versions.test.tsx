// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {PendingTimerVersions} from "./pending-timer-versions";
import {captureProtection,localProtections} from "@/lib/device-sync/local";
import {entryVersion,sharedMetadata} from "@/lib/device-sync/model";
const api=vi.hoisted(()=>vi.fn());vi.mock("@/lib/api-fetch",()=>({apiFetch:api}));
const value=entryVersion({id:41,description:"Example local-only activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
let root:Root,node:HTMLDivElement;
beforeEach(()=>{Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});node=document.createElement("div");document.body.append(node);root=createRoot(node);api.mockReset();});
afterEach(async()=>{await act(async()=>root.unmount());node.remove();localStorage.clear();});
async function click(text:string){const button=[...document.querySelectorAll("button")].find(b=>b.textContent?.includes(text));expect(button).toBeTruthy();await act(async()=>button!.click());}
function state(){return {account:"17:31",versions:[] as ReturnType<typeof localProtections>,remote:[] as ReturnType<typeof sharedMetadata>[],waitingFor:0,error:"",busy:false,device:"00000000-0000-4000-8000-000000000092",resolve:vi.fn(async()=>{}),discardSaved:vi.fn(async()=>{})};}
it("shows foreign protection until reconciliation, with no foreign snapshot or restore control",async()=>{
  const sync=state();sync.remote=[{id:"00000000-0000-4000-8000-000000000093",device:"00000000-0000-4000-8000-000000000091",entryId:41,version:1,scope:"timer",state:"active"}];
  await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
  await click("Review pending timers");expect(document.body.textContent).toContain("unsaved changes on another device");
  expect(document.body.textContent).not.toContain(value.description);expect(document.body.textContent).not.toContain("Start:");expect(api).not.toHaveBeenCalled();
});
it("retains local contents when explicitly reviewed restoration conflicts",async()=>{
  const sync=state(),row=captureProtection("toggl:17:31",41,value,value);sync.versions=[row];sync.device=row.device;
  api.mockImplementation(async(_url,init)=>init?Response.json({error:"Timer changed elsewhere"},{status:409}):Response.json({...value,start:"2026-01-01T08:00:00Z"}));
  await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
  await click("Review pending timers");await click("Saved only on this device");await click("Save reviewed local changes");
  expect(document.body.textContent).toContain("Timer changed elsewhere");expect(sync.discardSaved).not.toHaveBeenCalled();expect(localProtections("toggl:17:31").some(d=>d.value?.description===value.description)).toBe(true);
  const retry=[...document.querySelectorAll("button")].find(button=>button.textContent==="Save reviewed local changes");
  expect(retry?.disabled).toBe(false);
  await click("Save reviewed local changes");
  expect(api.mock.calls.filter(call=>call[1]?.method==="PATCH")).toHaveLength(2);
});
it("prevents duplicating a creation that may already have reached the server",async()=>{
  const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41},null);sync.versions=[{...row,dispatched:true}];sync.device=row.device;
  await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
  await click("Review pending timers");await click("Saved only on this device");expect(document.body.textContent).toContain("may already have reached the server");expect(document.body.textContent).not.toContain("Save as completed timer");
});

it("keeps the pending contents when recovery receives an HTML error response",async()=>{
  const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41},null);sync.versions=[row];sync.device=row.device;
  api.mockResolvedValue(new Response("<html>Gateway error</html>",{status:502,headers:{"Content-Type":"text/html"}}));
  await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
  await click("Review pending timers");await click("Saved only on this device");await click("Save as completed timer");
  expect(document.body.textContent).toContain("Timer save returned an unreadable response (HTTP 502)");
  expect(sync.discardSaved).not.toHaveBeenCalled();expect(localProtections("toggl:17:31").some(row=>row.value?.description===value.description)).toBe(true);
});

it("does not discard a pending timer after an empty successful response",async()=>{
  const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41},null);sync.versions=[row];sync.device=row.device;
  api.mockResolvedValue(new Response(null,{status:204}));
  await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={()=>{}}/>));
  await click("Review pending timers");await click("Saved only on this device");await click("Save as completed timer");
  expect(document.body.textContent).toContain("HTTP 204");expect(sync.discardSaved).not.toHaveBeenCalled();
  expect(localProtections("toggl:17:31").some(row=>row.value?.description===value.description)).toBe(true);
});

it("deletes the local recovery copy only after a saved entry is confirmed",async()=>{
  const sync=state(),row=captureProtection("toggl:17:31",-41,{...value,id:-41},null);sync.versions=[row];sync.device=row.device;
  api.mockResolvedValue(Response.json({createdEntry:{...value,id:43,stop:"2026-01-01T11:00:00Z",duration:3600}}));
  const restored=vi.fn();
  await act(async()=>root.render(<PendingTimerVersions sync={sync} liveIds={new Map()} onRestored={restored}/>));
  await click("Review pending timers");await click("Saved only on this device");await click("Save as completed timer");
  expect(sync.discardSaved).toHaveBeenCalledOnce();expect(restored).toHaveBeenCalledWith(-41);
});
