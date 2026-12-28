import { beforeEach, expect, it, vi } from "vitest";
import { POST as combine } from "@/app/api/time-entries/combine/route";
import { recheckTimeline } from "@/app/api/time-entries/recheck";
const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  upstream: vi.fn(),
  protect: vi.fn(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ rpc: mocks.rpc }),
}));
vi.mock("../tracking/runtime", () => ({
  trackingConfiguration: {
    getStore: () => ({ url: "https://example.test", key: "synthetic" }),
  },
  trackingStore: async () => null,
  trackingRoute: (fn: unknown) => fn,
  TrackingError: class extends Error {
    constructor(
      message: string,
      public status = 503,
      public code?: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("./guard", () => ({ protectEntryWrite: mocks.protect }));
vi.mock("../toggl-fetch", () => ({ togglFetch: mocks.upstream }));
vi.mock("@/app/api/time-entries/session-utils", () => ({
  setupSessionApi: async () => ({
    userId: 17,
    workspaceId: 31,
    sessionToken: "invented-session",
  }),
  createErrorResponse: (error: string, status = 500) =>
    Response.json({ error }, { status }),
}));
import { POST } from "@/app/api/time-entries/split/route";
import { GET } from "@/app/api/time-entries/requests/route";
import { NextRequest } from "next/server";
const id = crypto.randomUUID();
const request = () =>
  new NextRequest("https://example.test/api/time-entries/split", {
    method: "POST",
    headers: { "x-deeplog-request-id": id },
    body: JSON.stringify({
      entryId: 41,
      offsetMinutes: 1,
      at: "2026-01-01T10:10:00Z",
    }),
  });
beforeEach(() => {
  vi.clearAllMocks();
  const source = {
    id: 41,
    user_id: 17,
    workspace_id: 31,
    start: "2026-01-01T10:00:00Z",
    stop: null,
    duration: -1,
  };
  const child = { ...source, id: 42, start: "2026-01-01T10:09:00Z" };
  mocks.upstream.mockImplementation(async (url: string, init: RequestInit) =>
    Response.json(
      init.method === "POST" || url.endsWith("/42")
        ? child
        : init.method === "PUT"
          ? { ...source, stop: child.start }
          : source,
    ),
  );
  let phase = "";
  mocks.rpc.mockImplementation(
    async (_fn: string, args: { p_phase: string }) => {
      if (args.p_phase === "claimed" && phase)
        return { data: { duplicate: true } };
      if (args.p_phase !== "read") phase = args.p_phase;
      return { data: { phase, kind: "split", result: 42, source: 41 } };
    },
  );
});
it("records the confirmed Toggl child, refuses a duplicate and verifies via GET only", async () => {
  expect((await POST(request())).ok).toBe(true);
  await expect(POST(request())).rejects.toMatchObject({
    code: "DEEPLOG_CHECK_RECEIPT",
  });
  const response = await GET(
    new NextRequest(
      "https://example.test/api/time-entries/requests?verify=operation&requestId=" +
        id,
    ),
  );
  expect(await response.json()).toMatchObject({
    phase: "confirmed",
    entry: { id: 42 },
  });
  expect(mocks.rpc.mock.calls.map(([, args]) => args.p_phase)).toEqual([
    "claimed",
    "updated",
    "creating",
    "confirmed",
    "claimed",
    "read",
  ]);
  expect(
    mocks.upstream.mock.calls.map(([, init]) => init.method).filter(Boolean),
  ).toEqual(["PUT", "POST"]);
  expect(JSON.stringify(mocks.rpc.mock.calls)).not.toMatch(
    /invented-session|description/,
  );
});
it("never sends a write without a durable claim", async () => {
  mocks.rpc.mockResolvedValueOnce({ error: { code: "unavailable" } });
  await expect(POST(request())).rejects.toMatchObject({ status: 503 });
  expect(mocks.upstream).toHaveBeenCalledTimes(1);
});

it("rechecks the running timer after earlier starts complete", async () => {
  const { serializeTimerStart } = await import("../serialize-timer-start");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const earlier = serializeTimerStart(17, () => wait);
  const pending = POST(request());
  try {
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mocks.upstream).not.toHaveBeenCalled();
  } finally {
    release();
    await earlier;
  }
  expect((await pending).ok).toBe(true);
});

vi.mock("./structural-action", () => ({
  applyEntryTransform: async () => null,
  pairedMutation: async () => null,
  transformResponse: (_request: Request, _session: unknown, _pair: unknown, result: unknown) => Response.json(result),
}));

const older = {
  id: 41, user_id: 17, workspace_id: 31,
  start: "2026-01-01T10:00:00Z", stop: "2026-01-01T10:01:00Z", duration: 60,
};
const live = { ...older, id: 42, start: older.stop, stop: null, duration: -1 };
const survivor = { ...older, stop: null, duration: -1 };
const combineRequest = () => new NextRequest("https://example.test/api/time-entries/combine", {
  method: "POST", headers: { "x-deeplog-request-id": crypto.randomUUID() },
  body: JSON.stringify({ currentEntryId: 42, olderEntryId: 41, expected: {41: older, 42: live} }),
});

it.each(["unchanged", "lost-body", "wrong-clock", "edited", "lost-delete", "success"])(
  "checks the running survivor before deletion (%s)", async mode => {
    const writes: string[] = [];
    mocks.upstream.mockImplementation(async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        writes.push("PUT");
        expect(JSON.parse(String(init.body))).toEqual({start: older.start, stop: null, duration: -1});
        if (mode === "lost-body") return new Response("incomplete");
        return Response.json(mode === "unchanged" ? older : survivor);
      }
      if (init.method === "DELETE") {
        writes.push("DELETE");
        if (mode === "lost-delete") throw new TypeError("disconnected");
        return new Response(null, {status: 204});
      }
      if (url.endsWith("/current")) return Response.json(writes.length && mode !== "wrong-clock" ? survivor : live);
      if (url.endsWith("/41")) return Response.json(writes.length && mode !== "unchanged" ? survivor : older);
      return Response.json(writes.length && mode === "edited" ? {...live,description:"later"} : live);
    });
    const response = await combine(combineRequest());
    const deleting = ["success","lost-body","lost-delete"].includes(mode);
    expect(writes).toEqual(deleting ? ["PUT","DELETE"] : ["PUT"]);
    const success = mode === "success" || mode === "lost-body";
    expect(response.status).toBe(success ? 200 : 409);
    expect(mocks.rpc.mock.calls.map(call => call[1].p_phase)).toEqual([
      "claimed","updated",...(deleting ? ["deleting"] : []),...(success ? ["confirmed"] : []),
    ]);
  },
);

it("does not dispatch a write for a stale input", async () => {
  mocks.upstream.mockImplementation(async (url: string) =>
    Response.json(url.endsWith("/42") ? live : {...older,stop:"2026-01-01T10:01:01Z"}));
  await expect(combine(combineRequest())).rejects.toMatchObject({code:"DEEPLOG_STALE_ENTRY"});
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("replaces lagging Analytics times and filters a verified deletion", async () => {
  const range = {start:new Date("2026-01-01"),endExclusive:new Date("2026-01-02")};
  const row = {...older,description:"",project_name:"",project_color:"",project_id:1,tags:[],tag_ids:[],_timezoneAmbiguous:false};
  const rows = [{...row,stop:"2026-01-01T10:02:00Z"},{...row,id:42}];
  mocks.upstream.mockImplementation(async (url: string) => url.endsWith("/42")
    ? new Response(null,{status:404}) : Response.json(older));
  const headers = await recheckTimeline(new Request("https://example.test",{
    headers:{"x-deeplog-recheck":"41,42,41"},
  }),{sessionToken:"invented-session",userId:17,workspaceId:31},rows,[],null,range);
  expect(rows).toMatchObject([{id:41,stop:older.stop}]);
  expect(headers.get("x-deeplog-checked")).toBe("41,42");
  expect(headers.get("x-deeplog-matched")).toBe("");
  expect(mocks.upstream).toHaveBeenCalledTimes(2);
});

it.each([true, false])("preserves the full span of overlapping stopped rows (reverse %s)", async reverse => {
  const first = {...older, stop:"2026-01-01T10:03:00Z",duration:180};
  const second = {...live,stop:"2026-01-01T10:02:00Z",duration:60};
  const keep = reverse ? second : first;
  const writes:string[] = [];
  mocks.upstream.mockImplementation(async (url: string, init: RequestInit) => {
    if (init.method === "PUT") {
      writes.push("PUT");
      expect(JSON.parse(String(init.body))).toEqual({start:first.start,stop:first.stop});
      return Response.json({...keep,start:first.start,stop:first.stop});
    }
    if (init.method === "DELETE") {
      writes.push("DELETE");
      expect(url.endsWith(reverse ? "/41" : "/42")).toBe(true);
      return new Response(null,{status:204});
    }
    return Response.json(url.endsWith("/41") ? first : second);
  });
  const response = await combine(new NextRequest("https://example.test/api/time-entries/combine",{
    method:"POST",headers:{"x-deeplog-request-id":crypto.randomUUID()},
    body:JSON.stringify({currentEntryId:42,olderEntryId:41,group:true,reverse}),
  }));
  expect(response.status).toBe(200);
  expect(writes).toEqual(["PUT","DELETE"]);
});

it("does not acknowledge an unverified timer or import another workspace", async () => {
  const rows: Parameters<typeof recheckTimeline>[2] = [];
  mocks.upstream.mockResolvedValueOnce(Response.json({...older,workspace_id:99}))
    .mockResolvedValueOnce(new Response(null,{status:503}));
  const headers = await recheckTimeline(new Request("https://example.test",{
    headers:{"x-deeplog-recheck":"41,42"},
  }),{sessionToken:"invented-session",userId:17,workspaceId:31},rows,[],null,
  {start:new Date("2026-01-01"),endExclusive:new Date("2026-01-02")});
  expect(rows).toEqual([]);
  expect(headers.has("x-deeplog-checked")).toBe(false);
});
