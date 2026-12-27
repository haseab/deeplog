import { beforeEach, expect, it, vi } from "vitest";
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
