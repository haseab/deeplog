import { beforeEach, expect, it, vi } from "vitest";
import { undoStart, undoTimes } from "./timer-undo";
import { apiFetch } from "./api-fetch";
import { baseline } from "./device-sync/local";
import { saveTimeAlignment } from "./time-alignment";

vi.mock("./api-fetch", () => ({apiFetch:vi.fn()}));
vi.mock("./device-sync/local", () => ({baseline:vi.fn()}));
vi.mock("./time-alignment", () => ({saveTimeAlignment:vi.fn()}));
const created = {id:42, start:"2026-01-02T12:00:00Z", stop:null};
const previous = {id:41, start:"2026-01-02T11:00:00Z", stop:created.start};
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(baseline).mockImplementation(id => ({
    ...(id === 42 ? created : previous), description:"", tag_ids:[], duration:id === 42 ? -1 : 3600, project_id:null,
  }));
  vi.mocked(apiFetch).mockResolvedValue(new Response(null, {status:204}));
});
it("reverses a switch with a single combine keeping the previous timer", async () => {
  await undoStart(created, previous, "");
  expect(apiFetch).toHaveBeenCalledOnce();
  expect(apiFetch).toHaveBeenCalledWith("/api/time-entries/combine", expect.objectContaining({
    method:"POST",body:JSON.stringify({currentEntryId:42,olderEntryId:41}),
  }));
});
it("removes only the new timer when there was no previous timer", async () => {
  await undoStart(created, null, "");
  expect(apiFetch).toHaveBeenCalledWith("/api/time-entries/42",expect.objectContaining({method:"DELETE"}));
});
it("reopens the stopped timer without touching its metadata", async () => {
  const running = {...previous,stop:null};
  await undoTimes([running],[previous],"");
  expect(saveTimeAlignment).toHaveBeenCalledWith([running],"");
});
it("refuses stale or missing versions before undo", async () => {
  await expect(undoTimes([previous],[{...previous,stop:null}],"")).rejects.toThrow("changed");
  vi.mocked(baseline).mockReturnValue(null);
  await expect(undoStart(created, previous, "")).rejects.toThrow("changed");
  expect(apiFetch).not.toHaveBeenCalled();
  expect(saveTimeAlignment).not.toHaveBeenCalled();
});
