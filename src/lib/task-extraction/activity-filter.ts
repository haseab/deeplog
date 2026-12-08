import type { SupabaseClient } from "@supabase/supabase-js";
import { hash, type Transcript } from "./ledger";

export function excludedProjectIds(value = process.env.TASK_EXTRACTION_EXCLUDED_PROJECT_IDS) {
  if (!value?.trim()) return [];
  const ids = value.split(",").map(id => Number(id.trim()));
  if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Error("Invalid extraction excluded project IDs");
  return [...new Set(ids)].sort((a, b) => a - b);
}

type Interval = { start_time: string; stop_time: string | null };
const timestamp = (value?: string) => value ? Date.parse(value) : NaN;

export function excludeActivity(transcript: Transcript, intervals: Interval[], now = Date.now()): Transcript {
  const contents = (transcript.contents ?? []).filter(segment => {
    // Untimed speech inherits the recording bounds. Drop a segment on any
    // overlap rather than sending a partially excluded sentence to the model.
    const start = timestamp(segment.startTime || transcript.startTime);
    const bound = segment.endTime || transcript.endTime;
    const end = bound ? timestamp(bound) : now;
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("Invalid transcript activity bounds");
    return !intervals.some(interval => {
      const from = timestamp(interval.start_time), to = interval.stop_time ? timestamp(interval.stop_time) : now;
      if (!Number.isFinite(start)) throw new Error("Invalid transcript activity bounds");
      return Number.isFinite(end) && end > start ? start < to && end > from : start >= from && start < to;
    });
  });
  return { ...transcript, contents };
}

export function activityFilter(client: Pick<SupabaseClient, "from">, owner: string, ids = excludedProjectIds()) {
  if (!ids.length) return undefined;
  return async (transcript: Transcript) => {
    const now = Date.now();
    const starts = [transcript.startTime, ...(transcript.contents ?? []).map(segment => segment.startTime)].map(timestamp).filter(Number.isFinite);
    const ends = [transcript.endTime, ...(transcript.contents ?? []).flatMap(segment => [segment.startTime, segment.endTime])].map(timestamp).filter(Number.isFinite);
    const start = Math.min(...starts), end = Math.max(start + 1, ...ends, transcript.endTime ? 0 : now);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("Invalid transcript activity bounds");
    const intervals: Interval[] = [];
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await client.from("time_entries").select("legacy_id,start_time,stop_time")
        .eq("owner_id", owner).is("deleted_at", null).in("project_source_id", ids)
        .lt("start_time", new Date(end).toISOString())
        .or(`stop_time.is.null,stop_time.gt.${new Date(start).toISOString()}`)
        .order("legacy_id").range(offset, offset + 499);
      if (error || !Array.isArray(data)) throw new Error("Extraction activity lookup unavailable");
      for (const row of data) {
        if (!Number.isFinite(timestamp(row.start_time)) || (row.stop_time !== null &&
          (!Number.isFinite(timestamp(row.stop_time)) || timestamp(row.stop_time) < timestamp(row.start_time)))) {
          throw new Error("Invalid extraction activity interval");
        }
        intervals.push(row);
      }
      if (data.length < 500) break;
    }
    return { transcript: excludeActivity(transcript, intervals, now), policy: hash(ids) };
  };
}
