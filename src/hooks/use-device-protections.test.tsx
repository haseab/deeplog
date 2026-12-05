// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {useDeviceProtections} from "./use-device-protections";
import {captureProtection,localProtections,observeEntries,selectBaselineAccount,syncDevice} from "@/lib/device-sync/local";
import {entryVersion} from "@/lib/device-sync/model";
import {exchangeProtections} from "@/lib/device-sync/transport";
import type {TimeEntry} from "@/types";
const value:TimeEntry={id:41,description:"Example private text",start:"2026-01-01T10:00:00Z",stop:"",duration:-1,project_id:null,project_name:"No Project",project_color:"#aaaaaa",tags:[],tag_ids:[]};
const namespace="toggl:17:31";
let root:Root,container:HTMLDivElement;
let output:ReturnType<typeof useDeviceProtections>;
function Host({entries,statuses,encode=(entry:TimeEntry)=>entry.description,onRelease}:{entries:TimeEntry[];statuses:Map<number,string>;encode?:(entry:TimeEntry)=>string;onRelease?:(id:number)=>void}) {
  output=useDeviceProtections("17:31",entries,statuses,encode,onRelease);
  return <p>{output.versions.filter(d=>d.state==="active").length}</p>;
}
beforeEach(()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  localStorage.setItem("toggl_session_token","invented-session-a");
  vi.stubGlobal("fetch",vi.fn(async(_url,init:RequestInit)=>Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:init.body?(JSON.parse(String(init.body)).rows??[]):[],claimed:null})));
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();localStorage.clear();selectBaselineAccount("");vi.unstubAllGlobals();vi.restoreAllMocks();});
it("captures a protected timer, retains it through server refreshes, and resolves after the owning transaction",async()=>{
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map()}/>));
  observeEntries([value]);
  const edited={...value,start:"2026-01-01T09:00:00Z"};
  await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"pending"]])}/>));
  expect(localProtections(namespace)[0].base).toEqual(entryVersion(value));
  expect(localProtections(namespace)[0].value?.start).toBe(edited.start);
  observeEntries([{...value,start:"2026-01-01T08:00:00Z"}]);
  await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"error"]])}/>));
  expect(localProtections(namespace)[0].base?.start).toBe(value.start);
  await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"synced"]])}/>));
  expect(localProtections(namespace).every(d=>d.value===null&&d.base===null)).toBe(true);
});
it("does not clear a recovered pending version when a reopened page has no in-memory status",async()=>{
  captureProtection(namespace,-41,{...entryVersion(value),id:-41},null);
  await act(async()=>root.render(<Host entries={[]} statuses={new Map()}/>));
  expect(output.versions.some(d=>d.entryId===-41&&d.state==="active")).toBe(true);
  expect(localProtections(namespace)[0].state).toBe("active");
});
it("persists encoded text and surfaces encryption failure without a plaintext fallback",async()=>{
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map()}/>));observeEntries([value]);
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map([[41,"pending"]])} encode={()=>"Encrypted payload"}/>));
  expect(localProtections(namespace)[0].value?.description).toBe("Encrypted payload");
  const second={...value,id:42};observeEntries([second]);
  await act(async()=>root.render(<Host entries={[second]} statuses={new Map([[42,"pending"]])} encode={()=>{throw Error("Encryption locked");}}/>));
  expect(output.error).toContain("Keep this page open");
  expect(localProtections(namespace).some(d=>d.value?.description===value.description)).toBe(false);
});

it("does not delete unsaved contents when a shared protection disappears",async()=>{
  const release=vi.fn();
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map()} onRelease={release}/>));observeEntries([value]);
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map([[41,"error"]])} onRelease={release}/>));
  const row=localProtections(namespace)[0];
  await act(async()=>{await exchangeProtections("publish",[row]);});
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:[]})));
  await act(async()=>{await exchangeProtections("list");});
  expect(release).not.toHaveBeenCalled();expect(localProtections(namespace)[0].protectionInvalid).toBe(true);
  expect(localProtections(namespace)[0].value?.description).toBe(value.description);
});
it("discards local contents immediately even if releasing shared protection fails",async()=>{
  const release=vi.fn();
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map()} onRelease={release}/>));observeEntries([value]);
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map([[41,"error"]])} onRelease={release}/>));
  await act(async()=>{await exchangeProtections("publish",[localProtections(namespace)[0]]);});
  const row=localProtections(namespace)[0];
  vi.stubGlobal("fetch",vi.fn(async()=>{throw new TypeError("Offline");}));
  await act(async()=>{await output.resolve(row);});
  expect(output.versions).toEqual([]);expect(release).toHaveBeenCalledExactlyOnceWith(41);
  expect(localProtections(namespace).every(d=>d.value===null&&d.base===null)).toBe(true);
  expect(JSON.stringify(localProtections(namespace))).not.toContain(value.description);
});
it("manually refreshes remote sync state without resolving remote versions",async()=>{
 await act(async()=>root.render(<Host entries={[]} statuses={new Map()}/>));
 const remote={id:"00000000-0000-4000-8000-000000000083",device:"00000000-0000-4000-8000-000000000081",entryId:null,version:1,scope:"timer",state:"active"};
 const fetcher=vi.fn(async(url: string)=>Response.json(url.endsWith("pending-versions")?{account:"17:31",versions:[],claimed:null}:{account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[{id:syncDevice(),acknowledged:true}],versions:[remote]}));vi.stubGlobal("fetch",fetcher);
 await act(async()=>{await output.checkSync();});expect(output.remote).toEqual([remote]);expect(output.checking).toBe(false);expect(fetcher.mock.calls.map(call=>call[0])).toEqual(["/api/tracking/protections","/api/tracking/pending-versions"]);expect(localProtections(namespace)).toHaveLength(0);
});
