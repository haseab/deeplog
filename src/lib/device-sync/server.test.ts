import {describe,beforeEach,afterEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),upstream:vi.fn(),native:vi.fn<() => Promise<unknown>>(async()=>null)}));
vi.mock("@supabase/supabase-js",()=>({createClient:()=>({rpc:mock.rpc})}));
vi.mock("@/lib/tracking/runtime",async original=>({...await original<typeof import("@/lib/tracking/runtime")>(),trackingRoute:(handler:unknown)=>handler,trackingStore:mock.native}));
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:mock.upstream}));
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async(request:NextRequest)=>{if(!request.headers.get("x-toggl-session-token"))throw Error("Session required");return {userId:17,workspaceId:31,sessionToken:request.headers.get("x-toggl-session-token"),organizationId:51,profileTimeZone:"UTC"};},createErrorResponse:(error:string,status=500)=>Response.json({error},{status})}));
import {POST as pending,GET as pendingList} from "@/app/api/tracking/pending-versions/route";
import {POST as publish,GET as list} from "@/app/api/tracking/protections/route";
import {POST as stopCurrent} from "@/app/api/time-entries/actions/route";
import {POST as startTimer} from "@/app/api/time-entries/analytics-route";
import {PATCH} from "@/app/api/time-entries/[id]/route";
import {protectEntryWrite} from "./guard";
import {entryVersion,sharedMetadata} from "./model";
const phone="00000000-0000-4000-8000-000000000091",laptop="00000000-0000-4000-8000-000000000092";
const id="00000000-0000-4000-8000-000000000093";
const value=entryVersion({id:41,description:"Example activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
const row=sharedMetadata({id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1});
const request=(path:string,device:string,token="invented-session-a",body?:unknown,headers:Record<string,string>={})=>new NextRequest("https://example.com/api/"+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json","x-deeplog-device-id":device,"x-toggl-session-token":token,...headers},...(body?{body:JSON.stringify(body)}:{})});
beforeEach(()=>{mock.native.mockResolvedValue(null);vi.stubEnv("SUPABASE_URL","https://storage.example.com");vi.stubEnv("SUPABASE_SECRET_KEY","invented-test-key");mock.rpc.mockResolvedValue({data:{ledger:id,sequence:0,devices:[],versions:[row]},error:null});mock.upstream.mockReset();});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
it("groups different session credentials by the same verified user and workspace",async()=>{
  expect((await list(request("tracking/protections",phone))).status).toBe(200);
  expect((await list(request("tracking/protections",laptop,"invented-session-b"))).status).toBe(200);
  expect(mock.rpc.mock.calls.map(call=>call[1].p_account)).toEqual(["toggl:17:31","toggl:17:31"]);
  expect(JSON.stringify(mock.rpc.mock.calls)).not.toContain("invented-session");
});
it("does not accept another device's identity or a browser-supplied account",async()=>{
  const response=await publish(request("tracking/protections",laptop,"invented-session-a",{operation:"publish-pending",sequence:1,account:"18:32",snapshots:[{id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1}]}));
  expect(response.status).toBe(403);expect(mock.rpc).not.toHaveBeenCalled();
});
it("refuses a laptop write when the phone has a published pending version",async()=>{
  const response=await PATCH(request("time-entries/41",laptop,"invented-session-a",{start:"2026-01-01T08:00:00Z"}),{params:Promise.resolve({id:"41"})});
  expect(response.status).toBe(409);expect(mock.upstream).not.toHaveBeenCalled();
});
it("rejects stale timing when a previously offline phone finally uploads",async()=>{
  mock.upstream.mockResolvedValue(Response.json({...value,start:"2026-01-01T08:00:00Z",workspace_id:31,user_id:17}));
  const response=await PATCH(request("time-entries/41",phone,"invented-session-a",{start:"2026-01-01T09:00:00Z",_deeplog_expected:{start:value.start,stop:null}},{"x-deeplog-protection-id":id}),{params:Promise.resolve({id:"41"})});
  expect(response.status).toBe(409);expect(mock.upstream).toHaveBeenCalledOnce();
});
it("does not allow a queued write to revive a resolved version",async()=>{
  mock.rpc.mockResolvedValue({data:{ledger:id,sequence:0,devices:[],versions:[]},error:null});
  const response=await PATCH(request("time-entries/41",phone,"invented-session-a",{start:value.start},{"x-deeplog-protection-id":id}),{params:Promise.resolve({id:"41"})});
  expect(response.status).toBe(409);expect(mock.upstream).not.toHaveBeenCalled();
});
it("fails closed when shared protection storage is unavailable",async()=>{
  mock.rpc.mockResolvedValue({data:null,error:{code:"XX000"}});
  const response=await PATCH(request("time-entries/41",laptop,"invented-session-a",{start:value.start}),{params:Promise.resolve({id:"41"})});
  expect(response.status).toBe(503);expect(mock.upstream).not.toHaveBeenCalled();
});

it("rejects snapshot contents rather than persisting unexpected metadata fields",async()=>{
  const response=await publish(request("tracking/protections",phone,"invented-session-a",{operation:"publish-pending",sequence:1,snapshots:[{id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1,sessionToken:"invented-secret"}]}));
  expect(response.status).toBe(400);expect(mock.rpc).not.toHaveBeenCalled();
});
it("does not let a resolved protection authorize a delayed timer write",async()=>{
  mock.rpc.mockResolvedValue({data:{ledger:id,sequence:0,devices:[],versions:[{...row,state:"resolved"}]},error:null});
  const response=await PATCH(request("time-entries/41",phone,"invented-session-a",{start:value.start},{"x-deeplog-protection-id":id}),{params:Promise.resolve({id:"41"})});
  expect(response.status).toBe(409);expect(mock.upstream).not.toHaveBeenCalled();
});
it("validates ledger acknowledgments and forwards the verified account",async()=>{
  expect((await publish(request("tracking/protections",phone,"invented-session-a",{operation:"ack",sequence:2,ledger:id,rows:[]}))).status).toBe(200);
  expect(mock.rpc.mock.calls[0][1]).toMatchObject({p_account:"toggl:17:31",p_operation:"ack",p_ledger:id,p_sequence:2});
  mock.rpc.mockClear();
  expect((await publish(request("tracking/protections",phone,"invented-session-a",{operation:"ack",sequence:3,rows:[]}))).status).toBe(400);
  expect(mock.rpc).not.toHaveBeenCalled();
});

it("allows recovery of a completed timer while another device has a new pending timer",async()=>{
  mock.rpc.mockResolvedValue({data:{ledger:id,sequence:0,devices:[],versions:[{...row,entryId:null,scope:"timer"}]},error:null});
  const session={sessionToken:"invented-session-a",userId:17,workspaceId:31,organizationId:51,profileTimeZone:"UTC"};
  await expect(protectEntryWrite(request("time-entries",laptop),session,null,false)).resolves.toEqual({_deeplog_device:laptop});
  await expect(protectEntryWrite(request("time-entries",laptop),session,null,true)).rejects.toThrow("pending version on another device");
});

it("does not let a foreign completed draft block an unrelated new running timer",async()=>{
  mock.rpc.mockResolvedValue({data:{ledger:id,sequence:0,devices:[],versions:[{...row,entryId:null,scope:"entry"}]},error:null});
  const session={sessionToken:"invented-session-a",userId:17,workspaceId:31,organizationId:51,profileTimeZone:"UTC"};
  await expect(protectEntryWrite(request("time-entries",laptop),session,null,true)).resolves.toEqual({_deeplog_device:laptop});
});

it("shares pending contents only through the authenticated account-private endpoint",async()=>{
 const snapshot={id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1};
 mock.rpc.mockImplementation(async(name,args)=>({data:name==="tracking_pending_versions"?{versions:args.p_rows,claimed:null}:{ledger:id,sequence:0,devices:[],versions:[row]},error:null}));
 const response=await pending(request("tracking/pending-versions",phone,"invented-session-a",{operation:"publish",rows:[snapshot],account:"untrusted-account"}));
 expect(response.status).toBe(200);expect(response.headers.get("Cache-Control")).toBe("private, no-store");
 expect(mock.rpc).toHaveBeenCalledWith("tracking_pending_versions",expect.objectContaining({p_account:"toggl:17:31",p_device:phone,p_rows:[snapshot]}));
});
it("rejects extra snapshot fields and device impersonation before storing contents",async()=>{
 const snapshot={id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1,sessionToken:"invented-secret"};
 await expect(pending(request("tracking/pending-versions",phone,"invented-session-a",{operation:"publish",rows:[snapshot]}))).rejects.toThrow("Invalid pending versions");
 await expect(pending(request("tracking/pending-versions",laptop,"invented-session-a",{operation:"publish",rows:[{...snapshot,sessionToken:undefined}]}))).rejects.toThrow("Invalid pending versions");
 expect(mock.rpc).not.toHaveBeenCalled();
});
it("requires a verified session before reading shared pending contents",async()=>{
 expect((await pendingList(request("tracking/pending-versions",phone,""))).status).toBe(401);expect(mock.rpc).not.toHaveBeenCalled();
});
it("saves a native start independently of a foreign pending timer and stale baseline",async()=>{
 const rpc=vi.fn().mockResolvedValue({createdEntry:{...value,id:42},stoppedEntry:value});
 mock.native.mockResolvedValue({rpc,config:{ownerId:"00000000-0000-4000-8000-000000000096"}});
 const response=await startTimer(request("time-entries",laptop,"invented-session-a",{
  start:"2026-01-01T11:00:00Z",description:"New activity",_deeplog_action:"start",
  _deeplog_current:{id:99,start:"2026-01-01T01:00:00Z"},project_id:null,
 },{"x-deeplog-request-id":"00000000-0000-4000-8000-000000000095"}));
 expect(response.status).toBe(201);expect(mock.upstream).not.toHaveBeenCalled();
 expect(rpc).toHaveBeenCalledWith("tracking_timer_action",expect.objectContaining({p_action:"start",p_at:"2026-01-01T11:00:00Z",p_body:{description:"New activity",project_id:null,tag_ids:[],_deeplog_device:laptop}}));
});
it("rejects a stop acknowledgement for a different timer",async()=>{
 const rpc=vi.fn().mockResolvedValue({stoppedEntry:{...value,id:42,stop:"2026-01-01T11:00:00Z"}});
 mock.native.mockResolvedValue({rpc,config:{ownerId:"00000000-0000-4000-8000-000000000096"}});
 const response=await PATCH(request("time-entries/41",laptop,"invented-session-a",{stop:"2026-01-01T11:00:00Z",_deeplog_action:"stop"},{"x-deeplog-request-id":"00000000-0000-4000-8000-000000000095"}),{params:Promise.resolve({id:"41"})});
 expect(response.status).toBe(409);
 expect(rpc).toHaveBeenCalledWith("tracking_stop_entry",expect.objectContaining({p_target:41,p_action:"stop",p_at:"2026-01-01T11:00:00Z",p_body:{_deeplog_device:laptop}}));
 expect(mock.upstream).not.toHaveBeenCalled();
});
it("does not allow an action marker to smuggle historical edits into a stop",async()=>{
 const rpc=vi.fn();mock.native.mockResolvedValue({rpc,config:{ownerId:"00000000-0000-4000-8000-000000000096"}});
 const response=await PATCH(request("time-entries/41",laptop,"invented-session-a",{stop:"2026-01-01T11:00:00Z",start:value.start,_deeplog_action:"stop"}),{params:Promise.resolve({id:"41"})});
 expect(response.status).toBe(400);expect(rpc).not.toHaveBeenCalled();
});

it("keeps a failed native action response uncertain until its receipt is checked",async()=>{
 const {TrackingError}=await import("@/lib/tracking/runtime");
 const rpc=vi.fn().mockRejectedValue(new TrackingError("Storage unavailable",503));
 mock.native.mockResolvedValue({rpc,config:{ownerId:"00000000-0000-4000-8000-000000000096"}});
 const response=await startTimer(request("time-entries",laptop,"invented-session-a",{start:"2026-01-01T11:00:00Z",_deeplog_action:"start",project_id:null},{"x-deeplog-request-id":"00000000-0000-4000-8000-000000000095"}));
 expect(response.status).toBe(503);expect((await response.json()).code).not.toBe("DEEPLOG_CREATE_NOT_APPLIED");
});

it("can stop the saved timer when the browser only has an unsaved local timer",async()=>{
 const rpc=vi.fn().mockResolvedValue({createdEntry:null,stoppedEntry:{...value,stop:"2026-01-01T11:00:00Z"}});
 mock.native.mockResolvedValue({rpc,config:{ownerId:"00000000-0000-4000-8000-000000000096"}});
 const response=await stopCurrent(request("time-entries/actions",laptop,"invented-session-a",{stop:"2026-01-01T11:00:00Z"},{"x-deeplog-request-id":"00000000-0000-4000-8000-000000000095"}));
 expect(response.status).toBe(200);expect(rpc).toHaveBeenCalledWith("tracking_timer_action",expect.objectContaining({p_action:"stop"}));
 expect(mock.upstream).not.toHaveBeenCalled();
});

function savedCleanup(versions:unknown[],saved:unknown[]) {
 const entries=vi.fn<(query:(builder:unknown)=>unknown)=>Promise<unknown[]>>(async()=>saved);
 mock.native.mockResolvedValue({config:{ownerId:"00000000-0000-4000-8000-000000000096"},client:{rpc:mock.rpc},entries});
 let current=versions;
 mock.rpc.mockImplementation(async(_name,args)=>{
  if(args.p_operation==="discard") current=current.filter(row=>!(typeof row==="object"&&row!==null&&"id" in row&&row.id===args.p_id));
  return {data:{versions:current,claimed:null},error:null};
 });
 return entries;
}
it("retires an exactly saved native recovery copy using its checked version",async()=>{
 const snapshot={id,device:phone,entryId:41,version:2,state:"active",value,base:value,updatedAt:1};
 const entries=savedCleanup([snapshot],[{...value,start:"2026-01-01T10:00:00+00:00",duration:-1767261600}]);
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect(response.status).toBe(200);expect((await response.json()).versions).toEqual([]);
 expect(mock.rpc).toHaveBeenCalledWith("tracking_pending_versions",expect.objectContaining({p_operation:"discard",p_id:id,p_version:2,p_account:"deeplog:00000000-0000-4000-8000-000000000096:17:31"}));
 const query={eq:vi.fn().mockReturnThis(),in:vi.fn().mockReturnThis()};entries.mock.calls[0][0](query);
 expect(query.eq.mock.calls).toEqual([["workspace_source_id",31],["user_source_id",17]]);
});
it("retains a native recovery copy that differs from saved content",async()=>{
 const snapshot={id,device:phone,entryId:41,version:2,state:"active",value:{...value,description:"Unsaved change"},base:value,updatedAt:1};
 savedCleanup([snapshot],[value]);
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect((await response.json()).versions).toEqual([snapshot]);
 expect(mock.rpc.mock.calls.some(([,args])=>args.p_operation==="discard")).toBe(false);
});
it("retains missing entries, pending deletions and uncertain creations",async()=>{
 const snapshot={id,device:phone,entryId:41,version:2,state:"active",value,base:value,updatedAt:1};
 const versions=[snapshot,{...snapshot,id:crypto.randomUUID(),value:null},{...snapshot,id:crypto.randomUUID(),entryId:-41,value:{...value,id:-41},base:null}];
 savedCleanup(versions,[]);
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect((await response.json()).versions).toHaveLength(3);
 expect(mock.rpc.mock.calls.some(([,args])=>args.p_operation==="discard")).toBe(false);
});
it("keeps a newer pending publication when cleanup loses a version race",async()=>{
 const snapshot={id,device:phone,entryId:41,version:2,state:"active",value,base:value,updatedAt:1};
 const newer={...snapshot,version:3,value:{...value,description:"New edit"}};
 savedCleanup([snapshot],[value]);let listed=0;
 mock.rpc.mockImplementation(async(_name,args)=>args.p_operation==="discard"?{data:null,error:{code:"P0001"}}:{data:{versions:[listed++?newer:snapshot],claimed:null},error:null});
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect((await response.json()).versions).toEqual([newer]);
 expect(mock.rpc.mock.calls.filter(([,args])=>args.p_operation==="discard")).toHaveLength(1);
});
it("retains copies if authoritative saved entries cannot be checked",async()=>{
 const snapshot={id,device:phone,entryId:41,version:2,state:"active",value,base:value,updatedAt:1};
 const entries=savedCleanup([snapshot],[value]);entries.mockRejectedValue(Error("Storage unavailable"));
 await expect(pendingList(request("tracking/pending-versions",laptop))).rejects.toThrow("Storage unavailable");
 expect(mock.rpc.mock.calls.some(([,args])=>args.p_operation==="discard")).toBe(false);
});

it.each([false,true])("publishes the draft and its protection with one account-scoped transaction (native %s)",async native=>{
 const snapshot={id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1};
 if(native)mock.native.mockResolvedValue({config:{ownerId:"00000000-0000-4000-8000-000000000096"},client:{rpc:mock.rpc}});
 mock.rpc.mockResolvedValue({data:{ledger:id,sequence:1,devices:[],versions:[row],pendingVersions:[snapshot]},error:null});
 const response=await publish(request("tracking/protections",phone,"invented-session-a",{operation:"publish-pending",sequence:1,snapshots:[snapshot],account:"untrusted-account"}));
 expect(response.status).toBe(200);expect(response.headers.get("Cache-Control")).toBe("private, no-store");
 expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("tracking_publish_pending",{p_account:native?"deeplog:00000000-0000-4000-8000-000000000096:17:31":"toggl:17:31",p_device:phone,p_rows:[snapshot],p_sequence:1});
 expect((await response.json()).pendingVersions).toEqual([snapshot]);
});
it("refuses old metadata-only clients without creating a blocking record",async()=>{
 const response=await publish(request("tracking/protections",phone,"invented-session-a",{operation:"publish",sequence:1,rows:[row]}));
 expect(response.status).toBe(426);expect((await response.json()).code).toBe("DEEPLOG_ATOMIC_PUBLISH_REQUIRED");expect(mock.rpc).not.toHaveBeenCalled();
});
it("does not fall back to a separate metadata write when atomic draft storage fails",async()=>{
 const snapshot={id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1};
 mock.rpc.mockResolvedValue({data:null,error:{code:"XX000"}});
 const response=await publish(request("tracking/protections",phone,"invented-session-a",{operation:"publish-pending",sequence:1,snapshots:[snapshot]}));
 expect(response.status).toBe(503);expect(mock.rpc).toHaveBeenCalledOnce();expect(mock.upstream).not.toHaveBeenCalled();
});
it("validates the actual snapshot batch byte limit before any transaction",async()=>{
 const snapshot={id,device:phone,entryId:41,version:1,state:"active",value:{...value,description:"x".repeat(700000)},base:value,updatedAt:1};
 const response=await publish(request("tracking/protections",phone,"invented-session-a",{operation:"publish-pending",sequence:1,snapshots:[snapshot,snapshot]}));
 expect(response.status).toBe(413);expect(mock.rpc).not.toHaveBeenCalled();
});

it("settles a temporary creation from the original receipt while retaining later edits",async()=>{
 const snapshot={id,device:phone,entryId:-41,version:2,state:"active",value:{...value,id:-41},base:null,updatedAt:1,createRequestId:crypto.randomUUID()};
 const edited={...snapshot,id:crypto.randomUUID(),value:{...snapshot.value,description:"Subsequent edit"}};
 savedCleanup([snapshot,edited],[]);
 mock.native.mockResolvedValue({config:{ownerId:"00000000-0000-4000-8000-000000000096"},client:{rpc:mock.rpc},rpc:async()=>({[snapshot.createRequestId]:value})});
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect((await response.json()).versions).toEqual([edited]);
});

it("only retires an automatically bounded start from a proven receipt with unchanged metadata",async()=>{
 const row={id,device:phone,entryId:-41,version:2,state:"active",value:{...value,id:-41,stop:null,duration:-1},base:null,updatedAt:1,createRequestId:crypto.randomUUID()};
 const other={...row,id:crypto.randomUUID(),createRequestId:crypto.randomUUID()};
 const edited={...row,id:crypto.randomUUID(),value:{...row.value,description:"Later"}};
 savedCleanup([row,other,edited],[]);
 const bounded={...value,stop:new Date(Date.parse(value.start)+60000).toISOString(),duration:60};
 mock.native.mockResolvedValue({config:{ownerId:"00000000-0000-4000-8000-000000000096"},client:{rpc:mock.rpc},rpc:async()=>({
   [row.createRequestId]:{...bounded,boundedStart:true},[other.createRequestId]:bounded,
 })});
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect((await response.json()).versions).toEqual([other,edited]);
});

describe("Toggl timer boundaries with another browser's pending edit", () => {
  const boundary = "2026-01-01T11:00:00Z";
  const draft = {
    id, device: phone, state: "active", version: 1, entryId: value.id, value: { ...value, project_id: 22 }, base: value, updatedAt: 1,
  };
  const switchTimer = () => startTimer(request("time-entries", laptop, "invented-session-b", {
    start: boundary, previous_entry_id: value.id, _deeplog_current: value,
  }));
  const patch = (fields: object) => PATCH(request("time-entries/41", laptop, "invented-session-b", fields),
    { params: Promise.resolve({id:"41"}) });

  function publishDraft(snapshot: object | null) {
    mock.rpc.mockImplementation(async name => ({error:null, data:name === "tracking_pending_versions"
      ? {versions:snapshot ? [snapshot] : [], claimed:null}
      : {ledger:id,sequence:0,devices:[],versions:[row]}}));
    mock.upstream.mockImplementation(async (_url, init) => Response.json({
      ...value, workspace_id:31, user_id:17,
      ...(init.body ? JSON.parse(init.body) : {}), id:init.method==="POST" ? 42 : 41,
    }));
  }

  it("merges a description alongside an independent Toggl project draft", async()=>{
    publishDraft(draft);
    const response=await patch({description:"Later",_deeplog_fields:{description:value.description}});
    expect(response.status).toBe(200);
    expect(JSON.parse(mock.upstream.mock.calls[1][1].body)).toEqual({description:"Later"});
  });

  it("preserves overlapping and stale fields for review without sending a PUT",async()=>{
    publishDraft(draft);
    expect((await patch({project_id:33,_deeplog_fields:{project_id:null}})).status).toBe(409);
    expect((await patch({description:"Later",_deeplog_fields:{description:"Stale"}})).status).toBe(409);
    expect(mock.upstream.mock.calls.some(([,init])=>init.method==="PUT")).toBe(false);
  });

  it("stops the previous timer and starts its successor without writing or resolving the other project", async () => {
    publishDraft(draft);
    expect((await switchTimer()).status).toBe(201);
    const writes=mock.upstream.mock.calls.filter(([,init])=>init.body);
    expect(writes.map(([,init])=>init.method)).toEqual(["PUT","POST"]);
    expect(JSON.parse(writes[0][1].body)).toEqual({stop:boundary});
    expect(JSON.parse(writes[1][1].body).start).toBe(boundary);
    expect(mock.rpc.mock.calls.every(([,args])=>["inspect","list"].includes(args.p_operation))).toBe(true);
  });

  it("allows a new start past interrupted blank backups but blocks uncertain or stale versions", async () => {
    publishDraft(draft);
    const preview = { ...draft, state:"active" as const, entryId:-42, base:null,
      value:{...value,id:-42,description:""} };
    const rejected = { ...preview, id:crypto.randomUUID(), createRequestId:crypto.randomUUID(),
      dispatched:false, creationUncertain:false };
    const versions = [preview,rejected].map(sharedMetadata);
    for (const change of [{creationUncertain:true},{version:2},{value:{...preview.value,description:"Edited"}},{}]) {
      mock.rpc.mockImplementation(async name => ({error:null, data:name === "tracking_pending_versions"
        ? {versions:[preview,{...rejected,...change}],claimed:null}
        : {ledger:id,sequence:0,devices:[],versions}}));
      expect((await switchTimer()).status).toBe(Object.keys(change).length ? 409 : 201);
    }
    expect(mock.upstream.mock.calls.filter(([,init])=>init.method==="POST")).toHaveLength(1);
  });

  function publishUnconfirmedStart() {
    publishDraft(draft);
    const pending = {
      ...draft, state: "active" as const, entryId: -43, base: null, runningBase: value,
      value: { ...value, id: -43, start: "2026-01-01T10:15:00Z" },
      createRequestId: crypto.randomUUID(), dispatched: true, creationUncertain: true,
    };
    mock.rpc.mockImplementation(async name => ({ error: null, data: name === "tracking_pending_versions"
      ? { versions: [pending], claimed: null }
      : { ledger: id, sequence: 0, devices: [], versions: [sharedMetadata(pending)] } }));
    return pending;
  }

  it("allows a later verified switch past a rejected creation without deleting or replaying it", async () => {
    const pending = publishUnconfirmedStart();
    pending.dispatched = false;
    pending.creationUncertain = false;
    expect((await switchTimer()).status).toBe(201);
    expect(mock.upstream.mock.calls[0][0]).toMatch(/\/current$/);
    expect(mock.upstream.mock.calls.filter(([,init])=>init.method==="POST")).toHaveLength(1);
    expect(mock.rpc.mock.calls.every(([,args])=>["inspect","list"].includes(args.p_operation))).toBe(true);
  });

  it("creates only the later timer on an idle account and preserves the uncertain draft", async () => {
    publishUnconfirmedStart();
    mock.upstream.mockResolvedValueOnce(Response.json(null));
    const result = await startTimer(request("time-entries", laptop, undefined, {
      start: boundary, _deeplog_require_idle: true,
    }));
    expect(result.status).toBe(201);
    expect(mock.upstream.mock.calls[0][0]).toMatch(/\/current$/);
    const writes = mock.upstream.mock.calls.filter(([, init]) => init.body);
    expect(writes.map(([, init]) => init.method)).toEqual(["POST"]);
    expect(JSON.parse(writes[0][1].body).start).toBe(boundary);
    expect(mock.rpc.mock.calls.every(([, args]) => ["inspect", "list"].includes(args.p_operation))).toBe(true);
  });

  it("switches only a verified live predecessor despite an older unconfirmed start", async () => {
    publishUnconfirmedStart();
    mock.upstream.mockResolvedValueOnce(Response.json({ ...value, id: 99 }));
    expect((await switchTimer()).status).toBe(409);
    expect(mock.upstream.mock.calls[0][0]).toMatch(/\/current$/);
    expect(mock.upstream.mock.calls.some(([, init]) => init.body)).toBe(false);
    expect((await switchTimer()).status).toBe(201);
    expect(mock.upstream.mock.calls.filter(([, init]) => init.body).map(([, init]) => init.method))
      .toEqual(["PUT", "POST"]);
  });

  it("does not retry an uncertain start or silently stop an unexpected timer", async () => {
    const pending = publishUnconfirmedStart();
    const retry = request("time-entries", laptop, undefined, { start: boundary, _deeplog_require_idle: true },
      { "x-deeplog-request-id": pending.createRequestId });
    expect((await startTimer(retry)).status).toBe(409);
    expect(mock.upstream).not.toHaveBeenCalled();
    for (const body of [
      { start: pending.value.start, _deeplog_require_idle: true },
      { start: boundary, _deeplog_require_idle: true },
      { start: boundary },
    ]) {
      expect((await startTimer(request("time-entries", laptop, undefined, body))).status).toBe(409);
    }
    expect(mock.upstream.mock.calls.filter(([, init]) => init.body)).toEqual([]);
  });

  it("ignores only the running clock encoding when another browser starts or stops", async () => {
    const base={...value,duration:-Math.floor(Date.parse(value.start)/1000)};
    publishDraft({...draft,base,value});
    expect((await switchTimer()).status).toBe(201);
    expect(mock.upstream.mock.calls.filter(([,init])=>init.body).map(([,init])=>init.method)).toEqual(["PUT","POST"]);
    expect(mock.rpc.mock.calls.every(([,args])=>["inspect","list"].includes(args.p_operation))).toBe(true);
    for(const change of [{creationUncertain:true},{version:2},{value:{...value,start:boundary}}]){
      publishDraft({...draft,base,value,...change});
      expect((await switchTimer()).status).toBe(409);
    }
  });

  it("allows a standalone stop but keeps mixed edits protected", async () => {
    publishDraft(draft);
    expect((await patch({stop:boundary,_deeplog_expected:{start:value.start,stop:null}})).status).toBe(200);
    expect((await patch({stop:boundary,project_id:33})).status).toBe(409);
    expect(mock.upstream.mock.calls.filter(([,init])=>init.body)).toHaveLength(1);
  });

  it.each([
    ["missing snapshot",null],
    ["different revision",{...draft,version:2}],
    ["pending start change",{...draft,value:{...draft.value,start:"2026-01-01T09:59:00Z"}}],
    ["pending stop",{...draft,value:{...draft.value,stop:boundary,duration:3600}}],
    ["pending deletion",{...draft,value:null}],
    ["missing baseline",{...draft,base:null}],
    ["unchanged copy",{...draft,value}],
  ])("still blocks a %s before making any Toggl request", async (_,snapshot) => {
    publishDraft(snapshot);
    expect((await switchTimer()).status).toBe(409);
    expect(mock.upstream).not.toHaveBeenCalled();
  });
});

it("retires only proven stopped creations with a legacy running duration",async()=>{
 const entry={...value,start:"2026-01-01T10:00:00.100Z",stop:"2026-01-01T10:00:00.159Z",duration:0};
 const row={id,device:phone,entryId:-81,version:4,state:"active",value:{...entry,id:-81,duration:-1},base:entry,updatedAt:1,createRequestId:crypto.randomUUID()};
 const edited={...row,id:crypto.randomUUID(),value:{...row.value,description:"Later edit"}};
 const distinct={...row,id:crypto.randomUUID(),createRequestId:crypto.randomUUID(),base:null};
 const differentStop={...row,id:crypto.randomUUID(),value:{...row.value,stop:"2026-01-01T10:00:00.160Z"}};
 const differentId={...row,id:crypto.randomUUID(),base:{...entry,id:999}};
 const durationEdit={...row,id:crypto.randomUUID(),value:{...row.value,duration:1}};
 savedCleanup([row,edited,distinct,differentStop,differentId,durationEdit],[]);
 mock.native.mockResolvedValue({config:{ownerId:"00000000-0000-4000-8000-000000000096"},client:{rpc:mock.rpc},rpc:async()=>({[row.createRequestId]:entry})});
 const response=await pendingList(request("tracking/pending-versions",laptop));
 expect((await response.json()).versions).toEqual([edited,distinct,differentStop,differentId,durationEdit]);
});

describe("Toggl start confirmed after departure", () => {
  const key = crypto.randomUUID();
  const start = "2026-01-01T10:00:00.713Z";
  const snapshot = {
    id, device:phone, version:1, state:"active" as const, entryId:-1, base:null,
    value:{...value,id:-1,start}, createRequestId:key, updatedAt:1,
  };
  function setup(latest = snapshot, failCleanup = false) {
    let active = true;
    mock.rpc.mockImplementation(async (name, args) => {
      if (name === "tracking_provider_step") return {data:{phase:args.p_phase}};
      if (name === "tracking_pending_versions") {
        if (args.p_operation === "discard") {
          if (failCleanup) return {error:{code:"P0001"}};
          active = false;
        }
        return {data:{versions:active ? [latest] : [],claimed:null}};
      }
      return {data:{ledger:id,sequence:1,devices:[],versions:active ? [sharedMetadata(snapshot)] : []}};
    });
    mock.upstream.mockImplementation(async (_url, init) => Response.json(init.method==="POST" ? value : null));
    return startTimer(request("time-entries", phone, undefined, {start,description:value.description},
      {"x-deeplog-request-id":key,"x-deeplog-protection-id":id}));
  }
  it("releases only the confirmed revision without waiting for the browser, allowing another device to start",async()=>{
    expect((await setup()).status).toBe(201);
    expect(mock.rpc).toHaveBeenCalledWith("tracking_pending_versions",expect.objectContaining({
      p_operation:"discard",p_id:id,p_device:phone,p_version:1,
    }));
    expect((await startTimer(request("time-entries", laptop, undefined, {start:"2026-01-01T11:00:00Z"}))).status).toBe(201);
  });
  it("preserves newer, edited or unrelated drafts",async()=>{
    for(const change of [{version:2},{createRequestId:crypto.randomUUID()},{value:{...snapshot.value,description:"Later"}}]){
      expect((await setup({...snapshot,...change})).status).toBe(201);
    }
    expect(mock.rpc.mock.calls.some(([,args])=>args.p_operation==="discard")).toBe(false);
  });
  it("does not replay a successful write on a cleanup race",async()=>{
    expect((await setup(snapshot,true)).status).toBe(201);
    expect(mock.upstream.mock.calls.filter(([,init])=>init.method==="POST")).toHaveLength(1);
    expect(mock.rpc.mock.calls.some(([,args])=>args.p_operation==="discard")).toBe(true);
  });
});
