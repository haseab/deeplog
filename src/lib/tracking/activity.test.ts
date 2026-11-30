import { expect, it, vi } from "vitest";
import { currentTrackingActivity } from "./activity";
import type { TrackingStore } from "./runtime";

function fixture(entries: object[]) {
  const query = { is: vi.fn(), eq: vi.fn(), order: vi.fn(), limit: vi.fn() };
  for (const method of Object.values(query)) method.mockReturnValue(query);
  const store = {
    entries: vi.fn(async (apply: (builder: typeof query) => unknown) => {
      apply(query);
      return entries;
    }),
    rows: vi.fn(async (_table: string, apply: (builder: typeof query) => unknown) => {
      apply(query);
      return [{ name: "Example project", color: "#123456" }];
    }),
  };
  return { store: store as unknown as TrackingStore, calls: store, query };
}
it("reads the current native entry and its workspace-scoped project", async () => {
  const { store, calls, query } = fixture([
    {
      description: "Native activity",
      start: "2026-01-01T10:00:00Z",
      project_id: 31,
      workspace_id: 21,
    },
  ]);
  expect(await currentTrackingActivity(store)).toEqual({
    description: "Native activity",
    start: "2026-01-01T10:00:00Z",
    project: { name: "Example project", color: "#123456" },
  });
  expect(query.is).toHaveBeenCalledWith("stop_time", null);
  expect(query.order).toHaveBeenCalledWith("start_time", { ascending: false });
  expect(query.limit).toHaveBeenCalledWith(1);
  expect(query.eq).toHaveBeenCalledWith("source_id", 31);
  expect(query.eq).toHaveBeenCalledWith("workspace_source_id", 21);
  expect(calls.rows).toHaveBeenCalledWith("tracking_projects", expect.any(Function));
});
it("returns no activity from an empty native store without a metadata lookup", async () => {
  const { store, calls } = fixture([]);
  expect(await currentTrackingActivity(store)).toBeNull();
  expect(calls.rows).not.toHaveBeenCalled();
});
it("supports entries without a project and bounds only the summary projection", async () => {
  const description = "x".repeat(5000);
  const { store, calls } = fixture([
    { description, start: "2026-01-01T10:00:00Z", project_id: null },
  ]);
  const activity = await currentTrackingActivity(store);
  expect(activity?.description).toHaveLength(4000);
  expect(activity?.project).toBeNull();
  expect(calls.rows).not.toHaveBeenCalled();
});
it("surfaces storage failures instead of substituting an upstream activity", async () => {
  const { store, calls } = fixture([]);
  calls.entries.mockRejectedValueOnce(Error("storage unavailable"));
  await expect(currentTrackingActivity(store)).rejects.toThrow("storage unavailable");
});
