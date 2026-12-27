// @vitest-environment jsdom
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {captureProtection,localProtections,observeEntries,syncDevice,selectBaselineAccount,resolveLocal,recheckLocalProtection,putProtection} from "./local";
import {entryVersion,sharedMetadata} from "./model";
import {synchronizeProtections,exchangeProtections,reserveProtectedWrite,setProtectionAccount,sharedProtections,acknowledgeLedger} from "./transport";
const account="17:31",namespace="toggl:"+account;
const value=entryVersion({id:41,description:"Example private work",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
beforeEach(()=>{localStorage.setItem("toggl_session_token","invented-session-a");setProtectionAccount(account);selectBaselineAccount(namespace);observeEntries([value]);});
afterEach(()=>{setProtectionAccount("");localStorage.clear();selectBaselineAccount("");vi.unstubAllGlobals();vi.restoreAllMocks();});
function cloud(){const fetch=vi.fn(async(_url,init:RequestInit)=>{const body=init.body?JSON.parse(String(init.body)):{};return Response.json({account,ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:body.operation==="publish-pending"?body.rows:[]});});vi.stubGlobal("fetch",fetch);return fetch;}
it("keeps protection metadata content-free within an atomic draft publication",async()=>{
  const fetch=cloud();
  const operation=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:"2026-01-01T09:00:00Z",stop:null})});
  expect(fetch).not.toHaveBeenCalled();expect(localProtections(namespace)[0].value?.description).toBe(value.description);
  const request=await operation.prepare();
  const sent=JSON.parse(String(fetch.mock.calls[0][1].body)).rows[0];
  expect(Object.keys(sent).sort()).toEqual(["device","entryId","id","scope","state","version"]);
  expect(JSON.stringify(sent)).not.toContain(value.description);expect(JSON.stringify(sent)).not.toContain(value.start);
  expect(sent).not.toHaveProperty("expiresAt");
  expect(new Headers(request.headers).get("x-deeplog-device-id")).toBe(syncDevice());
  expect(JSON.parse(String(request.body))._deeplog_expected).toEqual({start:value.start,stop:null});
});
it("does not reveal a new timer's timestamp-encoded temporary ID",async()=>{
  const fetch=cloud();const row=captureProtection(namespace,-Date.now(),{...value,id:-Date.now()},null);
  await exchangeProtections("publish",[row]);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).rows[0].entryId).toBeNull();
});
it("receives foreign protection metadata without importing or uploading timer contents",async()=>{
  const local=captureProtection(namespace,41,value,value);
  const foreign={...sharedMetadata(local),id:crypto.randomUUID(),device:crypto.randomUUID()};
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({account,ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:[foreign]})));
  await exchangeProtections("list");expect(sharedProtections()).toEqual([foreign]);expect(localProtections(namespace)[0].value?.description).toBe(value.description);
});
it("does not revive a released protection or erase its unsaved local timer",async()=>{
  const op=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:value.start})});
  const fetch=vi.fn(async()=>Response.json({error:"Protection released"},{status:409}));vi.stubGlobal("fetch",fetch);
  await expect(op.prepare()).rejects.toThrow("released");await expect(op.prepare()).rejects.toThrow("released");
  expect(fetch).toHaveBeenCalledOnce();expect(localProtections(namespace)[0].value?.description).toBe(value.description);
});
it("retains protection after months offline and permits an explicit recheck",async()=>{
  const fetch=cloud();const op=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:value.start})});
  const original=localProtections(namespace)[0];
  vi.spyOn(Date,"now").mockReturnValue(Date.now()+90*24*60*60*1000);
  await op.prepare();expect(fetch).toHaveBeenCalledOnce();
  expect(localProtections(namespace)[0].id).toBe(original.id);
  const old=localProtections(namespace)[0],fresh=recheckLocalProtection(namespace,old,value);
  expect(fresh.id).not.toBe(old.id);expect(fresh.value?.description).toBe(value.description);
  expect(localProtections(namespace).find(d=>d.id===old.id)?.state).toBe("resolved");
});
it("deletes completed local contents and removes the release queue once acknowledged",async()=>{
  cloud();const row=captureProtection(namespace,41,value,value);await exchangeProtections("publish",[row]);
  resolveLocal(namespace,localProtections(namespace)[0]);const release=localProtections(namespace)[0];
  expect(release.value).toBeNull();expect(release.base).toBeNull();
  await exchangeProtections("resolve",[release]);expect(localProtections(namespace)).toEqual([]);
});
it("uses increasing device sequences without adding expiration to later edits",async()=>{
  const fetch=cloud();const row=captureProtection(namespace,41,value,value);await exchangeProtections("publish",[row]);
  const next=captureProtection(namespace,41,{...value,start:"2026-01-01T09:00:00Z"},value);await exchangeProtections("publish",[next]);
  const bodies=fetch.mock.calls.map(call=>JSON.parse(String(call[1].body)));
  expect(bodies[1].sequence).toBeGreaterThan(bodies[0].sequence);expect(bodies[1].rows[0]).not.toHaveProperty("expiresAt");
});
it("rejects account changes during a metadata upload",async()=>{
  const local=captureProtection(namespace,41,value,value);
  vi.stubGlobal("fetch",vi.fn(async()=>{localStorage.setItem("toggl_session_token","invented-session-b");return Response.json({account,ledger:"00000000-0000-4000-8000-000000000099",sequence:0,devices:[],versions:[]});}));
  await expect(exchangeProtections("publish",[local])).rejects.toThrow("account changed");expect(sharedProtections()).toEqual([]);
});
it("advances dependent edits only after this tab's own acknowledgement",async()=>{
  cloud();const op=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:"2026-01-01T09:00:00Z"})});await op.prepare();
  captureProtection(namespace,41,{...value,start:"2026-01-01T08:00:00Z"},value);await op.complete(Response.json({...value,start:"2026-01-01T09:00:00Z"}));
  const next=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:"2026-01-01T08:00:00Z"})});
  expect(JSON.parse(String((await next.prepare()).body))._deeplog_expected.start).toBe("2026-01-01T09:00:00Z");
});

const ledgerId="00000000-0000-4000-8000-000000000099";
function ackCloud({failRead=false,editDuringRead=false,failAck=false}={}) {
  const settled={id:crypto.randomUUID(),device:crypto.randomUUID(),entryId:41,version:2,state:"resolved",scope:"entry"};
  const fetch=vi.fn(async(url:string,init:RequestInit)=>{
    if(url==="/api/tracking/protections") {
      const body=init.body?JSON.parse(String(init.body)):{};
      if(body.operation==="ack"&&failAck)return Response.json({error:"Ledger changed during reconciliation"},{status:503});
      return Response.json({account,ledger:ledgerId,sequence:body.sequence??0,devices:[{id:syncDevice(),acknowledged:body.operation==="ack"}],versions:body.operation==="ack"?[]:[settled]});
    }
    if(failRead)return Response.json({error:"Unavailable"},{status:503});
    if(editDuringRead)captureProtection(namespace,42,{...value,id:42},null);
    return Response.json(url.endsWith("/current")?{entry:value}:value);
  });vi.stubGlobal("fetch",fetch);return fetch;
}
it("reads settled timers before acknowledging the exact ledger, without uploading contents",async()=>{
  const fetch=ackCloud();await exchangeProtections("list");await acknowledgeLedger();
  expect(fetch.mock.calls.map(call=>call[0])).toEqual(["/api/tracking/protections","/api/time-entries/41","/api/time-entries/current","/api/tracking/protections"]);
  const ack=JSON.parse(String(fetch.mock.calls[3][1].body));
  expect(ack).toMatchObject({operation:"ack",ledger:ledgerId,rows:[]});
  expect(JSON.stringify(ack)).not.toContain(value.description);expect(JSON.stringify(ack)).not.toContain(value.start);
});
it("does not acknowledge when a saved-state read fails",async()=>{
  const fetch=ackCloud({failRead:true});await exchangeProtections("list");
  await expect(acknowledgeLedger()).rejects.toThrow("Read the saved timers");
  expect(fetch.mock.calls.some(call=>String(call[1].body).includes('"operation":"ack"'))).toBe(false);
});
it("does not acknowledge if local work begins while reconciled timers are being fetched",async()=>{
  const fetch=ackCloud({editDuringRead:true});await exchangeProtections("list");await acknowledgeLedger();
  expect(fetch.mock.calls.some(call=>String(call[1].body).includes('"operation":"ack"'))).toBe(false);
  expect(localProtections(namespace)[0].value).toBeTruthy();
});
it("keeps the reconciliation pending if the ledger changed during its reads",async()=>{
  const fetch=ackCloud({failAck:true});await exchangeProtections("list");
  await expect(acknowledgeLedger()).rejects.toThrow("Ledger changed");
  expect(fetch.mock.calls.at(-1)?.[0]).toBe("/api/tracking/protections");
  await expect(acknowledgeLedger()).rejects.toThrow("Ledger changed");
});

it("uses this page's acknowledged predecessor for a start reserved before the first response",async()=>{
  cloud();
  const first=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:"2026-01-01T11:00:00Z"})});
  const next=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:"2026-01-01T12:00:00Z",stop:"2026-01-01T13:00:00Z",previous_entry_id:43})});
  await first.prepare();await first.complete(Response.json({createdEntry:{...value,id:43,start:"2026-01-01T11:00:00Z"}}));
  const prepared=await next.prepare();
  expect(JSON.parse(String(prepared.body))._deeplog_current.id).toBe(43);
});
it("advances a reserved edit from this page's own response and keeps its dispatched retry body stable",async()=>{
  cloud();
  const first=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:"2026-01-01T09:00:00Z"})});
  const next=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:"2026-01-01T08:00:00Z"})});
  await first.prepare();await first.complete(Response.json({...value,start:"2026-01-01T09:00:00Z"}));
  const prepared=await next.prepare();expect(JSON.parse(String(prepared.body))._deeplog_expected.start).toBe("2026-01-01T09:00:00Z");
  await first.complete(Response.json({...value,start:"2026-01-01T07:00:00Z"}));
  expect((await next.prepare()).body).toBe(prepared.body);
});

it("keeps a new timer recoverable when publishing its metadata fails",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({error:"Unavailable"},{status:503})));
  const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});
  await expect(operation.prepare()).rejects.toThrow("Unavailable");
  expect(localProtections(namespace)[0].dispatched).not.toBe(true);
  expect(localProtections(namespace)[0].value?.start).toBe(value.start);
});

it("allows explicit recovery only when the server confirms creation was not attempted",async()=>{
  cloud();
  const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});
  await operation.prepare();expect(localProtections(namespace)[0].dispatched).toBe(true);
  await operation.complete(Response.json({error:"Predecessor changed",code:"DEEPLOG_CREATE_NOT_APPLIED"},{status:409}));
  const row=localProtections(namespace)[0];expect(row.dispatched).toBe(false);
  const fresh=recheckLocalProtection(namespace,row,null);
  expect(fresh.createRequestId).toBeUndefined();expect(fresh.dispatched).not.toBe(true);
  expect(fresh.value).toEqual(row.value);
});

it("retains the original creation key across manual retry invocations",async()=>{
  cloud();
  const init={method:"POST",headers:{"x-deeplog-request-id":crypto.randomUUID()},body:JSON.stringify({start:value.start})};
  const first=await reserveProtectedWrite("/api/time-entries",init).prepare();
  const retry=await reserveProtectedWrite("/api/time-entries",{...init,headers:{"x-deeplog-request-id":crypto.randomUUID()}}).prepare();
  expect(new Headers(retry.headers).get("x-deeplog-request-id")).toBe(new Headers(first.headers).get("x-deeplog-request-id"));
});

it("does not turn a previously lost creation response into permission to duplicate",async()=>{
  cloud();
  const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});
  await operation.prepare();operation.uncertain();
  await operation.complete(Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED"},{status:409}));
  expect(localProtections(namespace)[0]).toMatchObject({dispatched:true,creationUncertain:true});
});

it("preserves uncertainty in an older dispatched journal",async()=>{
  cloud();const row=captureProtection(namespace,-41,{...value,id:-41},null);
  putProtection(namespace,{...row,dispatched:true});
  const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});
  await operation.prepare();await operation.complete(Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED"},{status:409}));
  expect(localProtections(namespace)[0]).toMatchObject({dispatched:true,creationUncertain:true});
});

it("keeps unsent recovery data and identifies an unreadable metadata response",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>new Response("<html>Unavailable</html>",{status:503})));
  const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});
  await expect(operation.prepare()).rejects.toThrow("Pending timer sync returned an unreadable response (HTTP 503)");
  expect(localProtections(namespace)[0].value?.start).toBe(value.start);
  expect(localProtections(namespace)[0].dispatched).not.toBe(true);
});

it.each([Response.json({error:"Conflict"},{status:409}),new Response(null,{status:204})])("preserves uncertainty after an unconfirmed creation response",async response=>{
 cloud();const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({start:value.start})});await operation.prepare();await operation.complete(response);
 await operation.complete(Response.json({code:"DEEPLOG_CREATE_NOT_APPLIED"},{status:409}));expect(localProtections(namespace)[0]).toMatchObject({dispatched:true,creationUncertain:true});
});

it("uses the explicitly chosen pending version when this device also has another draft of the same entry",async()=>{
 cloud();const older=captureProtection(namespace,41,{...value,description:"Other local proposal"},value);
 const chosen={...older,id:crypto.randomUUID(),base:{...value,start:"2026-01-01T08:00:00Z"}};putProtection(namespace,chosen);
 const request=await reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",headers:{"x-deeplog-protection-id":chosen.id},body:JSON.stringify({start:"2026-01-01T09:00:00Z"})}).prepare();
 expect(new Headers(request.headers).get("x-deeplog-protection-id")).toBe(chosen.id);
 expect(JSON.parse(String(request.body))._deeplog_expected.start).toBe(chosen.base.start);
});
it("keeps native tap actions independent of historical baseline comparisons",async()=>{
 setProtectionAccount("");localStorage.setItem("toggl_session_token","deeplog-storage");setProtectionAccount(account);
 selectBaselineAccount("deeplog:"+account);observeEntries([value]);cloud();
 for(const [url,body] of [["/api/time-entries",{start:"2026-01-01T11:00:00Z",_deeplog_action:"start"}],["/api/time-entries/41",{stop:"2026-01-01T12:00:00Z",_deeplog_action:"stop"}]] as const) {
  const request=await reserveProtectedWrite(url,{method:url.endsWith("41")?"PATCH":"POST",body:JSON.stringify(body)}).prepare();
  const sent=JSON.parse(String(request.body));expect(sent).not.toHaveProperty("_deeplog_current");expect(sent).not.toHaveProperty("_deeplog_expected");expect(sent._deeplog_action).toBe(body._deeplog_action);
 }
});
it("advances a queued edit after this tab starts a timer that stops its previous timer",async()=>{
  cloud();
  const edit=captureProtection(namespace,41,{...value,description:"Edited activity"},value);
  const operation=reserveProtectedWrite("/api/time-entries",{method:"POST",body:JSON.stringify({...value,id:undefined,start:"2026-01-01T11:00:00Z"})});
  await operation.prepare();
  const stopped={...value,stop:"2026-01-01T11:00:00Z",duration:3600};
  await operation.complete(Response.json({createdEntry:{...value,id:42,start:stopped.stop},stoppedEntry:stopped}));
  const pending=localProtections(namespace).find(row=>row.id===edit.id)!;
  expect(pending.base).toEqual(stopped);expect(pending.value?.description).toBe("Edited activity");
  const next=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({stop:"2026-01-01T10:59:00Z"})});
  expect(JSON.parse(String((await next.prepare()).body))._deeplog_expected.stop).toBe(stopped.stop);
});

it("publishes the allowlisted draft in the same request that establishes its protection",async()=>{
 const fetch=cloud(),row=captureProtection(namespace,41,{...value,description:"Synthetic pending draft"},value);
 await exchangeProtections("publish",[row]);
 expect(fetch).toHaveBeenCalledOnce();
 const body=JSON.parse(String(fetch.mock.calls[0][1].body));
 expect(body.operation).toBe("publish-pending");expect(body.snapshots).toHaveLength(1);
 expect(body.snapshots[0]).toMatchObject({id:body.rows[0].id,version:body.rows[0].version,value:{description:"Synthetic pending draft"}});
 expect(body.snapshots[0]).not.toHaveProperty("writer");expect(body.snapshots[0]).not.toHaveProperty("sharedContent");
 expect(String(fetch.mock.calls[0][1].body)).not.toContain("invented-session-a");
});
it("keeps the draft and sends no timer write if the backend still requires an update",async()=>{
 const op=reserveProtectedWrite("/api/time-entries/41",{method:"PATCH",body:JSON.stringify({start:value.start})});
 const fetch=vi.fn(async()=>Response.json({error:"Update or reload DeepLog. Your local copy is retained."},{status:426}));vi.stubGlobal("fetch",fetch);
 await expect(op.prepare()).rejects.toThrow("reload DeepLog");expect(fetch).toHaveBeenCalledOnce();
 expect(localProtections(namespace)[0].value).toEqual(value);expect(localProtections(namespace)[0].protectionInvalid).toBeUndefined();
});

it("isolates a rejected snapshot without poisoning unrelated writes",async()=>{
 const published=new Map();
 const rows=[41,42,43].map(id=>captureProtection(namespace,id,{...value,id},null));
 vi.stubGlobal("fetch",vi.fn(async(_url,init:RequestInit)=>{
   const body=JSON.parse(String(init.body));
   if(body.rows.some((row:{id:string})=>row.id===rows[1].id))return Response.json({error:"Released"},{status:409});
   for(const row of body.rows)published.set(row.id,row);
   return Response.json({account,ledger:crypto.randomUUID(),sequence:body.sequence,devices:[],versions:[...published.values()]});
 }));
 await expect(exchangeProtections("publish",rows)).rejects.toThrow("Released");
 expect(localProtections(namespace).filter(row=>row.protectionInvalid).map(row=>row.id)).toEqual([rows[1].id]);
});
it("uses an explicit temporary identity for two creations with the same start",async()=>{
 cloud();
 for(const id of [-11,-12])captureProtection(namespace,id,{...value,id},null);
 const op=reserveProtectedWrite("/api/time-entries",{method:"POST",headers:{"x-deeplog-client-entry":"-12"},body:JSON.stringify({start:value.start})});
 const request=await op.prepare();
 expect(new Headers(request.headers).has("x-deeplog-client-entry")).toBe(false);
 expect(localProtections(namespace).filter(row=>row.dispatched).map(row=>row.entryId)).toEqual([-12]);
});

it("refreshes the device watermark once without invalidating a healthy draft",async()=>{
 const row=captureProtection(namespace,41,value,value);
 const requests:number[]=[];
 vi.stubGlobal("fetch",vi.fn(async(_url,init:RequestInit)=>{
   if(!init.body)return Response.json({account,ledger:ledgerId,sequence:40,devices:[],versions:[]});
   const body=JSON.parse(String(init.body));
   requests.push(body.sequence);
   return body.sequence<=40?Response.json({code:"DEEPLOG_STALE_SEQUENCE"},{status:409}):
    Response.json({account,ledger:ledgerId,sequence:body.sequence,devices:[],versions:body.rows});
 }));
 await exchangeProtections("publish",[row]);
 expect(requests).toEqual([1,41]);
 expect(localProtections(namespace)[0].protectionInvalid).toBeFalsy();
});

it("accepts a stale discard only after confirming the draft is gone",async()=>{
  const {discardPendingVersion}=await import("./transport");
  const row=captureProtection(namespace,41,value,value);
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({error:"Changed"},{status:409}))
    .mockResolvedValueOnce(Response.json({account,versions:[],claimed:null}))
    .mockResolvedValueOnce(Response.json({account,ledger:crypto.randomUUID(),sequence:0,devices:[],versions:[]}));
  vi.stubGlobal("fetch",fetch);
  await discardPendingVersion(row);
  expect(fetch.mock.calls.map(([,init])=>init.method)).toEqual(["POST","GET","GET"]);
});

it("does not discard a newer pending version after refresh",async()=>{
  const {discardPendingVersion}=await import("./transport");
  const {pendingSnapshot}=await import("./snapshot");
  const row=captureProtection(namespace,41,value,value);
  const newer=pendingSnapshot({...row,version:row.version+1});
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({error:"Changed"},{status:409}))
    .mockResolvedValueOnce(Response.json({account,versions:[newer],claimed:null}));
  vi.stubGlobal("fetch",fetch);
  await expect(discardPendingVersion(row)).rejects.toThrow("Changed");
  expect(fetch.mock.calls.map(([,init])=>init.method)).toEqual(["POST","GET"]);
});

it("retires another browser's clock and rounded stop only against a confirmed stopped baseline",async()=>{
 const saved={...value,stop:"2026-01-01T11:00:00Z",duration:3600};
 const clock={id:crypto.randomUUID(),entryId:value.id,device:crypto.randomUUID(),state:"active" as const,
   value,base:{...value,duration:-Math.floor(Date.parse(value.start)/1000)},version:4,updatedAt:1};
 const stop={...clock,id:crypto.randomUUID(),base:saved,value:{...saved,stop:"2026-01-01T11:00:00.100Z"}};
 const changed={...clock,id:crypto.randomUUID(),value:{...value,project_id:12}};
 const newer={...clock,id:crypto.randomUUID()};
 const rows=[clock,stop,changed,newer];
 const discarded:string[]=[];
 vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
   const body=JSON.parse(String(init.body??"{}"));
   if(url.endsWith("/pending-versions")){
     if(body.operation==="discard")for(const choice of body.rows)discarded.push(choice.id);
     return Response.json({account,versions:rows.filter(row=>!discarded.includes(row.id)),claimed:null});
   }
   expect(url).toMatch(/protections$/);
   return Response.json({account,ledger:crypto.randomUUID(),sequence:0,devices:[{id:syncDevice(),acknowledged:true}],
     versions:rows.filter(row=>!discarded.includes(row.id)).map(row=>sharedMetadata(row===newer?{...row,version:5}:row))});
 }));
 await synchronizeProtections();
 expect(discarded).toEqual([]);
 observeEntries([saved]);
 await synchronizeProtections();
 await synchronizeProtections();
 expect(discarded).toEqual([clock.id,stop.id]);
});

it("keeps the first start identity and zero duration when the next start follows 59ms later", async () => {
  cloud();
  const start = "2026-01-01T10:00:00.100Z", stop = "2026-01-01T10:00:00.159Z";
  const requestId = crypto.randomUUID();
  const first = captureProtection(namespace, -81, { ...value, id: -81, start }, null, undefined, requestId);
  expect(first.createRequestId).toBe(requestId);
  captureProtection(namespace, -82, { ...value, id: -82, start: stop }, null);
  // The preview was retired before the delayed create reached the transport.
  resolveLocal(namespace, first);
  const op = reserveProtectedWrite("/api/time-entries", {
    method: "POST", headers: { "x-deeplog-client-entry": "-81", "x-deeplog-request-id": requestId },
    body: JSON.stringify({ start, stop, description: value.description }),
  });
  const request = await op.prepare();
  expect(new Headers(request.headers).get("x-deeplog-request-id")).toBe(requestId);
  const active = localProtections(namespace).filter(row => row.state === "active");
  expect(active.find(row => row.createRequestId === requestId)).toMatchObject({
    entryId: -81, value: { id: -81, start, stop, duration: 0 },
  });
  expect(active.find(row => row.entryId === -82)?.value?.stop).toBeNull();
});
