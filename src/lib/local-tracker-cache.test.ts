// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { trackerCacheScope, readTrackerCache, writeTrackerCache } from "./local-tracker-cache";
afterEach(() => localStorage.clear());
it("restores saved data without any network and keeps credentials out of cache keys", async () => {
  localStorage.setItem("toggl_session_token", "invented-session-one");
  const scope = await trackerCacheScope();
  expect(scope).toBeTruthy(); expect(scope).not.toContain("invented-session-one");
  const snapshot = { timeEntries: [{ id: 1, description: "Example activity" }], projects: [], tags: [] };
  writeTrackerCache(scope, "timeline", snapshot);
  expect(readTrackerCache(scope, "timeline")).toEqual(snapshot);
});
it("isolates sessions and tracking backends", async () => {
  localStorage.setItem("toggl_session_token", "invented-session-one");
  const first = await trackerCacheScope(); writeTrackerCache(first, "current", { entry: { id: 1 } });
  localStorage.setItem("toggl_session_token", "invented-session-two");
  expect(readTrackerCache(await trackerCacheScope(), "current")).toBeNull();
  localStorage.setItem("deeplog.tracking-backend", "deeplog");
  expect(await trackerCacheScope()).not.toBe(first);
});
it("tolerates corrupt or unavailable snapshots and bounds retained ranges", () => {
  localStorage.setItem("test-cache", "invalid json"); expect(readTrackerCache("test-cache", "timeline")).toBeNull();
  localStorage.removeItem("test-cache");
  for (let i = 0; i < 10; i++) writeTrackerCache("test-cache", `range-${i}`, { entries: [] });
  expect(Object.keys(JSON.parse(localStorage.getItem("test-cache")!)).length).toBe(6);
});
