import {beforeEach,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
const mock=vi.hoisted(()=>({rpc:vi.fn(),entries:vi.fn(),native:true}));
vi.mock("@/lib/tracking/runtime",()=>({trackingRoute:(handler:unknown)=>handler,trackingSession:async()=>({workspaceId:31}),trackingStore:async()=>mock.native?mock:null}));
import {GET} from "@/app/api/time-entries/requests/route";
const requestId="00000000-0000-4000-8000-000000000083";
const request=new NextRequest("https://example.com/api/time-entries/requests?requestId="+requestId);
beforeEach(()=>{mock.native=true;mock.rpc.mockReset();mock.entries.mockReset();});
it("looks up an owner's receipt and reads the current saved entry",async()=>{
 mock.rpc.mockResolvedValue({entry_id:43});mock.entries.mockImplementation(async(query)=>{const builder={eq:vi.fn().mockReturnThis(),limit:vi.fn().mockReturnThis()};query(builder);expect(builder.eq).toHaveBeenCalledWith("legacy_id",43);return [{id:43,description:"Saved edit"}];});
 const response=await GET(request);expect(await response.json()).toEqual({entry:{id:43,description:"Saved edit"}});expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("tracking_creation_receipt",{p_key:requestId});expect(response.headers.get("cache-control")).toBe("no-store");
});
it("confirms no saved creation without guessing from entry text",async()=>{mock.rpc.mockResolvedValue({entry_id:null});expect(await (await GET(request)).json()).toEqual({entry:null});expect(mock.entries).not.toHaveBeenCalled();});
it("validates IDs and does not query an external backend",async()=>{expect((await GET(new NextRequest("https://example.com/api/time-entries/requests?requestId=invalid"))).status).toBe(400);mock.native=false;expect((await GET(request)).status).toBe(501);expect(mock.rpc).not.toHaveBeenCalled();});
it("returns the submitted running state separately from the live saved row for a bounded start",async()=>{
 const entry={id:43,workspace_id:31,stop:"2025-01-01T12:00:00Z",duration:60};
 mock.entries.mockResolvedValue([entry]);
 mock.rpc.mockResolvedValueOnce({entry_id:43}).mockResolvedValueOnce({[requestId]:{...entry,boundedStart:true}});
 const result=await (await GET(request)).json();
 expect(result.entry).toEqual(entry);
 expect(result.original).toMatchObject({id:43,stop:null,duration:-1});
 expect(mock.rpc).toHaveBeenLastCalledWith("tracking_creation_results",{p_workspace:31,p_keys:[requestId]});
});
it("returns the original receipt even after deletion without reporting a live entry",async()=>{
 const original={id:43,workspace_id:31,duration:0};
 mock.entries.mockResolvedValue([]);
 mock.rpc.mockResolvedValueOnce({entry_id:43}).mockResolvedValueOnce({[requestId]:original});
 expect(await (await GET(request)).json()).toEqual({entry:null,original});
});
