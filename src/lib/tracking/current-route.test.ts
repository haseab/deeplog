import { expect, it, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),upstream:vi.fn()}));
vi.mock("./runtime",()=>({trackingRoute:(handler:unknown)=>handler,trackingStore:async()=>({config:{ownerId:"00000000-0000-4000-8000-000000000081"},client:{rpc:mock.rpc}}),TrackingError:class extends Error{constructor(message:string,readonly status=503){super(message);}}}));
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:mock.upstream}));
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async()=>({sessionToken:"invented-session"}),createErrorResponse:(error:string,status=503)=>Response.json({error},{status})}));
import { GET } from "@/app/api/time-entries/current/route";
afterEach(()=>vi.clearAllMocks());
it("returns the current entry and revision from the same database snapshot",async()=>{
 mock.rpc.mockResolvedValue({data:{revision:"3",entry:null},error:null});
 const response=await GET(new NextRequest("https://example.com/api/time-entries/current"));
 expect(await response.json()).toEqual({revision:"3",entry:null});expect(mock.upstream).not.toHaveBeenCalled();
});
it("retains the original current read before the revision migration exists",async()=>{
 mock.rpc.mockResolvedValue({data:null,error:{code:"PGRST202"}});mock.upstream.mockResolvedValue(Response.json(null));
 const response=await GET(new NextRequest("https://example.com/api/time-entries/current"));
 expect(await response.json()).toEqual({entry:null});expect(mock.upstream).toHaveBeenCalledOnce();
});
