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
it("retires plaintext cloud uploads without reading or storing their content",async()=>{
 const response=await POST(request({account:"11:22",operations:[{timer:{description:"Example activity"}}]}));
 expect(response.status).toBe(410);expect(state.store!.rpc).not.toHaveBeenCalled();
});
