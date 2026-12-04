// @vitest-environment jsdom
import { beforeEach, afterEach, it, expect, vi } from "vitest";
const request = vi.hoisted(() => vi.fn());
vi.mock("./api-fetch", () => ({ apiFetch: request, togglRetryAt: () => 0 }));
import { backfillRecentSuggestions, readHistoryCoverage, BACKFILL_PAGE_DELAY } from "./recent-suggestion-backfill";
import { activateRecentTimerAccount, getRecentTimers, incrementTimerUsage, accumulateRecentTimerHistory, RECENT_TIMER_DICTIONARY_LIMIT } from "./recent-timers-cache";
import { readDescriptionItems } from "./description-item-cache";
import { readDescriptionHistory } from "./description-history";
const entry = (id = 1, description = "Building - Review navigation, Publish notes - Example project") =>
  ({ id, description, project_id: 2, tag_ids: [4, 3], start: "2026-11-20T10:00:00Z" });
const page = (entries = [entry()], hasMore = false) => Response.json({ timeEntries: entries, pagination: { hasMore } });
const run = (today = "2026-12-04", signal = new AbortController().signal) => backfillRecentSuggestions("11:22", signal, undefined, today);
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear(); request.mockReset();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  localStorage.setItem("toggl_session_token", "example-session"); activateRecentTimerAccount("11:22");
});
afterEach(() => vi.restoreAllMocks());
it("backfills three calendar months in resumable pages without duplicating suggestions or changing rankings", async () => {
  request.mockResolvedValueOnce(page([entry()], true)).mockResolvedValueOnce(page([entry(), entry(2)], false));
  expect(await run()).toBe(BACKFILL_PAGE_DELAY);
  expect(readHistoryCoverage("11:22")).toMatchObject({ from: "2026-09-04", to: "2026-12-04", page: 1, oldestAccumulatedDate: "2026-11-20", coveredFrom: null });
  incrementTimerUsage(getRecentTimers()[0].description, 2, [3, 4]);
  expect(await run()).toBeNull();
  expect(new URL(request.mock.calls[1][0], "https://example.com").searchParams.get("page")).toBe("1");
  expect(getRecentTimers()).toHaveLength(1); expect(getRecentTimers()[0].usageCount).toBe(1);
  expect(readDescriptionItems().map(item => item.description)).toEqual(["Review navigation", "Publish notes"]);
  expect(readHistoryCoverage("11:22")).toMatchObject({ status: "complete", coveredFrom: "2026-09-04", coveredTo: "2026-12-04" });
  await run(); expect(request).toHaveBeenCalledTimes(2);
});
it("uses the established character cutoff and full-description autocomplete rules", async () => {
  const long = "x".repeat(50), elevenWords = "one two three four five six seven eight nine ten eleven";
  request.mockResolvedValue(page([entry(1, `Building - ${long} - Example context`), entry(2, `Writing - ${elevenWords}, Publish notes - Other context`)]));
  await run();
  expect(getRecentTimers().find(timer => timer.id === 1)?.description).toBe("Building");
  expect(readDescriptionItems().some(item => item.description === long)).toBe(true);
  expect(readDescriptionItems().some(item => item.description === elevenWords)).toBe(false);
  expect(readDescriptionItems("context").map(item => item.description)).toContain("Example context");
});
it("retries failed pages and honors Retry-After without advancing coverage", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "180" } })).mockResolvedValueOnce(page());
  expect(await run()).toBe(180_000); expect(readHistoryCoverage("11:22")?.page).toBe(0);
  await run(); expect(readHistoryCoverage("11:22")?.page).toBe(1);
});
it("does not acknowledge a page when optional dictionaries fail to persist", async () => {
  request.mockImplementation(() => Promise.resolve(page()));
  const original = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key.startsWith("deeplog_description_items:")) throw new Error("Storage full");
    original.call(this, key, value);
  });
  expect(await run()).toBe(60_000); expect(readHistoryCoverage("11:22")?.page).toBe(0);
  vi.restoreAllMocks(); await run(); expect(getRecentTimers()).toHaveLength(1);
});
it("discards stale responses after an account change or cancellation", async () => {
  let resolve!: (value: Response) => void;
  request.mockImplementation(() => new Promise<Response>(done => { resolve = done; }));
  const controller = new AbortController(), pending = run("2026-12-04", controller.signal);
  activateRecentTimerAccount("33:44"); controller.abort(); resolve(page());
  await pending; expect(getRecentTimers()).toEqual([]);
  activateRecentTimerAccount("11:22"); expect(getRecentTimers()).toEqual([]);
  expect(readHistoryCoverage("11:22")?.page).toBe(0);
});
it("pauses hidden/offline devices and keeps different accounts' dictionaries separate", async () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  expect(await run()).toBe(BACKFILL_PAGE_DELAY); expect(request).not.toHaveBeenCalled();
  vi.restoreAllMocks(); request.mockImplementation(() => Promise.resolve(page())); await run();
  activateRecentTimerAccount("33:44");
  expect(readDescriptionItems()).toEqual([]); expect(readDescriptionHistory()).toEqual([]);
  expect(readHistoryCoverage("33:44")).toBeNull();
  activateRecentTimerAccount("11:22"); expect(readDescriptionItems()).toHaveLength(2);
});
it("stops at the dictionary cap and preserves newer representatives on repeated older imports", async () => {
  accumulateRecentTimerHistory(Array.from({ length: RECENT_TIMER_DICTIONARY_LIMIT }, (_, i) => entry(i + 1, `Activity ${i}`)));
  await run(); expect(request).not.toHaveBeenCalled(); expect(readHistoryCoverage("11:22")?.status).toBe("full");
  accumulateRecentTimerHistory([entry(1, "Old renamed activity"), entry(9999, "Overflow activity")]);
  expect(getRecentTimers()).toHaveLength(RECENT_TIMER_DICTIONARY_LIMIT);
  expect(getRecentTimers()[0].description).toBe("Activity 0");
});
it("tops up newer days after completing the history window and clamps month-end dates", async () => {
  request.mockImplementation(() => Promise.resolve(page())); await run("2026-05-31");
  expect(readHistoryCoverage("11:22")?.coveredFrom).toBe("2026-02-28");
  await run("2026-06-01");
  const params = new URL(request.mock.calls[1][0], "https://example.com").searchParams;
  expect(params.get("from_date")).toBe("2026-05-31"); expect(params.get("page")).toBe("0");
});
it("leaves encrypted history unacknowledged until it can be decoded", async () => {
  request.mockImplementation(() => Promise.resolve(page([entry(1, "YWJj:ZGVm:Z2hp")])));
  await run(); expect(readHistoryCoverage("11:22")?.page).toBe(0); expect(getRecentTimers()).toEqual([]);
  await backfillRecentSuggestions("11:22", new AbortController().signal, value => ({ ...value, description: "Example decoded activity" }), "2026-12-04");
  expect(getRecentTimers()[0].description).toBe("Example decoded activity");
});

it("starts a current three-month window after a long absence", async () => {
  request.mockImplementation(() => Promise.resolve(page()));
  await run("2026-05-31"); await run("2026-12-04");
  const params = new URL(request.mock.calls[1][0], "https://example.com").searchParams;
  expect(params.get("from_date")).toBe("2026-09-04");
  expect(readHistoryCoverage("11:22")?.coveredFrom).toBe("2026-09-04");
});
it("migrates preexisting autocomplete exclusions to their original account", () => {
  localStorage.removeItem("deeplog_description_scoped_v1");
  localStorage.setItem("deeplog_description_items", JSON.stringify(["Example item"]));
  localStorage.setItem("deeplog_description_items_removed", JSON.stringify(["hidden item"]));
  activateRecentTimerAccount("33:44");
  expect(readDescriptionItems()).toEqual([]);
  activateRecentTimerAccount("11:22");
  expect(readDescriptionItems()[0].description).toBe("Example item");
  expect(localStorage.getItem("deeplog_description_items_removed:11:22")).toBe('["hidden item"]');
});
