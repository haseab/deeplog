import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),from:vi.fn(),claims:"authenticated"}));
vi.mock("@supabase/supabase-js",()=>({createClient:()=>({from:mock.from,rpc:mock.rpc})}));
vi.mock("@/lib/auth/session",()=>({ownerSession:async()=>mock.claims}));
vi.mock("@/lib/auth/server",()=>({authContext:()=>({settings:{origin:"https://example.com"},supabase:{auth:{getClaims:vi.fn()}},finish:(response:Response)=>response})}));
import { trackingConfiguration } from "./runtime";
import { GET } from "@/app/api/tracking/revision/route";
const config={url:"https://storage.example.com",key:"invented-test-key",ownerId:"00000000-0000-4000-8000-000000000081",trusted:false};
const request=()=>new NextRequest("https://example.com/api/tracking/revision",{headers:{"x-deeplog-backend":"deeplog"}});
afterEach(()=>{mock.claims="authenticated";vi.clearAllMocks();});
it("checks authorization and returns only a string cursor with one database request",async()=>{
 mock.rpc.mockResolvedValue({data:"42",error:null});
 const response=await trackingConfiguration.run(config,()=>GET(request()));
 expect(await response.json()).toEqual({revision:"42"});expect(response.headers.get("Cache-Control")).toContain("no-store");
 expect(mock.from).not.toHaveBeenCalled();expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("tracking_revision",{p_owner:config.ownerId});
});
it("does not read a revision for an unauthenticated request",async()=>{
 mock.claims="unauthenticated";
 expect((await trackingConfiguration.run(config,()=>GET(request()))).status).toBe(401);expect(mock.rpc).not.toHaveBeenCalled();
});
it("treats disabled storage or a missing migration as unavailable without exposing details",async()=>{
 mock.rpc.mockResolvedValue({data:null,error:{code:"PGRST202",message:"private detail"}});
 const response=await trackingConfiguration.run(config,()=>GET(request()));expect(response.status).toBe(503);expect(await response.text()).not.toContain("private detail");
});
