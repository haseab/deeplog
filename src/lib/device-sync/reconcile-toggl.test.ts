import {beforeEach,expect,it,vi} from "vitest";
import {reconcileToggl} from "./reconcile-toggl";
import {TogglRateLimitError} from "@/lib/toggl-rate-limit";
const upstream=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:upstream}));
const session={sessionToken:"invented-session",workspaceId:37,userId:17,organizationId:23,profileTimeZone:"UTC"};
const current={id:41,description:"Current activity",start:"2026-01-01T11:00:00Z",stop:null,duration:-1,project_id:null,tag_ids:[],workspace_id:37,user_id:17};
const body={description:"Recovered activity",start:"2026-01-01T10:00:00Z",stop:null,project_id:null,tag_ids:[],entry_id:null,stopped_at:"2026-01-01T12:00:00Z",_deeplog_current:{id:41,start:current.start,stop:null}};
const created={...current,id:43,description:body.description,start:body.start};
const writes=()=>upstream.mock.calls.filter(([,init])=>init.method);
beforeEach(()=>{upstream.mockReset();upstream.mockImplementation(async(url,init)=>Response.json(!init.method?current:init.method==="POST"?created:{...current,stop:body.stopped_at,duration:3600}));});
it("checks the running timer, stops it at the decision time and creates once with Bearer session auth",async()=>{
 const settle = vi.fn();
 const response=await reconcileToggl(session,body,settle);expect(response.status).toBe(200);
 expect(settle).toHaveBeenCalledExactlyOnceWith(created);
 expect(await response.json()).toMatchObject({createdEntry:created,stoppedEntry:{id:41,stop:body.stopped_at}});
 expect(writes()).toHaveLength(2);
 expect(JSON.parse(writes()[0][1].body)).toEqual({stop:body.stopped_at});
 expect(JSON.parse(writes()[1][1].body)).toMatchObject({description:body.description,start:body.start,stop:null,workspace_id:37,user_id:17});
 for(const [,init] of upstream.mock.calls)expect(init.headers.Authorization).toBe("Bearer invented-session");
});
it("does not write when the current timer has changed",async()=>{
 upstream.mockResolvedValue(Response.json({...current,id:45}));
 const response=await reconcileToggl(session,body);expect(response.status).toBe(409);expect((await response.json()).code).toBe("DEEPLOG_CREATE_NOT_APPLIED");expect(writes()).toHaveLength(0);
});
it("rejects another workspace's current timer",async()=>{
 upstream.mockResolvedValue(Response.json({...current,workspace_id:38}));
 expect((await reconcileToggl(session,body)).status).toBe(403);expect(writes()).toHaveLength(0);
});
it("rechecks an identified saved entry before stopping anything",async()=>{
 const expected={...current,id:44,stop:"2026-01-01T11:30:00Z",duration:1800};
 upstream.mockImplementation(async(url)=>Response.json(url.endsWith('/current')?current:{...expected,description:"Changed elsewhere"}));
 expect((await reconcileToggl(session,{...body,entry_id:44,_deeplog_expected:expected})).status).toBe(409);expect(writes()).toHaveLength(0);
});
it("updates a confirmed identity without creating a duplicate",async()=>{
 upstream.mockImplementation(async(_url,init)=>Response.json(init.method?{...current,description:body.description,start:body.start}:current));
 expect((await reconcileToggl(session,{...body,entry_id:41,_deeplog_expected:current})).status).toBe(200);
 expect(writes()).toHaveLength(1);expect(writes()[0][1].method).toBe("PUT");expect(writes()[0][0]).toMatch(/time_entries\/41$/);
});
it("retains uncertainty when the save response is lost after a confirmed stop and never replays writes",async()=>{
 upstream.mockImplementation(async(_url,init)=>{if(init.method==="POST")throw new TypeError("Connection lost");return Response.json(init.method?{...current,stop:body.stopped_at,duration:3600}:current);});
 const response=await reconcileToggl(session,body);expect(response.status).toBe(503);expect((await response.json()).code).toBeUndefined();expect(writes()).toHaveLength(2);
});
it("does not create when stopping fails",async()=>{
 upstream.mockImplementation(async(_url,init)=>init.method?Response.json({},{status:403}):Response.json(current));
 const response=await reconcileToggl(session,body);expect(response.status).toBe(403);expect((await response.json()).code).toBe("DEEPLOG_CREATE_NOT_APPLIED");expect(writes()).toHaveLength(1);
});
it("preserves quota status and retry timing without replaying the operation",async()=>{
 upstream.mockRejectedValue(new TogglRateLimitError(60,"quota"));
 const response=await reconcileToggl(session,body);expect(response.status).toBe(402);expect(response.headers.get("Retry-After")).toBe("60");expect((await response.json()).code).toBe("TOGGL_QUOTA_EXHAUSTED");expect(writes()).toHaveLength(0);
});
it("creates without a stop when the reviewed current timer is still absent",async()=>{
 upstream.mockImplementation(async(_url,init)=>Response.json(init.method?created:null));
 expect((await reconcileToggl(session,{...body,_deeplog_current:null})).status).toBe(200);expect(writes()).toHaveLength(1);expect(writes()[0][1].method).toBe("POST");
});
it("serializes competing recoveries so the second rechecks the first result",async()=>{
 let running=current;
 upstream.mockImplementation(async(_url,init)=>{if(!init.method)return Response.json(running);if(init.method==="POST"){running=created;return Response.json(created);}return Response.json({...current,stop:body.stopped_at,duration:3600});});
 const results=await Promise.all([reconcileToggl(session,body),reconcileToggl(session,body)]);
 expect(results.map(response=>response.status)).toEqual([200,409]);expect(writes()).toHaveLength(2);
});
