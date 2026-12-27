import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const upstream = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tracking/runtime", () => ({ trackingRoute: (handler: unknown) => handler,trackingStore:async()=>null,TrackingError:class extends Error{} }));
vi.mock("@/lib/device-sync/guard",()=>({protectEntryWrite:async()=>({})}));
vi.mock("@/lib/toggl-fetch", () => ({ togglFetch: upstream }));
vi.mock("./session-utils", () => ({
  setupSessionApi: async () => ({
    sessionToken: "invented-session",
    workspaceId: 31,
    userId: 17,
    organizationId: 51,
    profileTimeZone: "UTC",
  }),
  createErrorResponse: (error: string, status = 500) => Response.json({ error }, { status }),
  transformAnalyticsData: vi.fn(),
}));
import { POST } from "./analytics-route";
beforeEach(() => {upstream.mockReset();});
const request = (body: Record<string, unknown>) =>
  new NextRequest("https://example.com/api/time-entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
it("saves past time without reading or stopping the running timer", async () => {
  upstream.mockImplementation(async (_url: string, init: RequestInit) =>
    Response.json({ id: 43, ...JSON.parse(String(init.body)) }),
  );
  const response = await POST(
    request({
      description: "Example manual entry",
      start: "2026-01-01T10:00:00Z",
      stop: "2026-01-01T10:45:00Z",
      project_id: 33,
      tag_ids: [51],
    }),
  );
  expect(response.status).toBe(201);
  expect(upstream).toHaveBeenCalledTimes(1);
  const body = JSON.parse(String(upstream.mock.calls[0][1].body));
  expect(body).toMatchObject({
    start: "2026-01-01T10:00:00Z",
    stop: "2026-01-01T10:45:00Z",
    duration: 2700,
    project_id: 33,
    tag_ids: [51],
  });
  expect((await response.json()).stoppedEntry).toBeNull();
});
it("retains zero-duration manual entries", async () => {
  upstream.mockResolvedValue(Response.json({ id: 43 }));
  const response = await POST(
    request({
      description: "Example marker",
      start: "2026-01-01T10:00:00Z",
      stop: "2026-01-01T10:00:00Z",
    }),
  );
  expect(response.status).toBe(201);
  expect(JSON.parse(String(upstream.mock.calls[0][1].body)).duration).toBe(0);
});
it("rejects reversed times before touching a running timer", async () => {
  const response = await POST(
    request({ start: "2026-01-01T10:45:00Z", stop: "2026-01-01T10:00:00Z" }),
  );
  expect(response.status).toBe(400);
  expect((await response.json()).code).toBe("DEEPLOG_CREATE_NOT_APPLIED");
  expect(upstream).not.toHaveBeenCalled();
});
it("still stops the current timer before starting another running timer", async () => {
  upstream.mockImplementation(async (url: string, init?: RequestInit) =>
    url.endsWith("/current")
      ? Response.json({ id: 41, start: "2026-01-01T10:00:00Z" })
      : url.endsWith("/41")
        ? Response.json({ id: 41, stop: "2026-01-01T10:45:00Z" })
        : Response.json({ id: 43, ...JSON.parse(String(init?.body)) }),
  );
  const response = await POST(
    request({ description: "Example live timer", start: "2026-01-01T10:45:00Z" }),
  );
  expect(response.status).toBe(201);
  expect(upstream.mock.calls.map((call) => call[0])).toEqual([
    "https://track.toggl.com/api/v9/me/time_entries/current",
    "https://track.toggl.com/api/v9/workspaces/31/time_entries/41",
    "https://track.toggl.com/api/v9/workspaces/31/time_entries",
  ]);
  expect(JSON.parse(String(upstream.mock.calls[2][1].body)).duration).toBe(-1);
});

it("keeps the tap boundary and the exact previous timer after a long offline delay", async () => {
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-01-01T10:15:00Z"));
  const boundary="2026-01-01T10:10:00.123Z";
  upstream.mockImplementation(async(url:string,init?:RequestInit)=>{
    if(url.endsWith("/me/time_entries/41"))return Response.json({id:41,start:"2026-01-01T10:00:00Z"});
    if(url.endsWith("/time_entries/41")){expect(init?.method).toBe("PUT");expect(JSON.parse(String(init?.body))).toEqual({stop:boundary});return Response.json({id:41,stop:boundary,duration:600});}
    return Response.json({id:43,...JSON.parse(String(init?.body))});
  });
  try{
    const response=await POST(request({description:"Example delayed timer",start:boundary,previous_entry_id:41}));
    expect(response.status).toBe(201);const result=await response.json();
    expect(result.stoppedEntry.stop).toBe(boundary);expect(result.createdEntry.start).toBe(boundary);
    expect(upstream.mock.calls.some(call=>call[0].endsWith("/current")||call[0].endsWith("/stop"))).toBe(false);
  }finally{vi.useRealTimers();}
});
it("does not create a replacement when saving the previous boundary fails",async()=>{
  upstream.mockImplementation(async(url:string)=>url.endsWith("/me/time_entries/41")?Response.json({id:41,start:"2026-01-01T10:00:00Z"}):Response.json({error:"unavailable"},{status:503}));
  const response=await POST(request({start:"2026-01-01T10:10:00Z",previous_entry_id:41}));
  expect(response.status).toBe(500);expect(upstream.mock.calls).toHaveLength(2);
});
it("rejects a boundary before the previous timer starts without modifying it",async()=>{
  upstream.mockResolvedValue(Response.json({id:41,start:"2026-01-01T10:20:00Z"}));
  const response=await POST(request({start:"2026-01-01T10:10:00Z",previous_entry_id:41}));
  expect(response.status).toBe(409);expect(upstream.mock.calls).toHaveLength(1);
  expect((await response.json()).code).toBe("DEEPLOG_CREATE_NOT_APPLIED");
});

it("does not label a failed creation attempt as safe to duplicate",async()=>{
  upstream.mockRejectedValue(new Error("Response lost"));
  const response=await POST(request({start:"2026-01-01T10:00:00Z",stop:"2026-01-01T10:10:00Z"}));
  expect(response.status).toBe(500);expect((await response.json()).code).not.toBe("DEEPLOG_CREATE_NOT_APPLIED");
});

it("closes the predecessor even when a second offline start has already stopped the new timer",async()=>{
 const boundary="2026-01-01T10:10:00Z",nextBoundary="2026-01-01T10:12:00Z";
 upstream.mockImplementation(async(url:string,init?:RequestInit)=>url.endsWith("/me/time_entries/41")?Response.json({id:41,start:"2026-01-01T10:00:00Z"}):Response.json({id:url.endsWith("/41")?41:43,...JSON.parse(String(init?.body))}));
 const response=await POST(request({start:boundary,stop:nextBoundary,previous_entry_id:41}));
 expect(response.status).toBe(201);const result=await response.json();
 expect(result.stoppedEntry.stop).toBe(boundary);expect(result.createdEntry).toMatchObject({start:boundary,stop:nextBoundary});
});

it.each([null,"2026-01-01T11:00:00Z"])("creates a separate timer after an unsaved predecessor only on an idle account (stop %s)",async stop=>{
 const start="2026-01-01T10:00:00Z";
 upstream.mockImplementation(async(url:string,init:RequestInit)=>url.endsWith("/current")
   ? Response.json(null) : Response.json({id:54,...JSON.parse(String(init.body))}));
 const response=await POST(request({start,stop,_deeplog_require_idle:true,_deeplog_current:{id:44}}));
 expect(response.status).toBe(201);
 expect(upstream.mock.calls.map(([url,init])=>init.method??url.split("/").pop())).toEqual(["current","POST"]);
 expect(JSON.parse(upstream.mock.calls[1][1].body)).toMatchObject({start});
});
it("never stops an unconfirmed predecessor or replays its creation",async()=>{
 const current={id:44,start:"2026-01-01T10:00:00Z",stop:null};
 upstream.mockResolvedValue(Response.json(current));
 const result=await POST(request({start:"2026-01-01T11:00:00Z",_deeplog_require_idle:true,_deeplog_current:current}));
 expect(result.status).toBe(409);
 expect(await result.json()).toMatchObject({code:"DEEPLOG_CREATE_NOT_APPLIED"});
 expect(upstream).toHaveBeenCalledTimes(1);
 expect(upstream.mock.calls[0][0]).toMatch(/current$/);
});

it("verifies a selected project before stopping the previous timer", async () => {
  upstream.mockResolvedValueOnce(Response.json([]));
  const result = await POST(request({start:"2026-01-01T10:10:00Z",project_name:"Missing project"}));
  expect(result.status).toBe(422);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(upstream.mock.calls[0][0]).toContain("/projects?");
});
