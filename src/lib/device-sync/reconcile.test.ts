import {beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),native:true,guard:vi.fn(),external:vi.fn()}));
vi.mock("@/lib/tracking/runtime",async original=>({...await original<typeof import("@/lib/tracking/runtime")>(),trackingRoute:(handler:unknown)=>handler,trackingStore:async()=>mock.native?{rpc:mock.rpc}:null,trackingRequest:{getStore:()=>({key:"example-request"})}}));
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async()=>({workspaceId:37})}));
vi.mock("./guard",async original=>({...await original<typeof import("./guard")>(),protectEntryWrite:mock.guard}));
vi.mock("./reconcile-toggl",()=>({reconcileToggl:mock.external}));
import {POST} from "@/app/api/time-entries/reconcile/route";
import {TrackingError} from "@/lib/tracking/runtime";
const protection="00000000-0000-4000-8000-000000000083",device="00000000-0000-4000-8000-000000000081";
const body={description:"Example activity",start:"2026-01-01T10:00:00Z",stop:null,duration:-1,project_id:null,tag_ids:[],entry_id:null,stopped_at:"2026-01-01T12:00:00Z",_deeplog_current:{id:41,start:"2026-01-01T11:00:00Z",stop:null}};
function request(value:unknown=body){return new NextRequest("https://example.com/api/time-entries/reconcile",{method:"POST",headers:{"Content-Type":"application/json","x-deeplog-protection-id":protection},body:JSON.stringify(value)});}
beforeEach(()=>{mock.external.mockReset().mockResolvedValue(Response.json({createdEntry:{id:43}}));mock.native=true;mock.rpc.mockReset().mockResolvedValue({createdEntry:{...body,id:43}});mock.guard.mockReset().mockResolvedValue({_deeplog_device:device});});
it("uses one authenticated RPC for both timer changes and allowlists local fields",async()=>{
 const response=await POST(request({...body,p_owner:"untrusted",unwanted:"ignored"}));expect(response.status).toBe(200);
 expect(mock.guard).toHaveBeenCalledWith(expect.anything(),expect.anything(),null,false);
 expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("tracking_reconcile_timer",{p_id:null,p_workspace:37,p_body:{description:body.description,start:body.start,stop:null,project_id:null,tag_ids:[]},p_key:"example-request",p_device:device,p_protection:protection,p_current:body._deeplog_current,p_stopped_at:body.stopped_at});
});
it.each([{...body,_deeplog_current:undefined},{...body,entry_id:41},{...body,stop:"2026-01-01T12:00:00Z"}])("rejects missing comparisons and completed-timer requests before mutation",async value=>{
 const response=await POST(request(value));expect(response.status).toBe(400);expect(mock.rpc).not.toHaveBeenCalled();expect((await response.json()).code).toBe("DEEPLOG_CREATE_NOT_APPLIED");
});
it("routes session recovery through guarded Toggl writes",async()=>{mock.native=false;const settleCreation=vi.fn();mock.guard.mockResolvedValueOnce({settleCreation});expect((await POST(request())).status).toBe(200);expect(mock.guard).toHaveBeenCalledWith(expect.anything(),expect.anything(),null,{start:body.start});expect(mock.external).toHaveBeenCalledWith({workspaceId:37},body,settleCreation);expect(mock.rpc).not.toHaveBeenCalled();});
it("only declares a definite rejection when storage confirms rollback",async()=>{
 mock.rpc.mockRejectedValueOnce(new TrackingError("Review changed timer",409));let response=await POST(request());expect(response.status).toBe(409);expect((await response.json()).code).toBe("DEEPLOG_CREATE_NOT_APPLIED");
 mock.rpc.mockRejectedValueOnce(new TrackingError("Unavailable",503));response=await POST(request());expect(response.status).toBe(503);expect((await response.json()).code).toBeUndefined();
});

it("keeps the full protection check when restoring an existing Toggl entry",async()=>{
  mock.native=false;
  const result=await POST(request({...body,entry_id:41,_deeplog_expected:body._deeplog_current}));
  expect(result.status).toBe(200);
  expect(mock.guard).toHaveBeenCalledWith(expect.anything(),expect.anything(),41,true);
});
