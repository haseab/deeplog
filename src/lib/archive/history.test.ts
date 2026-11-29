import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { historyContents, historyPage } from "./history";
import { historyContent } from "./history-content";

const start = "2026-01-05T12:00:00Z";
const record = { id: "recording-a", title: "Example discussion", start_time: start, end_time: "2026-01-05T12:05:00Z" };
const segment = (ordinal = 0) => ({
  ordinal, node_path: String(ordinal), type: "blockquote", content: "Example transcript",
  speaker_name: "Speaker A", start_time: "2026-01-05T12:00:02Z", end_time: "2026-01-05T12:00:04Z",
  start_offset_ms: "2000", end_offset_ms: "4000",
});
const reader = (rpc: ReturnType<typeof vi.fn>) => ({ rpc }) as unknown as Pick<SupabaseClient, "rpc">;

describe("Supabase history compatibility", () => {
  it("preserves transcript types, speakers, and original offsets", () => {
    expect(historyContent({ ...segment(), type: "heading2" }, start)).toMatchObject({
      type: "heading2", speakerName: "Speaker A", startOffsetMs: 2000, endOffsetMs: 4000,
    });
    expect(historyContent({ ...segment(), start_offset_ms: null }, start).startOffsetMs).toBe(2000);
  });
  it("returns the original dashboard shape through owner-scoped range queries", async () => {
    const rpc = vi.fn(async (name: string) => ({ data: name === "list_history_recordings" ? [record] : [segment()], error: null }));
    const result = await historyPage(reader(rpc), new URLSearchParams({ start, end: "2026-01-05T13:00:00Z" }));
    expect(rpc.mock.calls[0]).toEqual(["list_history_recordings", expect.objectContaining({ p_from: start, p_to: "2026-01-05T13:00:00Z" })]);
    expect(result.data.lifelogs[0]).toMatchObject({
      id: record.id, title: record.title, startTime: start, contents: [{ content: "Example transcript", startOffsetMs: 2000 }],
      nextContentsAfter: null,
    });
  });
  it("exposes continuation instead of silently treating a long transcript as complete", async () => {
    const rpc = vi.fn(async () => ({ data: Array.from({ length: 200 }, (_, i) => segment(i)), error: null }));
    const result = await historyContents(reader(rpc), record.id, start);
    expect(result.contents).toHaveLength(200); expect(result.nextAfter).toBe(199);
  });
  it("reads every transcript page for extraction", async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce({ data: Array.from({ length: 1000 }, (_, i) => segment(i)), error: null })
      .mockResolvedValueOnce({ data: [segment(1000)], error: null });
    const result = await historyContents(reader(rpc), record.id, start, -1, true);
    expect(result.contents).toHaveLength(1001); expect(result.nextAfter).toBeNull();
    expect(rpc.mock.calls[1][1]).toMatchObject({ p_after_ordinal: 999 });
  });
  it("rejects repeated cursors and unreadable transcript pages", async () => {
    const rpc = vi.fn(async () => ({ data: Array.from({ length: 1000 }, (_, i) => segment(i)), error: null }));
    await expect(historyContents(reader(rpc), record.id, start, -1, true)).rejects.toThrow("did not advance");
    await expect(historyPage(reader(vi.fn(async () => ({ data: null, error: { code: "unavailable" } }))), new URLSearchParams())).rejects.toThrow("could not be retrieved");
  });
  it("rejects invalid ranges before reading data", async () => {
    const rpc = vi.fn();
    await expect(historyPage(reader(rpc), new URLSearchParams({ start, end: start }))).rejects.toThrow("Invalid date range");
    expect(rpc).not.toHaveBeenCalled();
  });
});

it("preserves honest window timing and review state",()=>{
 expect(historyContent({...segment(),extra_json:{provisional:true,needsReview:true,timingPrecision:"window",gapBefore:true}},start))
  .toMatchObject({provisional:true,needsReview:true,timingPrecision:"window",gapBefore:true});
});
it("hides empty capture cards without losing the database pagination cursor",async()=>{
 const records=[{...record,id:"capture:example-empty"}];
 const rpc=vi.fn(async(name:string)=>({data:name==="list_history_recordings"?records:[],error:null}));
 const result=await historyPage(reader(rpc),new URLSearchParams({limit:"1"}));
 expect(result.data.lifelogs).toEqual([]);expect(result.meta.lifelogs.nextCursor).not.toBeNull();
});
