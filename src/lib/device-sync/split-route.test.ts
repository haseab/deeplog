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

const running = { id: 41, start: "2026-01-01T10:00:00Z", stop: null, duration: -1 };
function splitRequest() {
  return new Request("https://example.test/api/time-entries/split", {
    method: "POST",
    body: JSON.stringify({
      entryId: 41, offsetMinutes: 1, at: "2026-01-01T10:32:00.000Z",
      expected: { 41: { start: running.start, stop: null } },
    }),
  }) as never;
}

it("splits the current Toggl timer one minute before confirmation, even after the Undo delay", async () => {
  mocks.protect.mockResolvedValue(undefined);
  const boundary = "2026-01-01T10:31:00.000Z";
  mocks.fetch.mockResolvedValueOnce(Response.json(running))
    .mockResolvedValueOnce(Response.json({ ...running, stop: boundary, duration: 1860 }))
    .mockResolvedValueOnce(Response.json({ ...running, id: 42, start: boundary }));
  expect((await POST(splitRequest())).ok).toBe(true);
  expect(mocks.fetch.mock.calls[0][0]).toMatch(/time_entries\/current$/);
  expect(JSON.parse(mocks.fetch.mock.calls[1][1].body).stop).toBe(boundary);
  expect(JSON.parse(mocks.fetch.mock.calls[2][1].body)).toMatchObject({ start: boundary, duration: -1 });
});

it.each([null, { ...running, id: 42 }, { ...running, start: "2026-01-01T10:02:00Z" }])(
  "does not overwrite a changed running timer", async current => {
    mocks.protect.mockResolvedValue(undefined);
    mocks.fetch.mockResolvedValueOnce(Response.json(current));
    expect((await POST(splitRequest())).status).toBe(409);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  }
);

it("distinguishes a failed lookup from a lost write response", async () => {
  mocks.protect.mockResolvedValue(undefined);
  mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await POST(splitRequest())).headers.get("x-deeplog-split")).toBe("not-applied");
  mocks.fetch.mockResolvedValueOnce(Response.json(running)).mockRejectedValueOnce(new TypeError("offline"));
  expect((await POST(splitRequest())).headers.has("x-deeplog-split")).toBe(false);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
});

it("retains recovery after the source stopped even when creation is rejected", async () => {
  mocks.protect.mockResolvedValue(undefined);
  mocks.fetch.mockResolvedValueOnce(Response.json(running))
    .mockResolvedValueOnce(Response.json({ ...running, stop: "2026-01-01T10:31:00Z", duration: 1860 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  const result = await POST(splitRequest());
  expect(result.status).toBe(502);
  expect(result.headers.has("x-deeplog-split")).toBe(false);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
});
