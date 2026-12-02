import { beforeEach,it,expect,vi } from "vitest";
const state=vi.hoisted(()=>({store:null as null | {account:{toggl_user_id:number};rows:ReturnType<typeof vi.fn>;rpc:ReturnType<typeof vi.fn>}}));
vi.mock("@/lib/tracking/runtime",()=>({
 trackingRoute:(handler:unknown)=>handler,
 trackingStore:async()=>state.store,
 TrackingError:class extends Error {constructor(message:string,readonly status:number){super(message);}},
}));
import {POST} from "./route";
beforeEach(()=>{state.store={account:{toggl_user_id:11},rows:vi.fn(async()=>[{source_id:22}]),rpc:vi.fn(async()=>[])};});
const request=(body:unknown)=>new Request("https://example.com/api/tracking/recent-timers",{method:"POST",body:JSON.stringify(body)});
it("rejects an unauthenticated account",async()=>{
 state.store=null;await expect(POST(request({account:"11:22",operations:[]}))).rejects.toMatchObject({status:401});
});
it("rejects a stale account and malformed batches before touching saved recents",async()=>{
 await expect(POST(request({account:"44:55",operations:[]}))).rejects.toMatchObject({status:409});
 await expect(POST(request(null))).rejects.toMatchObject({status:400});
 await expect(POST(request({account:"11:22",operations:[{}]}))).rejects.toMatchObject({status:400});
 expect(state.store!.rpc).not.toHaveBeenCalled();
});
it("derives a canonical signature without accepting a caller-owned identity",async()=>{
 const timer={id:1,description:"Planning",projectId:2,tagIds:[4,3],usageCount:2};
 const response=await POST(request({account:"11:22",owner:"ignored",device:{id:"00000000-0000-4000-8000-000000000002",surface:"website",form:"desktop"},operations:[{id:"00000000-0000-4000-8000-000000000001",kind:"seed",timer}]}));
 expect(response.ok).toBe(true);
 expect(state.store!.rpc).toHaveBeenCalledWith("tracking_recent_timers_exchange",{p_device:"00000000-0000-4000-8000-000000000002",p_surface:"website",p_form:"desktop",p_ack:0,p_operations:[expect.objectContaining({key:JSON.stringify(["Planning",2,[3,4]])})]});
});
