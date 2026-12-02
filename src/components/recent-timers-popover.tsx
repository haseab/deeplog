"use client";
import { useRecentTimerRevision } from "@/hooks/use-recent-timer-revision";

import * as React from "react";
import type { DescriptionCompletion } from "@/lib/description-sections";
import { searchDescriptionItems, searchDescriptionSections } from "@/lib/description-completions";
import { removeDescriptionItem } from "@/lib/description-item-cache";
import { Clock, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  searchRecentTimers,
  resetRecentTimerRanking,
  type RecentTimerEntry,
} from "@/lib/recent-timers-cache";

type Project = {
  id: number;
  name: string;
  color: string;
};

type Tag = {
  id: number;
  name: string;
};

interface RecentTimersPopoverProps {
  descriptionItemsOnly?: boolean;
  completionContext?: DescriptionCompletion | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  searchQuery: string;
  projects: Project[];
  availableTags: Tag[];
  maxResults?: number;
  onSelect: (entry: {
    description: string;
    projectId: number | null;
    tagIds: number[];
  }) => void;
  highlightedIndex: number;
  onHighlightedIndexChange: (index: number) => void;
  onTimersChange?: (timers: RecentTimerEntry[]) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  refreshRevision?: number;
  children: React.ReactNode;
}

export function RecentTimersPopover({
  open,
  descriptionItemsOnly = false,
  completionContext,
  onOpenChange,
  searchQuery,
  projects,
  availableTags,
  maxResults = 20,
  onSelect,
  highlightedIndex,
  onHighlightedIndexChange,
  onTimersChange,
  onEscapeKeyDown,
  refreshRevision = 0,
  children,
}: RecentTimersPopoverProps) {
  const syncedRevision = useRecentTimerRevision();
  const [recentTimers, setRecentTimers] = React.useState<RecentTimerEntry[]>([]);
  const timerItemRefs = React.useRef<Array<HTMLDivElement | null>>([]);

  const refreshTimers = React.useCallback((): RecentTimerEntry[] => {
    // Re-read local storage when a keyboard ranking reset increments this revision.
    void refreshRevision;
    void syncedRevision;
    const results = completionContext ? searchDescriptionSections(completionContext, maxResults) : descriptionItemsOnly
      ? searchDescriptionItems(searchQuery, maxResults)
      : searchRecentTimers(searchQuery, maxResults);
    setRecentTimers(results);
    onTimersChange?.(results);
    return results;
  }, [searchQuery, maxResults, onTimersChange, refreshRevision, syncedRevision, descriptionItemsOnly, completionContext]);

  React.useEffect(() => {
    if (!open) return;

    const results = refreshTimers();

    // Decide from the results returned by this search, not the previous
    // render's state. Using the old state closed a valid popup on first open.
    if (results.length === 0) {
      onOpenChange(false);
    }
  }, [open, searchQuery, onOpenChange, refreshTimers]);

  // Clamp highlighted index to valid range
  React.useEffect(() => {
    if (recentTimers.length > 0) {
      if (highlightedIndex >= recentTimers.length) {
        onHighlightedIndexChange(recentTimers.length - 1);
      } else if (highlightedIndex < 0) {
        onHighlightedIndexChange(0);
      }
    }
  }, [recentTimers.length, highlightedIndex, onHighlightedIndexChange]);

  // Keep keyboard navigation usable when the result set is taller than the
  // popover. `nearest` moves only as much as needed and leaves manual
  // wheel/trackpad scrolling undisturbed.
  React.useEffect(() => {
    if (!open) return;

    timerItemRefs.current[highlightedIndex]?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [highlightedIndex, open]);

  const getProjectById = (projectId: number | null) => {
    if (!projectId) return null;
    return projects.find((p) => p.id === projectId);
  };

  const getTagsByIds = (tagIds: number[]) => {
    return availableTags.filter((tag) => tagIds.includes(tag.id));
  };

  // Always render the Popover to avoid unmounting/remounting children
  return (
    <Popover open={open && recentTimers.length > 0} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-2rem)] p-2 border-border/60 max-h-[min(320px,var(--radix-popover-content-available-height))] overflow-auto overscroll-contain"
        align="start"
        side="bottom"
        collisionPadding={8}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onEscapeKeyDown={(event) => {
          console.debug("[RecentTimersPopover] Radix handled Escape", {
            defaultPrevented: event.defaultPrevented,
            open,
            recentTimerCount: recentTimers.length,
          });

          if (onEscapeKeyDown) {
            event.preventDefault();
            onEscapeKeyDown(event);
          }
        }}
        onInteractOutside={(e) => {
          // Don't close when interacting with the editor
          const target = e.target as HTMLElement;
          if (target.closest('.editor-container')) {
            e.preventDefault();
          }
        }}
      >
        <div className="w-max min-w-full space-y-1">
          <div className="px-3 py-2 text-xs text-muted-foreground font-medium flex items-center gap-2">
            <Clock className="w-3 h-3" />
            {completionContext ? ({ activity: "Activities", item: "Description items", context: "Contexts" }[completionContext.section]) : descriptionItemsOnly ? "Description items" : "Recent Timers"}
          </div>
          {recentTimers.map((timer, index) => {
            const project = getProjectById(timer.projectId);
            const tags = getTagsByIds(timer.tagIds);

            return (
              <div
                key={index}
                ref={(element) => {
                  timerItemRefs.current[index] = element;
                }}
                className={cn(
                  "relative flex items-center gap-3 px-3 py-2.5 text-sm transition-all duration-150 rounded-md group",
                  index === highlightedIndex && "bg-gray-200 dark:bg-gray-700"
                )}
                onMouseEnter={() => onHighlightedIndexChange(index)}
              >
                <div
                  className="flex-1 min-w-0 cursor-pointer hover:bg-gray-200 dark:hover:bg-gray-700 -m-2.5 p-2.5 rounded-md active:scale-[0.98] transition-all duration-150"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    onSelect({
                      description: timer.description,
                      projectId: timer.projectId,
                      tagIds: timer.tagIds,
                    });
                    onOpenChange(false);
                  }}
                >
                  <div className="font-medium whitespace-nowrap">{timer.description}</div>
                  <div className="flex items-center gap-2 mt-1">
                    {project && (
                      <div className="flex items-center gap-1.5">
                        <div
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: project.color }}
                        />
                        <span className="text-xs text-muted-foreground truncate">
                          {project.name}
                        </span>
                      </div>
                    )}
                    {tags.length > 0 && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {tags.map((tag) => (
                          <span
                            key={tag.id}
                            className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-primary/10 text-primary"
                          >
                            {tag.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className={cn(
                    "shrink-0 w-6 h-6 rounded-md flex items-center justify-center",
                    "text-muted-foreground hover:text-foreground",
                    "hover:bg-gray-300 dark:hover:bg-gray-600",
                    "transition-all duration-150",
                    "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                    "active:scale-90"
                  )}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (completionContext || descriptionItemsOnly) {
                      removeDescriptionItem(timer.description, completionContext?.section ?? "item");
                    } else {
                      resetRecentTimerRanking(timer.description, timer.projectId, timer.tagIds);
                    }
                    onHighlightedIndexChange(0);
                    if (refreshTimers().length === 0) onOpenChange(false);
                  }}
                  title={completionContext || descriptionItemsOnly ? "Remove suggestion" : "Reset recent timer ranking (Cmd/Ctrl+D)"}
                  aria-label={completionContext || descriptionItemsOnly ? `Remove suggestion: ${timer.description}` : "Reset recent timer ranking"}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}
