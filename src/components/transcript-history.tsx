"use client";

import { toast } from "@/lib/toast";
import { historyContent, type HistorySegment } from "@/lib/archive/history-content";
import { parsePendantJumpTimes } from "@/lib/pendant-jump-time";
import {
  fetchTranscriptPage,
  fetchAllTranscriptRangeWithPreceding,
  type TranscriptRecording,
} from "@/lib/transcript-history";
import * as chrono from "chrono-node";
import { format } from "date-fns";
import { Search, Play, Pause, Loader2 } from "lucide-react";
import { useTranscriptAudio } from "@/components/use-transcript-audio";
import { usePathname, useRouter } from "next/navigation";
import React from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ExtractionPreviewDialog } from "@/components/extraction-preview-dialog";

type Transcription = TranscriptRecording;

interface TranscriptHistoryProps {
  initialQuery?: string;
  initialFrom?: string;
  initialTo?: string;
}

const scrollToAndHighlightTimestamp = (element: HTMLElement) => {
  element.scrollIntoView({ behavior: "smooth", block: "center" });
  element.classList.add(
    "ring-2",
    "ring-blue-500",
    "ring-offset-2",
    "ring-offset-background",
    "bg-blue-500/10",
    "rounded-sm"
  );
  window.setTimeout(() => {
    element.classList.remove(
      "ring-2",
      "ring-blue-500",
      "ring-offset-2",
      "ring-offset-background",
      "bg-blue-500/10",
      "rounded-sm"
    );
  }, 2500);
};

export function TranscriptHistory({
  initialQuery = "today",
  initialFrom, initialTo,
}: TranscriptHistoryProps) {
  const router = useRouter();
  const { active: playingAudio, play: playAudio, stop: stopAudio, preload: preloadAudio, cancelPreload: cancelAudioPreload } = useTranscriptAudio();
  const listRequest = React.useRef<AbortController | null>(null);
  const [contentsLoading, setContentsLoading] = React.useState<Set<string>>(new Set());
  React.useEffect(() => () => listRequest.current?.abort(), []);
  const pathname = usePathname();
  const [nlpQuery, setNlpQuery] = React.useState<string>(initialQuery);
  const [activeQuery, setActiveQuery] = React.useState<string>(initialQuery);
  React.useEffect(() => stopAudio(), [activeQuery, stopAudio]);
  const [transcriptions, setTranscriptions] = React.useState<Transcription[]>(
    []
  );
  const [loading, setLoading] = React.useState(false);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [hasMore, setHasMore] = React.useState(true);
  const [jumpDialogOpen, setJumpDialogOpen] = React.useState(false);
  const [jumpQuery, setJumpQuery] = React.useState("");
  const jumpInputRef = React.useRef<HTMLInputElement>(null);
  const transcriptContainerRef = React.useRef<HTMLDivElement>(null);
  const [jumpError, setJumpError] = React.useState<string | null>(null);
  const [selectedLine, setSelectedLine] = React.useState<string | null>(null);

  React.useEffect(() => {
    const rows = Array.from(transcriptContainerRef.current?.querySelectorAll<HTMLElement>("[data-transcript-line]") ?? []);
    setSelectedLine(previous => rows.some(row => row.dataset.transcriptLine === previous)
      ? previous : rows[0]?.dataset.transcriptLine ?? null);
  }, [transcriptions]);

  React.useEffect(() => {
    const navigateLines = (event: KeyboardEvent) => {
      if (event.defaultPrevented || jumpDialogOpen || document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"], [role="menu"]')) return;
      const rows = Array.from(transcriptContainerRef.current?.querySelectorAll<HTMLElement>("[data-transcript-line]") ?? []);
      if (!rows.length) return;
      const index = rows.findIndex(row => row.dataset.transcriptLine === selectedLine);
      if (target?.closest("button, a") && !target.closest("[data-transcript-line]")) return;
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        if (index < 0) return;
        if (event.repeat) { event.preventDefault(); return; }
        event.preventDefault();
        const playButton = rows[index].querySelector<HTMLButtonElement>("[data-play-transcript]");
        if (playButton) playButton.click();
        else toast.info("Saved audio is unavailable for this line.");
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (target?.closest("button, a") && !target.closest("[data-transcript-line]")) return;
      let next: number;
      if (event.key === "ArrowDown") next = index < 0 ? 0 : Math.min(rows.length - 1, index + 1);
      else if (event.key === "ArrowUp") next = index < 0 ? rows.length - 1 : Math.max(0, index - 1);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = rows.length - 1;
      else return;
      event.preventDefault();
      setSelectedLine(rows[next].dataset.transcriptLine!);
      rows[next].focus({ preventScroll: true });
      rows[next].scrollIntoView({ block: "nearest" });
    };
    document.addEventListener("keydown", navigateLines);
    return () => document.removeEventListener("keydown", navigateLines);
  }, [jumpDialogOpen, selectedLine]);
  // Store the original search time range for "load before" functionality
  // Use ref to avoid dependency issues in fetchTranscriptions
  const originalSearchRangeRef = React.useRef<{
    startTime: Date;
    endTime: Date;
  } | null>(null);
  const shouldScrollToRequestedStartRef = React.useRef(false);
  // Use state to track if we have a range (for button visibility)
  const [hasOriginalSearchRange, setHasOriginalSearchRange] = React.useState(false);
  // Ref for the "Load before" button to auto-focus when no results
  const loadBeforeButtonRef = React.useRef<HTMLButtonElement>(null);
  // Track if we've scrolled for the current query
  const hasScrolledForQueryRef = React.useRef(false);

  React.useEffect(() => {
    const handleJumpShortcut = (event: KeyboardEvent) => {
      if (
        !event.defaultPrevented &&
        !event.isComposing &&
        !document.documentElement.hasAttribute("data-settings-open") &&
        !document.documentElement.hasAttribute("data-shortcut-recording") &&
        ["g", "k"].includes(event.key.toLowerCase()) &&
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey
      ) {
        event.preventDefault();
        event.stopPropagation();
        setJumpError(null);
        setJumpDialogOpen(true);
        jumpInputRef.current?.select();
      }
    };

    document.addEventListener("keydown", handleJumpShortcut, true);
    return () =>
      document.removeEventListener("keydown", handleJumpShortcut, true);
  }, []);

  const fetchTranscriptions = React.useCallback(
    async (showLoadingState = true, resetData = true, nextCursor?: string, fetchBeforeRange?: boolean) => {
      listRequest.current?.abort();
      const control = new AbortController(); listRequest.current = control;
      if (showLoadingState) setLoading(true);

      try {
        let startTime: Date | undefined, endTime: Date | undefined;
        let shouldScrollToRequestedStart = false;

        // If fetching before range, use the original search range's start time as end
        if (fetchBeforeRange && originalSearchRangeRef.current) {
          endTime = originalSearchRangeRef.current.startTime;
          // Don't set startTime - we'll only use end parameter to fetch before
        } else if (initialFrom && initialTo) {
          startTime = new Date(initialFrom); endTime = new Date(initialTo);
          shouldScrollToRequestedStart = true;
        } else {
          // Parse natural language query for time ranges
          const query = activeQuery.trim().toLowerCase();

          // Handle custom phrases that chrono might not understand
          if (
            query === "this last hour" ||
            query === "last hour" ||
            query === "past hour"
          ) {
            const now = new Date();
            const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
            startTime = oneHourAgo;
            endTime = now;
            shouldScrollToRequestedStart = true;
          } else {
            // Use chrono for standard parsing
            const results = chrono.parse(activeQuery.trim());

            if (results.length > 0) {
              const result = results[0];

              if (result.start && result.end) {
                // Time range found (e.g., "today from 3 to 5pm")
                startTime = result.start.date();
                endTime = result.end.date();
                shouldScrollToRequestedStart = true;
              } else if (result.start) {
                const parsedTime = result.start.date();

                // Check if this is a relative time phrase that should create a range
                if (
                  query.includes("ago") ||
                  query.includes("hours ago") ||
                  query.includes("minutes ago")
                ) {
                  // For relative times like "2 hours ago", create range from that time to now
                  startTime = parsedTime;
                  endTime = new Date(); // now
                  shouldScrollToRequestedStart = true;
                } else {
                  // Single date/time found, use full day
                  startTime = new Date(parsedTime);
                  startTime.setHours(0, 0, 0, 0);
                  endTime = new Date(parsedTime);
                  endTime.setHours(23, 59, 59, 999);
                }
              } else {
                // Return empty results instead of showing error
                setTranscriptions([]);
                setCursor(null);
                setHasMore(false);
                return;
              }
            } else {
              // Return empty results instead of showing error
              setTranscriptions([]);
              setCursor(null);
              setHasMore(false);
              return;
            }
          }
        }

        // Build query params with start/end timestamps
        // Use 20 for initial load, 10 for subsequent loads or when loading before range
        const limit = resetData && !fetchBeforeRange ? "20" : "10";
        const params = new URLSearchParams({
          limit: limit,
          direction: "desc",
          includeMarkdown: "true",
          includeHeadings: "true",
          includeContents: "true",
        });

        if (fetchBeforeRange && endTime) {
          params.append("end", endTime.toISOString());
        } else if (startTime && endTime) {
          params.append("start", startTime.toISOString());
          params.append("end", endTime.toISOString());
        }

        if (nextCursor) {
          params.append("cursor", nextCursor);
        }

        const shouldFetchPrecedingLifelog =
          resetData &&
          !fetchBeforeRange &&
          !nextCursor &&
          shouldScrollToRequestedStart &&
          Boolean(startTime && endTime);
        const page =
          shouldFetchPrecedingLifelog && startTime && endTime
            ? await fetchAllTranscriptRangeWithPreceding({
                endpoint: "/api/archive/history",
                signal: control.signal,
                startTime,
                endTime,
                limit: Number(limit),
              })
            : await fetchTranscriptPage({ params, signal: control.signal,
                endpoint: "/api/archive/history" });
        if (control.signal.aborted) return;
        const transcriptionsArray = page.lifelogs;
        const responseCursor = page.nextCursor;

        if (resetData && !fetchBeforeRange) {
          setTranscriptions(transcriptionsArray);
          setCursor(responseCursor);
          // Store the original search range when resetting data (not when loading before)
          // Only store if we have valid startTime and endTime
          if (startTime && endTime) {
            originalSearchRangeRef.current = { startTime, endTime };
            shouldScrollToRequestedStartRef.current =
              shouldScrollToRequestedStart;
            setHasOriginalSearchRange(true);
          } else {
            shouldScrollToRequestedStartRef.current = false;
            setHasOriginalSearchRange(false);
          }
        } else {
          // Append to existing transcriptions for pagination or loading before range, filtering out duplicates
          setTranscriptions((prev) => {
            const existingIds = new Set(prev.map((t) => t.id));
            const newUniqueTranscriptions = transcriptionsArray.filter(
              (t) => !existingIds.has(t.id)
            );
            return [...prev, ...newUniqueTranscriptions];
          });
          setCursor(responseCursor);
        }

        setHasMore(!!responseCursor);
      } catch (error) {
        if (control.signal.aborted) return;
        console.error("API Error:", error);
        const errorMessage =
          error instanceof Error
            ? error.message
            : "Could not load history. Please sign in to DeepLog again.";
        toast.error(errorMessage);
        setTranscriptions([]);
        setCursor(null);
        setHasMore(false);
      } finally {
        if (!control.signal.aborted && showLoadingState) setLoading(false);
      }
    },
    [activeQuery, initialFrom, initialTo] // Don't include originalSearchRange - it's only read when fetchBeforeRange is true
  );

  const loadMoreContents = async (recording: Transcription) => {
    if (recording.nextContentsAfter == null || contentsLoading.has(recording.id)) return;
    setContentsLoading(previous => new Set(previous).add(recording.id));
    try {
      const response = await fetch("/api/archive/lifelogs/" + encodeURIComponent(recording.id) +
        "/segments?after=" + recording.nextContentsAfter, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load the rest of this transcript.");
      const data = await response.json() as { items: HistorySegment[]; nextAfter: number | null };
      setTranscriptions(previous => previous.map(row => row.id === recording.id ? {
        ...row, contents: [...row.contents, ...data.items.map(item => historyContent(item, row.startTime))],
        nextContentsAfter: data.nextAfter,
      } : row));
    } catch (error) { toast.error(error instanceof Error ? error.message : "Transcript unavailable."); }
    finally { setContentsLoading(previous => { const next = new Set(previous); next.delete(recording.id); return next; }); }
  };

  const loadMoreTranscriptions = React.useCallback(async () => {
    if (!hasMore || loading || !cursor) return;
    await fetchTranscriptions(false, false, cursor);
  }, [hasMore, loading, cursor, fetchTranscriptions]);

  const loadBeforeRange = React.useCallback(async () => {
    if (!originalSearchRangeRef.current || loading) return;
    // Load 10 transcriptions before the original search range
    await fetchTranscriptions(true, false, undefined, true);
  }, [loading, fetchTranscriptions]);

  const handleSearch = () => {
    // Check if user typed "y1", "y2", "y3" etc and convert to actual date
    // Supports both "y1" and "y1 2 to 5pm" formats
    const yShortcutMatch = nlpQuery.trim().toLowerCase().match(/^y(\d+)(\s+.*)?$/);
    let queryToUse = nlpQuery;

    if (yShortcutMatch) {
      const daysAgo = parseInt(yShortcutMatch[1], 10);
      const targetDate = new Date();
      targetDate.setDate(targetDate.getDate() - daysAgo);

      // Format as "YYYY-MM-DD"
      const formattedDate = format(targetDate, "yyyy-MM-dd");

      // If there's additional text after "y1" (like "2 to 5pm"), append it
      const additionalText = yShortcutMatch[2] || "";
      queryToUse = formattedDate + additionalText;

      // Update the input field to show the actual date
      setNlpQuery(queryToUse);
    }

    // Convert 24-hour military time formats (e.g., "1405" -> "14:05", "205" -> "02:05")
    // But avoid converting years (1900-2099) or dates
    queryToUse = queryToUse.replace(/\b(\d{3,4})\b/g, (match, _p1, offset, fullString) => {
      // Check if this number is part of a date pattern (YYYY-MM-DD)
      // Look at surrounding characters to see if this is a year in a date
      const beforeChar = offset > 0 ? fullString[offset - 1] : '';
      const afterChar = offset + match.length < fullString.length ? fullString[offset + match.length] : '';

      // If surrounded by dashes or part of YYYY-MM-DD pattern, skip it (it's a date component)
      if (beforeChar === '-' || afterChar === '-') {
        return match;
      }

      // Only process 3 or 4 digit numbers that look like times
      if (match.length === 3) {
        // e.g., "205" -> "02:05"
        const hours = match.slice(0, 1).padStart(2, '0');
        const minutes = match.slice(1);
        return `${hours}:${minutes}`;
      } else if (match.length === 4) {
        // Don't convert if it looks like a year (1900-2099)
        const num = parseInt(match, 10);
        if (num >= 1900 && num <= 2099) {
          return match; // Keep as-is, it's a year
        }

        // e.g., "1405" -> "14:05"
        const hours = match.slice(0, 2);
        const minutes = match.slice(2);
        // Validate it's a reasonable time (hours 0-23, minutes 0-59)
        const h = parseInt(hours, 10);
        const m = parseInt(minutes, 10);
        if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
          return `${hours}:${minutes}`;
        }
      }
      return match; // Return unchanged if not a valid time
    });

    // Update the input field to show the formatted query
    setNlpQuery(queryToUse);

    // Update URL with the query
    const params = new URLSearchParams();
    params.set("q", queryToUse);
    router.push(`${pathname}?${params.toString()}`);

    // Set the active query to trigger a new search
    setActiveQuery(queryToUse);
  };

  // Update local state when URL changes (e.g., from back/forward navigation)
  React.useEffect(() => {
    setNlpQuery(initialQuery);
    setActiveQuery(initialQuery);
  }, [initialQuery]);

  React.useEffect(() => {
    // Fetch when activeQuery changes (including initial load)
    // Reset scroll flag when query changes
    hasScrolledForQueryRef.current = false;
    fetchTranscriptions();
  }, [activeQuery, fetchTranscriptions]);

  // Scroll to the original query time range when results are found
  // Works for both auto-loaded results and immediate results
  React.useEffect(() => {
    if (
      !loading &&
      transcriptions.length > 0 &&
      originalSearchRangeRef.current &&
      shouldScrollToRequestedStartRef.current &&
      !hasScrolledForQueryRef.current // Only scroll once per query
    ) {
      // Find the transcription that contains or is closest to the original start time
      const targetTime = originalSearchRangeRef.current.startTime;

      // Small delay to ensure DOM is rendered
      setTimeout(() => {
        // Find the LAST content segment that matches or is closest to target time
        // (chronologically first, but last in the list since they're sorted desc)
        const contentElements = document.querySelectorAll('[data-content-time]');
        let targetElement: HTMLElement | null = null;
        let closestDiff = Infinity;

        // Iterate through all content segments to find matches
        contentElements.forEach((el) => {
          const timeStr = el.getAttribute('data-content-time');
          if (timeStr && el instanceof HTMLElement) {
            const elementTime = new Date(timeStr);
            const diff = Math.abs(elementTime.getTime() - targetTime.getTime());

            // Find closest match, but prefer LATER elements (last chronologically)
            // Use <= instead of < to keep updating to later elements with same diff
            if (diff <= closestDiff) {
              closestDiff = diff;
              targetElement = el;
            }
          }
        });

        if (targetElement !== null) {
          const element = targetElement as HTMLElement;
          const timeStr = element.getAttribute('data-content-time');
          console.log('[Scroll] Scrolling to content segment:', {
            time: timeStr,
            targetTime: targetTime.toISOString(),
            element: element,
            closestDiff: closestDiff,
            closestDiffSeconds: Math.round(closestDiff / 1000),
          });
          scrollToAndHighlightTimestamp(element);
          // Mark as scrolled to prevent re-scrolling
          hasScrolledForQueryRef.current = true;
        } else {
          console.log('[Scroll] No target content segment found. Target time:', targetTime.toISOString());
        }
      }, 300);
    }
  }, [loading, transcriptions.length]);

  const handleJumpToTime = React.useCallback(() => {
    const query = jumpQuery.trim();
    if (!query) {
      setJumpError("Enter a time to jump to.");
      return;
    }

    const contentElements = Array.from(
      transcriptContainerRef.current?.querySelectorAll<HTMLElement>("[data-content-time]") ?? []
    );
    const timestampElements =
      contentElements.length > 0
        ? contentElements
        : Array.from(
            transcriptContainerRef.current?.querySelectorAll<HTMLElement>(
              "[data-transcription-time]"
            ) ?? []
          );
    const loadedTargets = timestampElements
      .map((element) => {
        const timestamp =
          element.getAttribute("data-content-time") ??
          element.getAttribute("data-transcription-time");
        const time = timestamp ? new Date(timestamp) : null;
        return time && !Number.isNaN(time.getTime())
          ? { element, time }
          : null;
      })
      .filter(
        (target): target is { element: HTMLElement; time: Date } =>
          target !== null
      );

    if (loadedTargets.length === 0) {
      setJumpError("There are no loaded transcript timestamps to search.");
      return;
    }

    const candidateTimes = parsePendantJumpTimes(
      query,
      loadedTargets.map(({ time }) => time)
    );

    if (candidateTimes.length === 0) {
      setJumpError(`Could not understand “${query}”. Try 4:53 p.m. or 16:53.`);
      return;
    }

    let closestTarget = loadedTargets[0];
    let closestRequestedTime = candidateTimes[0];
    let closestDifference = Infinity;
    candidateTimes.forEach((requestedTime) => {
      loadedTargets.forEach((target) => {
        const difference = Math.abs(
          target.time.getTime() - requestedTime.getTime()
        );
        if (difference < closestDifference) {
          closestDifference = difference;
          closestTarget = target;
          closestRequestedTime = requestedTime;
        }
      });
    });

    setJumpError(null);
    setJumpDialogOpen(false);

    requestAnimationFrame(() => {
      setSelectedLine(closestTarget.element.dataset.transcriptLine ?? null);
      closestTarget.element.focus({ preventScroll: true });
      scrollToAndHighlightTimestamp(closestTarget.element);
    });

    const differenceSeconds = Math.round(closestDifference / 1000);
    const differenceLabel =
      differenceSeconds < 60
        ? `${differenceSeconds}s away`
        : differenceSeconds < 3600
          ? `${Math.round(differenceSeconds / 60)}m away`
          : `${(differenceSeconds / 3600).toFixed(1)}h away`;
    toast.info(
      `Closest loaded timestamp: ${format(closestTarget.time, "MMM d, h:mm:ss a")} (${differenceLabel})`
    );

    console.log("[Jump to time]", {
      query,
      requestedTime: closestRequestedTime.toISOString(),
      matchedTime: closestTarget.time.toISOString(),
      differenceSeconds,
    });
  }, [jumpQuery]);

  const formatTranscriptionTime = (timestamp: string) => {
    try {
      return format(new Date(timestamp), "h:mm a");
    } catch {
      return timestamp;
    }
  };

  const formatActualTime = (
    transcriptionStartTime: string,
    offsetMs: number
  ) => {
    try {
      const startTime = new Date(transcriptionStartTime);
      const actualTime = new Date(startTime.getTime() + offsetMs);
      return format(actualTime, "h:mm:ss a");
    } catch {
      // Fallback to offset time if date parsing fails
      const totalSeconds = Math.floor(offsetMs / 1000);
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = totalSeconds % 60;
      return `${minutes}:${seconds.toString().padStart(2, "0")}`;
    }
  };

  const renderTranscriptionContent = (transcription: Transcription) => {
    const textContents = transcription.contents.filter(
      (content) => content.type === "blockquote" && content.content?.trim()
    );

    if (textContents.length === 0) {
      return (
        <p className="text-sm text-muted-foreground italic">
          No transcription content available
        </p>
      );
    }

    // Reverse the content order so newest timestamps appear first
    const reversedContents = [...textContents].reverse().sort((a, b) => {
      const at = (row: typeof a) => row.startOffsetMs ?? (row.startTime ? Date.parse(row.startTime) : 0);
      return at(b) - at(a) || (b.ordinal ?? 0) - (a.ordinal ?? 0);
    });

    // Remove debug logging - feature is working now

    const SILENCE_THRESHOLD_MS = 3000; // 3 seconds - lower threshold to see more gaps

    return (
      <div className="space-y-1">
        {reversedContents.map((content, index) => {
          // Calculate time gap from previous segment (remember: array is in reverse chronological order!)
          let silenceGap = 0;
          if (index > 0) {
            const prevSegmentInArray = reversedContents[index - 1]; // This happened LATER in time
            const currentSegment = content; // This happened EARLIER in time

            // Since we're displaying in reverse chronological order (newest first):
            // We want to show gaps between segments as they actually occurred
            // The gap is: laterSegment.startOffset - earlierSegment.endOffset
            if (
              currentSegment.endOffsetMs !== undefined &&
              prevSegmentInArray.startOffsetMs !== undefined
            ) {
              // Gap between when current (earlier) ended and prev (later) started
              silenceGap =
                prevSegmentInArray.startOffsetMs - currentSegment.endOffsetMs;

              // Only show positive gaps
              silenceGap = Math.max(0, silenceGap);
            }
          }

          const showSilenceIndicator = silenceGap > SILENCE_THRESHOLD_MS;
          const silenceDurationSeconds = Math.floor(silenceGap / 1000);
          const silenceMinutes = Math.floor(silenceDurationSeconds / 60);
          const silenceSeconds = silenceDurationSeconds % 60;

          return (
            <React.Fragment key={index}>
              {/* Show silence indicator if there's a significant gap */}
              {showSilenceIndicator && (
                <div className="my-3 -mx-1">
                  <div className="h-8 rounded-md border border-dashed border-border/40 bg-muted/10 relative overflow-hidden">
                    {/* Hatched pattern using CSS */}
                    <div
                      className="absolute inset-0 opacity-20"
                      style={{
                        backgroundImage: `repeating-linear-gradient(
                          45deg,
                          transparent,
                          transparent 5px,
                          currentColor 5px,
                          currentColor 6px
                        )`,
                      }}
                    />
                    <div className="absolute inset-0 flex items-center pl-16">
                      <span className="text-xs text-muted-foreground italic bg-background/80 backdrop-blur-sm px-2 py-0.5 rounded">
                        {silenceMinutes > 0
                          ? `${silenceMinutes}m ${silenceSeconds}s silence`
                          : `${silenceSeconds}s silence`}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Original transcript segment */}
              <div
                className={`group relative flex items-start gap-2 rounded-sm pr-9 outline-none ${selectedLine === transcription.id + ":" + (content.nodePath ?? content.ordinal ?? index) ? "ring-1 ring-foreground/60 bg-muted/30" : ""}`}
                data-transcript-line={transcription.id + ":" + (content.nodePath ?? content.ordinal ?? index)}
                tabIndex={selectedLine === transcription.id + ":" + (content.nodePath ?? content.ordinal ?? index) ? 0 : -1}
                role="group"
                aria-label="Transcript line"
                aria-current={selectedLine === transcription.id + ":" + (content.nodePath ?? content.ordinal ?? index) ? "true" : undefined}
                onFocus={() => {
                  setSelectedLine(transcription.id + ":" + (content.nodePath ?? content.ordinal ?? index));
                  if (/^(?:window:|preview:short-lines:)[a-f0-9]{64}$/.test(transcription.id) && content.startOffsetMs !== undefined) preloadAudio(transcription.id, content.startOffsetMs);
                }}
                onClick={event => {
                  setSelectedLine(transcription.id + ":" + (content.nodePath ?? content.ordinal ?? index));
                  if (!(event.target as HTMLElement).closest("button, a")) event.currentTarget.focus({ preventScroll: true });
                }}
                onMouseEnter={() => {
                  if (/^(?:window:|preview:short-lines:)[a-f0-9]{64}$/.test(transcription.id) && content.startOffsetMs !== undefined) preloadAudio(transcription.id, content.startOffsetMs);
                }}
                onMouseLeave={cancelAudioPreload}
                data-content-time={content.startOffsetMs !== undefined
                  ? new Date(new Date(transcription.startTime).getTime() + content.startOffsetMs).toISOString()
                  : undefined}
              >
                {/^(?:window:|preview:short-lines:)[a-f0-9]{64}$/.test(transcription.id) && content.startOffsetMs !== undefined && (
                  <button type="button" data-play-transcript
                    aria-keyshortcuts="Meta+Enter Control+Enter"
                    aria-label={playingAudio?.key === transcription.id + ":" + (content.ordinal ?? index) ? "Stop audio" : "Play audio for this line"}
                    title={playingAudio?.key === transcription.id + ":" + (content.ordinal ?? index) ? "Stop audio" : "Play audio for this line"}
                    onFocus={() => preloadAudio(transcription.id, content.startOffsetMs!)}
                    onBlur={cancelAudioPreload}
                    onClick={() => void playAudio(transcription.id, content.ordinal ?? index, content.startOffsetMs!, content.endOffsetMs)}
                    className={`absolute right-0 top-0 flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring [@media(hover:none)]:opacity-100 ${playingAudio?.key === transcription.id + ":" + (content.ordinal ?? index) ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
                    {playingAudio?.key === transcription.id + ":" + (content.ordinal ?? index)
                      ? playingAudio.loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Pause className="h-4 w-4" />
                      : <Play className="h-4 w-4" />}
                  </button>
                )}
                {content.startOffsetMs !== undefined && (
                  <span className="text-xs text-muted-foreground font-mono min-w-[60px] mt-0.5"
                    title={content.timingPrecision === "window" ? "Recording window. Exact word times are unavailable." : undefined}>
                    {content.timingPrecision === "window" && <span className="block text-[10px]">{format(new Date(content.startTime || transcription.startTime), "MMM d, yyyy")}</span>}
                    {formatActualTime(
                      transcription.startTime,
                      content.startOffsetMs
                    )}
                    {content.timingPrecision === "window" && content.endOffsetMs !== undefined && <>
                      <span aria-hidden="true"> – </span>{formatActualTime(transcription.startTime, content.endOffsetMs)}
                    </>}
                  </span>
                )}
                <p className="text-xs leading-relaxed text-foreground flex-1">
                  {content.gapBefore && <span className="mb-1 block text-muted-foreground">Recording gap before this audio</span>}
                  {content.content}
                  {(content.provisional || content.needsReview) && <span className="mt-1 flex gap-2 text-[11px] text-muted-foreground">
                    {content.provisional && <span>Provisional</span>}
                    {content.needsReview && <span title="The shared audio did not produce a reliable text match. Both readings are retained.">Needs review</span>}
                  </span>}
                </p>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  return (
    <>
      <Dialog
        open={jumpDialogOpen}
        onOpenChange={(open) => {
          setJumpDialogOpen(open);
          if (open) setJumpError(null);
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            jumpInputRef.current?.focus();
            jumpInputRef.current?.select();
          }}
        >
          <DialogHeader>
            <DialogTitle>Go to time</DialogTitle>
            <DialogDescription>
              Enter a natural-language time. The closest currently loaded
              transcript segment will be centered and highlighted.
            </DialogDescription>
          </DialogHeader>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              handleJumpToTime();
            }}
          >
            <Input
              ref={jumpInputRef}
              value={jumpQuery}
              onChange={(event) => {
                setJumpQuery(event.target.value);
                if (jumpError) setJumpError(null);
              }}
              placeholder="4:53 p.m., 16:53, yesterday at noon"
              aria-label="Time to jump to"
              aria-invalid={Boolean(jumpError)}
            />
            {jumpError && (
              <p className="text-sm text-destructive" role="alert">
                {jumpError}
              </p>
            )}
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-muted-foreground">
                Searches loaded timestamps only
              </span>
              <Button type="submit" size="sm">
                Jump
                <kbd className="ml-2 text-[10px] opacity-70">↵</kbd>
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <div className="flex flex-wrap items-center justify-end gap-2 mb-3">
        <span className="mr-auto text-xs text-muted-foreground">↑↓ Select line · ⌘Enter / Ctrl+Enter Play or stop · Tab Page controls</span>
        <ExtractionPreviewDialog range={originalSearchRangeRef.current} />
        <Button variant="outline" size="sm" onClick={() => setJumpDialogOpen(true)}>
          Go to time
          <kbd className="ml-2 text-xs text-muted-foreground">⌘G / Ctrl+G</kbd>
        </Button>
      </div>
      <div ref={transcriptContainerRef} className="h-[calc(100vh-8rem)] space-y-6 border rounded-xl p-6 overflow-auto overscroll-none">
      {/* Simple NLP Search */}
      <div className="relative">
        <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground w-4 h-4" />
        <Input
          placeholder="today from 3 to 5pm"
          value={nlpQuery}
          onChange={(e) => setNlpQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              handleSearch();
            }
          }}
          className="pl-10 border-border/60 hover:border-border focus:border-border"
        />
        <Button
          onClick={handleSearch}
          size="sm"
          disabled={loading}
          className="absolute right-2 top-1/2 transform -translate-y-1/2 h-7 px-3"
        >
          {loading ? (
            <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
          ) : (
            "Search"
          )}
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <div className="flex flex-col items-center space-y-4">
            <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
            <p className="text-muted-foreground animate-pulse">
              Loading transcriptions...
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {!Array.isArray(transcriptions) || transcriptions.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 space-y-4">
              <p className="text-muted-foreground">
                No transcriptions found for the selected date range.
              </p>
              {hasOriginalSearchRange && (
                <Button
                  ref={loadBeforeButtonRef}
                  onClick={loadBeforeRange}
                  variant="outline"
                  disabled={loading}
                  className="hover:bg-accent/60 border-border/60 hover:border-border transition-all duration-200"
                >
                  {loading ? (
                    <div className="flex items-center gap-2">
                      <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                      <span>Loading...</span>
                    </div>
                  ) : (
                    "Load 10 transcriptions before this range"
                  )}
                </Button>
              )}
            </div>
          ) : (
            transcriptions.map((transcription) => (
              <div
                key={transcription.id}
                data-transcription-time={transcription.startTime}
                className={transcription.id.startsWith("window:") ? "border-b border-border/40 py-3" : "rounded-lg border border-border/60 overflow-hidden shadow-sm bg-card hover:shadow-md transition-all duration-200"}
              >
                {!transcription.id.startsWith("window:") && <div className="px-6 py-4 border-b border-border/40 bg-muted/20">
                  <div className="flex items-center justify-between">
                    <h3 className="font-medium text-foreground text-sm">
                      {transcription.title || "Untitled Transcription"}
                    </h3>
                    <div className="flex items-center space-x-4 text-xs text-muted-foreground">
                      <span>
                        {formatTranscriptionTime(transcription.startTime)} -{" "}
                        {formatTranscriptionTime(transcription.endTime)}
                      </span>
                      <span>
                        {format(
                          new Date(transcription.updatedAt),
                          "MMM dd, yyyy"
                        )}
                      </span>
                    </div>
                  </div>
                </div>}
                <div className={transcription.id.startsWith("window:") ? "px-1" : "px-6 py-4"}>
                  {renderTranscriptionContent(transcription)}
                  {transcription.nextContentsAfter != null && (
                    <Button variant="outline" size="sm" className="mt-4"
                      disabled={contentsLoading.has(transcription.id)}
                      onClick={() => void loadMoreContents(transcription)}>
                      {contentsLoading.has(transcription.id) ? "Loading transcript…" : "Load the rest of this transcript"}
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      <div className="flex flex-col items-center space-y-4">
        {hasMore && (
          <Button
            onClick={loadMoreTranscriptions}
            variant="outline"
            disabled={loading}
            className="hover:bg-accent/60 border-border/60 hover:border-border transition-all duration-200"
          >
            {loading ? (
              <div className="flex items-center gap-2">
                <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
                <span>Loading more...</span>
              </div>
            ) : (
              "Load More Transcriptions"
            )}
          </Button>
        )}

        <p className="text-sm text-muted-foreground">
          Showing {Array.isArray(transcriptions) ? transcriptions.length : 0}{" "}
          transcription
          {Array.isArray(transcriptions) && transcriptions.length !== 1
            ? "s"
            : ""}{" "}
          for &ldquo;{activeQuery}&rdquo;
        </p>
      </div>
      </div>
    </>
  );
}
