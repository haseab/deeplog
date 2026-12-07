import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), guard: vi.fn() }));
vi.mock("./runtime", () => ({ trackingRoute: (handler: unknown) => handler, trackingStore: async () => ({ rpc: mocks.rpc }), trackingRequest: { getStore: () => ({ key: "example-request" }) }, TrackingError: class extends Error { constructor(message:string, readonly status:number) { super(message); } } }));
vi.mock("@/app/api/time-entries/session-utils", () => ({ setupSessionApi: async () => ({ workspaceId:31 }) }));
vi.mock("@/lib/device-sync/guard", () => ({ protectEntryWrite: mocks.guard, expectedTiming: (row:Record<string,unknown>) => row._deeplog_expected }));
import { POST } from "@/app/api/time-entries/align/route";
const id = "00000000-0000-4000-8000-000000000082";
const row = { id:41, start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:00:00Z",_deeplog_expected:{start:"2026-01-01T10:00:00Z",stop:"2026-01-01T11:10:00Z"},_deeplog_writer:id,_deeplog_sequence:1,_deeplog_protection:id };
const request = (rows:unknown) => new NextRequest("https://example.com/api/time-entries/align", { method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({rows}) });
beforeEach(() => { mocks.rpc.mockReset().mockResolvedValue([{id:41}]);mocks.guard.mockReset().mockResolvedValue({_deeplog_device:id,_deeplog_protection:id}); });
it("checks each row's protection and calls one transactional RPC with a stable request key",async()=>{
 const response=await POST(request([row,{...row,id:42}]));
 expect(response.status).toBe(200); expect(mocks.guard).toHaveBeenCalledTimes(2);expect(mocks.rpc).toHaveBeenCalledOnce();
 expect(mocks.rpc).toHaveBeenCalledWith("tracking_align_times",{p_workspace:31,p_key:"example-request",p_rows:[{...row,_deeplog_device:id},{...row,id:42,_deeplog_device:id}]});
});
it.each([[],[row,row],[{...row,id:-1}],[{...row,stop:"2026-01-01T09:00:00Z"}],[{...row,_deeplog_expected:undefined}]])("rejects invalid alignments before calling storage",async(...[rows])=>{
 await expect(POST(request(rows))).rejects.toThrow(); expect(mocks.rpc).not.toHaveBeenCalled();
});
