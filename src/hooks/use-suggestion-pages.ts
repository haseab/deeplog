"use client";

import * as React from "react";

const PAGE_SIZE = 10;

/** Page local ranked suggestions without limiting the searchable history. */
export function useSuggestionPages<T>(items: T[], resetKey: string, highlightedIndex: number, onHighlightedIndexChange: (index: number) => void) {
  const [page, setPage] = React.useState({ key: resetKey, count: PAGE_SIZE });
  const count = page.key === resetKey ? page.count : PAGE_SIZE;
  const activeIndex = page.key === resetKey ? highlightedIndex : 0;
  const visibleCount = Math.min(items.length, Math.max(count,
    Math.ceil((activeIndex + 1) / PAGE_SIZE) * PAGE_SIZE));
  const scrollRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    setPage({ key: resetKey, count: PAGE_SIZE });
    onHighlightedIndexChange(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [resetKey, onHighlightedIndexChange]);

  React.useEffect(() => {
    // Retain a page revealed by keyboard navigation when the user moves back up.
    if (visibleCount > count) setPage({ key: resetKey, count: visibleCount });
  }, [visibleCount, count, resetKey]);

  React.useEffect(() => {
    scrollRef.current?.querySelector<HTMLElement>(`[data-suggestion-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeIndex, resetKey]);

  const onScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const list = event.currentTarget;
    if (list.scrollHeight - list.scrollTop - list.clientHeight > 48 || visibleCount >= items.length) return;
    setPage({ key: resetKey, count: Math.min(items.length, visibleCount + PAGE_SIZE) });
  };

  return { visible: items.slice(0, visibleCount), scrollRef, onScroll };
}
