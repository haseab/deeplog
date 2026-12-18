// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { entrySaveFeedback } from "../save-feedback";
import { alignedEntry } from "../entry-time-rollback";
import { saveTimeAlignment } from "../time-alignment";
import { baseline, localProtections, observeEntries, selectBaselineAccount } from "./local";
import { entryVersion } from "./model";
import { setProtectionAccount } from "./transport";
import { NATIVE_TRACKING_TOKEN } from "../tracking-backend";
import { transformAnalyticsData } from "@/app/api/time-entries/session-utils";
const account = "17:31", namespace = "deeplog:" + account;
const entries = [41,42,43].map((id, index) => entryVersion({ id, description: "Example activity", start: `2026-01-01T${10 + index}:00:00Z`, stop: `2026-01-01T${11 + index}:00:00Z`, duration: 3600 }));
beforeEach(() => {
  localStorage.setItem("toggl_session_token", NATIVE_TRACKING_TOKEN);
  setProtectionAccount(account); selectBaselineAccount(namespace); observeEntries(entries);
});
afterEach(() => { setProtectionAccount(""); localStorage.clear(); selectBaselineAccount(""); vi.unstubAllGlobals(); });
function server(reject = false) {
  return vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "/api/tracking/protections") return Response.json({ account, ledger: "00000000-0000-4000-8000-000000000099", sequence: body.sequence, devices: [], versions: body.rows });
    expect(url).toBe("/api/time-entries/align");
    if (reject) return Response.json({ code: "DEEPLOG_STALE_ENTRY", source: "other-session" }, { status: 409 });
    return Response.json({ timeEntries: body.rows.map((row: {id:number;start:string;stop:string|null}) => ({ ...entries.find(entry => entry.id === row.id), start: row.start, stop: row.stop })) });
  });
}
it("aligns a two-minute entry to four minutes after loading fractional timestamps from Analytics", async () => {
  const saved = [
    entryVersion({id:41, description:"Example earlier activity", start:"2026-01-01T10:00:00.125Z", stop:"2026-01-01T10:02:00.375Z", duration:120}),
    entryVersion({id:42, description:"Example edited activity", start:"2026-01-01T10:02:00.375Z", stop:"2026-01-01T10:04:00.375Z", duration:120}),
    entryVersion({id:43, description:"Example running activity", start:"2026-01-01T10:04:00.375Z", stop:null, duration:-1}),
  ];
  const loaded = transformAnalyticsData({data_table: [
    ["time_entry_id", "description", "start_date", "start_time", "stop_time", "duration", "project_id", "tag_ids"],
    ...saved.slice(0,2).map(entry => [entry.id, entry.description, "2026-01-01", entry.start.slice(11,-1), entry.stop!.slice(11,-1), Date.parse(entry.stop!) - Date.parse(entry.start), null, []]),
  ]}, "UTC");
  observeEntries([...loaded.map(entry => ({...entry,
    project_id:entry.project_id == null ? null : Number(entry.project_id), tag_ids:entry.tag_ids.map(Number),
  })), saved[2]]);
  const boundary = new Date(Date.parse(loaded[1].start) + 240_000).toISOString();
  const patches = [
    {id:41, start:loaded[0].start, stop:loaded[1].start},
    {id:42, start:loaded[1].start, stop:boundary},
    {id:43, start:boundary, stop:null},
  ];
  const fetch = vi.fn(async (url:string, init:RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (url === "/api/tracking/protections") return Response.json({account, ledger:"00000000-0000-4000-8000-000000000099", sequence:body.sequence, devices:[], versions:body.rows});
    expect(url).toBe("/api/time-entries/align");
    // The storage guard compares canonical timestamps, including milliseconds.
    for (const row of body.rows) {
      const current = saved.find(entry => entry.id === row.id)!;
      if (Date.parse(row._deeplog_expected.start) !== Date.parse(current.start) ||
          (row._deeplog_expected.stop ? Date.parse(row._deeplog_expected.stop) : null) !== (current.stop ? Date.parse(current.stop) : null))
        return Response.json({code:"DEEPLOG_STALE_ENTRY"}, {status:409});
    }
    return Response.json({timeEntries:body.rows.map((row:{id:number;start:string;stop:string|null}) => ({...saved.find(entry => entry.id === row.id), ...row}))});
  });
  vi.stubGlobal("fetch", fetch);
  await saveTimeAlignment(patches, NATIVE_TRACKING_TOKEN);
  expect(fetch.mock.calls.filter(([url]) => url === "/api/time-entries/align")).toHaveLength(1);
  expect(baseline(41)?.start).toBe(saved[0].start);
  expect(baseline(42)?.stop).toBe("2026-01-01T10:06:00.375Z");
  expect(baseline(43)?.start).toBe(baseline(42)?.stop);
  for (const {id} of saved) expect(entrySaveFeedback(id)?.phase).toBe("saved");
});
it("sends one atomic alignment with a separate protection and ordered writer sequence for every row", async () => {
  const fetch = server(); vi.stubGlobal("fetch", fetch);
  const patches = entries.map(({id,start,stop}) => ({id,start,stop}));
  patches[0].stop = "2026-01-01T10:55:00Z"; patches[1].start = patches[0].stop;
  await saveTimeAlignment(patches, NATIVE_TRACKING_TOKEN);
  const writes = fetch.mock.calls.filter(([url]) => url === "/api/time-entries/align");
  expect(writes).toHaveLength(1);
  const rows = JSON.parse(String(writes[0][1].body)).rows;
  expect(new Set(rows.map((row: Record<string,unknown>) => row._deeplog_protection)).size).toBe(3);
  expect(new Set(rows.map((row: Record<string,unknown>) => row._deeplog_writer)).size).toBe(1);
  expect(rows.every((row: Record<string,unknown>) => row._deeplog_sequence === rows[0]._deeplog_sequence)).toBe(true);
  expect(rows[0]._deeplog_sequence).toBeGreaterThan(0);
  expect(baseline(41)?.stop).toBe(patches[0].stop);
  expect(localProtections(namespace).find(row => row.entryId === 41)?.base?.stop).toBe(patches[0].stop);
});
it("retains every local version and its original baseline when another session rejects the batch", async () => {
  vi.stubGlobal("fetch", server(true));
  await expect(saveTimeAlignment(entries.map(({id,start,stop}) => ({id,start,stop})), NATIVE_TRACKING_TOKEN)).rejects.toThrow();
  expect(localProtections(namespace).filter(row => row.state === "active")).toHaveLength(3);
  expect(baseline(41)).toEqual(entries[0]);
  for (const {id} of entries) expect(entrySaveFeedback(id)?.message).toContain("Another editing session on this device");
});

it("keeps a rounded neighbor out of the pending drafts and atomic alignment", async () => {
  const fetch = server();
  vi.stubGlobal("fetch", fetch);
  const earlier = { ...entries[0], start: "2026-01-01T10:00:00.200Z", stop: "2026-01-01T11:00:00Z" };
  const edited = { ...entries[1], stop: "2026-01-01T12:00:00Z" };
  const running = { ...entries[2], stop: "", duration: -1 };
  const before = [running, edited, earlier];
  observeEntries(before);
  const boundary = "2026-01-01T11:56:00.001Z";
  const after = [
    alignedEntry(running, { ...running, start: boundary }),
    alignedEntry(edited, { ...edited, stop: boundary }),
    alignedEntry(earlier, { ...earlier, stop: new Date(edited.start).toISOString(), duration: 3599 }),
  ];
  expect(after[2]).toBe(earlier);
  const patches = after.filter((row, index) => row !== before[index])
    .map(({ id, start, stop }) => ({ id, start, stop: stop || null }));
  await saveTimeAlignment(patches, NATIVE_TRACKING_TOKEN);
  expect(localProtections(namespace).some(row => row.entryId === earlier.id)).toBe(false);
  const writes = fetch.mock.calls.filter(([url]) => url === "/api/time-entries/align");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0][1].body)).rows).toMatchObject([
    { id: running.id, start: boundary, stop: null },
    { id: edited.id, stop: boundary },
  ]);
});

it("preserves subsecond boundary changes even if duration rounds to the same second", () => {
  const original = { start: entries[0].start, stop: "2026-01-01T11:00:00Z", duration: 3600 };
  const moved = { ...original, stop: "2026-01-01T11:00:00.001Z" };
  expect(alignedEntry(original, moved)).toBe(moved);
});
