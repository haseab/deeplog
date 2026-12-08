import {expect,it,vi,beforeEach} from "vitest";
const mocks=vi.hoisted(()=>({protect:vi.fn(),fetch:vi.fn()}));
vi.mock("@/lib/tracking/runtime",()=>({trackingRoute:(handler:unknown)=>handler,trackingStore:async()=>null,TrackingError:class extends Error{constructor(message:string,public status=503){super(message);}}}));
vi.mock("@/lib/device-sync/guard",()=>({protectEntryWrite:mocks.protect}));
vi.mock("@/lib/toggl-fetch",()=>({togglFetch:mocks.fetch}));
vi.mock("@/app/api/time-entries/session-utils",()=>({setupSessionApi:async()=>({sessionToken:"invented-session",workspaceId:31,userId:17}),createErrorResponse:(error:string,status=500)=>Response.json({error},{status})}));
import {POST} from "@/app/api/time-entries/split/route";
import {TrackingError} from "@/lib/tracking/runtime";
beforeEach(()=>{vi.clearAllMocks();});
it("checks running split protection before changing the source and preserves conflict status",async()=>{
 const conflict=new TrackingError("Pending timer on another device",409);
 mocks.protect.mockRejectedValue(conflict);
 mocks.fetch.mockResolvedValue(Response.json({id:41,start:"2026-01-01T10:00:00Z",stop:null,duration:-1,description:"Example"}));
 const request=new Request("http://example.test/api/time-entries/split",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({entryId:41,offsetMinutes:7})});
 await expect(POST(request as never)).rejects.toBe(conflict);
 expect(mocks.protect).toHaveBeenCalledWith(request,expect.anything(),41);
 expect(mocks.fetch).toHaveBeenCalledTimes(1);
});
