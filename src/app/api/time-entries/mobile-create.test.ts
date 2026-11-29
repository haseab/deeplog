import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const upstream = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tracking/runtime", () => ({ trackingRoute: (handler: unknown) => handler }));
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
  expect(upstream).not.toHaveBeenCalled();
});
it("still stops the current timer before starting another running timer", async () => {
  upstream.mockImplementation(async (url: string, init?: RequestInit) =>
    url.endsWith("/current")
      ? Response.json({ id: 41 })
      : url.endsWith("/stop")
        ? Response.json({ id: 41, stop: "2026-01-01T10:45:00Z" })
        : Response.json({ id: 43, ...JSON.parse(String(init?.body)) }),
  );
  const response = await POST(
    request({ description: "Example live timer", start: "2026-01-01T10:45:00Z" }),
  );
  expect(response.status).toBe(201);
  expect(upstream.mock.calls.map((call) => call[0])).toEqual([
    "https://track.toggl.com/api/v9/me/time_entries/current",
    "https://track.toggl.com/api/v9/workspaces/31/time_entries/41/stop",
    "https://track.toggl.com/api/v9/workspaces/31/time_entries",
  ]);
  expect(JSON.parse(String(upstream.mock.calls[2][1].body)).duration).toBe(-1);
});
