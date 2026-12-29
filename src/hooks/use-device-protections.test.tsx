// @vitest-environment jsdom
import React,{act} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {useDeviceProtections} from "./use-device-protections";
import {resolveLocal,isFailedEdit,rememberFailedEdit,putProtection,captureProtection,localProtections,observeEntries,selectBaselineAccount,syncDevice} from "@/lib/device-sync/local";
import {entryVersion,sharedMetadata,type SharedProtection} from "@/lib/device-sync/model";
import {snapshotContent,pendingSnapshot} from "@/lib/device-sync/snapshot";
import { SyncQueueManager } from "@/lib/sync-queue";
import { EntryMutations } from "@/lib/entry-mutations";
import {exchangeProtections} from "@/lib/device-sync/transport";
import {publishSaveFeedback,entrySaveFeedback,setSaveFeedbackScope} from "@/lib/save-feedback";
import type {SyncStatus,TimeEntry} from "@/types";
const value:TimeEntry={id:41,description:"Example private text",start:"2026-01-01T10:00:00Z",stop:"",duration:-1,project_id:null,project_name:"No Project",project_color:"#aaaaaa",tags:[],tag_ids:[]};
const namespace="toggl:17:31";
let root:Root,container:HTMLDivElement;
let output:ReturnType<typeof useDeviceProtections>;
function Host({entries,statuses,encode=(entry:TimeEntry)=>entry.description,onRelease}:{entries:TimeEntry[];statuses:Map<number,SyncStatus>;encode?:(entry:TimeEntry)=>string;onRelease?:(id:number)=>void}) {
  output=useDeviceProtections("17:31",entries,statuses,encode,onRelease);
  return <p>{output.versions.filter(d=>d.state==="active").length}</p>;
}
beforeEach(()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  localStorage.setItem("toggl_session_token","invented-session-a");
  vi.stubGlobal("fetch",vi.fn(async(_url,init:RequestInit)=>Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:init.body?(JSON.parse(String(init.body)).rows??[]):[],claimed:null})));
  container=document.createElement("div");document.body.append(container);root=createRoot(container);
});
afterEach(async()=>{await act(async()=>root.unmount());container.remove();localStorage.clear();sessionStorage.clear();setSaveFeedbackScope(crypto.randomUUID());selectBaselineAccount("");vi.unstubAllGlobals();vi.restoreAllMocks();});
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
it("suppresses settled shared echoes before and after local tombstone removal, while preserving newer edits",async()=>{
 vi.spyOn(document,"visibilityState","get").mockReturnValue("hidden");
 await act(async()=>root.render(<Host entries={[]} statuses={new Map()}/>));
 const row=captureProtection(namespace,-41,{...entryVersion(value),id:-41},null);
 let echo=pendingSnapshot(row),ledgerRows:SharedProtection[]=[sharedMetadata(row)];
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
  if(url.endsWith("pending-versions"))return Response.json({account:"17:31",versions:[echo],claimed:null});
  if(init.body)ledgerRows=JSON.parse(String(init.body)).rows??ledgerRows;
  return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[{id:syncDevice(),acknowledged:true}],versions:ledgerRows});
 }));
 await act(async()=>{await output.checkSync();});
 expect(output.remoteVersions).toEqual([]);
 // Keep the release local until the explicit sync, even with hidden flushing.
 const online = vi.spyOn(navigator,"onLine","get").mockReturnValue(false);
 await act(async()=>{await output.resolve(row);});
 online.mockRestore();
 expect(output.remoteVersions).toEqual([]);
 expect(localProtections(namespace).find(copy=>copy.id===row.id)?.state).toBe("resolved");
 await act(async()=>{await output.checkSync();});
 expect(localProtections(namespace).some(copy=>copy.id===row.id)).toBe(false);
 expect(output.remoteVersions).toEqual([]);
 echo={...echo,version:row.version+2,value:{...echo.value!,description:"A later edit"}};
 await act(async()=>{await output.checkSync();});
 expect(output.remoteVersions).toEqual([echo]);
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

it("keeps an in-flight recovery snapshot separate from a later editable draft",async()=>{
 const {forkRecoveryProtection}=await import("@/lib/device-sync/local");
 await act(async()=>root.render(<Host entries={[value]} statuses={new Map()}/>));observeEntries([value]);
 const original=captureProtection(namespace,41,entryVersion(value),entryVersion(value));
 const submitted=forkRecoveryProtection(namespace,original);
 const edited={...value,description:"A newer edit"};
 await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"pending"]])}/>));
 expect(localProtections(namespace).find(row=>row.id===submitted.id)?.value?.description).toBe(value.description);
 await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"synced"]])}/>));
 expect(localProtections(namespace).find(row=>row.id===submitted.id)?.state).toBe("active");
});

it("releases acknowledged local recovery without waiting for ledger traffic",async()=>{
 await act(async()=>root.render(<Host entries={[value]} statuses={new Map()}/>));
 const row=captureProtection(namespace,41,entryVersion(value),entryVersion(value));
 let finish!:()=>void;const held=new Promise<void>(resolve=>{finish=resolve;});
 vi.stubGlobal("fetch",vi.fn(async(_url,init:RequestInit)=>{
  await held;
  return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:init?.body?(JSON.parse(String(init.body)).rows??[]):[]});
 }));
 let returned=false;
 await act(async()=>{await output.discardSaved(row.id);returned=true;});
 expect(returned).toBe(true);
 expect(localProtections(namespace).find(item=>item.id===row.id)?.state).toBe("resolved");
 await act(async()=>finish());
});

it("retires orphaned neighbor copies only when verified saved contents match", async () => {
  await act(async () => root.render(<Host entries={[value]} statuses={new Map()}/>));
  const neighbor = {...value,id:42,stop:"2026-01-01T11:00:00Z",duration:3600};
  observeEntries([value,neighbor]);
  captureProtection(namespace,41,entryVersion(value),entryVersion(value));
  captureProtection(namespace,42,entryVersion(neighbor),entryVersion(neighbor));
  await act(async () => root.render(<Host entries={[value,neighbor]} statuses={new Map()}/>));
  expect(output.versions).toEqual([]);
  expect(localProtections(namespace).every(row => row.state === "resolved" && row.value === null)).toBe(true);
});
it("retains genuine drafts, uncertain creations and active or failed transactions during reconciliation", async () => {
  await act(async () => root.render(<Host entries={[value]} statuses={new Map()}/>));
  const ids=[41,42,43,44];
  const entries=ids.map(id=>({...value,id}));observeEntries(entries);
  for(const entry of entries)captureProtection(namespace,entry.id,entryVersion(entry.id===41?{...entry,description:"Unsent example notes"}:entry),entryVersion(entry));
  captureProtection(namespace,-45,{...entryVersion(value),id:-45},null);
  await act(async () => root.render(<Host entries={entries} statuses={new Map([[42,"pending"],[43,"syncing"],[44,"error"]])}/>));
  expect(output.versions).toHaveLength(5);
});

it("does not rerender the tracker for repeated unchanged protection notifications",async()=>{
 let renders=0;
 const entries:TimeEntry[]=[],statuses=new Map<number,SyncStatus>();
 function Tracker(){renders++;useDeviceProtections("17:31",entries,statuses,entry=>entry.description);return null;}
 await act(async()=>root.render(<Tracker/>));
 const before=renders;
 for(let i=0;i<5;i++)await act(async()=>{window.dispatchEvent(new Event("deeplog-protections-changed"));});
 expect(renders).toBe(before);
});

it.each([true,false])("clears released protection bookkeeping only when the saved contents match (match=%s)",async matches=>{
 const release=vi.fn();
 await act(async()=>root.render(<Host entries={[value]} statuses={new Map()} onRelease={release}/>));
 observeEntries([value]);
 const edited=matches?value:{...value,description:"Unsent activity"};
 await act(async()=>publishSaveFeedback({entryId:41,phase:"conflict",code:"DEEPLOG_PROTECTION_RELEASED",message:"Internal warning"}));
 await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"error"]])} onRelease={release}/>));
 expect(output.versions.some(row=>row.state==="active")).toBe(!matches);
 if(matches){expect(entrySaveFeedback(41)).toBeNull();expect(release).toHaveBeenCalledWith(41);}
 else{expect(localProtections(namespace)[0].value?.description).toBe(edited.description);expect(release).not.toHaveBeenCalled();}
});

it.each(["independent", "same", "competing", "timing", "changed while publishing", "retry", "lost response", "conflict resolved", "malformed", "reload", "other tab", "newer draft", "legacy", "legacy overlap", "legacy live", "legacy matched", "legacy newer"] as const)(
  "rechecks failed native edits without a page refresh (%s)", async scenario => {
    localStorage.setItem("toggl_session_token", "deeplog-storage");
    const account = "deeplog:17:31";
    const legacy = scenario.startsWith("legacy");
    if (legacy) {
      const locks = { request: vi.fn(async (key:string, options: LockOptions, run:(lock:unknown)=>Promise<unknown>) =>
        run(options.ifAvailable && scenario === "legacy live" ? null : {name:key})) };
      vi.stubGlobal("navigator", {onLine:true, locks});
    }
    const base = {...value, stop:"2026-01-01T11:00:00Z", duration:3600};
    const edited = {...base, project_id:7, ...(scenario === "timing" ? {duration:3700} : {})};
    const server = {...base, description:"Independent notes",
      project_id: ["same", "legacy matched"].includes(scenario) ? 7 : ["competing", "conflict resolved", "legacy overlap"].includes(scenario) ? 8 : null};
    const release = vi.fn();
    const writes: Record<string,unknown>[] = [];
    let reads = 0, published = 0;
    let ledger: SharedProtection[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url:string, init:RequestInit) => {
      const body = JSON.parse(String(init.body ?? "{}"));
      if (url === "/api/time-entries/41") {
        if (init.method === "PATCH") {
          writes.push(body);
          if (scenario === "lost response") {
            server.project_id = 7;
            return new Response("incomplete acknowledgement");
          }
          return Response.json({...server, project_id:7});
        }
        reads++;
        if (scenario === "malformed") return Response.json({id:41});
        if (scenario === "retry" && reads === 1) return Response.json({}, {status:503});
        return Response.json(server);
      }
      if (url.endsWith("pending-versions")) return Response.json({account:"17:31",versions:[],claimed:null});
      if (body.rows) ledger = body.rows;
      if (body.operation === "publish-pending" && ++published === 2 && scenario === "changed while publishing")
        captureProtection(account, 41, entryVersion({...edited,project_id:9}), entryVersion(base));
      return Response.json({account:"17:31",ledger:"00000000-0000-4000-8000-000000000099",sequence:0,
        devices:[{id:syncDevice(),acknowledged:true}],versions:ledger});
    }));
    await act(async()=>root.render(<Host entries={[base]} statuses={new Map()}/>));
    observeEntries([base]);
    if (legacy || ["reload","other tab","newer draft"].includes(scenario)) {
      await act(async()=>root.unmount());
      selectBaselineAccount("");
      const original = captureProtection(account,41,entryVersion(edited),entryVersion(base));
      const prior = {...original,writer:crypto.randomUUID(), ...(legacy ? {
        sharedAcknowledged:true, sharedContent:snapshotContent(original),
      } : {})};
      if (legacy) ledger = [sharedMetadata(prior)];
      putProtection(account,prior);
      if (!legacy && scenario !== "other tab") rememberFailedEdit(account,prior);
      if (scenario === "newer draft" || scenario === "legacy newer") putProtection(account,{...prior,version:prior.version+1,value:{...prior.value!,project_id:8}});
      root=createRoot(container);
      await act(async()=>root.render(<Host entries={[server]} statuses={new Map()} onRelease={release}/>));
      if ((!legacy && scenario !== "reload") || scenario === "legacy live" || scenario === "legacy newer") {
        expect(reads).toBe(0);
        expect(writes).toHaveLength(0);
        expect(output.versions).toHaveLength(1);
        return;
      }
    } else await act(async()=>root.render(<Host entries={[edited]} statuses={new Map([[41,"error"]])} onRelease={release}/>));
    await act(async()=>{await vi.waitFor(()=>expect(reads,output.error).toBeGreaterThan(0));});
    if (["retry", "lost response", "conflict resolved"].includes(scenario)) {
      expect(writes).toHaveLength(scenario === "lost response" ? 1 : 0);
      expect(release).not.toHaveBeenCalled();
      expect(output.displayStatuses.get(41)).toBe("error");
      expect(isFailedEdit(account,output.versions[0])).toBe(true);
      if (scenario === "conflict resolved") server.project_id = null;
      const now = Date.now();
      vi.spyOn(Date,"now").mockReturnValue(now + 11000);
      await act(async()=>{window.dispatchEvent(new Event("online"));});
    }
    if (["independent","retry","same","lost response","conflict resolved","reload","legacy","legacy matched"].includes(scenario)) {
      await act(async()=>{await vi.waitFor(()=>expect(release, output.error).toHaveBeenCalledWith(41));});
      expect(writes).toHaveLength(["same","legacy matched"].includes(scenario) ? 0 : 1);
      if (writes.length) {
        expect(writes[0]).toMatchObject({project_id:7,_deeplog_fields:{project_id:null}});
        expect(writes[0]).not.toHaveProperty("description");
      }
    } else {
      expect(writes).toHaveLength(0);
      expect(release).not.toHaveBeenCalled();
      expect(localProtections(account).find(row=>row.state==="active")?.value?.project_id)
        .toBe(scenario === "changed while publishing" ? 9 : 7);
    }
  });

it.each(["running", "stopped", "edited", "uncertain"] as const)(
  "undoing a split retires only its unchanged unsent preview (%s)",
  async mode => {
    const child = { ...value, id: -82, ...(mode === "stopped" ? {
      stop: "2026-01-01T10:01:00Z", duration: 60,
    } : {}) };
    const statuses = new Map<number, SyncStatus>([[child.id, "pending"]]);
    await act(async () => root.render(<Host entries={[child]} statuses={statuses} />));
    const original = localProtections(namespace)[0];
    const sibling = { ...original, id: crypto.randomUUID(), writer: crypto.randomUUID() };
    putProtection(namespace, sibling);
    if (mode === "edited") {
      await act(async () => root.render(
        <Host entries={[{ ...child, description: "Revised" }]} statuses={statuses} />
      ));
    }
    if (mode === "uncertain") {
      putProtection(namespace, { ...original, dispatched: true, creationUncertain: true });
    }
    await act(async () => {
      output.cancelSplitPreview(child);
      root.render(<Host entries={[value]} statuses={new Map()} />);
    });
    const rows = localProtections(namespace);
    expect(rows.find(row => row.id === sibling.id)?.state).toBe("active");
    const pending = rows.find(row => row.id === original.id);
    if (mode === "edited" || mode === "uncertain") {
      expect(pending?.state).toBe("active");
      if (mode === "edited") expect(pending?.value?.description).toBe("Revised");
    } else {
      expect(pending?.state).not.toBe("active");
      expect(output.versions.some(row => row.id === original.id)).toBe(false);
    }
  },
);

it("keeps a persisted timer through a ledger timeout and checks again on reconnect", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new DOMException("signal timed out", "TimeoutError"));
  const row = captureProtection(namespace, value.id, entryVersion(value), null);
  await act(async () => root.render(<Host entries={[]} statuses={new Map()}/>));
  expect(output.unavailable).toBe(true);
  expect(output.error).toBe("");
  expect(output.versions.some(copy => copy.id === row.id)).toBe(true);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(output.unavailable).toBe(false);
});

it("does not journal the temporary start or predecessor stop during recovery", async () => {
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map()}/>));
  observeEntries([value]);
  const start={...value,id:-51,start:"2026-01-01T11:00:00Z"};
  const original=captureProtection(namespace,start.id,entryVersion(start),null);
  const preview=[{...start,recoverySaving:true},{...value,stop:start.start,duration:3600,recoverySaving:true}];
  for(const status of ["pending","syncing"] as const)
    await act(async()=>root.render(<Host entries={preview} statuses={new Map([[41,status],[-51,status]])}/>));
  await act(async()=>root.render(<Host entries={[value]} statuses={new Map()}/>));
  expect(localProtections(namespace).filter(row=>row.state==="active").map(row=>row.id)).toEqual([original.id]);
});

it("backs up on departure and releases a late confirmation while hidden without polling", async () => {
  await act(async () => root.render(<Host entries={[value]} statuses={new Map()} />));
  const fetcher = vi.mocked(fetch);
  fetcher.mockClear();
  const draft = captureProtection(namespace, -31, entryVersion({...value,id:-31}), null, undefined, crypto.randomUUID());
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("pagehide"));
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1]).toMatchObject({method:"POST",keepalive:true});
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).operation).toBe("publish-pending");
  await act(async () => resolveLocal(namespace, draft));
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1][1]).toMatchObject({method:"POST",keepalive:true});
  expect(JSON.parse(String(fetcher.mock.calls[1][1]?.body)).operation).toBe("resolve");
  expect(localProtections(namespace)).toHaveLength(0);
});

it("retains a failed background release for later sync", async () => {
  await act(async () => root.render(<Host entries={[value]} statuses={new Map()} />));
  const draft = captureProtection(namespace, -32, entryVersion({...value,id:-32}), null);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError("Offline"));
  await act(async () => resolveLocal(namespace, draft));
  expect(localProtections(namespace)[0]).toMatchObject({id:draft.id,state:"resolved"});
  await act(async () => window.dispatchEvent(new Event("pagehide")));
  expect(localProtections(namespace)).toHaveLength(0);
});

it("does not resurrect an undone split when a rename refreshes the ledger after release", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const child = { ...value, id: -82, start: "2026-01-01T10:05:00Z" };
  const other = { ...value, id: 42, stop: value.start, duration: 60,
    start: "2026-01-01T09:59:00Z" };
  await act(async () => root.render(
    <Host entries={[child, other]} statuses={new Map([[child.id, "pending"]])} />
  ));
  const preview = localProtections(namespace)[0];
  let echo = pendingSnapshot(preview);
  let ledger = [sharedMetadata(preview)];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("pending-versions")) return Response.json({account:"17:31", versions:[echo], claimed:null});
    if (init.body) ledger = JSON.parse(String(init.body)).rows;
    return Response.json({account:"17:31", ledger:"00000000-0000-4000-8000-000000000099",
      sequence:0, devices:[{id:syncDevice(), acknowledged:true}], versions:ledger});
  }));
  online.mockRestore();
  await act(async () => { await output.checkSync(); });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  observeEntries([other]);
  const renamed = { ...other, description: "Revised" };
  await act(async () => root.render(
    <Host entries={[child, renamed]} statuses={new Map([[child.id, "pending"], [other.id, "pending"]])} />
  ));
  await act(async () => {
    output.cancelSplitPreview(child);
    root.render(<Host entries={[value, renamed]} statuses={new Map([[other.id, "pending"]])} />);
  });
  const release = localProtections(namespace).find(row => row.id === preview.id)!;
  expect(release.state).toBe("resolved");
  await act(async () => { await exchangeProtections("resolve", [release]); });
  // A later exchange need not include the resolved record or fresh full copies.
  const rename = localProtections(namespace).find(row => row.entryId === other.id)!;
  expect(rename.value?.description).toBe(renamed.description);
  await act(async () => { await exchangeProtections("publish", [rename]); });
  expect(output.remoteVersions).toEqual([]);
  await act(async () => { await output.checkSync(); });
  expect(output.remoteVersions).toEqual([]);
  echo = {...echo, version:release.version + 1, value:{...echo.value!, description:"New edit"}};
  await act(async () => { await output.checkSync(); });
  expect(output.remoteVersions).toEqual([echo]);
});

it.each(["UPDATE_BULK", "UPDATE_DESCRIPTION"] as const)(
  "Undo removes the unsent split and its queued rename (%s) together",
  async type => {
    const queue = new SyncQueueManager();
    const mutations = new EntryMutations();
    const child = { ...value, id: -82, start: "2026-01-01T10:05:00Z" };
    const original = { ...value, stop: child.start, duration: 300 };
    const statuses = new Map<number, SyncStatus>([[child.id, "pending"]]);
    const write = vi.fn(async () => {});
    const split = mutations.reserve([value.id, child.id], write, () => queue.submitSplitPreview(child.id));
    queue.beginSplitPreview(child.id);
    await act(async () => root.render(<Host entries={[child, original]} statuses={statuses} />));
    const renamed = { ...child, description: "Revised", project_id: type === "UPDATE_BULK" ? 23 : null };
    queue.queueEdit({type, tempId: child.id, payload: {}, retryCount: 0, timestamp: 0, execute: write}, mutations);
    await act(async () => root.render(<Host entries={[renamed, original]} statuses={statuses} />));
    expect(localProtections(namespace)[0].value?.description).toBe(renamed.description);
    await act(async () => {
      expect(split.cancel()).toBe(true);
      expect(queue.cancelSplitPreview(child.id)).toBe(true);
      output.cancelSplitPreview(renamed);
      root.render(<Host entries={[value]} statuses={new Map()} />);
    });
    expect(queue.hasPendingOperations(child.id)).toBe(false);
    expect(output.versions).toEqual([]);
    expect(output.remoteVersions).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  },
);
