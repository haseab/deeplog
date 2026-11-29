import { historyContent, type HistorySegment } from "./history-content";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LimitlessLifelog, LimitlessTranscriptionContent } from "@/lib/limitless";
import { dateBound, decodeCursor, encodeCursor, pageSize } from "./parameters";

export type HistoryRecord = {
  id: string; title: string | null; start_time: string; end_time: string | null; updated_at?: string | null;
};
type Reader = Pick<SupabaseClient, "rpc">;

export async function historyContents(client: Reader, id: string, start: string, after = -1, complete = false) {
  const contents: LimitlessTranscriptionContent[] = [];
  const limit = complete ? 1000 : 200;
  for (let page = 0; page < 100; page++) {
    const { data, error } = await client.rpc("get_transcript_segments", {
      p_lifelog_id: id, p_after_ordinal: after, p_limit: limit,
    });
    if (error || !Array.isArray(data)) throw new Error("Transcript could not be retrieved.");
    const rows = data as HistorySegment[];
    contents.push(...rows.map(row => historyContent(row, start)));
    if (rows.length < limit) return { contents, nextAfter: null };
    const next = rows.at(-1)!.ordinal;
    if (!Number.isSafeInteger(next) || next <= after) throw new Error("Transcript pagination did not advance.");
    after = next;
    if (!complete) return { contents, nextAfter: after };
  }
  throw new Error("Transcript is too large to finish in one request. No partial result was accepted.");
}

export async function historyPage(client: Reader, params: URLSearchParams, complete = false) {
  const from = dateBound(params.get("start") || params.get("from"));
  const to = dateBound(params.get("end") || params.get("to"));
  if (from && to && Date.parse(from) >= Date.parse(to)) throw new Error("Invalid date range.");
  const limit = pageSize(params.get("limit"), 20, 50);
  const cursor = decodeCursor(params.get("cursor"));
  const { data, error } = await client.rpc("list_history_recordings", {
    p_limit: limit, p_from: from, p_to: to,
    p_before_time: cursor?.time || null, p_before_id: cursor?.id || null,
  });
  if (error || !Array.isArray(data)) throw new Error("History could not be retrieved.");
  const rows = data as HistoryRecord[];
  const logs = new Array<LimitlessLifelog>(rows.length);
  let nextIndex = 0;
  // Bound concurrent reads, including long imported transcripts.
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
    while (nextIndex < rows.length) {
      const index = nextIndex++, row = rows[index];
      const transcript = await historyContents(client, row.id, row.start_time, -1, complete);
      logs[index] = {
        id: row.id, title: row.title || "Recording", startTime: row.start_time,
        endTime: row.end_time || row.start_time, updatedAt: row.updated_at || row.end_time || row.start_time,
        contents: transcript.contents, nextContentsAfter: transcript.nextAfter,
      };
    }
  }));
  const last = rows.at(-1);
  return {
    data: { lifelogs: logs.filter(log => !log.id.startsWith("capture:") || log.nextContentsAfter != null ||
      log.contents.some(segment => segment.type === "blockquote" && segment.content.trim())) },
    meta: { lifelogs: { nextCursor: rows.length === limit && last
      ? encodeCursor({ time: last.start_time, id: last.id }) : null } },
  };
}
