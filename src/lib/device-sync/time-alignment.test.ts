// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { entrySaveFeedback } from "../save-feedback";
import { saveTimeAlignment } from "../time-alignment";
import { baseline, localProtections, observeEntries, selectBaselineAccount } from "./local";
import { entryVersion } from "./model";
import { setProtectionAccount } from "./transport";
import { NATIVE_TRACKING_TOKEN } from "../tracking-backend";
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
  expect(rows[1]._deeplog_sequence).toBeGreaterThan(rows[0]._deeplog_sequence);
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
