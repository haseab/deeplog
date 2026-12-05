import {afterEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const upstream=vi.hoisted(()=>vi.fn());
vi.mock("@/lib/tracking/runtime",async original=>({...await original<typeof import("@/lib/tracking/runtime")>(),trackingRoute:(handler:unknown)=>handler}));
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:upstream}));
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async()=>({sessionToken:"invented-session",userId:17,workspaceId:31})}));
import {TrackingError} from "./runtime";
import {POST} from "@/app/api/time-entries/[id]/description/route";
afterEach(()=>vi.restoreAllMocks());
it("preserves a native conflict status and its specific reason instead of reporting a service failure",async()=>{
 vi.spyOn(console,"info").mockImplementation(()=>{});
 upstream.mockResolvedValueOnce(Response.json({id:41,wid:31,uid:17,description:"Original text"})).mockRejectedValueOnce(new TrackingError("Another device has a pending version of this timer.",409,"DEEPLOG_PENDING_VERSION"));
 const response=await POST(new NextRequest("https://example.com/api/time-entries/41/description",{method:"POST",body:JSON.stringify({account:"17:31",base:"Original text",local:"Proposed text"})}),{params:Promise.resolve({id:"41"})});
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:"DEEPLOG_PENDING_VERSION"});
});
