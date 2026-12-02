import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { atomicJson, Ledger, readJson, type Transcript } from "./ledger";
import { ingest } from "./pipeline";

type ArchiveBatch = { recordings: Transcript[]; remainingRecordings: number; waitingRecordings: number };
export type ArchiveDiscovery = {
  schema: 1; source: "archive"; owner: string; from: string;
  checkedAt?: string; remainingRecordings?: number; waitingRecordings?: number;
};
type Reader = Pick<SupabaseClient, "rpc">;

export function extractionArchive(signal?: AbortSignal) {
  const { SUPABASE_URL: url, SUPABASE_SECRET_KEY: key, APP_OWNER_ID: owner } = process.env;
  if (!url || !key || !owner) throw new Error("Task extraction archive is not configured");
  return { owner, client: createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      signal?.throwIfAborted();
      return fetch(input, { ...init, signal: AbortSignal.any([
        AbortSignal.timeout(30_000), ...(signal ? [signal] : []), ...(init?.signal ? [init.signal] : []),
      ]) });
    } },
  }) };
}

export async function archiveDiscoveryStatus(ledger: Ledger) {
  return readJson<ArchiveDiscovery>(ledger.path("archive-discovery.json"));
}

// Caller holds the same lock as extraction/delivery. A receipt is written only
// after the complete transcript has been durably ingested into the local ledger.
// Discovery has no advancing recording-time watermark: delayed transcripts and
// imports remain visible until acknowledged, even after an otherwise empty run.
export async function discoverArchive(ledger: Ledger, client: Reader, owner: string, options: {
  startDate?: string; endDate?: string; deadline?: number; maxPages?: number; now?: number;
} = {}) {
  let state = await archiveDiscoveryStatus(ledger);
  if (state && (state.schema !== 1 || state.source !== "archive" || state.owner !== owner || !Number.isFinite(Date.parse(state.from)))) {
    throw new Error("Invalid archive discovery state; refusing to reset coverage");
  }
  if (!state) {
    // Continue from the last successfully discovered legacy range. Never import
    // an entire historical archive merely because its source has changed.
    const scans = await ledger.list<{ schema: number; kind: string; status: string; start: string; end: string }>("scan-");
    if (scans.some(scan => scan.schema !== 1 || !["rolling", "backfill"].includes(scan.kind) ||
      !["pending", "completed"].includes(scan.status) || !Number.isFinite(Date.parse(scan.start)) ||
      !Number.isFinite(Date.parse(scan.end)) || Date.parse(scan.start) >= Date.parse(scan.end))) {
      throw new Error("Invalid legacy discovery coverage");
    }
    const completed = scans.filter(scan => scan.kind === "rolling" && scan.status === "completed");
    const lastEnd = completed.reduce((end, scan) => Math.max(end, Date.parse(scan.end)), 0);
    state = { schema: 1, source: "archive", owner, from: new Date(lastEnd || (options.now ?? Date.now()) - 7 * 86_400_000).toISOString() };
    await atomicJson(ledger.path("archive-discovery.json"), state);
  }
  const from = options.startDate ?? state.from, to = options.endDate ?? null;
  if (!Number.isFinite(Date.parse(from)) || (to && (!Number.isFinite(Date.parse(to)) || Date.parse(from) >= Date.parse(to)))) {
    throw new Error("Invalid archive discovery range");
  }
  let report: ArchiveBatch | undefined;
  for (let page = 0; page < (options.maxPages ?? 8) && Date.now() < (options.deadline ?? Infinity); page++) {
    const { data, error } = await client.rpc("list_task_extraction_sources", { p_owner: owner, p_from: from, p_to: to, p_limit: 20 });
    if (error) throw new Error("Archive discovery is unavailable; verify the extraction database migration");
    if (!data || !Array.isArray(data.recordings) || data.recordings.length > 20 ||
      !Number.isSafeInteger(data.remainingRecordings) || data.remainingRecordings < data.recordings.length ||
      !Number.isSafeInteger(data.waitingRecordings) || data.waitingRecordings < 0 || data.waitingRecordings > data.remainingRecordings ||
      new Set(data.recordings.map((record: Transcript) => record?.id)).size !== data.recordings.length) {
      throw new Error("Invalid archive discovery batch");
    }
    report = data as ArchiveBatch;
    for (const transcript of report.recordings) {
      if (typeof transcript?.id !== "string" || !transcript.id || typeof transcript.startTime !== "string" || !Number.isFinite(Date.parse(transcript.startTime)) ||
        Date.parse(transcript.startTime) < Date.parse(from) || (to && Date.parse(transcript.startTime) >= Date.parse(to)) ||
        !Array.isArray(transcript.contents) || !transcript.contents.some(segment => segment.type === "blockquote" && segment.content?.trim())) {
        throw new Error("Invalid archive transcript; discovery was not acknowledged");
      }
      // Existing completed, skipped, draft and uncertain records retain their
      // original versions and delivery history across the source migration.
      if (!(await ledger.record(transcript.id))) await ingest(ledger, transcript);
    }
    if (report.recordings.length) {
      const result = await client.rpc("acknowledge_task_extraction_sources", { p_owner: owner, p_ids: report.recordings.map(record => record.id) });
      if (result.error) throw new Error("Archive discovery acknowledgement failed; saved transcripts will be reused on retry");
      report.remainingRecordings -= report.recordings.length;
    }
    // Range-specific backfills must not replace the normal queue's diagnostics.
    if (!options.startDate) {
      state = { ...state, checkedAt: new Date().toISOString(), remainingRecordings: report.remainingRecordings, waitingRecordings: report.waitingRecordings };
      await atomicJson(ledger.path("archive-discovery.json"), state);
    }
    if (!report.recordings.length || report.remainingRecordings === report.waitingRecordings) break;
  }
  return report;
}
