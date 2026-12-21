import { useEffect, useRef } from "react";

// React can reconnect effects on an existing timeline when its host reveals it.
// Only a new query should discard the loaded pages and tracking revision.
export function useTimelineRange(
  scope: string | null,
  page: React.RefObject<number>,
  refresh: (changed: boolean) => void
) {
  const previous = useRef<string | null>(null);
  useEffect(() => {
    const changed = scope !== previous.current;
    previous.current = scope;
    if (scope === null) return;
    if (changed) page.current = 0;
    refresh(changed);
    // The callback includes editor state. Only query changes should reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, page]);
}

export function timelineRequest(currentPage: number, resetData: boolean) {
  // A refresh replaces the loaded prefix. Load More always appends one page.
  return resetData
    ? { page: 0, limit: (currentPage + 1) * 100 }
    : { page: currentPage + 1, limit: 100 };
}
