// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { trackerCacheScope, readTrackerCache, writeTrackerCache } from "./local-tracker-cache";
import { completeRefresh, restoreTimeline, saveTimelineChanges, saveTimelinePage, validTimeline } from "./timeline-cache";
import { timelineRequest } from "../hooks/use-timeline-range";
import type { TimeEntry } from "@/types";

const dates = ["2026-01-01", "2026-01-07", "UTC"] as const;
const key = JSON.stringify(dates);
const row = (id: number): TimeEntry => ({
  id, description: "Example", start: new Date(Date.UTC(2026, 0, 2, 0, id)).toISOString(),
  stop: new Date(Date.UTC(2026, 0, 2, 0, id + 1)).toISOString(), duration: 60,
  project_id: null, project_name: "", project_color: "", tags: [], tag_ids: [],
});
const page = (ids: number[], hasMore = false) => ({
  timeEntries: ids.map(row), projects: [], tags: [], pagination: { hasMore },
});

beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  localStorage.setItem("toggl_session_token", "invented-session-one");
});
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); });

it("reopens all five pages offline and refreshes the full prefix", async () => {
  const scope = await trackerCacheScope();
  expect(scope).toBeTruthy();
  expect(scope).not.toContain("invented-session-one");
  for (let index = 0; index < 5; index++) {
    const ids = Array.from({ length: index === 4 ? 60 : 100 }, (_, i) => 460 - index * 100 - i);
    const data = page(ids, index < 4);
    for (const entry of data.timeEntries) entry.description = "x".repeat(4000);
    expect(await saveTimelinePage(scope, key, data, index, index)).toBe(true);
  }
  expect(localStorage.length).toBe(1);
  const saved = await restoreTimeline(await trackerCacheScope(), ...dates);
  expect(saved?.timeEntries).toHaveLength(460);
  expect(saved?.timeEntries.at(-1)?.id).toBe(1);
  expect(timelineRequest(saved!.loadedPage, true)).toEqual({ page: 0, limit: 500 });
  const rolling = await restoreTimeline(scope, "2026-01-02", "2026-01-08", "UTC");
  expect(rolling?.timeEntries).toHaveLength(460);
  expect(await restoreTimeline(scope, "2026-01-05", "2026-01-06", "UTC")).toBeNull();
});

it("migrates legacy data once after commit and preserves it if storage is unavailable", async () => {
  const scope = (await trackerCacheScope())!;
  const legacy = JSON.stringify({ [key]: { value: page([2]) }, current: { value: { entry: null } } });
  localStorage.setItem(scope, legacy);
  const factory = indexedDB;
  vi.stubGlobal("indexedDB", undefined);
  expect(await readTrackerCache(scope, key)).toBeNull();
  expect(localStorage.getItem(scope)).toBe(legacy);
  vi.stubGlobal("indexedDB", factory);
  expect(await readTrackerCache(scope, "current")).toEqual({ entry: null });
  expect(localStorage.getItem(scope)).toBeNull();
  expect(await readTrackerCache(scope, key)).toEqual(page([2]));
  await writeTrackerCache(scope, key, page([3]));
  localStorage.setItem(scope, legacy);
  expect(await readTrackerCache(scope, key)).toEqual(page([3]));
  expect(await writeTrackerCache(scope, key, () => null)).toBe(false);
  expect(await readTrackerCache(scope, key)).toEqual(page([3]));
});

it("keeps sessions, backends and changed host accounts separate", async () => {
  const first = await trackerCacheScope();
  await writeTrackerCache(first, "options", { account: "a", projects: [1] });
  await writeTrackerCache(first, "options", { account: "a" });
  expect(await readTrackerCache(first, "options")).toEqual({ account: "a", projects: [1] });
  await saveTimelinePage(first, key, page([2]), 0, 0);
  localStorage.setItem("toggl_session_token", "invented-session-two");
  expect(await readTrackerCache(await trackerCacheScope(), key)).toBeNull();
  localStorage.setItem("toggl_session_token", "deeplog-storage");
  expect(await trackerCacheScope()).not.toBe(first);
  await writeTrackerCache(first, "options", { account: "b" });
  expect(await readTrackerCache(first, key)).toBeNull();
  expect(await readTrackerCache(first, "options")).toEqual({ account: "b" });
});

it("merges overlapping pages, keeps deeper rows across tabs and applies confirmed changes", async () => {
  const scope = await trackerCacheScope();
  await saveTimelinePage(scope, key, page([4,3], true), 0, 0);
  await Promise.all([saveTimelinePage(scope, key, page([3,2]), 1, 1),
    saveTimelinePage(scope, key, page([5,4], true), 0, 0)]);
  const readIds = async () => (await restoreTimeline(scope, ...dates))?.timeEntries.map(entry => entry.id);
  expect(await readIds()).toEqual([5,4,3,2]);
  await saveTimelineChanges(scope, key, { revision: "3", removed: [3], timeEntries: [row(6)],
    tags: null, projects: null, hasMoreChanges: false, current: null });
  await saveTimelinePage(scope, key, { ...page([3]), revision: "2" }, 0, 1);
  expect(await readIds()).toEqual([6,5,4,2]);
  expect(validTimeline({ ...page([]), pagination: {} } as ReturnType<typeof page>)).toBe(false);
});

it("rejects incomplete refreshes and accepts a confirmed shorter range", () => {
  const short = page([2, 1]);
  expect(completeRefresh(page([2, 1], true), 500)).toBe(false);
  expect(completeRefresh({ ...short, pagination: { hasMore: false, total: 300 } }, 500)).toBe(false);
  expect(completeRefresh({ ...short, pagination: { hasMore: false, total: 2 } }, 500)).toBe(true);
});
