import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/lib/cross-device-sync", () => ({ TRACKING_PUSH_ENABLED: true }));
import { NextRequest } from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),claims:"authenticated",wait:vi.fn(),close:vi.fn()}));
vi.mock("@supabase/supabase-js",()=>({createClient:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{storage_enabled:true,timezone:"UTC"},error:null})})})}),rpc:mock.rpc})}));
vi.mock("@/lib/auth/session",()=>({ownerSession:async()=>mock.claims}));
vi.mock("@/lib/auth/server",()=>({authContext:()=>({settings:{origin:"https://example.com"},supabase:{auth:{getClaims:vi.fn()}},finish:(response:Response)=>response})}));
vi.mock("./change-notifications",()=>({trackingNotifications:()=>({wait:mock.wait,close:mock.close})}));
import { trackingConfiguration } from "./runtime";
import { GET } from "@/app/api/tracking/changes/route";
const config={url:"https://storage.example.com",key:"invented-test-key",ownerId:"00000000-0000-4000-8000-000000000081",trusted:false};
const request=(extra="")=>new NextRequest(`https://example.com/api/tracking/changes?from_date=2026-01-01&to_date=2026-01-02&timezone=UTC${extra}`,{headers:{"x-deeplog-backend":"deeplog"}});
afterEach(()=>{mock.claims="authenticated";vi.clearAllMocks();});
it("requires owner authentication before reading or subscribing",async()=>{
 mock.claims="unauthenticated";
 const response=await trackingConfiguration.run(config,()=>GET(request("&after=1&wait=1")));
 expect(response.status).toBe(401);expect(mock.rpc).not.toHaveBeenCalled();expect(mock.wait).not.toHaveBeenCalled();
});
it("rejects invalid cursors and ranges before querying the database",async()=>{
 const response=await trackingConfiguration.run(config,()=>GET(request("&after=-1")));
 expect(response.status).toBe(400);expect(mock.rpc).not.toHaveBeenCalled();
});
it("reads one fresh owner-scoped snapshot without long polling",async()=>{
 mock.rpc.mockResolvedValueOnce({data:{revision:"2",timeEntries:[],removed:[41]},error:null});
 const response=await trackingConfiguration.run(config,()=>GET(request("&after=1&wait=1")));
 expect(response.headers.get("Cache-Control")).toContain("no-store");
 expect(await response.json()).toEqual({revision:"2",timeEntries:[],removed:[41]});
 expect(mock.wait).not.toHaveBeenCalled();expect(mock.close).not.toHaveBeenCalled();
 expect(mock.rpc).toHaveBeenCalledWith("tracking_read",expect.objectContaining({p_owner:config.ownerId,p_after:"1",p_limit:500,p_from:"2026-01-01T00:00:00.000Z",p_to:"2026-01-03T00:00:00.000Z"}));
});
it("releases subscriptions on database failures without exposing error contents",async()=>{
 mock.rpc.mockResolvedValue({data:null,error:{code:"08006",message:"private detail"}});
 const response=await trackingConfiguration.run(config,()=>GET(request("&after=1&wait=1")));
 expect(response.status).toBe(503);expect(mock.close).not.toHaveBeenCalled();expect(await response.text()).not.toContain("private detail");
});
