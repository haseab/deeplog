import { expect, it } from "vitest";
import { mergeTrackingChanges } from "./tracking-changes";
import type { TimeEntry } from "@/types";
const entry = (id: number, description = "Example activity"): TimeEntry => ({ id, description, start: "2026-01-01T00:00:00Z", stop: "", duration: -1, project_id: null, project_name: "No Project", project_color: "#123456", tags: [], tag_ids: [], revision: "0" });
it("keeps one edited row while applying another device's stop and insertion", () => {
  const deferred = new Map<number, TimeEntry | null>();
  const local = [entry(1, "Unsaved draft"), entry(2)];
  const next = mergeTrackingChanges(local, { timeEntries: [entry(1, "Remote edit"), { ...entry(2), stop: "2026-01-01T00:05:00Z", duration: 300 }, entry(3)], removed: [] }, deferred, new Set([1]));
  expect(next.find(row => row.id === 1)?.description).toBe("Unsaved draft");
  expect(next.find(row => row.id === 2)?.duration).toBe(300);
  expect(next.some(row => row.id === 3)).toBe(true);
  expect(deferred.size).toBe(1);
  const settled = mergeTrackingChanges(next, { timeEntries: [], removed: [] }, deferred, new Set());
  expect(settled.find(row => row.id === 1)?.description).toBe("Remote edit");
  expect(deferred.size).toBe(0);
});
it("keeps the newest deferred deletion and applies it after editing ends", () => {
  const deferred = new Map<number, TimeEntry | null>();
  const protectedIds = new Set([1]);
  const first = mergeTrackingChanges([entry(1)], { timeEntries: [entry(1, "New text")], removed: [] }, deferred, protectedIds);
  const second = mergeTrackingChanges(first, { timeEntries: [], removed: [1] }, deferred, protectedIds);
  expect(second).toHaveLength(1);
  expect(mergeTrackingChanges(second, { timeEntries: [], removed: [] }, deferred, new Set())).toEqual([]);
});
it("does not pull unloaded old history into a paginated timeline", () => {
  const old = { ...entry(2), start: "2025-01-01T00:00:00Z" };
  expect(mergeTrackingChanges([entry(1)], { timeEntries: [old], removed: [] }, new Map(), new Set(), Date.parse("2026-01-01"))).toHaveLength(1);
});

it("holds a running echo through deferred passes without blocking other changes", () => {
  const deferred = new Map<number, TimeEntry | null>();
  const draft = entry(-1, "Live draft");
  const statuses = new Map([[-1, "syncing"]]);
  const finished = { ...entry(2), stop: "2026-01-01T00:01:00Z", duration: 60 };
  const empty = { timeEntries: [], removed: [] };
  const next = mergeTrackingChanges([draft], { timeEntries: [entry(1), finished], removed: [] },
    deferred, new Set([-1]), undefined, statuses);
  expect(next).toEqual([finished, draft]);
  expect(mergeTrackingChanges(next, empty, deferred, new Set([-1]), undefined, statuses)).toEqual(next);
  const confirmed = { ...draft, id: 1 };
  expect(mergeTrackingChanges([confirmed], empty, deferred, new Set([1]))).toEqual([confirmed]);
  expect(mergeTrackingChanges([], empty, deferred, new Set())).toEqual([entry(1)]);
});
