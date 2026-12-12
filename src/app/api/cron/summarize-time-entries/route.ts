import { archiveAuth } from "@/lib/archive/auth";
import { historyPage } from "@/lib/archive/history";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";
import { togglFetch } from "@/lib/toggl-fetch";
import { generateRecallSummary, fitSummary } from "@/lib/summary-generation";
import {
  buildAiSummaryBlock,
  escapeAiSummary,
  hasAiSummaryForRange,
  isEncryptedDescription,
  removeAiSummaries,
} from "@/lib/ai-summary";
import {
  type TranscriptRecording,
} from "@/lib/transcript-history";
import { type NextRequest } from "next/server";

export const maxDuration = 300;

const MAX_RANGE_MS = 24 * 60 * 60 * 1000;
const MAX_DESCRIPTION_LENGTH = 3000;
const MAX_SUMMARY_LENGTH = 2940;
const WORKER_CONCURRENCY = 2;

interface TogglTimeEntry {
  id: number;
  workspace_id?: number;
  wid?: number;
  description?: string | null;
  start: string;
  stop?: string | null;
  duration?: number;
  [key: string]: unknown;
}

interface TranscriptSegment {
  startTime: Date;
  endTime: Date;
  speakerName?: string;
  content: string;
}

type EntryResult =
  | {
      entryId: number;
      status: "summarized";
      transcriptSegments: number;
      entry: TogglTimeEntry;
    }
  | {
      entryId: number;
      status: "skipped";
      reason:
        | "already_summarized"
        | "encrypted_description"
        | "invalid_time_range"
        | "no_overlapping_transcript"
        | "description_limit";
    }
  | { entryId: number; status: "failed"; error: string };

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const fetchTogglJson = async <T>(
  url: string,
  sessionToken: string,
  signal: AbortSignal,
  init?: RequestInit,
): Promise<T> => {
  const response = await togglFetch(url, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${sessionToken}`,
      ...init?.headers,
    },
    signal,
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Toggl API request failed (${response.status}): ${body || response.statusText}`,
    );
  }

  return response.json();
};

const fetchTimeEntries = async (
  sessionToken: string,
  startTime: Date,
  endTime: Date,
  signal: AbortSignal,
) => {
  const params = new URLSearchParams({
    start_date: startTime.toISOString(),
    end_date: endTime.toISOString(),
  });
  const entries = await fetchTogglJson<TogglTimeEntry[]>(
    `https://track.toggl.com/api/v9/me/time_entries?${params.toString()}`,
    sessionToken,
    signal,
  );

  return entries.filter((entry) => {
    const entryStart = Date.parse(entry.start);
    const entryStop = entry.stop
      ? Date.parse(entry.stop)
      : entry.duration !== undefined && entry.duration >= 0
        ? entryStart + entry.duration * 1000
        : Date.now();
    return entryStart <= endTime.getTime() && entryStop >= startTime.getTime();
  });
};

const getEntryEndTime = (entry: TogglTimeEntry, requestedEnd: Date) => {
  if (entry.stop) return new Date(entry.stop);
  const startMs = Date.parse(entry.start);
  if (entry.duration !== undefined && entry.duration >= 0) {
    return new Date(startMs + entry.duration * 1000);
  }
  return new Date(Math.min(Date.now(), requestedEnd.getTime()));
};

const getSegmentTime = (
  lifelog: TranscriptRecording,
  timestamp: string | undefined,
  offsetMs: number | undefined,
) => {
  if (timestamp) {
    const parsed = new Date(timestamp);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  if (offsetMs !== undefined) {
    const lifelogStart = Date.parse(lifelog.startTime);
    if (!Number.isNaN(lifelogStart)) {
      return new Date(lifelogStart + offsetMs);
    }
  }
  return null;
};

const getOverlappingTranscriptSegments = (
  lifelogs: TranscriptRecording[],
  entryStart: Date,
  entryEnd: Date,
) => {
  const segments: TranscriptSegment[] = [];

  lifelogs.forEach((lifelog) => {
    (lifelog.contents ?? []).forEach((content) => {
      if (content.type !== "blockquote" || !content.content?.trim()) return;

      const segmentStart = getSegmentTime(
        lifelog,
        content.startTime,
        content.startOffsetMs,
      );
      // A lifelog's own start time is not enough evidence that this spoken
      // segment overlaps the Toggl entry. Requiring a segment timestamp (or
      // offset) prevents a distant "preceding" lifelog from causing an LLM
      // call merely because the archive returned it as context.
      if (!segmentStart) return;
      const segmentEnd =
        getSegmentTime(lifelog, content.endTime, content.endOffsetMs) ??
        segmentStart;
      if (
        segmentStart.getTime() > entryEnd.getTime() ||
        segmentEnd.getTime() < entryStart.getTime()
      ) {
        return;
      }

      segments.push({
        startTime: segmentStart,
        endTime: segmentEnd,
        speakerName: content.speakerName,
        content: content.content.trim(),
      });
    });
  });

  const seen = new Set<string>();
  return segments
    .sort((a, b) => a.startTime.getTime() - b.startTime.getTime())
    .filter((segment) => {
      const key = `${segment.startTime.toISOString()}\u0000${segment.content}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

const summarizeTranscript = async ({
  openaiApiKey,
  entry,
  entryStart,
  entryEnd,
  segments,
  maxCharacters,
  signal,
}: {
  openaiApiKey: string;
  entry: TogglTimeEntry;
  entryStart: Date;
  entryEnd: Date;
  segments: TranscriptSegment[];
  maxCharacters: number;
  signal: AbortSignal;
}) => {
  const transcript = segments
    .map(
      (segment) =>
        `[${segment.startTime.toISOString()}]${segment.speakerName ? ` ${segment.speakerName}:` : ""} ${segment.content}`,
    )
    .join("\n");
  const context = `Time entry: ${entryStart.toISOString()} to ${entryEnd.toISOString()}\nHuman description: ${removeAiSummaries(entry.description ?? "") || "(none)"}`;
  return generateRecallSummary(transcript, context, maxCharacters, {
    apiKey: openaiApiKey,
    signal,
  });
};

const appendSummary = async ({
  entry,
  summary,
  openaiApiKey,
  sourceStart,
  sourceEnd,
  defaultWorkspaceId,
  sessionToken,
  signal,
}: {
  entry: TogglTimeEntry;
  summary: string;
  openaiApiKey: string;
  sourceStart: string;
  sourceEnd: string;
  defaultWorkspaceId: number;
  sessionToken: string;
  signal: AbortSignal;
}) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const currentEntry = await fetchTogglJson<TogglTimeEntry>(
      `https://track.toggl.com/api/v9/me/time_entries/${entry.id}`,
      sessionToken,
      signal,
    );
    // Do not attach evidence from the old range if the user changed this entry.
    if (
      currentEntry.start !== entry.start ||
      currentEntry.stop !== entry.stop ||
      currentEntry.duration !== entry.duration
    ) {
      throw new Error(
        "The entry time range changed while generating its summary. Please retry.",
      );
    }
    const currentDescription = currentEntry.description ?? "";
    if (
      hasAiSummaryForRange(currentDescription, entry.id, sourceStart, sourceEnd)
    ) {
      return { status: "already_summarized" as const };
    }
    if (isEncryptedDescription(currentDescription)) {
      return { status: "encrypted_description" as const };
    }

    const separator = currentDescription.trim() ? "\n\n" : "";
    const emptyBlock = buildAiSummaryBlock({
      entryId: entry.id,
      sourceStart,
      sourceEnd,
      generatedAt: new Date().toISOString(),
      summary: "",
    });
    const availableSummaryCharacters =
      MAX_DESCRIPTION_LENGTH -
      currentDescription.length -
      separator.length -
      emptyBlock.length;
    if (availableSummaryCharacters < 120) {
      return { status: "description_limit" as const };
    }
    if (escapeAiSummary(summary).length > availableSummaryCharacters) {
      summary = await fitSummary(summary, availableSummaryCharacters, {
        apiKey: openaiApiKey,
        signal,
      });
      // Condensation takes time: fetch again before writing so intervening edits survive.
      continue;
    }
    const summaryBlock = buildAiSummaryBlock({
      entryId: entry.id,
      sourceStart,
      sourceEnd,
      generatedAt: new Date().toISOString(),
      summary,
    });
    const workspaceId =
      currentEntry.workspace_id ?? currentEntry.wid ?? defaultWorkspaceId;
    const updateData = {
      ...currentEntry,
      description: `${currentDescription}${separator}${summaryBlock}`,
    };
    const response = await togglFetch(
      `https://track.toggl.com/api/v9/workspaces/${workspaceId}/time_entries/${entry.id}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify(updateData),
        signal,
      },
    );
    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Failed to append summary in Toggl (${response.status}): ${body || response.statusText}`,
      );
    }
    return {
      status: "summarized" as const,
      entry: (await response.json()) as TogglTimeEntry,
    };
  }
  throw new Error(
    "The description kept changing during summary generation. Please retry.",
  );
};

const mapWithConcurrency = async <T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
) => {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await worker(items[index]);
      }
    },
  );
  await Promise.all(runners);
  return results;
};

export async function POST(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const cronAuthorized = Boolean(
    cronSecret &&
      request.headers.get("authorization") === `Bearer ${cronSecret}`,
  );
  const requestSessionToken = request.headers.get("x-toggl-session-token");
  if (!cronAuthorized && !requestSessionToken) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  const sessionToken = cronAuthorized
    ? process.env.TOGGL_SESSION_TOKEN
    : requestSessionToken;
  // Owner archive authentication is required for interactive summaries.
  // The retired vendor cron cannot read private history with a Toggl key.
  if (cronAuthorized) return jsonResponse({ error: "Use authenticated DeepLog archive summaries." }, 410);
  const archive = await archiveAuth(request);
  if (archive.response) return archive.response;
  const openaiApiKey = process.env.OPENAI_API_KEY;
  if (!sessionToken || !openaiApiKey) {
    return jsonResponse(
      {
        error:
          "TOGGL_SESSION_TOKEN and OPENAI_API_KEY are required",
      },
      500,
    );
  }

  const body = await request.json().catch(() => ({}));
  const requestedEntryId =
    typeof body.entryId === "number" && Number.isSafeInteger(body.entryId)
      ? body.entryId
      : null;
  if (!cronAuthorized && requestedEntryId === null) {
    return jsonResponse(
      { error: "entryId is required for an interactive request" },
      400,
    );
  }
  const startMs = Date.parse(body.startDate);
  const endMs = Date.parse(body.endDate);
  if (
    !body.startDate ||
    !body.endDate ||
    Number.isNaN(startMs) ||
    Number.isNaN(endMs)
  ) {
    return jsonResponse(
      { error: "startDate and endDate must be valid date-time strings" },
      400,
    );
  }
  if (endMs <= startMs) {
    return jsonResponse({ error: "endDate must be after startDate" }, 400);
  }
  if (cronAuthorized && endMs - startMs > MAX_RANGE_MS) {
    return jsonResponse(
      { error: "The requested date range cannot exceed 24 hours" },
      400,
    );
  }

  // Bound all upstream work, including chunking, within the platform deadline.
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(275_000),
  ]);
  const startTime = new Date(startMs);
  const endTime = new Date(endMs);

  try {
    const [timeEntries, workspaces] = await Promise.all([
      requestedEntryId === null
        ? fetchTimeEntries(sessionToken, startTime, endTime, signal)
        : fetchTogglJson<TogglTimeEntry>(
            `https://track.toggl.com/api/v9/me/time_entries/${requestedEntryId}`,
            sessionToken,
            signal,
          ).then((entry) => [entry]),
      fetchTogglJson<Array<{ id: number }>>(
        "https://track.toggl.com/api/v9/workspaces",
        sessionToken,
        signal,
      ),
    ]);
    if (!workspaces[0]?.id) {
      throw new Error("No Toggl workspace is available");
    }

    const results = await mapWithConcurrency<TogglTimeEntry, EntryResult>(
      timeEntries,
      WORKER_CONCURRENCY,
      async (entry) => {
        try {
          const entryStart = new Date(entry.start);
          const entryEnd = getEntryEndTime(entry, endTime);
          if (
            Number.isNaN(entryStart.getTime()) ||
            Number.isNaN(entryEnd.getTime()) ||
            entryEnd <= entryStart
          ) {
            return {
              entryId: entry.id,
              status: "skipped",
              reason: "invalid_time_range",
            };
          }

          const sourceStart = entryStart.toISOString();
          const sourceEnd = entryEnd.toISOString();
          const description = entry.description ?? "";
          if (isEncryptedDescription(description)) {
            return {
              entryId: entry.id,
              status: "skipped",
              reason: "encrypted_description",
            };
          }
          if (
            hasAiSummaryForRange(description, entry.id, sourceStart, sourceEnd)
          ) {
            return {
              entryId: entry.id,
              status: "skipped",
              reason: "already_summarized",
            };
          }

          const separatorLength = description.trim() ? 2 : 0;
          const emptyBlockLength = buildAiSummaryBlock({
            entryId: entry.id,
            sourceStart,
            sourceEnd,
            generatedAt: new Date().toISOString(),
            summary: "",
          }).length;
          const maxCharacters = Math.min(
            MAX_SUMMARY_LENGTH,
            MAX_DESCRIPTION_LENGTH -
              description.length -
              separatorLength -
              emptyBlockLength,
          );
          if (maxCharacters < 120) {
            return {
              entryId: entry.id,
              status: "skipped",
              reason: "description_limit",
            };
          }

          const recordings = new Map<string, TranscriptRecording>();
          const seen = new Set<string>();
          let cursor: string | null = null;
          do {
            signal.throwIfAborted();
            const params = new URLSearchParams({ start: entryStart.toISOString(), end: entryEnd.toISOString(), limit: "20" });
            if (cursor) params.set("cursor", cursor);
            const page = await historyPage(archive.client, params, true);
            for (const recording of page.data.lifelogs) recordings.set(recording.id, recording);
            cursor = page.meta.lifelogs.nextCursor;
            if (cursor && seen.has(cursor)) throw new Error("Archive pagination did not advance; summary was not saved.");
            if (cursor) seen.add(cursor);
          } while (cursor);
          const segments = getOverlappingTranscriptSegments(
            [...recordings.values()],
            entryStart,
            entryEnd,
          );
          if (segments.length === 0) {
            return {
              entryId: entry.id,
              status: "skipped",
              reason: "no_overlapping_transcript",
            };
          }

          const summary = await summarizeTranscript({
            openaiApiKey,
            entry,
            entryStart,
            entryEnd,
            segments,
            maxCharacters,
            signal,
          });
          const appendResult = await appendSummary({
            entry,
            summary,
            openaiApiKey,
            sourceStart,
            sourceEnd,
            defaultWorkspaceId: workspaces[0].id,
            sessionToken,
            signal,
          });
          if (appendResult.status === "summarized") {
            return {
              entryId: entry.id,
              status: "summarized",
              transcriptSegments: segments.length,
              entry: appendResult.entry,
            };
          }
          return {
            entryId: entry.id,
            status: "skipped",
            reason: appendResult.status,
          };
        } catch (error) {
          if (error instanceof TogglRateLimitError) throw error;
          return {
            entryId: entry.id,
            status: "failed",
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
    );

    return jsonResponse({
      success: true,
      processedRange: {
        start: startTime.toISOString(),
        end: endTime.toISOString(),
      },
      totalTimeEntries: timeEntries.length,
      summarized: results.filter((result) => result.status === "summarized")
        .length,
      skipped: results.filter((result) => result.status === "skipped").length,
      failed: results.filter((result) => result.status === "failed").length,
      results,
    });
  } catch (error) {
    if (error instanceof TogglRateLimitError) return error.response();
    console.error("Time-entry summarization failed:", error);
    return jsonResponse(
      {
        error: "Failed to summarize time entries",
        details: error instanceof Error ? error.message : String(error),
      },
      500,
    );
  }
}
