export interface TranscriptContent {
  type: "heading1" | "heading2" | "heading3" | "blockquote";
  content: string;
  speakerName?: string;
  startTime?: string;
  endTime?: string;
  startOffsetMs?: number;
  endOffsetMs?: number;
  ordinal?: number;
  nodePath?: string;
  provisional?: boolean;
  needsReview?: boolean;
  gapBefore?: boolean;
  timingPrecision?: "window";
}

export interface TranscriptRecording {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  contents: TranscriptContent[];
  updatedAt: string;
  markdown?: string;
  nextContentsAfter?: number | null;
}

export interface TranscriptPage {
  lifelogs: TranscriptRecording[];
  nextCursor: string | null;
}

export interface FetchTranscriptPageOptions {
  params: URLSearchParams;
  signal?: AbortSignal;
  endpoint?: string;
}

export interface FetchTimeRangeWithPrecedingOptions {
  startTime: Date;
  endTime: Date;
  limit?: number;
  signal?: AbortSignal;
  endpoint?: string;
}

const parseTranscriptPage = (data: unknown): TranscriptPage => {
  const response = data as {
    data?: { lifelogs?: unknown };
    lifelogs?: unknown;
    meta?: { lifelogs?: { nextCursor?: unknown } };
  };
  const lifelogs = response.data?.lifelogs ?? response.lifelogs;
  const nextCursor = response.meta?.lifelogs?.nextCursor;

  return {
    lifelogs: Array.isArray(lifelogs) ? (lifelogs as TranscriptRecording[]) : [],
    nextCursor: typeof nextCursor === "string" ? nextCursor : null,
  };
};

export const fetchTranscriptPage = async ({
  params,
  signal,
  endpoint = "/api/archive/history",
}: FetchTranscriptPageOptions): Promise<TranscriptPage> => {
  const response = await fetch(`${endpoint}?${params.toString()}`, {
    signal,
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => null);
    throw new Error(
      errorData?.error || `HTTP ${response.status}: ${response.statusText}`,
    );
  }

  return parseTranscriptPage(await response.json());
};

// Fetch the requested window and, independently, the closest lifelog that
// begins on or before its start. The preceding lookup is best-effort, and its
// cursor never replaces the primary range's pagination cursor.
export const fetchTranscriptRangeWithPreceding = async ({
  startTime,
  endTime,
  limit = 20,
  signal,
  endpoint,
}: FetchTimeRangeWithPrecedingOptions): Promise<TranscriptPage> => {
  const sharedParams = {
    includeMarkdown: "true",
    includeHeadings: "true",
    includeContents: "true",
  };
  const rangeParams = new URLSearchParams({
    ...sharedParams,
    start: startTime.toISOString(),
    end: endTime.toISOString(),
    limit: limit.toString(),
    direction: "desc",
  });
  const precedingParams = new URLSearchParams({
    ...sharedParams,
    end: startTime.toISOString(),
    limit: "1",
    direction: "desc",
  });

  const [rangePage, precedingResult] = await Promise.all([
    fetchTranscriptPage({
      params: rangeParams,
      signal,
      endpoint,
    }),
    fetchTranscriptPage({
      params: precedingParams,
      signal,
      endpoint,
    }).catch((error) => {
      if (signal?.aborted) throw error;
      console.warn(
        "Could not fetch the lifelog preceding the requested time:",
        error,
      );
      return null;
    }),
  ]);
  const lifelogs = Array.from(
    new Map(
      [...rangePage.lifelogs, ...(precedingResult?.lifelogs ?? [])].map(
        (lifelog) => [lifelog.id, lifelog],
      ),
    ).values(),
  ).sort(
    (a, b) => new Date(b.startTime).getTime() - new Date(a.startTime).getTime(),
  );

  return {
    lifelogs,
    nextCursor: rangePage.nextCursor,
  };
};

// Keep earlier context below all pages, even when it overlaps the range boundary.
export const fetchAllTranscriptRangeWithPreceding = async (
  options: FetchTimeRangeWithPrecedingOptions,
): Promise<TranscriptPage> => {
  const first = await fetchTranscriptRangeWithPreceding(options);
  const lifelogs = new Map(first.lifelogs.map((log) => [log.id, log]));
  const seen = new Set<string>();
  let cursor = first.nextCursor;
  while (cursor) {
    if (seen.has(cursor))
      throw new Error(
        "History repeated a pagination cursor. The full range could not be loaded.",
      );
    seen.add(cursor);
    const page = await fetchTranscriptPage({
      endpoint: options.endpoint,
      signal: options.signal,
      params: new URLSearchParams({
        start: options.startTime.toISOString(),
        end: options.endTime.toISOString(),
        limit: String(options.limit ?? 20),
        direction: "desc",
        cursor,
        includeMarkdown: "true",
        includeHeadings: "true",
        includeContents: "true",
      }),
    });
    for (const log of page.lifelogs) lifelogs.set(log.id, log);
    cursor = page.nextCursor;
  }
  return {
    lifelogs: [...lifelogs.values()].sort(
      (a, b) => Date.parse(b.startTime) - Date.parse(a.startTime),
    ),
    nextCursor: null,
  };
};
