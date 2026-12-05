import {beforeEach,afterEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),upstream:vi.fn(),native:vi.fn(async()=>null)}));
vi.mock("@supabase/supabase-js",()=>({createClient:()=>({rpc:mock.rpc})}));
vi.mock("@/lib/tracking/runtime",async original=>({...await original<typeof import("@/lib/tracking/runtime")>(),trackingRoute:(handler:unknown)=>handler,trackingStore:mock.native}));
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:mock.upstream}));
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async(request:NextRequest)=>{if(!request.headers.get("x-toggl-session-token"))throw Error("Session required");return {userId:17,workspaceId:31,sessionToken:request.headers.get("x-toggl-session-token"),organizationId:51,profileTimeZone:"UTC"};},createErrorResponse:(error:string,status=500)=>Response.json({error},{status})}));
import {POST as publish,GET as list} from "@/app/api/tracking/protections/route";
import {PATCH} from "@/app/api/time-entries/[id]/route";
import {protectEntryWrite} from "./guard";
import {entryVersion,sharedMetadata} from "./model";
const phone="00000000-0000-4000-8000-000000000091",laptop="00000000-0000-4000-8000-000000000092";
const id="00000000-0000-4000-8000-000000000093";
const value=entryVersion({id:41,description:"Example activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1});
const row=sharedMetadata({id,device:phone,entryId:41,version:1,state:"active",value,base:value,updatedAt:1});
const request=(path:string,device:string,token="invented-session-a",body?:unknown,headers:Record<string,string>={})=>new NextRequest("https://example.com/api/"+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json","x-deeplog-device-id":device,"x-toggl-session-token":token,...headers},...(body?{body:JSON.stringify(body)}:{})});
beforeEach(()=>{vi.stubEnv("SUPABASE_URL","https://storage.example.com");vi.stubEnv("SUPABASE_SECRET_KEY","invented-test-key");mock.rpc.mockResolvedValue({data:{ledger:id,sequence:0,devices:[],versions:[row]},error:null});mock.upstream.mockReset();});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks();});
it("groups different session credentials by the same verified user and workspace",async()=>{
  expect((await list(request("tracking/protections",phone))).status).toBe(200);
  expect((await list(request("tracking/protections",laptop,"invented-session-b"))).status).toBe(200);
  expect(mock.rpc.mock.calls.map(call=>call[1].p_account)).toEqual(["toggl:17:31","toggl:17:31"]);
  expect(JSON.stringify(mock.rpc.mock.calls)).not.toContain("invented-session");
});
it("does not accept another device's identity or a browser-supplied account",async()=>{
  const response=await publish(request("tracking/protections",laptop,"invented-session-a",{operation:"publish",sequence:1,account:"18:32",rows:[row]}));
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
  const response=await publish(request("tracking/protections",phone,"invented-session-a",{operation:"publish",sequence:1,rows:[{...row,value,base:value,description:"Private draft"}]}));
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
