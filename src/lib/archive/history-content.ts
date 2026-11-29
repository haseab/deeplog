import type { LimitlessTranscriptionContent } from "@/lib/limitless";

export type HistorySegment = {
  ordinal: number; node_path: string; type: string; content: string | null; speaker_name?: string | null;
  start_time?: string | null; end_time?: string | null; start_offset_ms?: number | string | null; end_offset_ms?: number | string | null;
};
export function historyContent(row: HistorySegment, recordingStart: string): LimitlessTranscriptionContent {
  const offset = (value: number | string | null | undefined, at: string | null | undefined) => {
    if (value != null && Number.isFinite(Number(value))) return Number(value);
    return at && Number.isFinite(Date.parse(at)) ? Date.parse(at) - Date.parse(recordingStart) : undefined;
  };
  return {
    type: row.type as LimitlessTranscriptionContent["type"], content: row.content || "",
    speakerName: row.speaker_name || undefined,
    startTime: row.start_time || undefined, endTime: row.end_time || undefined,
    startOffsetMs: offset(row.start_offset_ms, row.start_time),
    endOffsetMs: offset(row.end_offset_ms, row.end_time),
    ordinal: row.ordinal, nodePath: row.node_path,
  };
}
