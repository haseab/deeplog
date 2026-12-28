"use client";
import { auditTimer } from "@/lib/timer-audit";
import { useTrackerFocusGuards } from "@/lib/embedded-focus-guards";
import { openPendant } from "@/lib/frontend-runtime";
import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import { useTrackingChanges } from "@/hooks/use-tracking-changes";
import { mergeTrackingChanges, type TrackingChanges } from "@/lib/tracking-changes";
import {useTrackerPerformance,useTrackerRender} from "@/lib/tracker-performance";
import { alignedEntry, restoreEntryTimes } from "@/lib/entry-time-rollback";
import { traceSaveStage } from "../lib/save-trace";
import { useSaveStatusDiagnostics } from "../hooks/use-save-status-diagnostics";
import { timelineRequest, useTimelineRange } from "@/hooks/use-timeline-range";
import { useTimelineToolbar } from "@/hooks/use-timeline-toolbar";
import { useCompactTrackerKeyboard } from "@/hooks/use-compact-tracker-keyboard";
import {publishSaveFeedback,clearSaveFeedback,saveResponseError} from "@/lib/save-feedback";
import {EntrySaveFeedbackRow} from "./entry-save-feedback";
import {previewRecovery,recoveredEntry,settleRecovery,type RecoveryPreview} from "@/lib/device-sync/recovery-preview";
import {entryVersion,type ProtectedVersion,type EntryVersion} from "@/lib/device-sync/model";
import {syncWriter,captureProtection,localProtections,resolveLocal,forkRecoveryProtection} from "@/lib/device-sync/local";
import { browserTrackingBackend } from "@/lib/tracking-backend";
import { useDeviceProtections } from "@/hooks/use-device-protections";
import { timelineRecoveries } from "@/lib/device-sync/conflict-groups";
import { timerHistoryRows } from "@/lib/device-sync/history";
import { PendingTimerVersions } from "./pending-timer-versions";
import { isEncryptedDescription } from "@/lib/ai-summary";
import { completeRefresh, restoreTimeline, saveTimelinePage, saveTimelineChanges, validTimeline } from "@/lib/timeline-cache";
import { trackerCacheScope, readTrackerCache, writeTrackerCache } from "@/lib/local-tracker-cache";
import { previewSharedStart, readPair, readVisiblePair, saveForBoth, toggleEntrySharing } from "@/lib/together";
import { useSharedEntry } from "./together";
import { MobileEntryCard, type MobileEntryCardHandle } from "./mobile-entry-card";
import { TrackerEditing, useTrackerEditing } from "./tracker-editing";
import { MobileTimerDock, MobileTimeTracker } from "./mobile-time-tracker";
import { isMobileTrackingLayout, useMobileCurrentEntry } from "@/hooks/use-mobile-current-entry";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { openBbAnalytics } from "@/lib/bb-analytics";

import { useBulkTransactions } from "@/hooks/use-bulk-transactions";
import { BulkTransactionHistory } from "./bulk-transaction-history";
import type { BulkPatch, BulkTransactions } from "@/lib/bulk-transactions";
import { previousSearchRange, readSearchLink, searchLink } from "@/lib/entry-search-url";
import { rememberEntrySearch, recallEntrySearch } from "@/lib/recent-entry-search";
import { EntrySearchControls } from "./entry-search-controls";
import { TimelineSearchButton } from "./timeline-search-button";
import { SearchBulkEditDialog, type SearchEntryEdit } from "./search-bulk-edit-dialog";
import { EntryViewContext } from "./entry-view-context";
import { filterLongDescriptionPage, matchesEntrySearch, searchParamsForEntries, compareEntryOrder, type EntrySearch } from "@/lib/entry-search";
import { useInfiniteScroll } from "@/hooks/use-infinite-scroll";
import { mobileHistoryKey, refreshMobileStarts, updateMobileStart } from "@/lib/mobile-recent-timers";
import { useLocalRecentTimers } from "@/hooks/use-local-recent-timers";
import { undoStart, undoTimes } from "@/lib/timer-undo";
import { saveTimeAlignment } from "@/lib/time-alignment";
import { apiFetch } from "@/lib/api-fetch";
import { TogglRateLimitError } from "@/lib/toggl-rate-limit";

import { projectSelection } from "@/lib/project-selection";
import { parseContextEntryIds } from "@/lib/entry-context-link";
import { useOptimisticEntries } from "@/hooks/use-optimistic-entries";
import { EntryDependencyError, isDefinitiveRejection } from "@/lib/entry-operation-order";
import { entryMutations, CURRENT_TIMER_RESOURCE } from "@/lib/entry-mutations";
import { createRowEditorState, updateRowEditorState, remapRowEditorEntry } from "@/lib/row-editor-state";
import { getCombineEntryPair } from "@/lib/combine-entry-pair";
import { parseTimeEntryRange } from "@/lib/time-entry-range";
import { recordTimelineTransition, type TimelineDiagnosticContext } from "@/lib/timeline-diagnostics";
import { recordSyncDiagnostic } from "@/lib/sync-diagnostics";
import { recordToastDiagnostic } from "@/lib/toast-diagnostics";
import { formatTimeEntryRangeLabel } from "@/lib/time-entry-range-label";
import { useEncryptionContext } from "@/contexts/encryption-context";
import { usePinnedEntries } from "@/hooks/use-pinned-entries";
import { useTimezonePreference } from "@/hooks/use-timezone-preference";
import { decryptDescription, encryptDescription } from "@/lib/encryption";
import {
  SyncQueueManager,
  type OperationType,
  type QueuedOperation,
} from "@/lib/sync-queue";
import {
  getLatestUndoToastId,
  hasActiveToast,
  toast,
  markToastSaving,
  triggerToastSubmit,
  triggerUndo,
} from "@/lib/toast";
import { DescriptionDraftIcon, useDescriptionDrafts } from "@/contexts/description-drafts-context";
import type { PinnedEntry, SyncStatus } from "@/types";
import { endOfDay, format, parse, startOfDay, subDays } from "date-fns";
import {
  AlertCircle,
  BarChart3,
  Calendar as CalendarIcon,
  Check,
  Eye,
  Loader2,
  Maximize2,
  Minimize2,
  Plus,
  RotateCcw,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import React from "react";
import {
  startRefreshTiming,
  reportRefreshTiming,
  finishRefreshAfterPaint,
  type RefreshTiming,
} from "@/lib/refresh-timing";
import { DateRange } from "react-day-picker";
import { PinnedTimeEntries } from "./pinned-time-entries";
import { commitEntryDeletion } from "@/lib/entry-deletion";
import { useLocalSaves } from "@/hooks/use-local-saves";
import { LocalSavesContext, TrackingFreshnessContext, SyncActivityContext, SyncActivityActionContext, type SyncActivity } from "@/contexts/sync-activity-context";
import { MobileUndo } from "./mobile-undo";
import { SyncStatusBadge } from "./sync-status-badge";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  incrementTimerUsage,
  updateRecentTimersCache,
  forgetRecentTimerEntry,
} from "@/lib/recent-timers-cache";
import {
  enforceSingleRunningTimeEntry,
  isRunningTimeEntry,
  stopTimeEntryAt,
} from "@/lib/time-entry-state";
import { cn } from "@/lib/utils";
import {
  addCalendarDays,
  formatDateInTimeZone,
  formatDateTimeInTimeZone,
  formatTimeInTimeZone,
  wallTimeToUtc,
} from "@/lib/timezone";
import type { Project, SelectedCell, Tag, TimeEntry } from "../types";
import { ActionsMenu } from "./actions-menu";
import { AddTagConfirmationDialog } from "./add-tag-confirmation-dialog";
import { CombineConfirmationDialog } from "./combine-confirmation-dialog";
import { CombineEntryDialog } from "./combine-entry-dialog";
import { DeleteConfirmationDialog } from "./delete-confirmation-dialog";
import { DeleteMultipleConfirmationDialog } from "./delete-multiple-confirmation-dialog";
import { DurationEditor } from "./duration-editor";
import { EncryptionStatus } from "./encryption-status";
import { ExpandableDescription } from "./expandable-description";
import { PinDialog } from "./pin-dialog";
import {
  ProjectSelector,
  type ProjectSelectorHandle,
} from "./project-selector";
import { SetProjectConfirmationDialog } from "./set-project-confirmation-dialog";
import { SplitEntryDialog } from "./split-entry-dialog";
import { TagSelector } from "./tag-selector";
import { TimeDraftProvider, TimelineDraftProvider } from "./time-draft";
import { TimeEditor } from "./time-editor";
import type {
  MemoizedActionsCellProps,
  MemoizedCheckboxCellProps,
  MemoizedDateCellProps,
  MemoizedDatePickerRowProps,
  MemoizedDescriptionCellProps,
  MemoizedDurationCellProps,
  MemoizedMobileButtonsRowProps,
  MemoizedMobileDatePickerRowProps,
  MemoizedProjectCellProps,
  MemoizedTableHeaderRowProps,
  MemoizedTagCellProps,
  MemoizedTimeCellProps,
} from "./time-tracker-table.types";

type AiSummaryStatus = "processing" | "updated" | "error";

// Memoized components to prevent unnecessary re-renders when selectedCell changes
// These only compare data props, not callbacks (callbacks should be stable via useCallback)
const MemoizedProjectSelector = React.memo(
  ProjectSelector,
  (prevProps, nextProps) => {
    return (
      prevProps.currentProject === nextProps.currentProject &&
      prevProps.currentProjectColor === nextProps.currentProjectColor &&
      prevProps.projects === nextProps.projects &&
      prevProps.onProjectChange === nextProps.onProjectChange &&
      prevProps.onOpenChange === nextProps.onOpenChange
    );
  }
);

const MemoizedTimeEditor = React.memo(TimeEditor, (prevProps, nextProps) => {
  return (
    prevProps.startTime === nextProps.startTime &&
    prevProps.endTime === nextProps.endTime &&
    prevProps.prevEntryEnd === nextProps.prevEntryEnd &&
    prevProps.nextEntryStart === nextProps.nextEntryStart &&
    prevProps.timeZone === nextProps.timeZone &&
    prevProps.onSave === nextProps.onSave &&
    prevProps.onSaveWithForcePush === nextProps.onSaveWithForcePush &&
    prevProps.onEditingChange === nextProps.onEditingChange
  );
});

const MemoizedTagSelector = React.memo(TagSelector, (prevProps, nextProps) => {
  // Compare tags arrays deeply
  const tagsEqual =
    prevProps.currentTags.length === nextProps.currentTags.length &&
    prevProps.currentTags.every((tag, i) => tag === nextProps.currentTags[i]);

  return (
    tagsEqual &&
    prevProps.availableTags === nextProps.availableTags &&
    prevProps.onTagsChange === nextProps.onTagsChange &&
    prevProps.onOpenChange === nextProps.onOpenChange
  );
});

const MemoizedExpandableDescription = React.memo(
  ExpandableDescription,
  (prevProps, nextProps) => {
    return (
      prevProps.description === nextProps.description &&
      prevProps.projects === nextProps.projects &&
      prevProps.availableTags === nextProps.availableTags &&
      prevProps.onSave === nextProps.onSave &&
      prevProps.onEditingChange === nextProps.onEditingChange &&
      prevProps.onRecentTimerSelect === nextProps.onRecentTimerSelect
    );
  }
);

const MemoizedDurationEditor = React.memo(
  DurationEditor,
  (prevProps, nextProps) => {
    return (
      prevProps.duration === nextProps.duration &&
      prevProps.startTime === nextProps.startTime &&
      prevProps.endTime === nextProps.endTime &&
      prevProps.prevEntryEnd === nextProps.prevEntryEnd &&
      prevProps.nextEntryStart === nextProps.nextEntryStart &&
      prevProps.onSave === nextProps.onSave &&
      prevProps.onSaveWithStartTimeAdjustment ===
        nextProps.onSaveWithStartTimeAdjustment &&
      prevProps.onSaveWithForcePush === nextProps.onSaveWithForcePush &&
      prevProps.onSaveWithStartTimeAdjustmentAndForcePush ===
        nextProps.onSaveWithStartTimeAdjustmentAndForcePush &&
      prevProps.onEditingChange === nextProps.onEditingChange
    );
  }
);

const MemoizedActionsMenu = React.memo(ActionsMenu, (prevProps, nextProps) => {
  return (
    prevProps.entryId === nextProps.entryId &&
    prevProps.isPinned === nextProps.isPinned &&
    prevProps.isSelected === nextProps.isSelected &&
    prevProps.isRunning === nextProps.isRunning &&
    prevProps.onPin === nextProps.onPin &&
    prevProps.onUnpin === nextProps.onUnpin &&
    prevProps.onSplit === nextProps.onSplit &&
    prevProps.onCombine === nextProps.onCombine &&
    prevProps.onCombineReverse === nextProps.onCombineReverse &&
    prevProps.onStartEntry === nextProps.onStartEntry &&
    prevProps.onStopTimer === nextProps.onStopTimer &&
    prevProps.onDelete === nextProps.onDelete
  );
});

// Memoized TableCell wrappers to prevent cell re-renders when only selectedCell changes for other cells
// Cell selection styles use the row's render snapshot. Event handlers resolve
// positions against the committed list, even if the row skipped a render.
const MemoizedProjectCell = React.memo(
  function MemoizedProjectCell({
    entry,
    rowIndex,
    selectedCell,
    isFullscreen,
    onSelectCell,
    onProjectChange,
    projects,
    setIsProjectSelectorOpen,
    navigateToNextCell,
    navigateToPrevCell,
    navigateToAdjacentRow,
    onProjectCreated,
    projectSelectorRef,
  }: MemoizedProjectCellProps) {
    const cellIndex = isFullscreen ? 1 : 2;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 pr-0 pl-0 cursor-pointer sm:w-48 w-32",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        <MemoizedProjectSelector
          ref={projectSelectorRef}
          currentProject={entry.project_name || ""}
          currentProjectColor={entry.project_color}
          onProjectChange={(newProject) =>
            onProjectChange(entry.id)(newProject)
          }
          projects={projects}
          onOpenChange={(open, instanceId) => setIsProjectSelectorOpen(entry.id, open, instanceId)}
          onNavigateNext={navigateToNextCell}
          onNavigatePrev={navigateToPrevCell}
          onNavigateVertical={navigateToAdjacentRow}
          onProjectCreated={onProjectCreated}
          data-testid="project-selector"
        />
      </TableCell>
    );
  },
  (
    prevProps: MemoizedProjectCellProps,
    nextProps: MemoizedProjectCellProps
  ) => {
    const prevCellIndex = prevProps.isFullscreen ? 1 : 2;
    const nextCellIndex = nextProps.isFullscreen ? 1 : 2;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === prevCellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === nextCellIndex;

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      prevProps.entry.project_name === nextProps.entry.project_name &&
      prevProps.entry.project_color === nextProps.entry.project_color &&
      prevProps.projects === nextProps.projects &&
      prevIsSelected === nextIsSelected &&
      prevProps.isFullscreen === nextProps.isFullscreen
    );
  }
);

const MemoizedTagCell = React.memo(
  function MemoizedTagCell({
    entry,
    rowIndex,
    selectedCell,
    isFullscreen,
    onSelectCell,
    onTagsChange,
    availableTags,
    setIsTagSelectorOpen,
    navigateToNextCell,
    navigateToPrevCell,
    navigateToAdjacentRow,
    onTagCreated,
  }: MemoizedTagCellProps) {
    const cellIndex = isFullscreen ? 3 : 3;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 pr-0 pl-0 cursor-pointer sm:w-48 w-32",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        <MemoizedTagSelector
          currentTags={entry.tags || []}
          onTagsChange={(newTags) => onTagsChange(entry.id)(newTags)}
          availableTags={availableTags}
          onOpenChange={(open, instanceId) => setIsTagSelectorOpen(entry.id, open, instanceId)}
          onNavigateNext={navigateToNextCell}
          onNavigatePrev={navigateToPrevCell}
          onNavigateVertical={navigateToAdjacentRow}
          onTagCreated={onTagCreated}
          data-testid="tag-selector"
        />
      </TableCell>
    );
  },
  (prevProps: MemoizedTagCellProps, nextProps: MemoizedTagCellProps) => {
    const cellIndex = 3;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === cellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === cellIndex;

    const tagsEqual =
      prevProps.entry.tags.length === nextProps.entry.tags.length &&
      prevProps.entry.tags.every(
        (tag: string, i: number) => tag === nextProps.entry.tags[i]
      );

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      tagsEqual &&
      prevProps.availableTags === nextProps.availableTags &&
      prevIsSelected === nextIsSelected &&
      prevProps.isFullscreen === nextProps.isFullscreen
    );
  }
);

const MemoizedDescriptionCell = React.memo(
  function MemoizedDescriptionCell({
    entry,
    rowIndex,
    selectedCell,
    isFullscreen,
    onSelectCell,
    onDescriptionSave,
    setIsEditingCell,
    navigateToNextCell,
    navigateToAdjacentRow,
    projects,
    availableTags,
    onBulkEntryUpdateByRowIndex,
  }: MemoizedDescriptionCellProps) {
    const cellIndex = isFullscreen ? 2 : 1;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 pr-2 pl-2 cursor-pointer description-cell",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        <MemoizedExpandableDescription
          entryId={entry.id}
          description={entry.description || ""}
          onSave={(newDescription, notify, undoDescription) =>
            onDescriptionSave(entry.id)(newDescription, notify, undoDescription)
          }
          onEditingChange={(editing, instanceId) => setIsEditingCell(entry.id, editing, "description", instanceId)}
          onNavigateNext={navigateToNextCell}
          onNavigateVertical={navigateToAdjacentRow}
          projects={projects}
          availableTags={availableTags}
          onRecentTimerSelect={(selected) => {
            const tagNames = availableTags
              .filter((tag) => selected.tagIds.includes(tag.id))
              .map((tag) => tag.name);

            const project = projects.find((p) => p.id === selected.projectId);

            onBulkEntryUpdateByRowIndex(entry.id)(
              {
                description: selected.description,
                projectName: project?.name,
                ...(selected.section === "context" ? {} : { tags: tagNames }),
              },
              () =>
                incrementTimerUsage(
                  selected.description,
                  selected.projectId,
                  selected.tagIds
                )
            );
          }}
          data-testid="expandable-description"
        />
      </TableCell>
    );
  },
  (
    prevProps: MemoizedDescriptionCellProps,
    nextProps: MemoizedDescriptionCellProps
  ) => {
    const prevCellIndex = prevProps.isFullscreen ? 2 : 1;
    const nextCellIndex = nextProps.isFullscreen ? 2 : 1;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === prevCellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === nextCellIndex;

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      prevProps.entry.description === nextProps.entry.description &&
      prevProps.projects === nextProps.projects &&
      prevProps.availableTags === nextProps.availableTags &&
      prevIsSelected === nextIsSelected &&
      prevProps.isFullscreen === nextProps.isFullscreen
    );
  }
);

const MemoizedCheckboxCell = React.memo(
  function MemoizedCheckboxCell({
    rowIndex,
    selectedCell,
    selectedRows,
    shouldShowCheckbox,
    onSelectCell,
    onCheckboxToggle,
  }: MemoizedCheckboxCellProps) {
    const cellIndex = -1;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;
    const isInSelectedRange = selectedRows.has(rowIndex);

    return (
      <TableCell
        className={cn(
          "px-2 w-10 cursor-pointer",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        {shouldShowCheckbox && (
          <input
            type="checkbox"
            className="h-4 w-4 cursor-pointer"
            checked={isInSelectedRange}
            onChange={() => {
              // onChange doesn't have shiftKey, so we'll handle it via onClick
            }}
            onClick={(e) => {
              e.stopPropagation();
              onCheckboxToggle(rowIndex, e.shiftKey);
            }}
            aria-label={`Select row ${rowIndex + 1}`}
          />
        )}
      </TableCell>
    );
  },
  (
    prevProps: MemoizedCheckboxCellProps,
    nextProps: MemoizedCheckboxCellProps
  ) => {
    const cellIndex = -1;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === cellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === cellIndex;

    const prevIsInSelectedRange = prevProps.selectedRows.has(
      prevProps.rowIndex
    );
    const nextIsInSelectedRange = nextProps.selectedRows.has(
      nextProps.rowIndex
    );

    const shouldRerender =
      prevProps.rowIndex !== nextProps.rowIndex ||
      prevIsSelected !== nextIsSelected ||
      prevIsInSelectedRange !== nextIsInSelectedRange ||
      prevProps.shouldShowCheckbox !== nextProps.shouldShowCheckbox;

    return !shouldRerender;
  }
);

const MemoizedDateCell = React.memo(
  function MemoizedDateCell({
    entry,
    rowIndex,
    selectedCell,
    onSelectCell,
    timeZone,
  }: MemoizedDateCellProps) {
    const cellIndex = 0;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 font-mono text-sm text-muted-foreground sm:w-28 w-24 cursor-pointer md:table-cell hidden",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        {formatDateInTimeZone(entry.start, timeZone)}
      </TableCell>
    );
  },
  (prevProps: MemoizedDateCellProps, nextProps: MemoizedDateCellProps) => {
    const cellIndex = 0;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === cellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === cellIndex;

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      prevProps.entry.start === nextProps.entry.start &&
      prevProps.timeZone === nextProps.timeZone &&
      prevIsSelected === nextIsSelected
    );
  }
);

const MemoizedTimeCell = React.memo(
  function MemoizedTimeCell({
    entry,
    rowIndex,
    selectedCell,
    onSelectCell,
    onTimeChange,
    onTimeChangeWithForcePush,
    setIsTimeEditorOpen,
    navigateToNextCell,
    navigateToAdjacentRow,
    navigateToPrevCell,
    prevEntryEnd,
    nextEntryStart,
    timeZone,
  }: MemoizedTimeCellProps) {
    const cellIndex = 4;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 pr-0 pl-0 cursor-pointer sm:w-32 w-24",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        <MemoizedTimeEditor
          startTime={entry.start}
          endTime={entry.stop}
          onSave={(startTime, endTime) =>
            onTimeChange(entry.id)(startTime, endTime)
          }
          onSaveWithForcePush={(startTime, endTime, direction) =>
            onTimeChangeWithForcePush(entry.id)(startTime, endTime, direction)
          }
          onEditingChange={(open, instanceId) => setIsTimeEditorOpen(entry.id, open, instanceId)}
          onNavigateNext={navigateToNextCell}
          onNavigateVertical={navigateToAdjacentRow}
          onNavigatePrev={navigateToPrevCell}
          prevEntryEnd={prevEntryEnd}
          nextEntryStart={nextEntryStart}
          timeZone={timeZone}
          data-testid="time-editor"
        />
      </TableCell>
    );
  },
  (prevProps: MemoizedTimeCellProps, nextProps: MemoizedTimeCellProps) => {
    const cellIndex = 4;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === cellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === cellIndex;

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      prevProps.entry.start === nextProps.entry.start &&
      prevProps.entry.stop === nextProps.entry.stop &&
      prevProps.timeZone === nextProps.timeZone &&
      prevProps.prevEntryEnd === nextProps.prevEntryEnd &&
      prevProps.nextEntryStart === nextProps.nextEntryStart &&
      prevIsSelected === nextIsSelected
    );
  }
);

const MemoizedDurationCell = React.memo(
  function MemoizedDurationCell({
    entry,
    rowIndex,
    selectedCell,
    onSelectCell,
    onDurationChange,
    onDurationChangeWithStartTimeAdjustment,
    onDurationChangeWithForcePush,
    onDurationChangeWithStartTimeAdjustmentAndForcePush,
    setIsEditingCell,
    navigateToNextCell,
    navigateToPrevCell,
    navigateToAdjacentRow,
    prevEntryEnd,
    nextEntryStart,
  }: MemoizedDurationCellProps) {
    const cellIndex = 5;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 pl-2 pr-0 cursor-pointer sm:w-32 w-24",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        <MemoizedDurationEditor
          duration={entry.duration}
          startTime={entry.start}
          endTime={entry.stop}
          onSave={(newDuration) => onDurationChange(entry.id)(newDuration)}
          onSaveWithStartTimeAdjustment={(newDuration) =>
            onDurationChangeWithStartTimeAdjustment(entry.id)(newDuration)
          }
          onSaveWithForcePush={(newDuration) =>
            onDurationChangeWithForcePush(entry.id)(newDuration)
          }
          onSaveWithStartTimeAdjustmentAndForcePush={(newDuration) =>
            onDurationChangeWithStartTimeAdjustmentAndForcePush(entry.id)(newDuration)
          }
          onEditingChange={(editing, instanceId) => setIsEditingCell(entry.id, editing, "duration", instanceId)}
          onNavigateNext={navigateToNextCell}
          onNavigatePrev={navigateToPrevCell}
          onNavigateVertical={navigateToAdjacentRow}
          prevEntryEnd={prevEntryEnd}
          nextEntryStart={nextEntryStart}
          data-testid="duration-editor"
        />
      </TableCell>
    );
  },
  (
    prevProps: MemoizedDurationCellProps,
    nextProps: MemoizedDurationCellProps
  ) => {
    const cellIndex = 5;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === cellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === cellIndex;

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      prevProps.entry.duration === nextProps.entry.duration &&
      prevProps.entry.start === nextProps.entry.start &&
      prevProps.entry.stop === nextProps.entry.stop &&
      prevProps.prevEntryEnd === nextProps.prevEntryEnd &&
      prevProps.nextEntryStart === nextProps.nextEntryStart &&
      prevIsSelected === nextIsSelected
    );
  }
);

const MemoizedActionsCell = React.memo(
  function MemoizedActionsCell({
    entry,
    rowIndex,
    selectedCell,
    isPinned,
    onPin,
    onUnpin,
    onSplit,
    onCombine,
    onCombineReverse,
    onStartEntry,
    onStopTimer,
    onDelete,
    setIsActionsMenuOpen,
    navigateToNextCell,
    onSelectCell,
  }: MemoizedActionsCellProps) {
    const cellIndex = 6;
    const isSelected =
      selectedCell?.rowIndex === rowIndex &&
      selectedCell?.cellIndex === cellIndex;

    return (
      <TableCell
        className={cn(
          "px-4 py-2 cursor-pointer sm:w-16 w-12",
          isSelected &&
            "ring-1 ring-inset ring-foreground/80 bg-foreground/5 rounded-md"
        )}
        onClick={() => onSelectCell(rowIndex, cellIndex)}
      >
        <MemoizedActionsMenu
          entryId={entry.id}
          onPin={() => onPin(entry)}
          onUnpin={() => onUnpin(entry.id.toString())}
          isPinned={isPinned}
          onSplit={() => onSplit(entry)}
          onCombine={() => onCombine(entry)}
          onCombineReverse={() => onCombineReverse(entry)}
          onStartEntry={() => onStartEntry(entry)}
          onStopTimer={() => onStopTimer(entry)}
          onDelete={() => onDelete(entry)}
          onOpenChange={setIsActionsMenuOpen}
          onNavigateNext={navigateToNextCell}
          isSelected={isSelected}
          isRunning={isRunningTimeEntry(entry)}
          data-testid="actions-menu"
        />
      </TableCell>
    );
  },
  (
    prevProps: MemoizedActionsCellProps,
    nextProps: MemoizedActionsCellProps
  ) => {
    const cellIndex = 6;
    const prevIsSelected =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex &&
      prevProps.selectedCell?.cellIndex === cellIndex;
    const nextIsSelected =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex &&
      nextProps.selectedCell?.cellIndex === cellIndex;

    return (
      prevProps.rowIndex === nextProps.rowIndex &&
      prevProps.entry.id === nextProps.entry.id &&
      prevProps.entry.stop === nextProps.entry.stop &&
      prevProps.entry.duration === nextProps.entry.duration &&
      prevProps.isPinned === nextProps.isPinned &&
      prevIsSelected === nextIsSelected
    );
  }
);

type DateSearchParams = {
  get: (name: string) => string | null;
};

type TimeEntryDateRange = DateRange & {
  // Keep exact URL boundaries separate from DayPicker's calendar-only values.
  fromValue?: string;
  toValue?: string;
};

function getDefaultDateRange(timeZone: string): DateRange {
  // DayPicker uses local Date objects for calendar cells. Materialize the
  // selected timezone's current calendar date as a local calendar-only value.
  const today = parse(
    formatDateInTimeZone(new Date(), timeZone),
    "yyyy-MM-dd",
    new Date()
  );
  const sevenDaysAgo = subDays(today, 7);
  return {
    from: startOfDay(sevenDaysAgo),
    to: endOfDay(today),
  };
}

function dateRangesMatch(
  first: TimeEntryDateRange | undefined,
  second: TimeEntryDateRange | undefined
): boolean {
  return (
    first?.from?.getTime() === second?.from?.getTime() &&
    first?.to?.getTime() === second?.to?.getTime() &&
    first?.fromValue === second?.fromValue &&
    first?.toValue === second?.toValue
  );
}

function getDateRangeFromSearchParams(
  params: DateSearchParams,
  timeZone: string
): TimeEntryDateRange | null {
  const fromParam = params.get("from");
  const toParam = params.get("to");

  const range = parseTimeEntryRange(fromParam, toParam, timeZone);
  if (!range || !fromParam || !toParam) return null;

  try {
    // Parse dates in local time (not UTC) to avoid timezone shifts.
    const from = parse(
      fromParam.includes("T") ? formatDateInTimeZone(range.start, timeZone) : fromParam,
      "yyyy-MM-dd",
      new Date()
    );
    const to = parse(
      toParam.includes("T") ? formatDateInTimeZone(range.endExclusive, timeZone) : toParam,
      "yyyy-MM-dd",
      new Date()
    );

    if (!isNaN(from.getTime()) && !isNaN(to.getTime())) {
      return {
        from: startOfDay(from),
        to: endOfDay(to),
        ...(fromParam.includes("T") || toParam.includes("T")
          ? { fromValue: fromParam, toValue: toParam }
          : {}),
      };
    }
  } catch {
    // Invalid URL ranges use the rolling default instead.
  }

  return null;
}

function useAlternatingDateRangeSelection(
  date: DateRange | undefined,
  setDate: (date: DateRange | undefined) => void
) {
  const [draftRange, setDraftRange] = React.useState<DateRange | undefined>(
    date
  );
  const [selectionStep, setSelectionStep] = React.useState<"start" | "end">(
    "start"
  );

  React.useEffect(() => {
    if (selectionStep === "start") {
      setDraftRange(date);
    }
  }, [date, selectionStep]);

  const handleDayClick = React.useCallback(
    (clickedDay: Date) => {
      const clickedDate = startOfDay(clickedDay);

      if (selectionStep === "start" || !draftRange?.from) {
        // Keep the first click local to the calendar. Updating the parent date
        // here would trigger a fetch before the range is complete.
        setDraftRange({ from: clickedDate, to: undefined });
        setSelectionStep("end");
        return;
      }

      const draftStart = startOfDay(draftRange.from);
      const from = clickedDate < draftStart ? clickedDate : draftStart;
      const to = clickedDate < draftStart ? draftStart : clickedDate;
      const completedRange = { from, to: endOfDay(to) };

      setDraftRange(completedRange);
      setSelectionStep("start");
      setDate(completedRange);
    },
    [draftRange, selectionStep, setDate]
  );

  return { draftRange, handleDayClick };
}

function ReadOnlyBadge() {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border/60 bg-muted/50 px-2.5 py-1 text-xs font-medium text-muted-foreground">
      <Eye aria-hidden="true" className="size-3.5" />
      Read only
    </span>
  );
}

// Memoized date picker row components to prevent re-renders when table data changes
const MemoizedDatePickerRow = React.memo(
  function MemoizedDatePickerRow({
    date,
    exactRangeLabel,
    exactRangeTitle,
    setDate,
    onResetDate,
    syncStatus,
    lastSyncTime,
    handleReauthenticate,
    fetchData,
    handleCancelSync,
    encryption,
    handleLockEncryption,
    handleUnlockEncryption,
    isFullscreen,
    isTransitioning,
    handleFullscreenToggle,
    handleNewEntryClick,
    handleSearchClick,
    searchControls,
    searchOpen,
  }: MemoizedDatePickerRowProps) {
    const editable = useTrackerEditing();
    const { draftRange, handleDayClick } =
      useAlternatingDateRangeSelection(date, setDate);

    return (
      <div
        className="relative hidden md:flex items-center justify-between gap-3 mt-6"
        style={{ minHeight: "36px" }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Popover>
            <PopoverTrigger asChild>
              <Button
                id="date"
                variant={"outline"}
                className={cn(
                  "min-w-[300px] w-auto max-w-full justify-start text-left font-normal border-border/60 hover:border-border transition-all duration-200 hover:scale-[1.01] active:scale-[0.99] hover:shadow-sm",
                  !date && "text-muted-foreground"
                )}
              >
                <CalendarIcon className="mr-2 h-4 w-4 text-muted-foreground transition-colors group-hover:text-foreground" />
                {exactRangeLabel ? (
                  <span className="min-w-0 whitespace-normal leading-tight" data-testid="datetime-range" title={exactRangeTitle}>
                    {exactRangeLabel}
                  </span>
                ) : date?.from ? (
                  date.to ? (
                    <>
                      {format(date.from, "LLL dd, y")} -{" "}
                      {format(date.to, "LLL dd, y")}
                    </>
                  ) : (
                    format(date.from, "LLL dd, y")
                  )
                ) : (
                  <span>Pick a date range</span>
                )}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              className="w-auto p-0 border-border/60"
              align="start"
            >
              <Calendar
                mode="range"
                defaultMonth={date?.from}
                selected={draftRange}
                onSelect={(_selectedRange, clickedDay) =>
                  handleDayClick(clickedDay)
                }
                numberOfMonths={2}
                className="rounded-md border-0"
              />
              <div className="p-3 border-t border-border/60">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onResetDate ?? (() => { window.location.href = '/'; })}
                  className="w-full text-xs hover:bg-accent/60 border-border/60 hover:border-border transition-all duration-200"
                >
                  <RotateCcw className="mr-2 h-3 w-3" />
                  Reset to Last 7 Days
                </Button>
              </div>
            </PopoverContent>
          </Popover>
          <div className="relative min-w-0 flex-1">
          <div aria-hidden={searchOpen || undefined} inert={searchOpen || undefined} className={cn("flex items-center gap-3 transition-opacity duration-200 motion-reduce:transition-none", searchOpen && "pointer-events-none opacity-0")}>
          {editable && <><SyncStatusBadge
            status={syncStatus || "synced"}
            lastSyncTime={lastSyncTime}
            onReauthenticate={handleReauthenticate}
            onRetry={() => fetchData()}
            onCancelSync={handleCancelSync}
          />
          <EncryptionStatus
            isE2EEEnabled={encryption.isE2EEEnabled}
            isUnlocked={encryption.isUnlocked}
            onLock={handleLockEncryption}
            onUnlock={handleUnlockEncryption}
          /></>}
        </div>
        {searchOpen && <div className="absolute inset-0 flex items-center animate-in fade-in duration-200 motion-reduce:animate-none">{searchControls}</div>}
        </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {!editable && <ReadOnlyBadge />}
          <TimelineSearchButton active={searchOpen} onClick={handleSearchClick} />
          {editable && <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={() =>
                  window.open("https://track.toggl.com/reports/", "_blank")
                }
                size="icon"
                variant="outline"
                className="rounded-full h-9 w-9 border-border/40 shadow-sm hover:shadow-md hover:scale-105 active:scale-95"
              >
                <BarChart3 className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>View Analytics</TooltipContent>
          </Tooltip>}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={handleFullscreenToggle}
                size="icon"
                variant="outline"
                className="rounded-full h-9 w-9 border-border/40 shadow-sm hover:shadow-md hover:scale-105 active:scale-95"
                disabled={isTransitioning}
              >
                {isFullscreen ? (
                  <Minimize2 className="w-4 h-4" />
                ) : (
                  <Maximize2 className="w-4 h-4" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {isFullscreen ? "Exit Fullscreen (F)" : "Fullscreen (F)"}
            </TooltipContent>
          </Tooltip>
          {editable && <Tooltip>
            <TooltipTrigger asChild>
              <Button
                onClick={handleNewEntryClick}
                size="icon"
                variant="outline"
                className="rounded-full h-9 w-9 border-border/40 shadow-sm hover:shadow-md transition-all duration-200 hover:scale-105 active:scale-95"
              >
                <Plus className="w-4 h-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>New (N)</TooltipContent>
          </Tooltip>}
        </div>
      </div>
    );
  },
  (
    prevProps: MemoizedDatePickerRowProps,
    nextProps: MemoizedDatePickerRowProps
  ) => {
    return (
      prevProps.date?.from?.getTime() === nextProps.date?.from?.getTime() &&
      prevProps.date?.to?.getTime() === nextProps.date?.to?.getTime() &&
      prevProps.exactRangeLabel === nextProps.exactRangeLabel &&
      prevProps.exactRangeTitle === nextProps.exactRangeTitle && prevProps.setDate === nextProps.setDate && prevProps.onResetDate === nextProps.onResetDate &&
      prevProps.syncStatus === nextProps.syncStatus &&
      prevProps.lastSyncTime?.getTime() === nextProps.lastSyncTime?.getTime() &&
      prevProps.encryption.isE2EEEnabled ===
        nextProps.encryption.isE2EEEnabled &&
      prevProps.encryption.isUnlocked === nextProps.encryption.isUnlocked &&
      prevProps.isFullscreen === nextProps.isFullscreen &&
      prevProps.isTransitioning === nextProps.isTransitioning &&
      prevProps.handleSearchClick === nextProps.handleSearchClick &&
      prevProps.searchOpen === nextProps.searchOpen && prevProps.searchControls === nextProps.searchControls
    );
  }
);

const MemoizedMobileDatePickerRow = React.memo(
  function MemoizedMobileDatePickerRow({
    date,
    exactRangeLabel,
    exactRangeTitle,
    setDate,
    onResetDate,
  }: MemoizedMobileDatePickerRowProps) {
    const { draftRange, handleDayClick } =
      useAlternatingDateRangeSelection(date, setDate);

    return (
      <div className="relative flex min-h-9 items-center">
        <Popover>
          <PopoverTrigger asChild>
            <Button
              id="date-mobile"
              aria-label={exactRangeTitle || (date?.from ? `${format(date.from, "PPP")}${date.to ? ` to ${format(date.to, "PPP")}` : ""}` : "Pick a date range")}
              variant={"outline"}
              className={cn(
                "w-full h-10 min-w-0 rounded-lg px-2 py-1 text-xs justify-start text-left font-normal border-border/60 hover:border-border transition-all duration-200",
                !date && "text-muted-foreground"
              )}
            >
              <CalendarIcon className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
              <span className="min-w-0 truncate">{exactRangeLabel ? (
                <span className="min-w-0 truncate leading-tight" data-testid="datetime-range" title={exactRangeTitle}>
                  {exactRangeLabel}
                </span>
              ) : date?.from ? (
                date.to && date.from.getTime() !== date.to.getTime() ? (
                  <>
                    {format(date.from, date.from.getFullYear() === date.to.getFullYear() ? "MMM d" : "MMM d, yy")} -{" "}
                    {format(date.to, date.to.getFullYear() === new Date().getFullYear() ? "MMM d" : "MMM d, yy")}
                  </>
                ) : (
                  format(date.from, date.from.getFullYear() === new Date().getFullYear() ? "MMM d" : "MMM d, yy")
                )
              ) : (
                <span>Pick a date range</span>
              )}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0 border-border/60" align="start">
            <Calendar
              mode="range"
              defaultMonth={date?.from}
              selected={draftRange}
              onSelect={(_selectedRange, clickedDay) =>
                handleDayClick(clickedDay)
              }
              numberOfMonths={1}
              className="rounded-md border-0"
            />
            <div className="p-3 border-t border-border/60">
              <Button
                variant="outline"
                size="sm"
                onClick={onResetDate ?? (() => { window.location.href = '/'; })}
                className="w-full text-xs hover:bg-accent/60 border-border/60 hover:border-border transition-all duration-200"
              >
                <RotateCcw className="mr-2 h-3 w-3" />
                Reset to Last 7 Days
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>
    );
  },
  (
    prevProps: MemoizedMobileDatePickerRowProps,
    nextProps: MemoizedMobileDatePickerRowProps
  ) => {
    return (
      prevProps.date?.from?.getTime() === nextProps.date?.from?.getTime() &&
      prevProps.date?.to?.getTime() === nextProps.date?.to?.getTime() &&
      prevProps.exactRangeLabel === nextProps.exactRangeLabel &&
      prevProps.exactRangeTitle === nextProps.exactRangeTitle && prevProps.setDate === nextProps.setDate && prevProps.onResetDate === nextProps.onResetDate
    );
  }
);

const MemoizedMobileButtonsRow = React.memo(
  function MemoizedMobileButtonsRow({
    syncStatus,
    lastSyncTime,
    handleReauthenticate,
    fetchData,
    handleCancelSync,
    encryption,
    handleLockEncryption,
    handleUnlockEncryption,
    handleSearchClick,
    searchOpen,
    searchControls,
    mobileSettings,
  }: MemoizedMobileButtonsRowProps) {
    const editable = useTrackerEditing();
    return (
      <div className="contents">
        <div className="flex min-h-10 flex-wrap justify-end items-center gap-1">
          {editable && <div className="flex min-w-0 items-center gap-1">
            <SyncStatusBadge compact className="h-10 w-10" status={syncStatus || "synced"} lastSyncTime={lastSyncTime} onReauthenticate={handleReauthenticate} onRetry={() => fetchData()} onCancelSync={handleCancelSync}/>
            <MobileUndo />
            <EncryptionStatus isE2EEEnabled={encryption.isE2EEEnabled} isUnlocked={encryption.isUnlocked} onLock={handleLockEncryption} onUnlock={handleUnlockEncryption}/>
          </div>}

          {!editable && <ReadOnlyBadge />}
          <div className="[&_button]:h-10 [&_button]:w-10 [&_button]:rounded-xl"><TimelineSearchButton active={searchOpen} onClick={handleSearchClick}/></div>
          {mobileSettings && <div className="[&_button]:h-10 [&_button]:w-10">{mobileSettings}</div>}
        </div>
        {searchOpen && <div className="col-span-2 min-w-0">{searchControls}</div>}
      </div>
    );
  },
  (
    prevProps: MemoizedMobileButtonsRowProps,
    nextProps: MemoizedMobileButtonsRowProps
  ) => {
    return (
      prevProps.mobileSettings === nextProps.mobileSettings &&
      prevProps.syncStatus === nextProps.syncStatus &&
      prevProps.lastSyncTime?.getTime() === nextProps.lastSyncTime?.getTime() &&
      prevProps.encryption.isE2EEEnabled ===
        nextProps.encryption.isE2EEEnabled &&
      prevProps.encryption.isUnlocked === nextProps.encryption.isUnlocked &&
      prevProps.isFullscreen === nextProps.isFullscreen &&
      prevProps.isTransitioning === nextProps.isTransitioning &&
      prevProps.handleSearchClick === nextProps.handleSearchClick && prevProps.searchOpen === nextProps.searchOpen && prevProps.searchControls === nextProps.searchControls
    );
  }
);

// Memoized table header row to prevent re-renders when table data changes
const MemoizedTableHeaderRow = React.memo(
  function MemoizedTableHeaderRow({
    isFullscreen,
    selectedRows,
    decryptedEntriesLength,
    setSelectedRows,
    lastSelectionDirectionRef,
  }: MemoizedTableHeaderRowProps) {
    const editable = useTrackerEditing();
    const allSelected =
      decryptedEntriesLength > 0 &&
      selectedRows.size === decryptedEntriesLength &&
      Array.from({ length: decryptedEntriesLength }, (_, i) => i).every((i) =>
        selectedRows.has(i)
      );

    // Only show header checkbox when at least one row is selected
    const shouldShowHeaderCheckbox = selectedRows.size > 0;

    return (
      <TableRow className="hidden md:table-row hover:bg-muted/30 transition-colors duration-200 border-border/60">
        {editable && <><TableHead className="px-2 w-8"></TableHead>
        <TableHead className="px-2 w-10">
          {shouldShowHeaderCheckbox && (
            <input
              type="checkbox"
              className="h-4 w-4 cursor-pointer"
              checked={allSelected}
              onChange={(e) => {
                if (e.target.checked) {
                  const allRows = new Set<number>();
                  for (let i = 0; i < decryptedEntriesLength; i++) {
                    allRows.add(i);
                  }
                  setSelectedRows(allRows);
                } else {
                  setSelectedRows(new Set());
                  lastSelectionDirectionRef.current = null; // Reset direction state
                }
              }}
              aria-label="Select all"
            />
          )}
        </TableHead></>}
        <TableHead className="px-4 py-3 sm:w-28 w-24 font-medium text-muted-foreground">
          Date
        </TableHead>
        {isFullscreen ? (
          <>
            <TableHead className="px-4 py-3 sm:w-48 w-32 font-medium text-muted-foreground">
              Project
            </TableHead>
            <TableHead className="px-4 py-3 font-medium text-muted-foreground description-cell">
              Description
            </TableHead>
            <TableHead className="px-4 py-3 sm:w-48 w-32 font-medium text-muted-foreground">
              Tags
            </TableHead>
          </>
        ) : (
          <>
            <TableHead className="px-4 py-3 font-medium text-muted-foreground description-cell">
              Description
            </TableHead>
            <TableHead className="px-4 py-3 sm:w-48 w-32 font-medium text-muted-foreground">
              Project
            </TableHead>
            <TableHead className="px-4 py-3 sm:w-48 w-32 font-medium text-muted-foreground">
              Tags
            </TableHead>
          </>
        )}
        <TableHead className="px-4 py-3 sm:w-32 w-24 font-medium text-muted-foreground">
          Time
        </TableHead>
        <TableHead className="px-4 py-3 sm:w-24 w-20 font-medium text-muted-foreground min-w-[80px]">
          Duration
        </TableHead>
        {editable && <TableHead className="px-4 py-3 sm:w-16 w-12 font-medium text-muted-foreground"></TableHead>}
      </TableRow>
    );
  },
  (
    prevProps: MemoizedTableHeaderRowProps,
    nextProps: MemoizedTableHeaderRowProps
  ) => {
    // Compare basic props
    if (
      prevProps.isFullscreen !== nextProps.isFullscreen ||
      prevProps.decryptedEntriesLength !== nextProps.decryptedEntriesLength
    ) {
      return false;
    }

    // Compare selectedRows Set by size and contents
    if (prevProps.selectedRows.size !== nextProps.selectedRows.size) {
      return false;
    }

    // Check if all values in prevProps are in nextProps
    for (const row of prevProps.selectedRows) {
      if (!nextProps.selectedRows.has(row)) {
        return false;
      }
    }

    return true;
  }
);

// Memoized pinned entries to isolate re-renders when visibility toggles
const MemoizedPinnedEntries = React.memo(function MemoizedPinnedEntries({
  show,
  pinnedEntries,
  onUnpin,
  onStartTimer,
  onNewTimer,
  onNewEntry,
}: {
  show: boolean;
  pinnedEntries: PinnedEntry[];
  onUnpin: (id: string) => void;
  onStartTimer: (entry: PinnedEntry) => void;
  onNewTimer: () => void;
  onNewEntry: () => void;
}) {
  // Use inline style for visibility to avoid Tailwind class changes
  return (
    <div style={{ display: show ? "block" : "none" }}>
      <PinnedTimeEntries
        pinnedEntries={pinnedEntries}
        onUnpin={onUnpin}
        onStartTimer={onStartTimer}
        onNewTimer={onNewTimer}
        onNewEntry={onNewEntry}
        showShortcuts={true}
      />
    </div>
  );
});

type RowLocation = { index: number; id: number };

function useRowLocation(entries: TimeEntry[], queue: SyncQueueManager) {
  const locations = React.useRef(new Map<number, RowLocation>());
  // Publish after commit so an interrupted render cannot redirect a click.
  // Use the React key, which survives a temporary ID becoming a server ID.
  React.useLayoutEffect(() => {
    const next = new Map<number, RowLocation>();
    entries.forEach((entry, index) => {
      next.set(queue.entryKey(entry), { index, id: entry.id });
    });
    locations.current = next;
  }, [entries, queue]);
  return React.useCallback((key: number) => locations.current.get(key), []);
}

// A draft acknowledgement replaces getCurrentEntries and therefore the
// copy/start callback. Rows only invoke it from events, never during render.
function useRowStart(handler: (entry: TimeEntry, minutesAgo?: number) => void) {
  const latest = React.useRef(handler);
  React.useLayoutEffect(() => {
    latest.current = handler;
  }, [handler]);
  return React.useCallback((entry: TimeEntry, minutesAgo?: number) => {
    latest.current(entry, minutesAgo);
  }, []);
}

const MemoizedTableRow = React.memo(
  function TableRowComponent({
    entry,
    rowIndex,
    prevEntryEnd,
    previousEntries,
    nextEntryStart,
    selectedCell,
    rowKey,
    mobileLayout,
    locateRow,
    onSelectCell: selectCell,
    onCheckboxToggle: toggleCheckbox,
    selectedRows,
    hoveredRowIndex,
    onRowMouseEnter,
    onRowMouseLeave,
    onDescriptionSave,
    onProjectChange,
    onTagsChange,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    onBulkEntryUpdate: _onBulkEntryUpdate,
    onBulkEntryUpdateByRowIndex,
    onTimeChange,
    onTimeChangeWithForcePush,
    onDurationChange,
    onDurationChangeWithStartTimeAdjustment,
    onDurationChangeWithForcePush,
    onDurationChangeWithStartTimeAdjustmentAndForcePush,
    onDelete,
    onPin,
    onUnpin,
    onSplit,
    onCombine,
    onCombineReverse,
    onStartEntry,
    onStopTimer,
    isPinned,
    projects,
    availableTags,
    onProjectCreated,
    onTagCreated,
    setIsEditingCell,
    setIsProjectSelectorOpen,
    setIsTagSelectorOpen,
    setIsActionsMenuOpen,
    setIsTimeEditorOpen,
    navigateToNextCell,
    navigateToPrevCell,
    navigateToAdjacentRow,
    navigateFromDescription,
    registerProjectSelector,
    isNewlyLoaded,
    syncStatus,
    aiSummaryStatus,
    onRetrySync,
    isFullscreen,
    timeZone,
    mobileStartsLocked = false,
    promptDescription = false,
  }: {
    entry: TimeEntry;
    rowIndex: number;
    prevEntryEnd?: string | null;
    previousEntries?: TimeEntry[];
    nextEntryStart?: string | null;
    selectedCell: SelectedCell;
    selectedRows: Set<number>;
    hoveredRowIndex: number | null;
    onSelectCell: (rowIndex: number, cellIndex: number) => void;
    onCheckboxToggle: (rowIndex: number, shiftKey: boolean) => void;
    rowKey: number;
    mobileLayout: boolean;
    locateRow: (key: number) => RowLocation | undefined;
    onRowMouseEnter: (rowIndex: number) => void;
    onRowMouseLeave: () => void;
    onDescriptionSave: (entryId: number) => (newDescription: string, notify?: boolean, undoDescription?: string) => void;
    onProjectChange: (entryId: number) => (newProject: string) => void;
    onTagsChange: (entryId: number) => (newTags: string[]) => void;
    onBulkEntryUpdate: (
      entryId: number
    ) => (updates: {
      description?: string;
      projectName?: string;
      tags?: string[];
    }) => void;
    onBulkEntryUpdateByRowIndex: (
      capturedId: number
    ) => (
      updates: {
        description?: string;
        projectName?: string;
        tags?: string[];
      },
      onCommit?: () => void
    ) => void;
    onTimeChange: (
      entryId: number
    ) => (startTime: string, endTime: string | null) => void;
    onTimeChangeWithForcePush: (
      entryId: number
    ) => (
      startTime: string,
      endTime: string | null,
      direction: "next" | "previous" | "both"
    ) => void;
    onDurationChange: (entryId: number) => (newDuration: number) => void;
    onDurationChangeWithStartTimeAdjustment: (
      entryId: number
    ) => (newDuration: number) => void;
    onDurationChangeWithForcePush: (
      entryId: number
    ) => (newDuration: number) => void;
    onDurationChangeWithStartTimeAdjustmentAndForcePush: (
      entryId: number
    ) => (newDuration: number) => void;
    onDelete: (entry: TimeEntry) => void;
    onPin: (entry: TimeEntry) => void;
    onUnpin: (id: string) => void;
    onSplit: (entry: TimeEntry) => void;
    onCombine: (entry: TimeEntry) => void;
    onCombineReverse: (entry: TimeEntry) => void;
    onStartEntry: (entry: TimeEntry, minutesAgo?: number) => void;
    onStopTimer: (entry: TimeEntry) => void;
    isPinned: boolean;
    projects: Project[];
    availableTags: Tag[];
    onProjectCreated: (project: Project) => void;
    onTagCreated: (tag: Tag) => void;
    setIsEditingCell: (entryId: number, editing: boolean, editorType?: "description" | "duration", instanceId?: string) => void;
    setIsProjectSelectorOpen: (entryId: number, open: boolean, instanceId?: string) => void;
    setIsTagSelectorOpen: (entryId: number, open: boolean, instanceId?: string) => void;
    setIsActionsMenuOpen: (open: boolean) => void;
    setIsTimeEditorOpen: (entryId: number, open: boolean, instanceId?: string) => void;
    navigateToNextCell: () => void;
    navigateToPrevCell: () => void;
    navigateToAdjacentRow: (
      direction: "up" | "down" | "left" | "right"
    ) => void;
    navigateFromDescription: (entryId: number, rowIndex: number) => void;
    registerProjectSelector: (
      entryId: number,
      open: () => void
    ) => () => void;
    isNewlyLoaded: boolean;
    syncStatus?: SyncStatus;
    aiSummaryStatus?: AiSummaryStatus;
    onRetrySync: (entryId: number) => void;
    isFullscreen: boolean;
    timeZone: string;
    mobileStartsLocked?: boolean;
    promptDescription?: boolean;
  }) {
    const editable = useTrackerEditing();
    const shared = useSharedEntry(editable ? entry.id : null);
    useTrackerRender("row",{entry,selection:selectedCell,hover:hoveredRowIndex,sync:syncStatus,projects,tags:availableTags,layout:isFullscreen,callbacks:onDescriptionSave,neighbors:previousEntries});
    // Child cells may retain a callback from before a prepend or combine.
    // Ignore their captured index and drop events for removed entries.
    const onSelectCell = (_index: number, column: number) => {
      const row = locateRow(rowKey);
      if (row) selectCell(row.index, column);
    };
    const onCheckboxToggle = (_index: number, shift: boolean) => {
      const row = locateRow(rowKey);
      if (row) toggleCheckbox(row.index, shift);
    };
    const enterRow = () => {
      const row = locateRow(rowKey);
      if (row) onRowMouseEnter(row.index);
    };
    const leaveDescription = () => {
      const row = locateRow(rowKey);
      if (row) navigateFromDescription(row.id, row.index);
    };

    // Preserve the drawer and its draft across a resize until it closes.
    const [mobileEditing, setMobileEditing] = React.useState(false);
    const mobileProjectSelectorRef = React.useRef<{ open: () => void }>(null);
    const desktopProjectSelectorRef = React.useRef<ProjectSelectorHandle>(null);

    React.useEffect(
      () =>
        registerProjectSelector(entry.id, () => {
          const selector = window.matchMedia("(min-width: 768px)").matches
            ? desktopProjectSelectorRef.current
            : mobileProjectSelectorRef.current;
          selector?.open();
        }),
      [entry.id, registerProjectSelector]
    );

    // Check if this row is selected (use Set for accurate non-contiguous selection)
    const isInSelectedRange = selectedRows.has(rowIndex);

    // Show checkbox if: any rows are selected OR this row is being hovered
    const shouldShowCheckbox =
      selectedRows.size > 0 || hoveredRowIndex === rowIndex;

    const reviewPending = (event: React.SyntheticEvent) => {
      if ((event.target as HTMLElement).closest("[data-mobile-entry-drawer]")) return;
      if (!entry.bulkLocked || (event.target as HTMLElement).closest('input[type="checkbox"], [data-bulk-status], [data-entry-selection], td:nth-child(2)')) return;
      event.preventDefault(); event.stopPropagation(); onRetrySync(entry.id);
    };
    return (
      <>
        {/* Mobile View */}
        {(mobileLayout || mobileEditing) && <TableRow
          data-entry-id={entry.id}
          data-shared-entry={shared || undefined}
          aria-description={shared ? "Shared in DeepLog Together" : undefined}
          onClickCapture={reviewPending}
          onDoubleClickCapture={reviewPending}
          onKeyDownCapture={reviewPending}
          title={entry.bulkPendingDelete ? "Pending deletion. Review bulk edits to undo." : entry.bulkLocked ? "Pending bulk edit. Click to review." : undefined}
          className={cn(
            isRunningTimeEntry(entry) ? "hidden" : "md:hidden hover:bg-accent/20 border-border/40 group",
            selectedCell?.rowIndex === rowIndex && "bg-accent/40 ring-1 ring-inset ring-ring",
            entry.bulkPendingDelete && "opacity-50 [&_td]:line-through",
            isNewlyLoaded && "bg-blue-100 dark:bg-blue-900/50",
            isInSelectedRange &&
              "bg-foreground/5 ring-1 ring-inset ring-foreground/60"
          )}
          onMouseEnter={enterRow}
          onMouseLeave={onRowMouseLeave}
          onPointerDownCapture={() => onSelectCell(rowIndex, selectedCell?.rowIndex === rowIndex ? selectedCell.cellIndex : (isFullscreen ? 2 : 1))}
          onFocusCapture={() => onSelectCell(rowIndex, selectedCell?.rowIndex === rowIndex ? selectedCell.cellIndex : (isFullscreen ? 2 : 1))}
          data-keyboard-selected={selectedCell?.rowIndex === rowIndex || undefined}
        >
          <TableCell colSpan={8} className="px-0 py-0 max-w-0">
            <MobileEntryCard
              ref={mobileProjectSelectorRef}
              entry={entry} previousEntries={previousEntries} nextEntryStart={nextEntryStart} projects={projects} tags={availableTags} timeZone={timeZone}
              selected={isInSelectedRange} selectionMode={selectedRows.size > 0}
              promptDescription={promptDescription}
              descriptionLocked={mobileStartsLocked}
              onSelect={() => onCheckboxToggle(rowIndex, false)}
              onDescription={onDescriptionSave(entry.id)}
              onTimeSnap={onTimeChangeWithForcePush(entry.id)}
              onTime={onTimeChange(entry.id)} onDuration={onDurationChange(entry.id)}
              onProject={onProjectChange(entry.id)} onTags={onTagsChange(entry.id)}
              onSplit={() => onSplit(entry)} onCombine={() => onCombine(entry)}
              onStart={minutesAgo => onStartEntry(entry, minutesAgo)} onStop={() => onStopTimer(entry)}
              onEditing={(field, open, instance) => {
                setMobileEditing(open);
                if (field === "time") setIsTimeEditorOpen(entry.id, open, instance);
                else if (field === "project") setIsProjectSelectorOpen(entry.id, open, instance);
                else if (field === "tags") setIsTagSelectorOpen(entry.id, open, instance);
                else setIsEditingCell(entry.id, open, field === "entry" ? "description" : field, instance);
              }}
              status={editable && <span data-bulk-status className="shrink-0"><DescriptionDraftIcon entryId={entry.id} rowStatus={syncStatus} onRetry={onRetrySync}/></span>}
              actions={<MemoizedActionsMenu
                entryId={entry.id} onPin={() => onPin(entry)} onUnpin={() => onUnpin(entry.id.toString())} isPinned={isPinned}
                onSplit={() => onSplit(entry)} onCombine={() => onCombine(entry)} onCombineReverse={() => onCombineReverse(entry)}
                onStartEntry={() => onStartEntry(entry)} onStopTimer={() => onStopTimer(entry)} onDelete={() => onDelete(entry)}
                onOpenChange={setIsActionsMenuOpen} onNavigateNext={navigateToNextCell} isSelected={false} isRunning={isRunningTimeEntry(entry)} data-testid="actions-menu"
              />}
            />
            {aiSummaryStatus && <p className="px-9 pb-2 text-xs text-muted-foreground">{aiSummaryStatus === "processing" ? "Generating summary…" : aiSummaryStatus === "updated" ? "Summary updated" : "Summary failed"}</p>}
          </TableCell>
        </TableRow>}

        {/* Desktop View */}
        <TableRow
          data-entry-id={entry.id}
          data-shared-entry={shared || undefined}
          aria-description={shared ? "Shared in DeepLog Together" : undefined}
          data-keyboard-selected={selectedCell?.rowIndex === rowIndex || undefined}
          onClickCapture={reviewPending}
          onDoubleClickCapture={reviewPending}
          onKeyDownCapture={reviewPending}
          title={entry.bulkPendingDelete ? "Pending deletion. Review bulk edits to undo." : entry.bulkLocked ? "Pending bulk edit. Click to review." : undefined}
          className={cn(
            "hidden md:table-row hover:bg-accent/20 border-border/40 group hover:shadow-sm",
            entry.bulkPendingDelete && "opacity-50 [&_td]:line-through",
            isNewlyLoaded && "bg-blue-100 dark:bg-blue-900/50",
            isInSelectedRange &&
              "bg-foreground/5 ring-1 ring-inset ring-foreground/60"
          )}
          onMouseEnter={enterRow}
          onMouseLeave={onRowMouseLeave}
        >
          {editable && <><TableCell className="px-2 w-8 md:table-cell hidden">
            <span data-bulk-status><DescriptionDraftIcon entryId={entry.id} rowStatus={syncStatus} onRetry={onRetrySync} /></span>
            {aiSummaryStatus === "processing" && (
              <Loader2
                className="w-4 h-4 animate-spin text-violet-500"
                aria-label="Generating AI summary"
              />
            )}
            {aiSummaryStatus === "updated" && (
              <Check
                className="w-4 h-4 text-violet-500"
                aria-label="AI summary updated"
              />
            )}
            {aiSummaryStatus === "error" && (
              <AlertCircle
                className="w-4 h-4 text-red-500"
                aria-label="AI summary failed"
              />
            )}
          </TableCell>
          <MemoizedCheckboxCell
            rowIndex={rowIndex}
            selectedCell={selectedCell}
            selectedRows={selectedRows}
            shouldShowCheckbox={shouldShowCheckbox}
            onSelectCell={onSelectCell}
            onCheckboxToggle={onCheckboxToggle}
          />
          </>}
          <MemoizedDateCell
            entry={entry}
            rowIndex={rowIndex}
            selectedCell={selectedCell}
            onSelectCell={onSelectCell}
            timeZone={timeZone}
          />
          {isFullscreen ? (
            <>
              <MemoizedProjectCell
                entry={entry}
                rowIndex={rowIndex}
                selectedCell={selectedCell}
                isFullscreen={isFullscreen}
                onSelectCell={onSelectCell}
                onProjectChange={onProjectChange}
                projects={projects}
                setIsProjectSelectorOpen={setIsProjectSelectorOpen}
                navigateToNextCell={navigateToNextCell}
                navigateToPrevCell={navigateToPrevCell}
                navigateToAdjacentRow={navigateToAdjacentRow}
                onProjectCreated={onProjectCreated}
                projectSelectorRef={desktopProjectSelectorRef}
              />
              <MemoizedDescriptionCell
                entry={entry}
                rowIndex={rowIndex}
                selectedCell={selectedCell}
                isFullscreen={isFullscreen}
                onSelectCell={onSelectCell}
                onDescriptionSave={onDescriptionSave}
                setIsEditingCell={setIsEditingCell}
                navigateToNextCell={leaveDescription}
                navigateToAdjacentRow={navigateToAdjacentRow}
                projects={projects}
                availableTags={availableTags}
                onBulkEntryUpdateByRowIndex={onBulkEntryUpdateByRowIndex}
              />
              <MemoizedTagCell
                entry={entry}
                rowIndex={rowIndex}
                selectedCell={selectedCell}
                isFullscreen={isFullscreen}
                onSelectCell={onSelectCell}
                onTagsChange={onTagsChange}
                availableTags={availableTags}
                setIsTagSelectorOpen={setIsTagSelectorOpen}
                navigateToNextCell={navigateToNextCell}
                navigateToPrevCell={navigateToPrevCell}
                navigateToAdjacentRow={navigateToAdjacentRow}
                onTagCreated={onTagCreated}
              />
            </>
          ) : (
            <>
              <MemoizedDescriptionCell
                entry={entry}
                rowIndex={rowIndex}
                selectedCell={selectedCell}
                isFullscreen={isFullscreen}
                onSelectCell={onSelectCell}
                onDescriptionSave={onDescriptionSave}
                setIsEditingCell={setIsEditingCell}
                navigateToNextCell={leaveDescription}
                navigateToAdjacentRow={navigateToAdjacentRow}
                projects={projects}
                availableTags={availableTags}
                onBulkEntryUpdateByRowIndex={onBulkEntryUpdateByRowIndex}
              />
              <MemoizedProjectCell
                entry={entry}
                rowIndex={rowIndex}
                selectedCell={selectedCell}
                isFullscreen={isFullscreen}
                onSelectCell={onSelectCell}
                onProjectChange={onProjectChange}
                projects={projects}
                setIsProjectSelectorOpen={setIsProjectSelectorOpen}
                navigateToNextCell={navigateToNextCell}
                navigateToPrevCell={navigateToPrevCell}
                navigateToAdjacentRow={navigateToAdjacentRow}
                onProjectCreated={onProjectCreated}
                projectSelectorRef={desktopProjectSelectorRef}
              />
              <MemoizedTagCell
                entry={entry}
                rowIndex={rowIndex}
                selectedCell={selectedCell}
                isFullscreen={isFullscreen}
                onSelectCell={onSelectCell}
                onTagsChange={onTagsChange}
                availableTags={availableTags}
                setIsTagSelectorOpen={setIsTagSelectorOpen}
                navigateToNextCell={navigateToNextCell}
                navigateToPrevCell={navigateToPrevCell}
                navigateToAdjacentRow={navigateToAdjacentRow}
                onTagCreated={onTagCreated}
              />
            </>
          )}
          <MemoizedTimeCell
            entry={entry}
            rowIndex={rowIndex}
            selectedCell={selectedCell}
            onSelectCell={onSelectCell}
            onTimeChange={onTimeChange}
            onTimeChangeWithForcePush={onTimeChangeWithForcePush}
            setIsTimeEditorOpen={setIsTimeEditorOpen}
            navigateToNextCell={navigateToNextCell}
            navigateToPrevCell={navigateToPrevCell}
            navigateToAdjacentRow={navigateToAdjacentRow}
            prevEntryEnd={prevEntryEnd}
            nextEntryStart={nextEntryStart}
            timeZone={timeZone}
          />
          <MemoizedDurationCell
            entry={entry}
            rowIndex={rowIndex}
            selectedCell={selectedCell}
            onSelectCell={onSelectCell}
            onDurationChange={onDurationChange}
            onDurationChangeWithStartTimeAdjustment={
              onDurationChangeWithStartTimeAdjustment
            }
            onDurationChangeWithForcePush={onDurationChangeWithForcePush}
            onDurationChangeWithStartTimeAdjustmentAndForcePush={
              onDurationChangeWithStartTimeAdjustmentAndForcePush
            }
            setIsEditingCell={setIsEditingCell}
            navigateToNextCell={navigateToNextCell}
            navigateToPrevCell={navigateToPrevCell}
            navigateToAdjacentRow={navigateToAdjacentRow}
            prevEntryEnd={prevEntryEnd}
            nextEntryStart={nextEntryStart}
          />
          {editable && <MemoizedActionsCell
            entry={entry}
            rowIndex={rowIndex}
            selectedCell={selectedCell}
            isPinned={isPinned}
            onPin={onPin}
            onUnpin={onUnpin}
            onSplit={onSplit}
            onCombine={onCombine}
            onCombineReverse={onCombineReverse}
            onStartEntry={onStartEntry}
            onStopTimer={onStopTimer}
            onDelete={onDelete}
            setIsActionsMenuOpen={setIsActionsMenuOpen}
            navigateToNextCell={navigateToNextCell}
            onSelectCell={onSelectCell}
          />}
        </TableRow>
      </>
    );
  },
  (prevProps, nextProps) => {
    // Optimized comparison function - rerender if this row's selection state changed

    const prevSelectedInThisRow =
      prevProps.selectedCell?.rowIndex === prevProps.rowIndex;
    const nextSelectedInThisRow =
      nextProps.selectedCell?.rowIndex === nextProps.rowIndex;

    // Check if this row is selected (using Set for non-contiguous selection)
    const prevIsSelected = prevProps.selectedRows.has(prevProps.rowIndex);
    const nextIsSelected = nextProps.selectedRows.has(nextProps.rowIndex);

    // Check if this row's hover state changed (for checkbox visibility)
    const prevIsHovered = prevProps.hoveredRowIndex === prevProps.rowIndex;
    const nextIsHovered = nextProps.hoveredRowIndex === nextProps.rowIndex;

    // If this row's selection state changed (selected/unselected), we need to rerender
    if (prevSelectedInThisRow !== nextSelectedInThisRow) {
      return false; // Rerender
    }

    // If this row's checkbox selection state changed, we need to rerender
    if (prevIsSelected !== nextIsSelected) {
      return false; // Rerender
    }

    // Check if selectedRows.size crossed the 0 threshold (affects checkbox visibility)
    // Only rerender if this would change shouldShowCheckbox for this row
    const prevHasSelection = prevProps.selectedRows.size > 0;
    const nextHasSelection = nextProps.selectedRows.size > 0;

    // Calculate shouldShowCheckbox for both states (using prevIsHovered/nextIsHovered defined above)
    const prevShouldShow = prevHasSelection || prevIsHovered;
    const nextShouldShow = nextHasSelection || nextIsHovered;

    if (prevShouldShow !== nextShouldShow) {
      // Checkbox visibility changed for this row
      return false; // Rerender
    }

    // If this row's hover state changed (and no rows are selected), we need to rerender for checkbox visibility
    // Only check hover if no rows are selected (when rows are selected, all checkboxes are visible)
    if (
      prevProps.selectedRows.size === 0 ||
      nextProps.selectedRows.size === 0
    ) {
      if (prevIsHovered !== nextIsHovered) {
        return false; // Rerender
      }
    }

    // If this row is currently selected, check if the selected cell within the row changed
    if (nextSelectedInThisRow) {
      const prevCellIndex = prevProps.selectedCell?.cellIndex;
      const nextCellIndex = nextProps.selectedCell?.cellIndex;

      // If the selected cell within this row changed, we need to rerender
      if (prevCellIndex !== nextCellIndex) {
        return false; // Rerender
      }
    }

    // Deep comparison for entry object - compare by value, not reference
    // This prevents rerenders when entries are recreated in new arrays
    const prevEntry = prevProps.entry;
    const nextEntry = nextProps.entry;
    const entryEqual =
      prevEntry.id === nextEntry.id &&
      prevEntry.tempId === nextEntry.tempId &&
      prevEntry.description === nextEntry.description &&
      prevEntry.project_id === nextEntry.project_id &&
      prevEntry.project_name === nextEntry.project_name &&
      prevEntry.project_color === nextEntry.project_color &&
      prevEntry.start === nextEntry.start &&
      prevEntry.stop === nextEntry.stop &&
      prevEntry.duration === nextEntry.duration &&
      prevEntry.syncStatus === nextEntry.syncStatus &&
      prevEntry.bulkLocked === nextEntry.bulkLocked &&
      prevEntry.recoverySaving === nextEntry.recoverySaving &&
      prevEntry.bulkPendingDelete === nextEntry.bulkPendingDelete &&
      (prevEntry.tags?.length || 0) === (nextEntry.tags?.length || 0) &&
      (prevEntry.tags || []).every((tag, i) => tag === (nextEntry.tags || [])[i]) &&
      (prevEntry.tag_ids?.length || 0) === (nextEntry.tag_ids?.length || 0) &&
      (prevEntry.tag_ids || []).every((id, i) => id === (nextEntry.tag_ids || [])[i]);

    // Only visible checkboxes render the numeric position (accessible label).
    const positionLabelChanged = nextShouldShow && prevProps.rowIndex !== nextProps.rowIndex;

    const previousEntriesEqual = (prevProps.previousEntries?.length ?? 0) === (nextProps.previousEntries?.length ?? 0) &&
      (prevProps.previousEntries ?? []).every((entry, index) => entry === nextProps.previousEntries?.[index]);
    const prevEntryEndEqual = prevProps.prevEntryEnd === nextProps.prevEntryEnd;
    const nextEntryStartEqual =
      prevProps.nextEntryStart === nextProps.nextEntryStart;
    const isPinnedEqual = prevProps.isPinned === nextProps.isPinned;
    const isNewlyLoadedEqual =
      prevProps.isNewlyLoaded === nextProps.isNewlyLoaded;
    const onSelectCellEqual = prevProps.onSelectCell === nextProps.onSelectCell;
    const onDescriptionSaveEqual =
      prevProps.onDescriptionSave === nextProps.onDescriptionSave;
    const onProjectChangeEqual =
      prevProps.onProjectChange === nextProps.onProjectChange;
    const onTagsChangeEqual = prevProps.onTagsChange === nextProps.onTagsChange;
    const onBulkEntryUpdateEqual =
      prevProps.onBulkEntryUpdate === nextProps.onBulkEntryUpdate;
    const onBulkEntryUpdateByRowIndexEqual =
      prevProps.onBulkEntryUpdateByRowIndex ===
      nextProps.onBulkEntryUpdateByRowIndex;
    const onTimeChangeEqual = prevProps.onTimeChange === nextProps.onTimeChange;
    const onDurationChangeEqual =
      prevProps.onDurationChange === nextProps.onDurationChange;
    const onDeleteEqual = prevProps.onDelete === nextProps.onDelete;
    const onStartEntryEqual = prevProps.onStartEntry === nextProps.onStartEntry;
    const projectsEqual = prevProps.projects === nextProps.projects;
    const availableTagsEqual =
      prevProps.availableTags === nextProps.availableTags;
    const onProjectCreatedEqual =
      prevProps.onProjectCreated === nextProps.onProjectCreated;
    const onTagCreatedEqual = prevProps.onTagCreated === nextProps.onTagCreated;
    const setIsEditingCellEqual =
      prevProps.setIsEditingCell === nextProps.setIsEditingCell;
    const setIsProjectSelectorOpenEqual =
      prevProps.setIsProjectSelectorOpen === nextProps.setIsProjectSelectorOpen;
    const setIsTagSelectorOpenEqual =
      prevProps.setIsTagSelectorOpen === nextProps.setIsTagSelectorOpen;
    const setIsActionsMenuOpenEqual =
      prevProps.setIsActionsMenuOpen === nextProps.setIsActionsMenuOpen;
    const setIsTimeEditorOpenEqual =
      prevProps.setIsTimeEditorOpen === nextProps.setIsTimeEditorOpen;
    const navigateToNextCellEqual =
      prevProps.navigateToNextCell === nextProps.navigateToNextCell;
    const navigateToPrevCellEqual =
      prevProps.navigateToPrevCell === nextProps.navigateToPrevCell;
    const navigateToAdjacentRowEqual =
      prevProps.navigateToAdjacentRow === nextProps.navigateToAdjacentRow;
    const syncStatusEqual = prevProps.syncStatus === nextProps.syncStatus;
    const onRetrySyncEqual = prevProps.onRetrySync === nextProps.onRetrySync;
    const isFullscreenEqual = prevProps.isFullscreen === nextProps.isFullscreen;
    const timeZoneEqual = prevProps.timeZone === nextProps.timeZone;
    const onCheckboxToggleEqual =
      prevProps.onCheckboxToggle === nextProps.onCheckboxToggle;

    const shouldNotRerender =
      entryEqual &&
      prevProps.mobileLayout === nextProps.mobileLayout &&
      !positionLabelChanged &&
      prevEntryEndEqual &&
      previousEntriesEqual &&
      nextEntryStartEqual &&
      isPinnedEqual &&
      isNewlyLoadedEqual &&
      onSelectCellEqual &&
      onDescriptionSaveEqual &&
      onProjectChangeEqual &&
      onTagsChangeEqual &&
      onBulkEntryUpdateEqual &&
      onBulkEntryUpdateByRowIndexEqual &&
      onTimeChangeEqual &&
      onDurationChangeEqual &&
      onDeleteEqual &&
      onStartEntryEqual &&
      projectsEqual &&
      availableTagsEqual &&
      onProjectCreatedEqual &&
      onTagCreatedEqual &&
      setIsEditingCellEqual &&
      setIsProjectSelectorOpenEqual &&
      setIsTagSelectorOpenEqual &&
      setIsActionsMenuOpenEqual &&
      setIsTimeEditorOpenEqual &&
      navigateToNextCellEqual &&
      navigateToPrevCellEqual &&
      navigateToAdjacentRowEqual &&
      syncStatusEqual &&
      onRetrySyncEqual &&
      isFullscreenEqual &&
      timeZoneEqual &&
      onCheckboxToggleEqual && prevProps.promptDescription === nextProps.promptDescription &&
      prevProps.mobileStartsLocked === nextProps.mobileStartsLocked;

    // Debug logging (only for rows 1-3)
    if (
      !shouldNotRerender &&
      prevProps.rowIndex >= 1 &&
      prevProps.rowIndex <= 3
    ) {
      const changedProps = [];
      if (!entryEqual) changedProps.push("entry");
      if (positionLabelChanged) changedProps.push("rowIndex");
      if (!prevEntryEndEqual) changedProps.push("prevEntryEnd");
      if (!nextEntryStartEqual) changedProps.push("nextEntryStart");
      if (!isPinnedEqual) changedProps.push("isPinned");
      if (!isNewlyLoadedEqual) changedProps.push("isNewlyLoaded");
      if (!onSelectCellEqual) changedProps.push("onSelectCell");
      if (!onDescriptionSaveEqual) changedProps.push("onDescriptionSave");
      if (!onProjectChangeEqual) changedProps.push("onProjectChange");
      if (!onTagsChangeEqual) changedProps.push("onTagsChange");
      if (!onBulkEntryUpdateEqual) changedProps.push("onBulkEntryUpdate");
      if (!onBulkEntryUpdateByRowIndexEqual)
        changedProps.push("onBulkEntryUpdateByRowIndex");
      if (!onTimeChangeEqual) changedProps.push("onTimeChange");
      if (!onDurationChangeEqual) changedProps.push("onDurationChange");
      if (!onDeleteEqual) changedProps.push("onDelete");
      if (!onStartEntryEqual) changedProps.push("onStartEntry");
      if (!projectsEqual) changedProps.push("projects");
      if (!availableTagsEqual) changedProps.push("availableTags");
      if (!onProjectCreatedEqual) changedProps.push("onProjectCreated");
      if (!onTagCreatedEqual) changedProps.push("onTagCreated");
      if (!setIsEditingCellEqual) changedProps.push("setIsEditingCell");
      if (!setIsProjectSelectorOpenEqual)
        changedProps.push("setIsProjectSelectorOpen");
      if (!setIsTagSelectorOpenEqual) changedProps.push("setIsTagSelectorOpen");
      if (!setIsActionsMenuOpenEqual) changedProps.push("setIsActionsMenuOpen");
      if (!setIsTimeEditorOpenEqual) changedProps.push("setIsTimeEditorOpen");
      if (!navigateToNextCellEqual) changedProps.push("navigateToNextCell");
      if (!navigateToPrevCellEqual) changedProps.push("navigateToPrevCell");
      if (!navigateToAdjacentRowEqual)
        changedProps.push("navigateToAdjacentRow");
      if (!syncStatusEqual) changedProps.push("syncStatus");
      if (!onRetrySyncEqual) changedProps.push("onRetrySync");
      if (!isFullscreenEqual) changedProps.push("isFullscreen");
      if (!timeZoneEqual) changedProps.push("timeZone");

      console.log(
        `[TableRow Memo] Row ${prevProps.rowIndex} changed props:`,
        changedProps
      );
    }

    return shouldNotRerender;
  }
);

function TimelineViewport({ specialMode, isFullscreen, ...props }: React.ComponentPropsWithRef<"div"> & {
  specialMode: boolean; isFullscreen: boolean;
}) {
  return (
      <div
        className={cn(
          "overflow-auto overscroll-y-contain",
          specialMode ? "space-y-3 md:space-y-4" : "space-y-2 md:space-y-6",
          isFullscreen
            ? "fixed inset-0 z-50 bg-background p-4 pb-[calc(7rem+env(safe-area-inset-bottom))] md:pb-4 fullscreen-mode"
            : "h-full min-h-0 flex-1 rounded-xl border-0 px-0 pb-[calc(7rem+env(safe-area-inset-bottom))] pt-0 md:h-[calc(100vh-8rem)] md:border md:p-6 md:pt-0"
        )}
        data-deeplog-timeline tabIndex={-1} aria-label="Time entries" {...props} />
  );
}

function TimelineCard({ isFullscreen, isTransitioning, children }: React.PropsWithChildren<{
  isFullscreen: boolean; isTransitioning?: boolean;
}>) {
  return (
          <div
            className={cn(
              "bg-card transition-opacity duration-500 rounded-lg",
              isFullscreen
                ? "overflow-x-auto"
                : "rounded-lg border border-border/60 shadow-sm overflow-hidden",
              isTransitioning && "opacity-30"
            )}
          >
            {children}
          </div>
  );
}

function TimelineToolbar({ ref, children }: React.ComponentPropsWithRef<"div">) {
  return <div ref={ref} data-deeplog-toolbar className="sticky top-0 z-20 mb-4 bg-background py-2 md:static md:z-auto md:py-0">{children}</div>;
}

function TimelineControls({ mobile, mobileSettings, ...props }: MemoizedDatePickerRowProps & {
  mobile: boolean; mobileSettings?: React.ReactNode;
}) {
  if (!mobile) return <MemoizedDatePickerRow {...props} />;
  return <div className="md:hidden grid grid-cols-[minmax(0,1fr)_auto] items-start gap-1.5">
    <MemoizedMobileDatePickerRow {...props} />
    <MemoizedMobileButtonsRow {...props} mobileSettings={mobileSettings} />
  </div>;
}

function TimelineCount({ count, searchMode, hasMore }: { count: number; searchMode: boolean; hasMore: boolean }) {
  return <div className={cn("flex justify-center items-center gap-4", searchMode && "hidden")}>
    <p className="text-sm text-muted-foreground">
      Showing {count} {searchMode ? "loaded matches" : "entries"}
      {hasMore && " (click to load more)"}
    </p>
  </div>;
}

function LoadOlderEntries({ specialMode, isLoadingMore, disabled, onClick }: {
  specialMode: boolean; isLoadingMore?: boolean; disabled?: boolean; onClick: () => void;
}) {
  const editable = useTrackerEditing();
  return <TableRow>
    <TableCell colSpan={editable ? 8 : 6} className="h-20 text-center">
      <div className="flex items-center justify-center my-4 mb-8">
        {isLoadingMore ? (
          <div className="flex items-center justify-center space-x-2">
            <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
            <span className="text-muted-foreground">
              Loading more entries...
            </span>
          </div>
        ) : (
          <Button
            variant={specialMode ? "ghost" : "outline"}
            onClick={onClick}
            disabled={disabled}
            className={cn("hover:bg-accent/60 border-border/60 hover:border-border transition-all duration-200", specialMode && "h-8 rounded-lg text-xs font-normal text-muted-foreground")}
          >
            Load more entries
          </Button>
        )}
      </div>
    </TableCell>
  </TableRow>;
}

function TimelineGrid({ children, ...header }: React.PropsWithChildren<MemoizedTableHeaderRowProps>) {
  return <Table className="md:table-auto table-fixed w-full">
    <TableHeader><MemoizedTableHeaderRow {...header} /></TableHeader>
    <TableBody><TimelineDraftProvider>{children}</TimelineDraftProvider></TableBody>
  </Table>;
}

type TrackerProps = { onFullscreenChange?: (isFullscreen: boolean) => void; mobileSettings?: React.ReactNode };
export type ViewerTimeline = {
  entries: TimeEntry[];
  projects: Project[];
  tags: Tag[];
  timeZone: string;
  date: DateRange;
  setDate: MemoizedDatePickerRowProps["setDate"];
  reset: () => void;
  loadMore: () => void;
  loading: boolean;
  error?: string;
};

export function TimeTrackerTable(props: (TrackerProps & { editable?: true }) |
  { editable: false; timeline: ViewerTimeline; onFullscreenChange: (fullscreen: boolean) => void }) {
  useTrackerFocusGuards(deepLogFrontendHost().viewport === "container");
  if (props.editable === false) return <TrackerEditing.Provider value={false}>
    <ViewerController {...props.timeline} onFullscreenChange={props.onFullscreenChange} />
  </TrackerEditing.Provider>;
  return <OwnerController {...props} />;
}

function OwnerController({
  onFullscreenChange,
  mobileSettings,
}: TrackerProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [searchOpen, setSearchOpen] = React.useState(searchParams.get("view") === "search");
  const [linked] = React.useState(() => deepLogFrontendHost().viewport === "container" ? null : readSearchLink(searchParams));
  const searchPageByEntry = React.useRef(new Map<string, number>());
  const firstSearchPage = React.useRef(linked?.page ?? 1);
  const [searchPage, setSearchPage] = React.useState(firstSearchPage.current);
  const [searchDate, setSearchDate] = React.useState<TimeEntryDateRange | undefined>(() => linked ? {
    from: parse(linked.search.from, "yyyy-MM-dd", new Date()),
    to: parse(linked.search.to, "yyyy-MM-dd", new Date()),
  } : undefined);
  const [recalledSearch, setRecalledSearch] = React.useState<EntrySearch | null>(null);
  const [appliedSearch, setAppliedSearch] = React.useState<EntrySearch | null>(linked?.search ?? null);
  const allowSearchRecall = React.useRef(!linked);
  React.useEffect(() => {
    if (deepLogFrontendHost().viewport === "container" || (searchOpen && !appliedSearch)) return;
    if (!appliedSearch && new URLSearchParams(window.location.search).get("view") !== "search") return;
    const href = searchLink(window.location.href, appliedSearch, searchPage);
    if (href !== window.location.href) window.history.replaceState(null, "", href);
  }, [searchOpen, appliedSearch, searchPage]);
  const searchMode = searchOpen && appliedSearch !== null;
  const contextId = /^[1-9]\d{0,15}$/.test(searchParams.get("context") ?? "") ? searchParams.get("context") : null;
  const specialMode = searchMode || !!contextId;
  const [searchTotal, setSearchTotal] = React.useState<number | null>(null);
  const searchTotalRef = React.useRef<number | null>(null);
  const [searchReady, setSearchReady] = React.useState(false);
  const [searchNeedsRefresh, setSearchNeedsRefresh] = React.useState(false);
  const [searchBulkOpen, setSearchBulkOpen] = React.useState(false);
  const [multiSelectMenuOpen, setMultiSelectMenuOpen] = React.useState(false);
  const [bulkHistoryOpen, setBulkHistoryOpen] = React.useState(false);
  const [bulkAccount, setBulkAccount] = React.useState("");
  const bulkStoreRef = React.useRef<BulkTransactions | null>(null);
  const stageBulkRef = React.useRef<(changes: SearchEntryEdit[]) => boolean>(() => false);
  const [contextScrollEnabled, setContextScrollEnabled] = React.useState(false);
  const [hasNewerContext, setHasNewerContext] = React.useState(false);
  const entryView = React.useMemo(() => ({ search: searchMode }), [searchMode]);
  const [contextBusy, setContextBusy] = React.useState(false);
  const contextBusyRef = React.useRef(false);
  const specialInitializedRef = React.useRef(false);
  const { pinnedEntries, pinEntry, unpinEntry, isPinned } = usePinnedEntries();
  const encryption = useEncryptionContext();
  useLocalRecentTimers(bulkAccount, !encryption.isE2EEEnabled || encryption.isUnlocked, entry => {
    if (!encryption.isE2EEEnabled || !entry.description.match(/^[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/)) return entry;
    const key = encryption.getSessionKey();
    if (!key) throw new Error("Unlock descriptions before accumulating suggestions.");
    return { ...entry, description: decryptDescription(entry.description, key, entry.id) };
  });
  const descriptionDrafts = useDescriptionDrafts();
  const descriptionDraftsRef = React.useRef(descriptionDrafts); descriptionDraftsRef.current = descriptionDrafts;
  const saveDraftRef = React.useRef(descriptionDrafts?.save);
  saveDraftRef.current = descriptionDrafts?.save;
  const descriptionBasesRef = React.useRef(new Map<number, string>());
  const { timeZone, setProfileTimeZone } = useTimezonePreference();

  // Decrypt pinned entries for display
  const decryptedPinnedEntries = React.useMemo(() => {
    if (!encryption.isE2EEEnabled || !encryption.isUnlocked) {
      return pinnedEntries;
    }

    const sessionKey = encryption.getSessionKey();
    if (!sessionKey) {
      return pinnedEntries;
    }

    return pinnedEntries.map((entry) => {
      // Check if description looks encrypted (format: IV:AuthTag:Ciphertext)
      const looksEncrypted =
        entry.description &&
        entry.description.includes(":") &&
        entry.description.split(":").length === 3;
      const entryId = parseInt(entry.id, 10);

      if (looksEncrypted) {
        try {
          const decryptedDescription = decryptDescription(
            entry.description,
            sessionKey,
            entryId
          );
          return { ...entry, description: decryptedDescription };
        } catch (error) {
          console.error(
            `[E2EE] Failed to decrypt pinned entry ${entry.id}:`,
            error
          );
          return entry;
        }
      }
      return entry;
    });
  }, [pinnedEntries, encryption]);

  const [pinDialogOpen, setPinDialogOpen] = React.useState(false);
  const [pinError, setPinError] = React.useState<string>("");

  // Use state but with inline display style to avoid layout thrashing
  const [showPinnedEntries, setShowPinnedEntries] = React.useState(false);
  const showPinnedEntriesRef = React.useRef(false);

  // Update both state and ref
  const setShowPinnedEntriesValue = React.useCallback((value: boolean) => {
    showPinnedEntriesRef.current = value;
    setShowPinnedEntries(value);
  }, []);

  const [isFullscreen, setIsFullscreen] = React.useState(false);
  const [isTransitioning, setIsTransitioning] = React.useState(false);

  React.useEffect(() => {
    onFullscreenChange?.(isFullscreen);
  }, [isFullscreen, onFullscreenChange]);

  const handleFullscreenToggle = React.useCallback(() => {
    setIsTransitioning(true);
    // Brief delay to show animation
    setTimeout(() => {
      setIsFullscreen((prev) => !prev);
      // End transition after columns have reorganized
      setTimeout(() => {
        setIsTransitioning(false);
      }, 600);
    }, 0);
  }, []);

  const getInitialDateRange = (): TimeEntryDateRange => {
    // Try to read from URL query params first
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const urlDateRange = getDateRangeFromSearchParams(params, timeZone);
      if (urlDateRange) return urlDateRange;
    }

    // Fall back to default range
    return getDefaultDateRange(timeZone);
  };

  const [date, setDate] = React.useState<TimeEntryDateRange | undefined>(
    getInitialDateRange
  );
  const [isRollingDateRange, setIsRollingDateRange] = React.useState(() => {
    if (typeof window === "undefined") return true;
    const params = new URLSearchParams(window.location.search);
    return getDateRangeFromSearchParams(params, timeZone) === null;
  });

  const handleDateChange = React.useCallback(
    (nextDate: DateRange | undefined) => {
      if (bulkStoreRef.current?.hasUnsettled()) { toast.info("Finish or undo pending bulk edits before changing the range."); return; }
      setIsRollingDateRange(false);
      setDate(nextDate);
    },
    []
  );

  const exactTimeRange = React.useMemo(
    () => date?.fromValue && date.toValue
      ? parseTimeEntryRange(date.fromValue, date.toValue, timeZone)
      : null,
    [date?.fromValue, date?.toValue, timeZone]
  );

  const exactRangeLabel = React.useMemo(
    () => exactTimeRange ? formatTimeEntryRangeLabel(exactTimeRange, timeZone) : undefined,
    [exactTimeRange, timeZone]
  );
  const exactRangeTitle = exactTimeRange ? `${date?.fromValue} → ${date?.toValue}` : undefined;

  const fallbackTimelineTitle = React.useMemo(() => {
    if (exactTimeRange) {
      return `timeline - ${formatDateTimeInTimeZone(exactTimeRange.start, timeZone, { seconds: true })} to ${formatDateTimeInTimeZone(exactTimeRange.endExclusive, timeZone, { seconds: true })}`;
    }
    const now = new Date();
    const fallbackFrom = startOfDay(subDays(now, 7));
    const fallbackTo = endOfDay(now);
    const fromDate = date?.from ?? fallbackFrom;
    const toDate = date?.to ?? fromDate ?? fallbackTo;

    return `timeline - ${format(fromDate, "yyyy-MM-dd")} to ${format(
      toDate,
      "yyyy-MM-dd"
    )}`;
  }, [date?.from, date?.to, exactTimeRange, timeZone]);
  const pinnedSelectionTitle = "deeplog - New Pinned Timer Selection";

  // Watch for URL changes and update date range accordingly
  React.useEffect(() => {
    if (bulkStoreRef.current?.hasUnsettled()) return;
    const urlDateRange = getDateRangeFromSearchParams(searchParams, timeZone);

    if (!urlDateRange) {
      // A URL without a complete valid range is the rolling view. Keeping
      // that mode separate prevents the default dates from being written
      // straight back into the URL and frozen there.
      setIsRollingDateRange(true);
      const nextDate = getDefaultDateRange(timeZone);
      setDate((currentDate) =>
        dateRangesMatch(currentDate, nextDate) ? currentDate : nextDate
      );
    } else {
      setIsRollingDateRange(false);
      // Router refreshes can provide a new searchParams object for the same
      // dates. Keep the existing range so the date-change fetch does not
      // unmount row editors and discard their unsaved text.
      setDate((currentDate) =>
        dateRangesMatch(currentDate, urlDateRange) ? currentDate : urlDateRange
      );
    }
  }, [searchParams, timeZone]);

  // Keep the default range rolling while the page remains open. React state
  // does not otherwise change when the selected timezone crosses midnight.
  React.useEffect(() => {
    if (!isRollingDateRange || specialMode) return;

    let midnightTimer: ReturnType<typeof setTimeout>;

    const refreshRollingRange = () => {
      if (bulkStoreRef.current?.hasUnsettled()) return;
      const nextDate = getDefaultDateRange(timeZone);
      setDate((currentDate) =>
        dateRangesMatch(currentDate, nextDate) ? currentDate : nextDate
      );
    };

    const scheduleNextMidnight = () => {
      const now = new Date();
      const tomorrow = addCalendarDays(
        formatDateInTimeZone(now, timeZone),
        1
      );
      const nextMidnight = wallTimeToUtc(
        tomorrow,
        "00:00:00",
        timeZone,
        "earlier"
      );
      const delay = nextMidnight
        ? Math.max(1000, nextMidnight.getTime() - now.getTime() + 1000)
        : 60_000;

      midnightTimer = setTimeout(() => {
        refreshRollingRange();
        scheduleNextMidnight();
      }, delay);
    };

    refreshRollingRange();
    scheduleNextMidnight();

    return () => clearTimeout(midnightTimer);
  }, [isRollingDateRange, timeZone, specialMode]);

  const timelineTransitionContext = React.useRef<Partial<TimelineDiagnosticContext>>({});
  const [timeEntries, setTimeEntries, timeEntriesRef, captureRollback] = useOptimisticEntries<TimeEntry>((previous, next) => {
    const from = date?.fromValue ?? (date?.from ? format(date.from, "yyyy-MM-dd") : undefined);
    const to = date?.toValue ?? (date?.to ? format(date.to, "yyyy-MM-dd") : undefined);
    const range = from && to ? parseTimeEntryRange(from, to, timeZone) : null;
    recordTimelineTransition(previous, next, {
      source: "local", from, to, timeZone, rolling: isRollingDateRange,
      rangeStart: range?.start.getTime(), rangeEnd: range?.endExclusive.getTime(),
      ...timelineTransitionContext.current,
    });
  });
  const protectRollback = React.useCallback((ids: number[], undo: () => void) => captureRollback(ids, undo, enforceSingleRunningTimeEntry), [captureRollback]);
  const bulk = useBulkTransactions({
    account: bulkAccount, reviewing: bulkHistoryOpen || searchBulkOpen || multiSelectMenuOpen,
    current: () => timeEntriesRef.current,
    applied: (row, remote) => {
      beginClientMutation();
      const previous = timeEntriesRef.current;
      const deleted = row.delete && !remote;
      const patch: BulkPatch = { ...(remote ?? row.patch) };
      if (remote?.project_id !== undefined) {
        const project = projectsRef.current.find(project => project.id === remote.project_id);
        patch.project_name = remote.project_id === null ? "" : project?.name ?? "Project";
        patch.project_color = project?.color ?? "#6b7280";
      }
      if (remote?.tag_ids) patch.tags = remote.tag_ids.map(id => availableTagsRef.current.find(tag => tag.id === Number(id))?.name ?? `Tag_${id}`);
      if (patch.description !== undefined) descriptionBasesRef.current.set(row.id, patch.description);
      setTimeEntries(entries => deleted ? entries.filter(entry => entry.id !== row.id) : entries.map(entry => entry.id === row.id ? { ...entry, ...patch } : entry));
      if (deleted) {
        const next = timeEntriesRef.current;
        setSelectedRows(current => {
          const ids = new Set([...current].map(index => previous[index]?.id));
          return new Set(next.flatMap((entry, index) => ids.has(entry.id) ? [index] : []));
        });
        setSelectedCell(current => {
          if (!current) return null;
          const index = next.findIndex(entry => entry.id === previous[current.rowIndex]?.id);
          return index >= 0 ? { ...current, rowIndex: index } : null;
        });
      }
    },
  });
  bulkStoreRef.current = bulk.store;
  const refreshTimingRef = React.useRef<RefreshTiming | null>(null);
  React.useLayoutEffect(() => {
    const timing = refreshTimingRef.current;
    if (timing?.ready) {
      refreshTimingRef.current = null;
      finishRefreshAfterPaint(timing);
    }
  });
  React.useEffect(() => () => {
    if (refreshTimingRef.current) reportRefreshTiming(refreshTimingRef.current, "aborted");
  }, []);
  React.useEffect(() => {
    const onSynced = (event: Event) => {
      const { id, description } = (event as CustomEvent<{ id: number; description: string }>).detail;
      recordSyncDiagnostic({ event: "ui.sync-acknowledgement", entryId: id,
        texts: { previousBaseline: descriptionBasesRef.current.get(id), rowBefore: timeEntriesRef.current.find(e => e.id === id)?.description, acknowledged: description } });
      if(!timeEntriesRef.current.find(entry=>entry.id===id)?.recoverySaving)descriptionBasesRef.current.set(id, description);
      setTimeEntries(current => {
        const next = current.map(entry => entry.id === id && !entry.recoverySaving ? { ...entry, description } : entry);
        timeEntriesRef.current = next;
        return next;
      });
    };
    window.addEventListener("deeplog-description-synced", onSynced);
    return () => window.removeEventListener("deeplog-description-synced", onSynced);
  }, [ setTimeEntries, timeEntriesRef]);

  // Cache decrypted entries by ID to survive array reordering
  const decryptedEntriesById = React.useRef<
    Map<number, { entry: TimeEntry; hash: string }>
  >(new Map());

  const recoveryAccount=React.useRef(bulkAccount);recoveryAccount.current=bulkAccount;
  // Decrypt entries when E2EE is enabled and unlocked
  const getCurrentEntries = React.useCallback(() => {
    const timeEntries = bulk.store.overlay(timeEntriesRef.current).map(entry => {
      if (entry.bulkLocked) return entry;
      const description = descriptionDrafts?.getDescription(entry.id, entry.description) ?? entry.description;
      return description === entry.description ? entry : { ...entry, description };
    });
    if (!encryption.isE2EEEnabled || !encryption.isUnlocked) {
      return timeEntries;
    }

    const sessionKey = encryption.getSessionKey();
    if (!sessionKey) {
      return timeEntries;
    }

    // Create a hash of relevant properties to detect changes
    const createHash = (entry: TimeEntry) =>
      `${entry.id}:${entry.description}:${entry.start}:${entry.stop}:${entry.duration}:${entry.project_id}:${entry.syncStatus}:${entry.recoverySaving}:${entry.bulkLocked}:${entry.bulkPendingDelete}:${JSON.stringify(entry.tags)}:${JSON.stringify(entry.tag_ids)}`;

    // Map entries, reusing cached decrypted versions when possible
    const newDecryptedEntries = timeEntries.map((entry) => {
      const hash = createHash(entry);
      const cached = decryptedEntriesById.current.get(entry.id);

      // If we have a cached version with the same hash, reuse it
      if (cached && cached.hash === hash) {
        return cached.entry;
      }

      // Entry changed or is new, decrypt if needed
      const looksEncrypted =
        entry.description?.includes(":") &&
        entry.description?.split(":").length === 3;

      let decryptedEntry = entry;
      if (looksEncrypted) {
        try {
          const decryptedDescription = decryptDescription(
            entry.description,
            sessionKey,
            entry.id
          );
          decryptedEntry = { ...entry, description: decryptedDescription };
        } catch {
          // Not actually encrypted or wrong key, return as-is
          decryptedEntry = entry;
        }
      }

      // Cache the decrypted entry with its hash
      decryptedEntriesById.current.set(entry.id, {
        entry: decryptedEntry,
        hash,
      });
      return decryptedEntry;
    });

    // Clean up cache for entries that no longer exist
    const currentIds = new Set(timeEntries.map((e) => e.id));
    for (const cachedId of decryptedEntriesById.current.keys()) {
      if (!currentIds.has(cachedId)) {
        decryptedEntriesById.current.delete(cachedId);
      }
    }

    return newDecryptedEntries;
  }, [encryption, descriptionDrafts, timeEntriesRef, bulk.store]);
  // The snapshot ref changes synchronously; the published state invalidates this render cache.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const decryptedEntries = React.useMemo(() => getCurrentEntries(), [timeEntries, getCurrentEntries, bulk.batches]);

  const [projects, setProjects] = React.useState<Project[]>([]);
  const projectsRef = React.useRef<Project[]>([]);
  const [availableTags, setAvailableTags] = React.useState<Tag[]>([]);
  const availableTagsRef = React.useRef<Tag[]>([]);
  const [loading, setLoading] = React.useState(false);
  const currentPageRef = React.useRef(0);
  const [hasMore, setHasMore] = React.useState(true);
  const [selectedCell, setSelectedCell] = React.useState<SelectedCell>(null);
  const submitNavigationHistoryRef = React.useRef<
    Array<{
      origin: NonNullable<SelectedCell>;
      target: NonNullable<SelectedCell>;
      toastId: string | number | null;
    }>
  >([]);
  const isRowActivationCell = React.useCallback((cellIndex: number) => {
    return cellIndex >= 1 && cellIndex <= 5;
  }, []);

  const getRowActivationTitle = React.useCallback((entry: TimeEntry) => {
    const projectName = entry.project_name?.trim() || "No Project";
    const descriptionSnippet =
      entry.description
        ?.trim()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 10)
        .join(" ") || "No description";

    return `${projectName} - ${descriptionSnippet}`;
  }, []);

  const activeRowTitle = React.useMemo(() => {
    if (!selectedCell || !isRowActivationCell(selectedCell.cellIndex)) {
      return null;
    }

    const activeEntry = decryptedEntries[selectedCell.rowIndex];
    if (!activeEntry) {
      return null;
    }

    return getRowActivationTitle(activeEntry);
  }, [
    selectedCell,
    decryptedEntries,
    isRowActivationCell,
    getRowActivationTitle,
  ]);

  // Support non-contiguous multi-select using a Set of row indices
  const [selectedRows, setSelectedRows] = React.useState<Set<number>>(
    new Set()
  );
  const selectedRowsRef = React.useRef(selectedRows);
  // Keep stable entry identities for actions. Row indexes are presentation
  // details and can change when pagination or optimistic updates mutate the
  // array.
  const selectedEntryIdsRef = React.useRef<Set<number>>(new Set());
  const selectedCellEntryIdRef = React.useRef<number | null>(null);

  // Keep ref in sync with state
  React.useEffect(() => {
    selectedRowsRef.current = selectedRows;
    selectedEntryIdsRef.current = new Set(
      Array.from(selectedRows)
        .map((rowIndex) => decryptedEntries[rowIndex]?.id)
        .filter((entryId): entryId is number => entryId !== undefined)
    );
    // Selection identity should only be recaptured when the user changes the
    // selection, not when the entry array is paginated or reordered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRows]);

  React.useEffect(() => {
    selectedCellEntryIdRef.current = selectedCell
      ? decryptedEntries[selectedCell.rowIndex]?.id ?? null
      : null;
    // Preserve the selected entry across entry-array changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCell]);

  const getSelectedEntries = React.useCallback(() => {
    const decryptedEntries = getCurrentEntries();
    const selectedIds = selectedEntryIdsRef.current;

    // The fallback covers an action fired in the same event turn as a
    // selection update, before the synchronization effect has run.
    if (selectedIds.size === 0 && selectedRows.size > 0) {
      return Array.from(selectedRows)
        .map((rowIndex) => decryptedEntries[rowIndex])
        .filter((entry): entry is TimeEntry => entry !== undefined);
    }

    return decryptedEntries.filter((entry) => selectedIds.has(entry.id));
  }, [selectedRows, getCurrentEntries]);

  const getSelectedCellEntry = React.useCallback(() => {
    const decryptedEntries = getCurrentEntries();
    const selectedEntryId = selectedCellEntryIdRef.current;
    if (selectedEntryId !== null) {
      const selectedEntry = decryptedEntries.find(
        (entry) => entry.id === selectedEntryId
      );
      if (selectedEntry) return selectedEntry;
    }

    return selectedCell
      ? decryptedEntries[selectedCell.rowIndex] ?? null
      : null;
  }, [selectedCell, getCurrentEntries]);

  // Hover state for showing checkboxes
  const [hoveredRowIndex, setHoveredRowIndex] = React.useState<number | null>(
    null
  );

  // Clear hover state when rows are selected (checkboxes are now always visible)
  React.useEffect(() => {
    if (selectedRows.size > 0) {
      setHoveredRowIndex(null);
    }
  }, [selectedRows.size]);

  // Track last selection direction for toggle behavior
  const lastSelectionDirectionRef = React.useRef<"up" | "down" | null>(null);
  const pendingCreateEntryIdsRef = React.useRef(new Map<number,string>());
  const deletedEntryIdsRef = React.useRef(new Set<number>());
  const pendingEntryToastControllersRef = React.useRef<
    Map<number, { submit: () => boolean; cancel: () => boolean }>
  >(new Map());
  const pendingEntryToastFactoriesRef = React.useRef<
    Map<number, (force?: boolean) => void>
  >(new Map());
  const pendingEntryMutationsRef = React.useRef<
    Map<
      number,
      {
        message: string;
        undoAction: () => void;
        relatedEntryIds: Set<number>;
        operations: Map<
          string,
          { apiCall: () => Promise<void>; onCommit?: () => void }
        >;
      }
    >
  >(new Map());
  const pendingCreateCommitCallbacksRef = React.useRef<
    Map<number, Set<() => void>>
  >(new Map());
  const activeEditorEntryIdsRef = React.useRef(createRowEditorState());
  const justClosedDescriptionEntryIdRef = React.useRef<number | null>(null);
  const projectSelectorOpenersRef = React.useRef(
    new Map<number, () => void>()
  );

  const registerProjectSelector = React.useCallback(
    (entryId: number, open: () => void) => {
      projectSelectorOpenersRef.current.set(entryId, open);

      return () => {
        if (projectSelectorOpenersRef.current.get(entryId) === open) {
          projectSelectorOpenersRef.current.delete(entryId);
        }
      };
    },
    []
  );

  const openProject = React.useCallback((entryId: number) => {
    projectSelectorOpenersRef.current.get(entryId)?.();
  }, []);

  const lastErrorToastRef = React.useRef<number>(0);

  const [isEditingCell, setIsEditingCell] = React.useState(false);
  const [isProjectSelectorOpen, setIsProjectSelectorOpen] =
    React.useState(false);
  const [isTagSelectorOpen, setIsTagSelectorOpen] = React.useState(false);
  const [isActionsMenuOpen, setIsActionsMenuOpen] = React.useState(false);
  const [isTimeEditorOpen, setIsTimeEditorOpen] = React.useState(false);
  const isAnyRowEditorActive =
    isEditingCell || isProjectSelectorOpen || isTagSelectorOpen || isTimeEditorOpen;

  const publishActiveEditorState = React.useCallback(() => {
    const activeEditors = activeEditorEntryIdsRef.current;
    setIsEditingCell(activeEditors.description.size > 0 || activeEditors.duration.size > 0);
    setIsProjectSelectorOpen(activeEditors.project.size > 0);
    setIsTagSelectorOpen(activeEditors.tags.size > 0);
    setIsTimeEditorOpen(activeEditors.time.size > 0);
  }, []);

  const clearRowEditorRegistrations = React.useCallback(() => {
    const affectedEntryIds = new Set<number>();

    Object.values(activeEditorEntryIdsRef.current).forEach((entryIds) => {
      entryIds.forEach((_instances, entryId) => affectedEntryIds.add(entryId));
      entryIds.clear();
    });
    publishActiveEditorState();
    recordToastDiagnostic({ event: "editor.clear", count: affectedEntryIds.size });

    // Clearing a real editor must preserve the normal delayed-commit flow.
    // Orphaned registrations simply have no matching factory and are ignored.
    affectedEntryIds.forEach((entryId) => {
      pendingEntryToastFactoriesRef.current.get(entryId)?.();
    });
  }, [publishActiveEditorState]);

  const handleRowEditorStateChange = React.useCallback(
    (
      entryId: number,
      editorType: keyof typeof activeEditorEntryIdsRef.current,
      open: boolean,
      instanceId?: string
    ) => {
      const transition = updateRowEditorState(
        activeEditorEntryIdsRef.current, entryId, editorType, open, instanceId
      );
      if (!transition) return;
      recordToastDiagnostic({ event: "editor.report", entryId, editor: editorType, open,
        changed: !!transition, active: Object.values(activeEditorEntryIdsRef.current).some(ids => ids.has(entryId)),
        pending: pendingEntryToastFactoriesRef.current.has(entryId) });

      publishActiveEditorState();
      transition.replacedEntryIds.forEach((replacedEntryId) => {
        pendingEntryToastFactoriesRef.current.get(replacedEntryId)?.();
      });

      if (open) {
        const controllers = pendingEntryToastControllersRef.current;
        if (controllers.get(entryId)?.cancel()) controllers.delete(entryId);
      } else if (!transition.entryHasOpenEditor) {
        pendingEntryToastFactoriesRef.current.get(entryId)?.();
      }
    },
    [publishActiveEditorState]
  );

  const handleDescriptionOrDurationEditorChange = React.useCallback(
    (entryId: number, open: boolean, editorType: "description" | "duration" = "description", instanceId?: string) => {
      const wasOpen = activeEditorEntryIdsRef.current[editorType].has(entryId);
      handleRowEditorStateChange(entryId, editorType, open, instanceId);
      if (editorType !== "description") return;
      const isOpen = activeEditorEntryIdsRef.current.description.has(entryId);

      if (isOpen && !wasOpen) {
        const entry = timeEntriesRef.current.find(e => e.id === entryId);
        if (entry) {
          recordSyncDiagnostic({ event: "editor.baseline-captured", entryId,
            texts: { previousBaseline: descriptionBasesRef.current.get(entryId), rowDescription: entry.description || "" } });
          descriptionBasesRef.current.set(entryId, entry.description || "");
        }
      }
      if (isOpen) {
        justClosedDescriptionEntryIdRef.current = null;
      } else if (wasOpen) {
        justClosedDescriptionEntryIdRef.current = entryId;
      }
    },
    [handleRowEditorStateChange, timeEntriesRef]
  );
  const handleProjectEditorChange = React.useCallback(
    (entryId: number, open: boolean, instanceId?: string) =>
      handleRowEditorStateChange(entryId, "project", open, instanceId),
    [handleRowEditorStateChange]
  );
  const handleTagEditorChange = React.useCallback(
    (entryId: number, open: boolean, instanceId?: string) =>
      handleRowEditorStateChange(entryId, "tags", open, instanceId),
    [handleRowEditorStateChange]
  );
  const handleTimeEditorChange = React.useCallback(
    (entryId: number, open: boolean, instanceId?: string) =>
      handleRowEditorStateChange(entryId, "time", open, instanceId),
    [handleRowEditorStateChange]
  );

  React.useEffect(() => {
    if (typeof document !== "undefined") {
      const settingsOpen =
        document.documentElement.getAttribute("data-settings-open") === "true";
      const settingsTitle = document.documentElement.getAttribute(
        "data-settings-title"
      );

      if (settingsOpen) {
        document.title = settingsTitle || "deeplog - Settings";
      } else if (showPinnedEntries) {
        document.title = pinnedSelectionTitle;
      } else if (isAnyRowEditorActive && activeRowTitle) {
        document.title = activeRowTitle;
      } else {
        document.title = fallbackTimelineTitle;
      }
    }
  }, [
    showPinnedEntries,
    pinnedSelectionTitle,
    isAnyRowEditorActive,
    activeRowTitle,
    fallbackTimelineTitle,
  ]);

  const [isLoadingMore, setIsLoadingMore] = React.useState(false);
  const [newlyLoadedEntries, setNewlyLoadedEntries] = React.useState<
    Set<number>
  >(new Set());
  const tableRef = React.useRef<HTMLDivElement>(null);

  // Clicking anywhere other than the contents of a live row editor closes
  // the parent-side editor lock. Normal editor handlers still save/cancel the
  // visible control; this additionally provides a way out of stale state.
  React.useEffect(() => {
    const handleOutsideRowEditorPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('[data-row-editor-content="true"]')) return;

      clearRowEditorRegistrations();
    };

    document.addEventListener("mousedown", handleOutsideRowEditorPointerDown);
    return () => {
      document.removeEventListener(
        "mousedown",
        handleOutsideRowEditorPointerDown
      );
    };
  }, [clearRowEditorRegistrations]);
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false);
  const deleteDialogOpenRef = React.useRef(false);
  const [entryToDelete, setEntryToDelete] = React.useState<TimeEntry | null>(
    null
  );
  const [deleteMultipleDialogOpen, setDeleteMultipleDialogOpen] =
    React.useState(false);
  const [entriesToDelete, setEntriesToDelete] = React.useState<TimeEntry[]>([]);
  const [addTagDialogOpen, setAddTagDialogOpen] = React.useState(false);
  const [entriesToTag, setEntriesToTag] = React.useState<TimeEntry[]>([]);
  const [setProjectDialogOpen, setSetProjectDialogOpen] = React.useState(false);
  const [entriesToSetProject, setEntriesToSetProject] = React.useState<
    TimeEntry[]
  >([]);
  const [combineMultipleDialogOpen, setCombineMultipleDialogOpen] =
    React.useState(false);
  const [entriesToCombineMultiple, setEntriesToCombineMultiple] =
    React.useState<TimeEntry[]>([]);
  const [isReverseCombine, setIsReverseCombine] = React.useState(false);
  // Only the first render of the new segment should open the composer.
  const [descriptionPrompt, setDescriptionPrompt] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (descriptionPrompt !== null) setDescriptionPrompt(null);
  }, [descriptionPrompt]);

  const [splitDialogOpen, setSplitDialogOpen] = React.useState(false);
  const splitDialogOpenRef = React.useRef(false);
  const [entryToSplit, setEntryToSplit] = React.useState<TimeEntry | null>(
    null
  );
  const [combineDialogOpen, setCombineDialogOpen] = React.useState(false);
  const combineDialogOpenRef = React.useRef(false);
  const [entryToCombine, setEntryToCombine] = React.useState<TimeEntry | null>(
    null
  );
  const [isReverseCombineSingle, setIsReverseCombineSingle] = React.useState(false);
  const [syncStatus, setSyncStatus] = React.useState<
    "synced" | "syncing" | "error" | "session_expired" | "offline"
  >("synced");
  const [lastSyncTime, setLastSyncTime] = React.useState<Date | undefined>();
  const [entrySyncStatus, setEntrySyncStatus] = React.useState<
    Map<number, SyncStatus>
  >(new Map());
  const [entryAiSummaryStatus, setEntryAiSummaryStatus] = React.useState<
    Map<number, AiSummaryStatus>
  >(new Map());
  const entrySyncStatusRef = React.useRef<Map<number, SyncStatus>>(new Map());
  const entryRetryFunctions = React.useRef<Map<number, () => Promise<void>>>(
    new Map()
  );

  // Sync queue manager for handling operations on temp IDs
  const syncQueueRef = React.useRef<SyncQueueManager>(new SyncQueueManager());
  const locateRow = useRowLocation(decryptedEntries, syncQueueRef.current);
  const activeSyncAbortControllerRef = React.useRef<AbortController | null>(
    null
  );
  const clientMutationGenerationRef = React.useRef(0);
  const trackingReconcileBarrier = React.useRef(false);
  const [nativeTracking, setNativeTracking] = React.useState(false);
  React.useEffect(() => {
    const saved = () => { if (browserTrackingBackend() === "deeplog" || nativeTracking) { clientMutationGenerationRef.current++; trackingReconcileBarrier.current = true; } };
    window.addEventListener("deeplog-tracking-saved", saved);
    return () => window.removeEventListener("deeplog-tracking-saved", saved);
  }, [nativeTracking]);
  const trackingRevisionRef = React.useRef<string | null>(null);
  const nativePaginationCursorRef = React.useRef<{ start: string; id: number } | null>(null);
  const deferredTrackingChanges = React.useRef(new Map<number, TimeEntry | null>());
  const hasMoreRef = React.useRef(hasMore); hasMoreRef.current = hasMore;

  const protectedEntryIdsRef = React.useRef(new Map<number, number>());
  const startRequestChainRef = React.useRef<Promise<void>>(Promise.resolve());
  const lastStartTempIdRef = React.useRef(0);

  const beginClientMutation = React.useCallback(() => {
    clientMutationGenerationRef.current += 1;

    const activeSync = activeSyncAbortControllerRef.current;
    if (activeSync) {
      activeSyncAbortControllerRef.current = null;
      activeSync.abort();
      setSyncStatus("synced");
      setLoading(false);
      setIsLoadingMore(false);
    }
  }, []);

  const protectEntryTransition = React.useCallback((entryIds: number[]) => {
    beginClientMutation();
    const ids = protectedEntryIdsRef.current;
    for (const id of entryIds) ids.set(id, (ids.get(id) ?? 0) + 1);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      // A refresh started during the write can still contain pre-transition data.
      // Invalidate it before releasing protection for the affected rows.
      beginClientMutation();
      for (const id of entryIds) {
        const remaining = (ids.get(id) ?? 1) - 1;
        if (remaining) ids.set(id, remaining);
        else ids.delete(id);
      }
    };
  }, [beginClientMutation]);

  // Keep ref in sync with state
  React.useEffect(() => {
    entrySyncStatusRef.current = entrySyncStatus;
  }, [entrySyncStatus]);
  useSaveStatusDiagnostics(entrySyncStatus);

  React.useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if ([...entrySyncStatusRef.current.values()].some(status => status === "pending" || status === "syncing" || status === "error")) {
        event.preventDefault(); event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const entryMutationVersionsRef = React.useRef(new Map<number, number>());
  const recoveryChoicesInFlight=React.useRef(0);
  const releaseDeviceProtection = React.useCallback((id:number) => {
    beginClientMutation();clearSaveFeedback(id);
    entryMutationVersionsRef.current.set(id,(entryMutationVersionsRef.current.get(id)??0)+1);
    entryRetryFunctions.current.delete(id);
    setEntrySyncStatus(previous=>{const next=new Map(previous);next.delete(id);entrySyncStatusRef.current=next;return next;});
    if(id<0)setTimeEntries(previous=>previous.filter(entry=>entry.id!==id));
    if(recoveryChoicesInFlight.current===0)window.dispatchEvent(new Event("deeplog-protection-resolved"));
  },[beginClientMutation,setTimeEntries]);

  const deviceProtections = useDeviceProtections(descriptionDrafts?.account ?? "", timeEntries, entrySyncStatus, (entry) => {
    if (!encryption.isE2EEEnabled || isEncryptedDescription(entry.description)) return entry.description;
    const key = encryption.getSessionKey();
    if (!key || !encryption.isUnlocked) throw new Error("Unlock encryption to save this pending version.");
    const prior=localProtections(`${browserTrackingBackend()}:${descriptionDrafts?.account}`).find(
      row=>row.entryId===entry.id && row.writer===syncWriter() && row.state==="active" && !row.queuedWrite);
    const wire=prior?.value?.description;
    if(wire && isEncryptedDescription(wire) && decryptDescription(wire,key,entry.id)===entry.description)return wire;
    return encryptDescription(entry.description,key,entry.id);
  },releaseDeviceProtection,id=>syncQueueRef.current.hasPendingOperations(id),id=>pendingCreateEntryIdsRef.current.get(id));

  const { cancelSplitPreview } = deviceProtections;
  const previewTimerRecovery=(row:ProtectedVersion,at:string,choice:"local"|"saved"="local")=>{
    const account=bulkAccount,value=row.value!;
    const before=timeEntriesRef.current;
    const previous=before.find(entry=>entry.id===row.entryId);
    const project=projectsRef.current.find(project=>project.id===value.project_id);
    const preview:RecoveryPreview={at,stopCurrent:choice!=="saved",entry:{...recoveredEntry(value,previous),project_name:project?.name??"No Project",project_color:project?.color??"#6b7280",tags:value.tag_ids.map(id=>availableTagsRef.current.find(tag=>tag.id===id)?.name??"Unknown tag")}};
    const next=previewRecovery(before,[preview]);
    const affected=new Set([row.entryId,...(choice!=="saved"&&!value.stop?before.filter(entry=>!entry.stop&&Date.parse(entry.start)<=Date.parse(at)).map(entry=>entry.id):[])]);
    const originals=before.filter(entry=>affected.has(entry.id));
    const proposals=next.filter(entry=>affected.has(entry.id));
    const owners=new Map([...affected].map(id=>{const version=(entryMutationVersionsRef.current.get(id)??0)+1;entryMutationVersionsRef.current.set(id,version);return [id,version];}));
    const release=protectEntryTransition([...affected]);
    const finish=(status:"pending"|"syncing"|"error"|null)=>setEntrySyncStatus(previous=>{
      const result=new Map(previous);
      for(const [id,version] of owners)if(entryMutationVersionsRef.current.get(id)===version){if(status)result.set(id,status);else result.delete(id);}
      entrySyncStatusRef.current=result;return result;
    });
    const previousDescriptionBase=descriptionBasesRef.current.get(row.entryId);
    descriptionBasesRef.current.set(row.entryId,value.description);
    clearSaveFeedback(row.entryId);setTimeEntries(next);
    setEntrySyncStatus(previous=>{const result=new Map(previous);for(const id of affected)result.set(id,"pending");entrySyncStatusRef.current=result;return result;});
    recoveryChoicesInFlight.current++;let disposed=false;
    return {dispose:()=>{if(!disposed){disposed=true;recoveryChoicesInFlight.current--; }},acknowledgeDescription:(before:EntryVersion|null,confirmed:EntryVersion)=>before&&recoveryAccount.current===account?descriptionDrafts?.acknowledgeEntryDescription?.(confirmed.id,before.description,confirmed.description):undefined,start:()=>{if(recoveryAccount.current===account)finish("syncing");},rollback:()=>{
      if(recoveryAccount.current===account){
        if(descriptionBasesRef.current.get(row.entryId)===value.description){if(previousDescriptionBase===undefined)descriptionBasesRef.current.delete(row.entryId);else descriptionBasesRef.current.set(row.entryId,previousDescriptionBase);}
        setTimeEntries(entries=>settleRecovery(entries,originals,proposals,null));finish(null);}
      release();
    },commit:async(confirmed:EntryVersion|null,stopped:EntryVersion|null)=>{
      if(recoveryAccount.current!==account){release();return;}
      if(!confirmed){setTimeEntries(entries=>settleRecovery(entries,[],proposals,[]));finish(null);release();return;}
      const updates=[confirmed,...(stopped?[stopped]:[])].map(value=>{
        const old=proposals.find(entry=>entry.id===value.id||entry.id===row.entryId&&value.id===confirmed.id);
        const project=projectsRef.current.find(project=>project.id===value.project_id);
        return {...recoveredEntry(value,old),...(value.id===confirmed.id&&value.id!==row.entryId?{tempId:row.entryId}:{}),project_name:project?.name??"No Project",project_color:project?.color??"#6b7280",tags:value.tag_ids.map(id=>availableTagsRef.current.find(tag=>tag.id===id)?.name??"Unknown tag")};
      });
      setTimeEntries(entries=>settleRecovery(entries,originals,proposals,updates));
      descriptionBasesRef.current.set(confirmed.id,confirmed.description);
      if(row.entryId<0&&confirmed.id!==row.entryId){
        syncQueueRef.current.registerIdMapping(row.entryId,confirmed.id);
        remapRowEditorEntry(activeEditorEntryIdsRef.current,row.entryId,confirmed.id);
        encryption.swapEncryptedEntryId(row.entryId,confirmed.id);
        const results=await syncQueueRef.current.flushOperations(row.entryId,confirmed.id);
        setEntrySyncStatus(previous=>{const result=new Map(previous);result.delete(row.entryId);if(results.some(result=>!result.success))result.set(confirmed.id,"error");entrySyncStatusRef.current=result;return result;});
      }
      finish(null);release();
    }};
  };

  // Toast duration - read from localStorage (default 4000ms)
  const toastDuration = React.useMemo(() => {
    if (typeof window !== "undefined") {
      const saved = localStorage.getItem("toast_duration");
      return saved ? parseInt(saved, 10) : 4000;
    }
    return 4000;
  }, []);


  const showUpdateToast = React.useCallback(
    (
      message: string,
      entryId: number,
      undoAction: () => void,
      apiCall: () => Promise<void>,
      onCommit?: () => void,
      onFailure?: () => void,
      relatedEntryIds: number[] = [],
      kind: "edit" | "start" | "stop" | "delete" = "edit",
      reverse?: () => Promise<void>
    ) => {
      // Wait for the previous create, but never acknowledge its unsaved
      // draft or replace its retry callback when this separate start saves.
      const followsLocal = kind === "start" && browserTrackingBackend() === "toggl" &&
        relatedEntryIds.some(id => id < 0 && id !== CURRENT_TIMER_RESOURCE && id !== entryId);
      const ids = [...new Set([entryId, ...relatedEntryIds])].filter(id =>
        id !== CURRENT_TIMER_RESOURCE && (!followsLocal || id === entryId || id > 0));
      const undoOwned = protectRollback(ids, undoAction);
      const accountToken = localStorage.getItem("toggl_session_token");
      const backend = browserTrackingBackend();
      const canUndo = () => ids.every(id => entryMutationVersionsRef.current.get(id) === owned.get(id))
        && localStorage.getItem("toggl_session_token") === accountToken && browserTrackingBackend() === backend;
      const owned = new Map(ids.map(id => {
        const version = (entryMutationVersionsRef.current.get(id) ?? 0) + 1;
        entryMutationVersionsRef.current.set(id, version);
        return [id, version];
      }));
      const setStatus = (status: "pending" | "syncing" | "synced" | "error" | null, only?: string) => {
        setEntrySyncStatus(previous => {
          const next = new Map(previous);
          for (const id of ids) {
            if (entryMutationVersionsRef.current.get(id) !== owned.get(id) || only && next.get(id) !== only) continue;
            if (status === null) next.delete(id); else next.set(id, status);
          }
          entrySyncStatusRef.current = next;
          return next;
        });
      };
      // Store the retry function for this entry
      const existingRetry = entryRetryFunctions.current.get(entryId);
      if (existingRetry) {
      }
      const retry = async () => {
        setStatus("syncing");
        try {
          await entryMutations.run(ids, apiCall);
          onCommit?.(); setStatus("synced");
          for (const id of ids) if (entryRetryFunctions.current.get(id) === retry) entryRetryFunctions.current.delete(id);
        } catch (error) { setStatus("error"); throw error; }
      };
      for (const id of ids) entryRetryFunctions.current.set(id, retry);

      let toastDismissed = false;
      const state = { apiCallStarted: false };
      const submitNow = () => {
        recordToastDiagnostic({ event: "toast.submit", entryId, toastId,
          reason: toastDismissed || state.apiCallStarted ? "too-late" : "ready" });
        if (toastDismissed || state.apiCallStarted) return true;
        clearTimeout(timeoutId);
        void operation.run().catch(() => {});
        return true;
      };
      const toastId: string | number | undefined = toast(reverse ? message + " · Undo available" : message === "Deletion pending" ? "Deletion pending · Undo available" : "Changes pending · Undo available", {
        action: {
          label: "Undo (⌘Z)",
          onClick: () => {
            if (reverse) {
              if (toastDismissed) return;
              toastDismissed = true;
              clearTimeout(timeoutId);
              if (!canUndo()) { toast.info("A newer change superseded this Undo."); return; }
              // Reserve immediately so a second action cannot overtake Undo.
              // Wait for the original acknowledgement and its permanent ID.
              void entryMutations.run([entryId, ...relatedEntryIds], async () => {
                await operation.completion;
                if (!canUndo()) throw new Error("A newer change superseded this Undo.");
                setStatus("syncing");
                await reverse();
                setStatus(null);
              }).catch(error => {
                setStatus("error");
                toast.error(error instanceof Error ? error.message : "Undo failed. Refresh to check the timer.");
              });
              return;
            }
            const cancelled = operation.cancel();
            recordToastDiagnostic({ event: "toast.undo", entryId, toastId, reason: cancelled ? "cancelled" : "too-late" });
            if (!cancelled) return;
            toastDismissed = true;
            // Clear retry function since user is undoing
            for (const id of ids) if (entryRetryFunctions.current.get(id) === retry) entryRetryFunctions.current.delete(id);
            setStatus(null, "pending");
            undoOwned();
            for (const id of ids) clearSaveFeedback(id);
          },
        },
        duration: Infinity, // Keep toast until API completes
        submitAction: reverse ? undefined : submitNow,
      });

      recordToastDiagnostic({ event: "toast.created", entryId, toastId });

      // Use setTimeout instead of onAutoClose to ensure it runs regardless of tab visibility
      const submitOperation = async () => {
        if (toastDismissed && !reverse) {
          return;
        }

        // Once dispatched, only a compensating write can undo this operation.
        state.apiCallStarted = true;
        if (!reverse && toastId !== undefined) markToastSaving(toastId, message === "Deletion pending" ? "Deleting entry…" : "Saving changes…");
        recordToastDiagnostic({ event: "mutation.started", entryId, toastId });

        // Mark as syncing
        setStatus("syncing");

        try {
          await apiCall();
          recordToastDiagnostic({ event: "mutation.succeeded", entryId, toastId });

          // Usage ranking is part of the mutation transaction. Only publish
          // it after the server accepts the change, and never if Undo was
          // pressed while the request was in flight.
          if (!toastDismissed) {
            onCommit?.();
          }

          // Mark as synced and clear retry function
          setStatus("synced");
          for (const id of ids) if (entryRetryFunctions.current.get(id) === retry) entryRetryFunctions.current.delete(id);

          // Immediate saves keep their independent Undo window.
          if (!reverse && toastId !== undefined) {
            toast.dismiss(toastId);
          }

          // Clear synced status after 2 seconds
          setTimeout(() => {
            setStatus(null, "synced");
          }, 2000);
        } catch (error) {
          recordToastDiagnostic({ event: "mutation.failed", entryId, toastId });
          console.error("API call failed:", error);
          const errorMessage =
            error instanceof Error && error.message
              ? error.message
              : "Failed to update entry. Please try again.";

          // Mark as error - DON'T revert the UI, let user see the error and retry
          setStatus("error");

          // Dismiss the update toast and show error toast
          if (toastId !== undefined) {
            toast.dismiss(toastId);
          }
          if (!(error instanceof TogglRateLimitError)) toast.error(errorMessage);
          // Retain the optimistic edit and its retry, but stop dependent writes.
          throw error;
        }
      };

      const operation = entryMutations.reserve([entryId, ...relatedEntryIds], submitOperation, undefined, {
        kind, ...(kind === "start" ? { creates: [entryId], requires: [] } : {}), rebaseAfterRejection: followsLocal || (browserTrackingBackend() === "deeplog" && (kind === "start" || kind === "stop")),
        onRejected: (error, dependency) => {
          if (!dependency) return;
          if (isDefinitiveRejection(error)) { undoOwned(); setStatus(null); for (const id of ids) clearSaveFeedback(id); }
          else setStatus("error");
        },
      });
      void operation.completion.catch((error) => {
        if (error instanceof EntryDependencyError) { if (toastId !== undefined) toast.dismiss(toastId); toast.info("The earlier change did not save. The dependent action was not sent."); return; }
        onFailure?.();
        if (toastId !== undefined) toast.dismiss(toastId);
        setStatus("error");
      });
      const timeoutId = setTimeout(reverse ? () => {
        if (toastId !== undefined) toast.dismiss(toastId);
      } : submitNow, toastDuration);
      if (reverse) submitNow();
      const cancel = () => {
        const cancelled = !toastDismissed && !state.apiCallStarted && operation.cancel();
        recordToastDiagnostic({ event: "toast.cancel", entryId, toastId, reason: cancelled ? "cancelled" : "too-late" });
        if (!cancelled) return false;
        toastDismissed = true;
        clearTimeout(timeoutId);
        if (toastId !== undefined) {
          toast.dismiss(toastId);
        }
        return true;
      };
      return { submit: submitNow, cancel };
    },
    [toastDuration, protectRollback]
  );

  const startingTimers = React.useRef(new Set<number>());
  const queueEntryMutation = React.useCallback(
    (
      message: string,
      entryId: number,
      undoAction: () => void,
      apiCall: () => Promise<void>,
      onCommit?: () => void,
      operationKey: string = message,
      relatedEntryIds: number[] = [],
      reverse?: () => Promise<void>
    ) => {
      setSearchNeedsRefresh(true);
      if (reverse && isMobileTrackingLayout()) {
        const resources = [...relatedEntryIds];
        if (!resources.includes(CURRENT_TIMER_RESOURCE) &&
            timeEntriesRef.current.some(row => row.id === entryId && !row.stop))
          resources.push(CURRENT_TIMER_RESOURCE);
        if (operationKey === "create") startingTimers.current.add(entryId);
        const save = operationKey !== "create" ? apiCall : async () => {
          try { await apiCall(); } finally { startingTimers.current.delete(entryId); }
        };
        showUpdateToast(message, entryId, undoAction, save, onCommit, undefined, resources,
          operationKey === "create" ? "start" : operationKey === "stop" ? "stop" : "edit", reverse);
        return;
      }
      queueMicrotask(()=>publishSaveFeedback({entryId,phase:"queued",message:"Your edit is kept. Waiting for the Undo window before saving…"}));
      let transaction = pendingEntryMutationsRef.current.get(entryId);

      if (!transaction) {
        transaction = {
          message,
          undoAction,
          relatedEntryIds: new Set(),
          operations: new Map(),
        };
        pendingEntryMutationsRef.current.set(entryId, transaction);
      }

      // Preserve the first undo snapshot, but continuously replace each kind
      // of edit with its latest operation. Different fields accumulate in the
      // same entry transaction; repeated edits to one field are coalesced.
      transaction.message = message;
      for (const id of relatedEntryIds) transaction.relatedEntryIds.add(id);
      if ([entryId,...relatedEntryIds].some(id=>timeEntriesRef.current.some(entry=>entry.id===id&&!entry.stop))) transaction.relatedEntryIds.add(CURRENT_TIMER_RESOURCE);
      // Keep distinct desktop time edits separate while coalescing repeated edits.
      transaction.operations.set(operationKey === "time" ? message : operationKey, { apiCall, onCommit });
      recordToastDiagnostic({ event: "mutation.queue", entryId, count: transaction.operations.size });

      // The optimistic row is intentionally ahead of Toggl until the quiet
      // period expires, so expose that state immediately and keep it visible
      // while the toast is paused or re-armed.
      const affected = [entryId, ...transaction.relatedEntryIds].filter(id=>id!==CURRENT_TIMER_RESOURCE);
      for (const id of affected) entryMutationVersionsRef.current.set(id, (entryMutationVersionsRef.current.get(id) ?? 0) + 1);
      const pendingStatuses = new Map(entrySyncStatusRef.current);
      for (const id of affected) pendingStatuses.set(id, "pending");
      entrySyncStatusRef.current = pendingStatuses;
      queueMicrotask(() => setEntrySyncStatus(previous => {
        const next = new Map(previous);
        for (const id of affected) if (entrySyncStatusRef.current.get(id) === "pending") next.set(id, "pending");
        return next;
      }));

      const armToast = (force = false) => {
        const currentTransaction = pendingEntryMutationsRef.current.get(entryId);
        if (!currentTransaction) {
          recordToastDiagnostic({ event: "toast.arm", entryId, reason: "no-transaction" });
          return;
        }

        const entryHasOpenEditor = Object.values(
          activeEditorEntryIdsRef.current
        ).some((entryIds) => entryIds.has(entryId));
        recordToastDiagnostic({ event: "toast.arm", entryId, active: entryHasOpenEditor,
          reason: entryHasOpenEditor ? "active-editor" : "ready" });
        if (entryHasOpenEditor && !force) return;

        // A submitted operation may still be waiting for its predecessor.
        // It owns this transaction until it snapshots the accumulated edits.
        const previous = pendingEntryToastControllersRef.current.get(entryId);
        if (previous && !previous.cancel()) return;

        const clearTransaction = () => {
          if (
            pendingEntryMutationsRef.current.get(entryId) === currentTransaction
          ) {
            pendingEntryMutationsRef.current.delete(entryId);
            pendingEntryToastControllersRef.current.delete(entryId);
            pendingEntryToastFactoriesRef.current.delete(entryId);
          }
        };

        const controller = entryMutations.withoutPreparation(() => showUpdateToast(
          currentTransaction.message,
          entryId,
          () => {
            clearTransaction();
            currentTransaction.undoAction();
          },
          async () => {
            // Freeze the final accumulated operations at the moment the quiet
            // period expires. Any later edit starts a new transaction.
            const operations = Array.from(
              currentTransaction.operations.values()
            );
            clearTransaction();

            for (const operation of operations) {
              await operation.apiCall();
              operation.onCommit?.();
            }
          },
          undefined,
          undefined,
          [...currentTransaction.relatedEntryIds],
          operationKey === "create" ? "start" : operationKey === "stop" ? "stop" : "edit"
        ));

        pendingEntryToastControllersRef.current.set(entryId, controller);
      };

      pendingEntryToastFactoriesRef.current.set(entryId, armToast);
      armToast();
    },
    [showUpdateToast,timeEntriesRef]
  );

  React.useEffect(() => entryMutations.prepareWith(ids => {
    for (const id of ids) {
      if (pendingEntryMutationsRef.current.has(id) && !pendingEntryToastControllersRef.current.has(id)) pendingEntryToastFactoriesRef.current.get(id)?.(true);
    }
  }), []);

  // Reusable helper to fold edits into an unsubmitted create transaction or
  // queue them until an older create request finishes resolving its real ID.
  const handleUpdateWithQueue = React.useCallback(
    <T extends Record<string, unknown>>(
      entryId: number,
      updates: T,
      operationType: OperationType,
      optimisticUpdate: (entry: TimeEntry) => Partial<TimeEntry>,
      apiCall: (realId: number, sessionToken: string) => Promise<Response>
    ): boolean => {
      if (bulkStoreRef.current?.isLocked(entryId)) { toast.info("Review or undo the pending bulk edit before editing this entry."); return true; }
      const syncQueue = syncQueueRef.current;
      const isTempId = syncQueue.isTempId(entryId);

      // A live start already owns a queue slot. Give time edits and stops
      // their own Undo and resolve the permanent ID after the start finishes.
      if (isTempId && startingTimers.current.has(entryId) &&
          ["UPDATE_TIME", "UPDATE_DURATION", "STOP"].includes(operationType)) return false;
      if (isTempId && pendingCreateEntryIdsRef.current.has(entryId)) {
        // The entry has not been POSTed yet. Fold this mutation directly into
        // the local creation draft so the eventual POST contains the latest
        // state and no follow-up PATCH needs to be queued.
        setTimeEntries((currentEntries) => {
          const updatedEntries = currentEntries.map((entry) =>
            entry.id === entryId
              ? {
                  ...entry,
                  ...optimisticUpdate(entry),
                  syncStatus: "pending" as SyncStatus,
                }
              : entry
          );
          return updatedEntries;
        });
        setEntrySyncStatus((prev) => new Map(prev).set(entryId, "pending"));
        pendingEntryToastFactoriesRef.current.get(entryId)?.();
        return true;
      }

      if (isTempId) {
        entryMutationVersionsRef.current.set(entryId,(entryMutationVersionsRef.current.get(entryId)??0)+1);
        // Apply optimistic update
        setTimeEntries((currentEntries) =>
          currentEntries.map((entry) =>
            entry.id === entryId
              ? {
                  ...entry,
                  ...optimisticUpdate(entry),
                  syncStatus: "pending" as SyncStatus,
                }
              : entry
          )
        );

        // Queue the operation
        const sessionToken = localStorage.getItem("toggl_session_token");
        const operation: QueuedOperation = {
          type: operationType,
          tempId: entryId,
          payload: updates,
          retryCount: 0,
          timestamp: Date.now(),
          execute: async (realId: number) => {
            // The temporary-ID queue already executes these in order. Do not
            // re-enter the shared queue: a combine may be waiting for this flush.
            const response = await apiCall(realId, sessionToken || "");

            if (!response.ok) {
              console.error("Entry save rejected", {status:response.status});
              throw saveResponseError(response);
            }

            return response.json();
          },
        };

        syncQueue.queueOperation(operation);
        // Editing a split child commits the split before flushing this edit.
        entryMutations.commit([entryId]);
        setEntrySyncStatus((prev) => new Map(prev).set(entryId, "pending"));

        toast("Update queued", {
          description: "Changes will sync once entry is created",
          duration: 2000,
        });

        return true; // Indicates operation was queued
      }

      return false; // Indicates should continue with normal flow
    },
    [ setTimeEntries]
  );

  const handleDescriptionSave = React.useCallback(
    (entryId: number) => (newDescription: string, notify = false, undoDescription?: string) => {
      if (timeEntriesRef.current.find(entry => entry.id === entryId)?.description !== newDescription) setSearchNeedsRefresh(true);
      // Try to queue if temp ID
      const wasQueued = handleUpdateWithQueue(
        entryId,
        { description: newDescription },
        "UPDATE_DESCRIPTION",
        () => ({ description: newDescription }),
        (realId, sessionToken) => {
          // Encrypt description if E2EE is enabled and unlocked
          let finalDescription = newDescription;
          if (encryption.isE2EEEnabled && encryption.isUnlocked) {
            const sessionKey = encryption.getSessionKey();
            if (sessionKey) {
              try {
                finalDescription = encryptDescription(
                  newDescription,
                  sessionKey,
                  realId
                );
                encryption.markEntryEncrypted(realId);
              } catch (error) {
                console.error("[E2EE] Failed to encrypt description:", error);
              }
            }
          }

          return apiFetch(`/api/time-entries/${realId}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "x-toggl-session-token": sessionToken,
            },
            body: JSON.stringify({ description: finalDescription }),
          });
        }
      );

      if (wasQueued) return;

      const entry = timeEntriesRef.current.find(e => e.id === entryId);
      recordToastDiagnostic({ event: "description.submit", entryId, notify });
      recordSyncDiagnostic({ event: "ui.description-submit", entryId, fields: { notify, entryFound: !!entry },
        texts: { storedBaseline: descriptionBasesRef.current.get(entryId), rowDescription: entry?.description, submitted: newDescription } });
      if (entry) void saveDraftRef.current?.(entryId, descriptionBasesRef.current.get(entryId) ?? entry.description ?? "", newDescription, notify, undoDescription, entry.start);
    },
    [handleUpdateWithQueue, encryption, timeEntriesRef]
  );

  const handleProjectChange = React.useCallback(
    (entryId: number) => (newProject: string) => {
      // Try to queue if temp ID
      const wasQueued = handleUpdateWithQueue(
        entryId,
        { project_name: newProject },
        "UPDATE_PROJECT",
        () => {
          const selectedProject = projectsRef.current.find(
            (p) => p.name === newProject
          );
          const newProjectColor =
            newProject === "No Project" || newProject === ""
              ? "#6b7280"
              : selectedProject?.color || "#6b7280";
          return {
            project_id: selectedProject?.id ?? null,
            project_name: newProject || "No Project",
            project_color: newProjectColor,
          };
        },
        (realId, sessionToken) =>
          apiFetch(`/api/time-entries/${realId}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "x-toggl-session-token": sessionToken,
            },
            body: JSON.stringify(projectSelection(newProject, projectsRef.current)),
          })
      );

      if (wasQueued) return;

      // Original logic for real IDs
      setTimeEntries((currentEntries) => {
        const originalEntries = [...currentEntries];

        // Find the project color for optimistic update using ref for up-to-date data
        const selectedProject = projectsRef.current.find(
          (p) => p.name === newProject
        );
        const newProjectColor =
          newProject === "No Project" || newProject === ""
            ? "#6b7280"
            : selectedProject?.color || "#6b7280";

        // Create updated entries
        const updatedEntries = currentEntries.map((entry) =>
          entry.id === entryId
            ? {
                ...entry,
                project_id: selectedProject?.id ?? null,
                project_name: newProject || "No Project",
                project_color: newProjectColor,
              }
            : entry
        );

        queueEntryMutation(
          "Project updated.",
          entryId,
          () => setTimeEntries(originalEntries),
          async () => {
            const sessionToken = localStorage.getItem("toggl_session_token");
            const response = await apiFetch(`/api/time-entries/${entryId}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-toggl-session-token": sessionToken || "",
              },
              body: JSON.stringify(projectSelection(newProject, projectsRef.current)),
            });

            if (!response.ok) { throw saveResponseError(response); }

            await response.json();
          }
        );

        return updatedEntries;
      });
    },
    [queueEntryMutation, handleUpdateWithQueue, setTimeEntries]
  );

  const handleTagsChange = React.useCallback(
    (entryId: number) => (newTags: string[]) => {
      // Convert tag names to tag IDs for API payload using ref for up-to-date data
      const tagIds = newTags
        .map((tagName) => {
          const tag = availableTagsRef.current.find((t) => t.name === tagName);
          return tag ? tag.id : null;
        })
        .filter((id): id is number => id !== null);

      // Try to queue if temp ID
      const wasQueued = handleUpdateWithQueue(
        entryId,
        { tag_ids: tagIds },
        "UPDATE_TAGS",
        () => ({ tags: newTags }),
        (realId, sessionToken) =>
          apiFetch(`/api/time-entries/${realId}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "x-toggl-session-token": sessionToken,
            },
            body: JSON.stringify({ tag_ids: tagIds }),
          })
      );

      if (wasQueued) return;

      // Original logic for real IDs
      setTimeEntries((currentEntries) => {
        const originalEntries = [...currentEntries];

        // Create updated entries
        const updatedEntries = currentEntries.map((entry) =>
          entry.id === entryId
            ? {
                ...entry,
                tags: newTags,
              }
            : entry
        );

        queueEntryMutation(
          "Tags updated.",
          entryId,
          () => setTimeEntries(originalEntries),
          async () => {
            const sessionToken = localStorage.getItem("toggl_session_token");
            const response = await apiFetch(`/api/time-entries/${entryId}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-toggl-session-token": sessionToken || "",
              },
              body: JSON.stringify({ tag_ids: tagIds }),
            });

            if (!response.ok) { throw saveResponseError(response); }
          }
        );

        return updatedEntries;
      });
    },
    [queueEntryMutation, handleUpdateWithQueue, setTimeEntries]
  );

  const handleTagCreated = React.useCallback((newTag: Tag) => {
    // Update ref immediately for synchronous access
    if (!availableTagsRef.current.find((t) => t.id === newTag.id)) {
      availableTagsRef.current = [...availableTagsRef.current, newTag];
    }

    // Also update state for UI
    setAvailableTags((current) => {
      if (current.find((t) => t.id === newTag.id)) {
        return current;
      }
      return [...current, newTag];
    });
  }, []);

  const handleProjectCreated = React.useCallback((newProject: Project) => {
    // Update ref immediately for synchronous access
    if (!projectsRef.current.find((p) => p.id === newProject.id)) {
      projectsRef.current = [...projectsRef.current, newProject];
    }

    // Also update state for UI
    setProjects((current) => {
      if (current.find((p) => p.id === newProject.id)) {
        return current;
      }
      return [...current, newProject];
    });
  }, []);

  const handleBulkEntryUpdate = React.useCallback(
    (entryId: number) =>
      (
        updates: {
          description?: string;
          projectName?: string;
          tags?: string[];
        },
        onCommit?: () => void
      ) => {
        if (bulkStoreRef.current?.isLocked(entryId)) { toast.info("Review or undo the pending bulk edit first."); return; }
        let hasCommitted = false;
        const commitOnce = () => {
          if (hasCommitted) return;
          hasCommitted = true;
          onCommit?.();
        };

        if (entryId > 0 && updates.description !== undefined) {
          handleDescriptionSave(entryId)(updates.description);
          updates = { ...updates, description: undefined };
        }
        // Encrypt description if E2EE is enabled
        let finalDescription = updates.description;
        if (
          finalDescription !== undefined &&
          encryption.isE2EEEnabled &&
          encryption.isUnlocked
        ) {
          const sessionKey = encryption.getSessionKey();
          if (sessionKey) {
            try {
              finalDescription = encryptDescription(
                finalDescription,
                sessionKey,
                entryId
              );
              encryption.markEntryEncrypted(entryId);
            } catch (error) {
              console.error(
                "[E2EE] Failed to encrypt description in bulk update:",
                error
              );
            }
          }
        }

        // Check if this is a temp ID
        const syncQueue = syncQueueRef.current;
        const isTempId = syncQueue.isTempId(entryId);

        if (isTempId) {
          // Still apply optimistic update to UI
          setTimeEntries((currentEntries) => {
            const entry = currentEntries.find((e) => e.id === entryId);
            if (!entry) return currentEntries;

            // Find project ID if project name provided
            let projectId = entry.project_id;
            let projectName = entry.project_name;
            let projectColor = entry.project_color;

            if (updates.projectName !== undefined) {
              if (
                updates.projectName === "" ||
                updates.projectName === "No Project"
              ) {
                projectId = null;
                projectName = "";
                projectColor = "#6b7280";
              } else {
                const project = projects.find(
                  (p) => p.name === updates.projectName
                );
                if (project) {
                  projectId = project.id;
                  projectName = project.name;
                  projectColor = project.color;
                }
              }
            }

            const updatedEntries = currentEntries.map((e) =>
              e.id === entryId
                ? {
                    ...e,
                    description:
                      finalDescription !== undefined
                        ? finalDescription
                        : e.description,
                    project_id: projectId,
                    project_name: projectName,
                    project_color: projectColor,
                    tags: updates.tags !== undefined ? updates.tags : e.tags,
                    syncStatus: "pending" as SyncStatus,
                }
                : e
            );
            return updatedEntries;
          });

          if (pendingCreateEntryIdsRef.current.has(entryId)) {
            if (onCommit) {
              const callbacks =
                pendingCreateCommitCallbacksRef.current.get(entryId) ??
                new Set<() => void>();
              callbacks.add(commitOnce);
              pendingCreateCommitCallbacksRef.current.set(entryId, callbacks);
            }
            setEntrySyncStatus((prev) =>
              new Map(prev).set(entryId, "pending")
            );
            return;
          }

          // Queue the operation
          const operation: QueuedOperation = {
            type: "UPDATE_BULK",
            tempId: entryId,
            payload: { ...updates, description: finalDescription },
            retryCount: 0,
            timestamp: Date.now(),
            execute: async (realId: number) => {
              const sessionToken = localStorage.getItem("toggl_session_token");
              const payload: Record<string, string | number | number[] | null> =
                {};

              if (finalDescription !== undefined) {
                payload.description = finalDescription;
              }
              if (updates.projectName !== undefined) {
                payload.project_name = updates.projectName;
              }
              if (updates.tags !== undefined) {
                const tagIds = updates.tags
                  .map(
                    (tagName) =>
                      availableTagsRef.current.find((t) => t.name === tagName)
                        ?.id
                  )
                  .filter((id): id is number => id !== null);
                payload.tag_ids = tagIds;
              }

              const response = await apiFetch(`/api/time-entries/${realId}`, {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  "x-toggl-session-token": sessionToken || "",
                },
                body: JSON.stringify(payload),
              });

              if (!response.ok) {
                console.error("Entry save rejected", {status:response.status});
                throw saveResponseError(response);
              }

              const result = await response.json();
              commitOnce();
              return result;
            },
          };

          syncQueue.queueOperation(operation);

          // Update sync status
          setEntrySyncStatus((prev) => new Map(prev).set(entryId, "pending"));

          toast("Update queued", {
            description: "Changes will sync once entry is created",
            duration: 2000,
          });

          return;
        }

        // Original logic for real IDs
        setTimeEntries((currentEntries) => {
          const originalEntries = [...currentEntries];
          const entry = currentEntries.find((e) => e.id === entryId);
          if (!entry) return currentEntries;

          // Find project ID if project name provided
          let projectId = entry.project_id;
          let projectName = entry.project_name;
          let projectColor = entry.project_color;

          if (updates.projectName !== undefined) {
            if (
              updates.projectName === "" ||
              updates.projectName === "No Project"
            ) {
              projectId = null;
              projectName = "";
              projectColor = "#6b7280";
            } else {
              const project = projects.find(
                (p) => p.name === updates.projectName
              );
              if (project) {
                projectId = project.id;
                projectName = project.name;
                projectColor = project.color;
              }
            }
          }

          // Create updated entries
          const updatedEntries = currentEntries.map((e) =>
            e.id === entryId
              ? {
                  ...e,
                  description:
                    finalDescription !== undefined
                      ? finalDescription
                      : e.description,
                  project_id: projectId,
                  project_name: projectName,
                  project_color: projectColor,
                  tags: updates.tags !== undefined ? updates.tags : e.tags,
                }
              : e
          );

          queueEntryMutation(
            "Entry updated.",
            entryId,
            () => setTimeEntries(originalEntries),
            async () => {
              const sessionToken = localStorage.getItem("toggl_session_token");
              const payload: Record<string, string | number | number[] | null> =
                {};

              if (finalDescription !== undefined) {
                payload.description = finalDescription;
              }
              if (updates.projectName !== undefined) {
                payload.project_name = updates.projectName;
              }
              if (updates.tags !== undefined) {
                // Convert tag names to IDs
                const tagIds = updates.tags
                  .map(
                    (tagName) =>
                      availableTags.find((t) => t.name === tagName)?.id
                  )
                  .filter((id): id is number => id !== null);
                payload.tag_ids = tagIds;
              }

              const response = await apiFetch(`/api/time-entries/${entryId}`, {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  "x-toggl-session-token": sessionToken || "",
                },
                body: JSON.stringify(payload),
              });

              if (!response.ok) {
                console.error("Entry save rejected", {status:response.status});
                throw saveResponseError(response);
              }

              await response.json();
            },
            commitOnce
          );

          return updatedEntries;
        });
      },
    [queueEntryMutation, projects, availableTags, encryption, handleDescriptionSave, setTimeEntries]
  );

  // Helper to handle bulk update resolving temp ID to real ID (avoids closure issues)
  const handleBulkEntryUpdateByRowIndex = React.useCallback(
    (capturedId: number) =>
      (
        updates: {
          description?: string;
          projectName?: string;
          tags?: string[];
        },
        onCommit?: () => void
      ) => {
        // Find the entry - it might still have the temp ID or it might have been updated to real ID
        let currentEntry = timeEntriesRef.current.find(
          (e) => e.id === capturedId
        );

        if (currentEntry) {
        }

        // If not found by ID, try finding by tempId field (ID might have changed)
        if (!currentEntry) {
          currentEntry = timeEntriesRef.current.find(
            (e) => e.tempId === capturedId
          );
          if (currentEntry) {
          }
        }

        if (!currentEntry) {
          console.error(
            `[handleBulkEntryUpdateByRowIndex] ❌ No entry found with ID or tempId ${capturedId}`
          );
          return;
        }

        // Call the actual bulk update with the CURRENT entry ID
        handleBulkEntryUpdate(currentEntry.id)(updates, onCommit);
      },
    [handleBulkEntryUpdate, timeEntriesRef]
  );

  // Unified helper for force push updates (handles all overlap scenarios)
  const reverseTimes = React.useCallback((before: TimeEntry[], after: TimeEntry[], ids: number[], onUndo?: () => void) => {
    const token = localStorage.getItem("toggl_session_token") || "";
    return async () => {
      const rows = (entries: TimeEntry[]) => entries.filter(row => ids.includes(row.id)).map(row => ({
        id: syncQueueRef.current.getRealId(row.id) ?? row.id, start: row.start, stop: row.stop || null,
      }));
      const original = rows(before);
      await undoTimes(original, rows(after), token);
      setTimeEntries(current => {
        const originals = before.map(row => ({ ...row, id: syncQueueRef.current.getRealId(row.id) ?? row.id }));
        return restoreEntryTimes(current, originals, original.map(row => row.id))
          .sort((a,b) => Date.parse(b.start) - Date.parse(a.start));
      });
      onUndo?.();
    };
  }, [setTimeEntries]);

  const handleForceUpdate = React.useCallback(
    (
      entryId: number,
      updateType: 'time' | 'duration-end' | 'duration-start',
      newValues: { startTime?: string; endTime?: string | null; duration?: number },
      alignmentDirection: "next" | "previous" | "both" | "overlap" = "overlap"
    ) => {
      if (bulkStoreRef.current?.isLocked(entryId)) { toast.info("Review or undo the pending bulk edit first."); return; }
      setTimeEntries((currentEntries) => {
        const originalEntries = [...currentEntries];

        // Find the current entry
        const entryIndex = currentEntries.findIndex((e) => e.id === entryId);
        const entry = currentEntries[entryIndex];
        if (!entry) return currentEntries;

        const isRunning = isRunningTimeEntry(entry);

        // Calculate the new times based on update type
        let newStart: Date;
        let newEnd: Date | null;
        let newDuration: number;

        if (updateType === 'time') {
          // Direct time change
          newStart = new Date(newValues.startTime!);
          newEnd = newValues.endTime ? new Date(newValues.endTime) : null;
          newDuration = newEnd
            ? Math.floor((newEnd.getTime() - newStart.getTime()) / 1000)
            : -1;
        } else if (updateType === 'duration-end') {
          // Duration change with stop time adjustment (start stays fixed)
          if (isRunning) {
            // For running timers, adjust start time instead (end = now)
            const now = new Date();
            newStart = new Date(now.getTime() - newValues.duration! * 1000);
            newEnd = null; // Still running
            newDuration = -1; // Keep as running timer
          } else {
            newStart = new Date(entry.start);
            newEnd = new Date(newStart.getTime() + newValues.duration! * 1000);
            newDuration = newValues.duration!;
          }
        } else {
          // Duration change with start time adjustment (stop stays fixed)
          if (isRunning) {
            // For running timers, adjust start time (end = now)
            const now = new Date();
            newStart = new Date(now.getTime() - newValues.duration! * 1000);
            newEnd = null; // Still running
            newDuration = -1; // Keep as running timer
          } else {
            newEnd = new Date(entry.stop!);
            newStart = new Date(newEnd.getTime() - newValues.duration! * 1000);
            newDuration = newValues.duration!;
          }
        }

        // Find adjacent entries (remember: sorted desc by start time)
        const prevEntry = entryIndex < currentEntries.length - 1 ? currentEntries[entryIndex + 1] : null;
        const nextEntry = entryIndex > 0 ? currentEntries[entryIndex - 1] : null;

        // Check for overlaps
        const prevStop = prevEntry?.stop ? new Date(prevEntry.stop) : null;
        const nextStart = nextEntry?.start ? new Date(nextEntry.start) : null;

        // For running timers (no end time), we can only check start time overlap with previous entry
        const prevOverlap = prevEntry && prevStop && newStart < prevStop;
        const nextOverlap = nextEntry && newEnd && nextStart && newEnd > nextStart; // newEnd is null for running timers

        // Directional force saves align exactly one neighboring boundary,
        // whether there is currently a gap or an overlap. The overlap mode is
        // retained for callers that explicitly want the legacy behavior.
        const shouldAdjustPrevious =
          alignmentDirection === "previous" || alignmentDirection === "both"
            ? Boolean(prevEntry)
            : alignmentDirection === "next"
            ? false
            : Boolean(prevOverlap);
        const shouldAdjustNext =
          alignmentDirection === "next" || alignmentDirection === "both"
            ? Boolean(nextEntry && newEnd)
            : alignmentDirection === "previous"
            ? false
            : Boolean(nextOverlap);

        // Validate that force push won't create invalid entries (negative duration)
        if (shouldAdjustPrevious && prevEntry) {
          const prevStart = new Date(prevEntry.start);
          const wouldBeNegative = newStart <= prevStart;
          if (wouldBeNegative) {
            // Show error toast and abort
            toast.error("Cannot adjust: would create invalid time entry for previous entry.");
            return currentEntries;
          }
        }

        if (shouldAdjustNext && nextEntry && newEnd) {
          const nextStop = nextEntry.stop ? new Date(nextEntry.stop) : null;
          const wouldBeNegative = nextStop && newEnd! >= nextStop;
          if (wouldBeNegative) {
            // Show error toast and abort
            toast.error("Cannot adjust: would create invalid time entry for next entry.");
            return currentEntries;
          }
        }

        // Create updated entries
        const updatedEntries = currentEntries.map((e) => {
          if (e.id === entryId) {
            // Update current entry
            return alignedEntry(e, {
              ...e,
              start: newStart.toISOString(),
              stop: newEnd ? newEnd.toISOString() : "",
              duration: newDuration,
            });
          }

          // Align the previous entry's end to the current entry's start.
          if (shouldAdjustPrevious && prevEntry && e.id === prevEntry.id) {
            const prevStart = new Date(prevEntry.start);
            const newPrevDuration = Math.floor((newStart.getTime() - prevStart.getTime()) / 1000);
            return alignedEntry(e, {
              ...e,
              stop: newStart.toISOString(),
              duration: newPrevDuration,
            });
          }

          // Align the next entry's start to the current entry's end.
          if (shouldAdjustNext && nextEntry && newEnd && e.id === nextEntry.id) {
            const nextStop = nextEntry.stop ? new Date(nextEntry.stop) : null;
            const newNextDuration = nextStop
              ? Math.floor((nextStop.getTime() - newEnd!.getTime()) / 1000)
              : nextEntry.duration;
            return alignedEntry(e, {
              ...e,
              start: newEnd!.toISOString(),
              duration: newNextDuration,
            });
          }

          return e;
        });

        const changedEntries = updatedEntries.filter((updated, index) => updated !== currentEntries[index]);
        if (!changedEntries.length) return currentEntries;
        const changedIds = new Set(changedEntries.map(entry => entry.id));
        const sessionToken = localStorage.getItem("toggl_session_token");

        // Show toast with appropriate message
        const message = shouldAdjustPrevious && shouldAdjustNext
          ? updateType === 'time'
            ? "Time updated, both adjacent entries aligned."
            : "Duration updated, both adjacent entries aligned."
          : shouldAdjustPrevious || shouldAdjustNext
          ? updateType === 'time'
            ? shouldAdjustPrevious
              ? "Time updated, previous entry aligned."
              : "Time updated, next entry aligned."
            : shouldAdjustPrevious
            ? "Start time adjusted, previous entry adjusted."
            : "Duration updated, next entry adjusted."
          : updateType === 'time'
          ? "Time updated."
          : updateType.includes('start')
          ? "Start time adjusted."
          : "Duration updated.";

        // The edited row can already be aligned while a neighbor moves.
        const ownerId = changedIds.has(entryId) ? entryId : changedEntries[0].id;
        queueEntryMutation(
          message,
          ownerId,
          () => setTimeEntries(current => restoreEntryTimes(current,originalEntries,[...changedIds])),
          () => saveTimeAlignment(changedEntries.map(entry => ({ id: syncQueueRef.current.getRealId(entry.id)??entry.id, start: entry.start, stop: entry.stop || null })), sessionToken || ""),
          undefined,
          "time-alignment",
          [...changedIds].filter(id => id !== ownerId),
          reverseTimes(originalEntries, updatedEntries, [...changedIds])
        );

        return updatedEntries;
      });
    },
    [reverseTimes, queueEntryMutation, setTimeEntries]
  );

  const handleTimeChange = React.useCallback(
    (entryId: number) => (startTime: string, endTime: string | null) => {
      // Calculate duration for optimistic update
      const start = new Date(startTime);
      const end = endTime ? new Date(endTime) : null;
      const duration = end
        ? Math.floor((end.getTime() - start.getTime()) / 1000)
        : -1;

      // Try to queue if temp ID
      const wasQueued = handleUpdateWithQueue(
        entryId,
        { start: startTime, stop: endTime || undefined },
        "UPDATE_TIME",
        () => ({
          start: startTime,
          stop: endTime || "",
          duration: duration,
        }),
        (realId, sessionToken) =>
          apiFetch(`/api/time-entries/${realId}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "x-toggl-session-token": sessionToken,
            },
            body: JSON.stringify({
              start: startTime,
              stop: endTime || undefined,
            }),
          })
      );

      if (wasQueued) return;

      // Original logic for real IDs
      setTimeEntries((currentEntries) => {
        const originalEntries = [...currentEntries];

        // Create updated entries for optimistic update
        const updatedEntries = currentEntries.map((entry) =>
          entry.id === entryId
            ? {
                ...entry,
                start: startTime,
                stop: endTime || "",
                duration: duration,
              }
            : entry
        );

        // Sort by start time (most recent first)
        updatedEntries.sort(
          (a, b) => new Date(b.start).getTime() - new Date(a.start).getTime()
        );

        queueEntryMutation(
          "Time updated.",
          entryId,
          () => setTimeEntries(originalEntries),
          async () => {
            const sessionToken = localStorage.getItem("toggl_session_token");
            const response = await apiFetch(`/api/time-entries/${syncQueueRef.current.getRealId(entryId) ?? entryId}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-toggl-session-token": sessionToken || "",
              },
              body: JSON.stringify({
                start: startTime,
                stop: endTime || undefined,
                // Don't send duration - let Toggl calculate it
              }),
            });

            if (!response.ok) { throw saveResponseError(response); }
          }, undefined, "time", [], reverseTimes(originalEntries, updatedEntries, [entryId])
        );

        return updatedEntries;
      });
    },
    [reverseTimes, queueEntryMutation, handleUpdateWithQueue, setTimeEntries]
  );

  const handleTimeChangeWithForcePush = React.useCallback(
    (entryId: number) => (
      startTime: string,
      endTime: string | null,
      direction: "next" | "previous" | "both"
    ) => {
      handleForceUpdate(
        entryId,
        'time',
        { startTime, endTime },
        direction
      );
    },
    [handleForceUpdate]
  );

  const handleDurationChange = React.useCallback(
    (entryId: number) => (newDuration: number) => {
      // Need to check if entry is running before queueing
      const entry = timeEntriesRef.current.find((e) => e.id === entryId);
      const isRunning = entry && isRunningTimeEntry(entry);

      // For running timers, send new start time instead of duration
      const payload = isRunning
        ? {
            start: new Date(
              new Date().getTime() - newDuration * 1000
            ).toISOString(),
          }
        : {
            duration: newDuration,
          };

      // Try to queue if temp ID
      const wasQueued = handleUpdateWithQueue(
        entryId,
        payload,
        "UPDATE_DURATION",
        (entry) => {
          if (isRunning) {
            // For running timers, move start time backwards (now - duration)
            const now = new Date();
            const newStartDate = new Date(now.getTime() - newDuration * 1000);
            return {
              start: newStartDate.toISOString(),
              duration: -1, // Keep it running
            };
          } else {
            // For stopped timers, calculate new stop time based on start + duration
            const startDate = new Date(entry.start);
            const newStopDate = new Date(
              startDate.getTime() + newDuration * 1000
            );
            return {
              duration: newDuration,
              stop: newStopDate.toISOString(),
            };
          }
        },
        (realId, sessionToken) =>
          apiFetch(`/api/time-entries/${realId}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "x-toggl-session-token": sessionToken,
            },
            body: JSON.stringify(payload),
          })
      );

      if (wasQueued) return;

      // Original logic for real IDs
      setTimeEntries((currentEntries) => {
        const originalEntries = [...currentEntries];

        // Create updated entries for optimistic update
        const updatedEntries = currentEntries.map((entry) => {
          if (entry.id === entryId) {
            if (isRunning) {
              // For running timers, move start time backwards (now - duration)
              const newStartDate = new Date(payload.start!);

              return {
                ...entry,
                start: newStartDate.toISOString(),
                duration: -1, // Keep it running
              };
            } else {
              // For stopped timers, calculate new stop time based on start + duration
              const startDate = new Date(entry.start);
              const newStopDate = new Date(
                startDate.getTime() + newDuration * 1000
              );

              return {
                ...entry,
                duration: newDuration,
                stop: newStopDate.toISOString(),
              };
            }
          }
          return entry;
        });

        queueEntryMutation(
          "Duration updated.",
          entryId,
          () => setTimeEntries(originalEntries),
          async () => {
            const sessionToken = localStorage.getItem("toggl_session_token");

            const response = await apiFetch(`/api/time-entries/${syncQueueRef.current.getRealId(entryId) ?? entryId}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-toggl-session-token": sessionToken || "",
              },
              body: JSON.stringify(payload),
            });

            if (!response.ok) { throw saveResponseError(response); }
          }, undefined, "time", [], reverseTimes(originalEntries, updatedEntries, [entryId])
        );

        return updatedEntries;
      });
    },
    [reverseTimes, queueEntryMutation, handleUpdateWithQueue, setTimeEntries, timeEntriesRef]
  );

  const handleDurationChangeWithStartTimeAdjustment = React.useCallback(
    (entryId: number) => (newDuration: number) => {
      setTimeEntries((currentEntries) => {
        const originalEntries = [...currentEntries];

        // Find the entry
        const entry = currentEntries.find((e) => e.id === entryId);
        if (!entry) return currentEntries;

        const isRunning = isRunningTimeEntry(entry);

        // Create updated entries - ALWAYS adjust start time
        const updatedEntries = currentEntries.map((entry) => {
          if (entry.id === entryId) {
            if (isRunning) {
              // For running timers, move start time backwards (now - duration)
              const now = new Date();
              const newStartDate = new Date(now.getTime() - newDuration * 1000);

              return {
                ...entry,
                start: newStartDate.toISOString(),
                duration: -1, // Keep it running
              };
            } else {
              // For stopped timers, adjust start time while keeping stop time fixed
              const stopDate = new Date(entry.stop!);
              const newStartDate = new Date(
                stopDate.getTime() - newDuration * 1000
              );

              return {
                ...entry,
                start: newStartDate.toISOString(),
                duration: newDuration,
              };
            }
          }
          return entry;
        });

        queueEntryMutation(
          "Start time adjusted.",
          entryId,
          () => setTimeEntries(originalEntries),
          async () => {
            const sessionToken = localStorage.getItem("toggl_session_token");

            const newStart = updatedEntries.find(row => row.id === entryId)!.start;

            const response = await apiFetch(`/api/time-entries/${syncQueueRef.current.getRealId(entryId) ?? entryId}`, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "x-toggl-session-token": sessionToken || "",
              },
              body: JSON.stringify({ start: newStart }),
            });

            if (!response.ok) {
              console.error("Entry save rejected", {status:response.status});
              throw saveResponseError(response);
            }
          }, undefined, "time", [], reverseTimes(originalEntries, updatedEntries, [entryId])
        );

        return updatedEntries;
      });
    },
    [reverseTimes, queueEntryMutation, setTimeEntries]
  );

  const handleDurationChangeWithForcePush = React.useCallback(
    (entryId: number) => (newDuration: number) => {
      handleForceUpdate(
        entryId,
        'duration-end',
        { duration: newDuration },
        "both"
      );
    },
    [handleForceUpdate]
  );

  const handleDurationChangeWithStartTimeAdjustmentAndForcePush = React.useCallback(
    (entryId: number) => (newDuration: number) => {
      handleForceUpdate(
        entryId,
        'duration-start',
        { duration: newDuration },
        "previous"
      );
    },
    [handleForceUpdate]
  );

  const handleDelete = React.useCallback(
    (entryToDelete: TimeEntry, confirmation?: string) => {
      if (bulkStoreRef.current?.isLocked(entryToDelete.id)) { toast.info("Review or undo the pending bulk edit first."); return; }
      // Find the index of the entry being deleted
      const deletedIndex = timeEntries.findIndex(
        (e) => e.id === entryToDelete.id
      );

      if (syncQueueRef.current.isTempId(entryToDelete.id)) {
        toast.info("Wait for this new entry to finish saving before deleting it.");
        return;
      }
      // Register the operation outside a React state updater. Removing the row
      // must not be responsible for scheduling its server write.
      beginClientMutation();
      const restore = () => {
        deletedEntryIdsRef.current.delete(entryToDelete.id);
        setTimeEntries(current => {
          if (current.some(entry => entry.id === entryToDelete.id)) return current;
          return [...current, entryToDelete].sort((a, b) => Date.parse(b.start) - Date.parse(a.start) || b.id - a.id);
        });
      };
      const remove = () => {
        deletedEntryIdsRef.current.add(entryToDelete.id);
        setTimeEntries(current => current.filter(entry => entry.id !== entryToDelete.id));
      };
      remove();
      setSearchNeedsRefresh(true);
      entrySyncStatusRef.current = new Map(entrySyncStatusRef.current).set(entryToDelete.id, "pending");
      setEntrySyncStatus(new Map(entrySyncStatusRef.current));
      const historyKey = mobileHistoryKey(bulkAccount);
      showUpdateToast("Deletion pending", entryToDelete.id, () => {
        restore();
        entrySyncStatusRef.current.delete(entryToDelete.id);
        setEntrySyncStatus(new Map(entrySyncStatusRef.current));
      }, () => commitEntryDeletion({
        remove, restore,
        request: () => apiFetch(`/api/time-entries/${entryToDelete.id}`, {
          method: "DELETE",
          headers: { ...(confirmation && { "x-deeplog-delete-both":confirmation }), "x-toggl-session-token": localStorage.getItem("toggl_session_token") || "" },
        }),
        confirmed: () => {
          beginClientMutation();
          forgetRecentTimerEntry(entryToDelete.id);
          updateMobileStart(historyKey, entryToDelete.id);
          toast.success("Entry deleted");
        },
      }), undefined, restore);

      // Adjust selector position after deletion
      if (selectedCell && selectedCell.rowIndex === deletedIndex) {
        // If we deleted the selected row, move selector to the same position (or previous if last row)
        const newRowIndex = Math.min(deletedIndex, timeEntries.length - 2); // -2 because we removed one
        if (newRowIndex >= 0) {
          setTimeout(() => {
            setSelectedCell({
              rowIndex: newRowIndex,
              cellIndex: selectedCell.cellIndex,
            });
          }, 50);
        }
      } else if (selectedCell && selectedCell.rowIndex > deletedIndex) {
        // If selector is below deleted row, shift it up by 1
        setSelectedCell({
          rowIndex: selectedCell.rowIndex - 1,
          cellIndex: selectedCell.cellIndex,
        });
      }
    },
    [showUpdateToast, beginClientMutation, selectedCell, timeEntries, setTimeEntries, bulkAccount]
  );

  const handleDeleteMultiple = React.useCallback((entries: TimeEntry[]) => {
    stageBulkRef.current(entries.map(entry => ({ id: entry.id, delete: true })));
  }, []);

  const handleDeleteSelectedClick = React.useCallback(() => {
    if (selectedRows.size === 0) return;

    const entriesToDelete = getSelectedEntries();

    if (entriesToDelete.length === 1) {
      setEntryToDelete(entriesToDelete[0]);
      deleteDialogOpenRef.current = true;
      setDeleteDialogOpen(true);
      return;
    }
    if (entriesToDelete.some(entry => readPair()?.entries.includes(entry.id))) {
      toast.error("Delete shared entries individually."); return;
    }
    if (entriesToDelete.length > 0) {
      setEntriesToDelete(entriesToDelete);
      setDeleteMultipleDialogOpen(true);
    }
  }, [selectedRows.size, getSelectedEntries]);

  const handleConfirmDeleteMultiple = React.useCallback(() => {
    setSearchNeedsRefresh(true);
    if (entriesToDelete.length > 0) {
      handleDeleteMultiple(entriesToDelete);
      setEntriesToDelete([]);
    }
  }, [entriesToDelete, handleDeleteMultiple]);

  const handleAddTagsToMultiple = React.useCallback((entries: TimeEntry[], tags: string[]) => {
    stageBulkRef.current(entries.map(entry => ({ id: entry.id, tags: [...new Set([...entry.tags, ...tags])] })));
  }, []);

  const handleAddTagClick = React.useCallback(() => {
    if (selectedRows.size === 0) return;

    const entriesToTag = getSelectedEntries();

    if (entriesToTag.length > 0) {
      setEntriesToTag(entriesToTag);
      setAddTagDialogOpen(true);
    }
  }, [selectedRows.size, getSelectedEntries]);

  const handleConfirmAddTags = React.useCallback(
    (tagNames: string[]) => {
      if (entriesToTag.length > 0 && tagNames.length > 0) {
        handleAddTagsToMultiple(entriesToTag, tagNames);
        setEntriesToTag([]);
      }
    },
    [entriesToTag, handleAddTagsToMultiple]
  );

  const handleSetProjectToMultiple = React.useCallback((entries: TimeEntry[], name: string) => {
    const selection = projectSelection(name, projectsRef.current);
    if (!("project_id" in selection)) { toast.error("Choose an existing project before bulk editing."); return; }
    stageBulkRef.current(entries.map(entry => ({ id: entry.id, project_id: selection.project_id })));
  }, []);

  const handleSetProjectClick = React.useCallback(() => {
    if (selectedRows.size === 0) return;

    const entriesToSetProject = getSelectedEntries();

    if (entriesToSetProject.length > 0) {
      setEntriesToSetProject(entriesToSetProject);
      setSetProjectDialogOpen(true);
    }
  }, [selectedRows.size, getSelectedEntries]);

  const handleConfirmSetProject = React.useCallback(
    (projectName: string) => {
      if (entriesToSetProject.length > 0 && projectName) {
        handleSetProjectToMultiple(entriesToSetProject, projectName);
        setEntriesToSetProject([]);
      }
    },
    [entriesToSetProject, handleSetProjectToMultiple]
  );

  const handleCombineClick = React.useCallback((reverse = false) => {
    if (searchMode) return;
    if (selectedRows.size < 2) {
      toast.error("Please select at least 2 entries to combine");
      return;
    }

    const selectedEntries = getSelectedEntries();
    if (selectedEntries.length > 2 && selectedEntries.some(row => readPair()?.entries.includes(row.id))) {
      toast.error("Combine shared entries two at a time."); return;
    }

    setEntriesToCombineMultiple(selectedEntries);
    setIsReverseCombine(reverse);
    setCombineMultipleDialogOpen(true);
  }, [selectedRows.size, getSelectedEntries, searchMode]);

  const handleCombineMultiple = React.useCallback(
    (entries: TimeEntry[], reverse = false) => {
      const current = getCurrentEntries();
      if (entries.length > 2 && entries.some(row => readPair()?.entries.includes(row.id))) {
        toast.error("Combine shared entries two at a time."); return;
      }
      if (entries.some(entry => bulkStoreRef.current?.isLocked(entry.id))) { toast.info("Finish or undo pending bulk edits before combining."); return; }
      entries = entries.map(entry => current.find(candidate => candidate.id === entry.id || candidate.tempId === entry.id)).filter((entry): entry is TimeEntry => !!entry);
      if (entries.length < 2) {
        toast.error("Need at least 2 entries to combine");
        return;
      }

      // Find the earliest entry (chronologically first - oldest start time)
      const earliestEntry = entries.reduce((earliest, current) => {
        return new Date(current.start).getTime() <
          new Date(earliest.start).getTime()
          ? current
          : earliest;
      });

      // Find the latest entry (chronologically last - newest start time)
      const latestEntry = entries.reduce((latest, current) => {
        return new Date(current.start).getTime() >
          new Date(latest.start).getTime()
          ? current
          : latest;
      });

      // Check if any are running
      const hasRunningEntry = entries.some(isRunningTimeEntry);

      // Find the latest stop time among all entries
      let latestStopTime: string | null = null;
      if (!hasRunningEntry) {
        const entriesWithStop = entries.filter((e) => e.stop);
        if (entriesWithStop.length > 0) {
          latestStopTime = entriesWithStop.reduce((latest, current) => {
            return new Date(current.stop!).getTime() >
              new Date(latest.stop!).getTime()
              ? current
              : latest;
          }).stop!;
        }
      }

      // Determine which entry to keep based on reverse mode
      const entryToKeep = reverse ? latestEntry : earliestEntry;

      // Entries to delete (all except the one we're keeping)
      const entriesToDelete = entries.filter((e) => e.id !== entryToKeep.id);
      const entryIdsToDelete = new Set(entriesToDelete.map((e) => e.id));

      // Calculate new start/stop time and duration for the entry to keep
      let newStop: string;
      let newDuration: number;

      // Always use the earliest start time
      const newStart = earliestEntry.start;

      if (hasRunningEntry) {
        // If any entry is running, make the kept entry running
        newStop = "";
        newDuration = -1;
      } else {
        // Use the latest stop time
        newStop = latestStopTime!;
        const start = new Date(newStart);
        const stop = new Date(newStop);
        newDuration = Math.floor((stop.getTime() - start.getTime()) / 1000);
      }

      let originalEntries: TimeEntry[] = [];

      const releaseCombine = protectEntryTransition(entries.map(entry => entry.id));

      // Optimistically update UI
      setTimeEntries((currentEntries) => {
        originalEntries = [...currentEntries];

        // Update entry to keep and remove others
        const updatedEntries = currentEntries
          .filter((e) => !entryIdsToDelete.has(e.id))
          .map((e) => {
            if (e.id === entryToKeep.id) {
              const updatedEntry = {
                ...entryToKeep,  // Use entryToKeep's metadata (description, project, tags)
                start: newStart,
                stop: newStop,
                duration: newDuration,
                syncStatus: "pending" as SyncStatus,
              };
              return updatedEntry;
            }
            return e;
          });

        return updatedEntries;
      });

      const rollbackCombine = protectRollback(entries.map(entry => entry.id), () => setTimeEntries(originalEntries));

      // Clear selected rows
      setSelectedRows(new Set());
      lastSelectionDirectionRef.current = null;

      // Show toast with undo functionality
      let undone = false;
      const state = { apiCallStarted: false };
      const submitNow = () => {
        if (undone || state.apiCallStarted) return;
        clearTimeout(timeoutId);
        void operation.run().catch(() => {});
      };
      const toastId = toast(`Combined ${entries.length} entries`, {
        description: hasRunningEntry
          ? `${reverse ? "Latest" : "Earliest"} entry is now running`
          : `Extended to ${formatTimeInTimeZone(newStop, timeZone)}`,
        duration: Infinity,
        submitAction: submitNow,
        action: {
          label: "Undo (⌘Z)",
          onClick: () => {
            if (undone || state.apiCallStarted || !operation.cancel()) return;
            undone = true;
            clearTimeout(timeoutId);
            rollbackCombine();
            releaseCombine();
            toast.dismiss(toastId);
            toast("Combine undone", { duration: 2000 });
          },
        },
      });

      // Execute API calls with rate limiting
      const submitOperation = async () => {
        if (undone) return;
        state.apiCallStarted = true;
        toast.dismiss(toastId);
        const sessionToken = localStorage.getItem("toggl_session_token");
        const errors: string[] = [];

        try {
          if (browserTrackingBackend() === "deeplog" || (entries.length === 2 && readPair()?.connected)) {
            const entryIds=entries.map(entry=>syncQueueRef.current.getRealId(entry.id)??entry.id);
            const response=await apiFetch("/api/time-entries/combine", {method:"POST",headers:{"Content-Type":"application/json","x-toggl-session-token":sessionToken||""},body:JSON.stringify({
              entryIds, reverse,
              ...(entries.length === 2 && {
                currentEntryId: entryIds[entries.indexOf(latestEntry)],
                olderEntryId: entryIds[entries.indexOf(earliestEntry)],
              }),
            })});
            if(!response.ok)throw saveResponseError(response);
            const data=await response.json();
            for(const id of data.deletedEntryIds ?? (data.deletedEntryId ? [data.deletedEntryId] : [])) { syncQueueRef.current.registerIdMapping(id,data.updatedEntry.id); entryMutations.redirect(id,data.updatedEntry.id); }
            toast.success(`Combined ${entries.length} entries successfully`);
            return;
          }
          // Step 1: Delete all entries except the earliest, with rate limiting
          for (let i = 0; i < entriesToDelete.length; i++) {
            const entry = entriesToDelete[i];

            try {
              const response = await apiFetch(`/api/time-entries/${entry.id}`, {
                method: "DELETE",
                headers: {
                  "x-toggl-session-token": sessionToken || "",
                },
              });

              if (!response.ok) {
                console.error(`[handleCombineMultiple] ❌ DELETE FAILED:`, {
                  status: response.status,
                  entryId: entry.id,
                });
                errors.push(`Failed to delete entry ${entry.id}`);
              }
            } catch (error) {
              console.error(
                `[handleCombineMultiple] Error deleting entry ${entry.id}:`,
                error
              );
              errors.push(`Error deleting entry ${entry.id}`);
            }

            // Add delay between requests (except after last one)
            if (i < entriesToDelete.length - 1) {
              await new Promise((resolve) => setTimeout(resolve, 300));
            }
          }

          // Add delay before the update request if we deleted any entries
          if (entriesToDelete.length > 0) {
            await new Promise((resolve) => setTimeout(resolve, 300));
          }

          // Step 2: Update the entry to keep
          try {
            const updateResponse = await apiFetch(
              `/api/time-entries/${entryToKeep.id}`,
              {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  "x-toggl-session-token": sessionToken || "",
                },
                body: JSON.stringify({
                  start: newStart,
                  stop: newStop || null,
                  duration: newDuration,
                }),
              }
            );

            if (!updateResponse.ok) {
              console.error(`[handleCombineMultiple] ❌ UPDATE FAILED:`, {
                status: updateResponse.status,
                entryId: entryToKeep.id,
              });
              throw saveResponseError(updateResponse);
            }

            // A later action may already have split or edited this row.
            // The server acknowledgement must not replace that newer state.
            await updateResponse.json();

            toast.dismiss(toastId);

            if (errors.length > 0) {
              throw new Error(`Failed to delete ${errors.length} entries; dependent changes were stopped`);
            } else {
              toast.success(`Combined ${entries.length} entries successfully`);
            }
          } catch (error) {
            console.error("Failed to update earliest entry:", error);
            toast.dismiss(toastId);
            if (!(error instanceof TogglRateLimitError)) toast.error("Failed to combine entries. Reverting changes.");
            throw error;
          }
        } catch (error) {
          console.error("Failed to combine entries:", error);
          toast.dismiss(toastId);
          if (!(error instanceof TogglRateLimitError)) toast.error("Failed to combine entries. Reverting changes.");
          rollbackCombine();
          throw error;
        } finally {
          releaseCombine();
        }
      };

      for (const entry of entries) descriptionDrafts?.commit(entry.id);
      const operation = entryMutations.reserve(entries.map(entry => entry.id), submitOperation, undefined, { kind: "combine", onRejected: () => rollbackCombine() });
      void operation.completion.catch((error) => {
        releaseCombine();
        toast.dismiss(toastId);
        if (!(error instanceof TogglRateLimitError)) toast.error("Combine failed. Dependent changes were stopped; refresh before trying again.");
      });
      const timeoutId = setTimeout(submitNow, toastDuration);
    },
    [toastDuration, timeZone, protectEntryTransition, protectRollback, getCurrentEntries, descriptionDrafts, setTimeEntries]
  );

  const handleConfirmCombineMultiple = React.useCallback(() => {
    if (entriesToCombineMultiple.length > 0) {
      handleCombineMultiple(entriesToCombineMultiple, isReverseCombine);
      setEntriesToCombineMultiple([]);
      setIsReverseCombine(false);
    }
  }, [entriesToCombineMultiple, isReverseCombine, handleCombineMultiple]);

  const handleSplit = React.useCallback((entry: TimeEntry) => {
    setEntryToSplit(entry);
    setSplitDialogOpen(true);
  }, []);

  const handleConfirmSplit = React.useCallback(
    (offsetMinutes: number, isReverse = false) => {
      if (!entryToSplit) return;
      const currentEntry = getCurrentEntries().find(entry => entry.id === entryToSplit.id || entry.tempId === entryToSplit.id);
      if (!currentEntry) { toast.error("The selected entry is no longer available"); return; }
      const splitSnapshot = currentEntry;

      let originalEntries: TimeEntry[] = [];
      const isRunning = isRunningTimeEntry(splitSnapshot);
      const startTime = new Date(splitSnapshot.start);
      const endTime = isRunning ? new Date() : new Date(splitSnapshot.stop!);
      const offsetMs = offsetMinutes * 60 * 1000;
      if (!Number.isFinite(offsetMs) || (offsetMinutes >= 0 && offsetMs > endTime.getTime() - startTime.getTime())) {
        toast.error("The split must fall inside this entry. Adjust the offset."); return;
      }

      // Check if this is a negative split (extending beyond the end)
      const isNegativeSplit = offsetMinutes < 0;

      // Generate temp ID for the second entry
      const splitRequestId = crypto.randomUUID();
      const tempId = -Date.now();
      const shouldTransferSelectedCell =
        selectedCellEntryIdRef.current === splitSnapshot.id;

      // Optimistically create the split entries
      const splitEntries: TimeEntry[] = [];
      let splitPoint: number;

      if (isNegativeSplit) {
        // For negative splits: don't modify original entry, create new entry extending forward
        // Split point is at the end time (where new entry starts)
        splitPoint = endTime.getTime();

        // Create new entry starting at end time and extending forward
        const extensionMs = Math.abs(offsetMs); // Make it positive
        const secondEntry: TimeEntry = {
          ...splitSnapshot,
          id: tempId,
          tempId: tempId,
          start: new Date(splitPoint).toISOString(),
          stop: new Date(splitPoint + extensionMs).toISOString(),
          duration: Math.floor(extensionMs / 1000),
          syncStatus: "pending" as SyncStatus,
        };
        splitEntries.push(secondEntry);
      } else {
        // Normal split: split point is offsetMinutes from the end (or from now if running)
        // OR offsetMinutes from the start if isReverse is true
        splitPoint = isReverse
          ? startTime.getTime() + offsetMs
          : endTime.getTime() - offsetMs;

        // Update the first entry (original, ending at split point)
        const firstEntry: TimeEntry = {
          ...splitSnapshot,
          stop: new Date(splitPoint).toISOString(),
          duration: Math.floor((splitPoint - startTime.getTime()) / 1000),
        };
        splitEntries.push(firstEntry);

        // Create second entry (from split point to original end or running)
        const secondEntry: TimeEntry = {
          ...splitSnapshot,
          id: tempId,
          tempId: tempId,
          start: new Date(splitPoint).toISOString(),
          stop: isRunning ? "" : endTime.toISOString(),
          duration: isRunning
            ? -1
            : Math.floor((endTime.getTime() - splitPoint) / 1000),
          syncStatus: "pending" as SyncStatus,
        };
        splitEntries.push(secondEntry);
      }

      // Update UI optimistically
      setTimeEntries((currentEntries) => {
        originalEntries = [...currentEntries];

        if (isNegativeSplit) {
          // For negative splits: keep original entry, just add the new entry
          const updatedEntries = [...currentEntries, ...splitEntries];
          updatedEntries.sort(
            (a, b) => new Date(b.start).getTime() - new Date(a.start).getTime()
          );
          return updatedEntries;
        } else {
          // For normal splits: replace original entry with split entries
          const entriesWithoutOriginal = currentEntries.filter(
            (entry) => entry.id !== splitSnapshot.id
          );

          // Insert split entries in the correct position (sorted by start time)
          const updatedEntries = [...entriesWithoutOriginal, ...splitEntries];
          updatedEntries.sort(
            (a, b) => new Date(b.start).getTime() - new Date(a.start).getTime()
          );

          return updatedEntries;
        }
      });

      if (isMobileTrackingLayout()) {
        // Extensions always create a new segment after the original.
        setDescriptionPrompt(isReverse && !isNegativeSplit ? splitSnapshot.id : tempId);
      }

      // A split keeps the original ID on the earlier segment and gives the
      // later segment a new ID. Since the table is newest-first, the later
      // segment occupies the row that remains visibly selected. Keep shortcut
      // actions pointed at that same row instead of the now-older original.
      if (shouldTransferSelectedCell) {
        selectedCellEntryIdRef.current = tempId;
      }

      // Set initial sync status for the temp entry
      setEntrySyncStatus((prev) => new Map(prev).set(tempId, "pending"));

      const rollbackSplit = protectRollback([splitSnapshot.id, tempId], () => setTimeEntries(originalEntries));
      const sessionToken = localStorage.getItem("toggl_session_token");

      const releaseSplit = protectEntryTransition([splitSnapshot.id, tempId]);
      descriptionDrafts?.commit(splitSnapshot.id);
      const operation = entryMutations.reserve([splitSnapshot.id, tempId], async () => {
        const sourceId = syncQueueRef.current.getRealId(splitSnapshot.id) ?? splitSnapshot.id;
        if (sourceId < 0) throw new Error("Wait for this entry to finish creating before splitting");
        return apiFetch("/api/time-entries/split", {
          method: "POST",
          headers: {
            "x-deeplog-request-id": splitRequestId,
            "Content-Type": "application/json",
            "x-toggl-session-token": sessionToken || "",
          },
          body: JSON.stringify({
            entryId: sourceId,
            clientEntryId: tempId,
            offsetMinutes,
            isReverse,
            at: endTime.toISOString(),
          }),
        })
          .then(async (response) => {
            if (!response.ok) {
              console.error("Entry save rejected", {status:response.status});
              throw saveResponseError(response);
            }
            return response.json();
          })
          .then(async (data) => {
            const { createdEntry, updatedEntry } = data;
            if (!Number.isSafeInteger(createdEntry?.id) || createdEntry.id <= 0 || !createdEntry.start) {
              throw new Error("Could not confirm the split. Check the saved entries before trying again.");
            }
            if (createdEntry && createdEntry.id) {
              const realId = createdEntry.id;

              if (selectedCellEntryIdRef.current === tempId) {
                selectedCellEntryIdRef.current = realId;
              }

              // Register ID mapping for the sync queue
              const syncQueue = syncQueueRef.current;
              syncQueue.registerIdMapping(tempId, realId);
              entryMutations.identify(tempId, realId);

              // The user can open an editor on the optimistic split row before
              // the request finishes. Keep that registration attached to the
              // row when its temporary ID is replaced by the server ID.
              remapRowEditorEntry(activeEditorEntryIdsRef.current, tempId, realId);
              publishActiveEditorState();

              // Swap temp ID with real ID in encrypted entries tracking
              encryption.swapEncryptedEntryId(tempId, realId);

              // Reconcile server identity without overwriting newer optimistic
              // commands that may have changed either split segment meanwhile.
              setTimeEntries((prev) =>
                prev.map((entry) => {
                  if (entry.id === tempId) {
                    return {
                      ...createdEntry,
                      ...entry,
                      id: realId,
                      tempId,
                      syncStatus: "syncing" as SyncStatus,
                    } as TimeEntry;
                  }
                  // Also update the original entry if it was modified (non-negative split)
                  if (!isNegativeSplit && entry.id === splitSnapshot.id && updatedEntry) {
                    return {
                      ...updatedEntry,
                      ...entry,
                      id: updatedEntry.id,
                    } as TimeEntry;
                  }
                  return entry;
                })
              );

              // Move sync status from temp ID to real ID
              setEntrySyncStatus((prev) => {
                const newMap = new Map(prev);
                const tempStatus = newMap.get(tempId);
                newMap.delete(tempId);
                if (tempStatus) {
                  newMap.set(realId, "syncing");
                }
                return newMap;
              });

              // Move retry function from temp ID to real ID (if exists)
              const tempRetryFn = entryRetryFunctions.current.get(tempId);
              if (tempRetryFn) {
                entryRetryFunctions.current.delete(tempId);
                entryRetryFunctions.current.set(realId, tempRetryFn);
              }

              // Flush any queued operations for this entry. A newer edit can
              // take ownership during the flush or the success indicator delay.
              const splitVersion = entryMutationVersionsRef.current.get(realId);
              const results = await syncQueue.flushOperations(tempId, realId);
              const allSucceeded = results.every((result) => result.success);
              setEntrySyncStatus((prev) => {
                if (entryMutationVersionsRef.current.get(realId) !== splitVersion) return prev;
                return new Map(prev).set(realId, allSucceeded ? "synced" : "error");
              });

              if (allSucceeded) {
                setTimeout(() => {
                  setEntrySyncStatus((prev) => {
                    if (entryMutationVersionsRef.current.get(realId) !== splitVersion ||
                        prev.get(realId) !== "synced") return prev;
                    const next = new Map(prev);
                    next.delete(realId);
                    return next;
                  });
                }, 2000);
              }
            }

            toast.success(data.message || "Entry split successfully");
          })
      }, () => {
        clearTimeout(timeoutId);
        toast.dismiss(toastId);
      }, { kind: "split", creates: [tempId], requires: [splitSnapshot.id], onRejected: (error) => {
        // Preserve authored changes to the child before removing a rejected
        // structural projection. Unchanged preview rows are not new conflicts.
        const account=descriptionDrafts?.account;
        const child=splitEntries.find(row=>row.id===tempId);
        if(isDefinitiveRejection(error)&&account&&child) {
          const namespace=`${browserTrackingBackend()}:${account}`;
          const pending=localProtections(namespace).find(row=>row.entryId===tempId&&row.state==="active"&&!row.queuedWrite);
          if(pending?.value&&(pending.value.description!==child.description||pending.value.project_id!==(child.project_id??null)||JSON.stringify(pending.value.tag_ids)!==JSON.stringify(child.tag_ids??[])||pending.value.start!==child.start))forkRecoveryProtection(namespace,pending);
        }
        rollbackSplit();
      } });
      const submitNow = () => { void operation.run().catch(() => {}); };
      const toastId = toast("Entry split", {
        duration: Infinity,
        submitAction: submitNow,
        action: {
          label: "Undo (⌘Z)",
          onClick: () => {
            if (!operation.cancel()) return;
            clearTimeout(timeoutId);
            cancelSplitPreview(splitEntries[splitEntries.length - 1]);
            setEntrySyncStatus(previous => {
              const next = new Map(previous);
              next.delete(tempId);
              return next;
            });
            rollbackSplit();
            releaseSplit();
            toast.dismiss(toastId);
            toast("Split undone", { duration: 2000 });
          },
        },
      });
      const timeoutId = setTimeout(submitNow, toastDuration);
      void operation.completion.catch((error) => {
          clearTimeout(timeoutId);
          toast.dismiss(toastId);
          console.error("Failed to split time entry:", error);
          if (!(error instanceof TogglRateLimitError)) toast.error("Failed to split entry. Reverting changes.");
          if (selectedCellEntryIdRef.current === tempId) {
            selectedCellEntryIdRef.current = splitSnapshot.id;
          }
          // The queue has already rolled back this operation before waking dependents.
          if (isDefinitiveRejection(error)) {
            setEntrySyncStatus(previous => { const next = new Map(previous); next.delete(tempId); return next; });
          }
        }).finally(releaseSplit);
    },
    [entryToSplit, cancelSplitPreview, getCurrentEntries, descriptionDrafts, toastDuration, encryption, publishActiveEditorState, protectEntryTransition, protectRollback, setTimeEntries]
  );

  const handleCombine = React.useCallback(
    (entry: TimeEntry, entries = timeEntries) => {
      if (searchMode) return;
      const downward = getCombineEntryPair(entries, entry.id);
      const pair = downward ?? getCombineEntryPair(entries, entry.id, true);
      if (pair && Object.values(pair).some(candidate => bulkStoreRef.current?.isLocked(candidate.id))) { toast.info("Finish or undo pending bulk edits before combining."); return; }
      if (!pair) {
        toast.error("No adjacent entry to combine with");
        return;
      }

      setEntryToCombine(entry);
      setIsReverseCombineSingle(!downward);
      combineDialogOpenRef.current = true;
      setCombineDialogOpen(true);
    },
    [timeEntries, searchMode]
  );

  const handleCombineReverse = React.useCallback(
    (entry: TimeEntry, entries = timeEntries) => {
      if (searchMode) return;
      const pair = getCombineEntryPair(entries, entry.id, true);
      if (pair && Object.values(pair).some(candidate => bulkStoreRef.current?.isLocked(candidate.id))) { toast.info("Finish or undo pending bulk edits before combining."); return; }
      if (!pair) {
        toast.error("No newer row above to combine into");
        return;
      }

      setEntryToCombine(entry);
      setIsReverseCombineSingle(true);
      combineDialogOpenRef.current = true;
      setCombineDialogOpen(true);
    },
    [timeEntries, searchMode]
  );

  const handleConfirmCombine = React.useCallback(() => {
    if (!entryToCombine) return;

    const timeEntries = getCurrentEntries();
    const syncQueue = syncQueueRef.current;
    const resolveEntryId = (entryId: number) =>
      syncQueue.getRealId(entryId) ?? entryId;
    const resolveCurrentEntry = (entry: TimeEntry) => {
      const resolvedId = resolveEntryId(entry.id);

      return (
        timeEntries.find((candidate) => candidate.id === resolvedId) ??
        timeEntries.find((candidate) => candidate.tempId === entry.id) ??
        null
      );
    };

    // The split request may finish while this confirmation dialog is open,
    // replacing its temporary entry ID with the server ID. Resolve the dialog
    // snapshot back to the current list entry before applying the combine.
    const selectedEntry = resolveCurrentEntry(entryToCombine);
    if (!selectedEntry) {
      toast.error("The selected entry is no longer available");
      return;
    }

    const pair = getCombineEntryPair(timeEntries, selectedEntry.id, isReverseCombineSingle);
    if (pair && Object.values(pair).some(candidate => bulkStoreRef.current?.isLocked(candidate.id))) { toast.info("Finish or undo pending bulk edits before combining."); return; }
    if (!pair) {
      toast.error(isReverseCombineSingle ? "No newer row above to combine into" : "No older row below to combine into");
      return;
    }

    // The API expects chronological IDs regardless of the selected source row.
    const { newer: currentEntry, older: olderEntry } = pair;
    const currentApiId = resolveEntryId(currentEntry.id);
    const olderApiId = resolveEntryId(olderEntry.id);
    const currentIsTempId = syncQueue.isTempId(currentApiId);
    const olderIsTempId = syncQueue.isTempId(olderApiId);

    const isCurrentEntryRunning = isRunningTimeEntry(currentEntry);

    let originalEntries: TimeEntry[] = [];

    const entryToKeep = pair.destination;
    const entryToDelete = pair.selected;

    // Two unresolved creations need a dependency-aware multi-ID operation,
    // which this queue does not support yet.
    if (currentIsTempId && olderIsTempId) {
      toast.error("Cannot combine two entries that haven't been synced yet");
      return;
    }

    const releaseCombine = protectEntryTransition([currentEntry.id, olderEntry.id]);

    const selectedCellIdBeforeCombine = selectedCellEntryIdRef.current;
    const entryToKeepSelectionId = resolveEntryId(entryToKeep.id);
    const selectedEntryIsBeingDeleted =
      selectedCellIdBeforeCombine !== null &&
      resolveEntryId(selectedCellIdBeforeCombine) ===
        resolveEntryId(entryToDelete.id);

    // Optimistically update UI
    setTimeEntries((currentEntries) => {
      originalEntries = [...currentEntries];

      // Remove the entry to delete and update the entry to keep
      const updatedEntries = currentEntries
        .filter((e) => e.id !== entryToDelete.id)
        .map((e) => {
          if (e.id === entryToKeep.id) {
            if (isCurrentEntryRunning) {
              // Make kept entry a running timer with kept entry's metadata
              return {
                ...entryToKeep,  // Use entryToKeep's metadata (description, project, tags)
                start: olderEntry.start,  // Always use earliest start
                stop: "",
                duration: -1,
                syncStatus:
                  currentIsTempId || olderIsTempId
                    ? ("pending" as SyncStatus)
                    : e.syncStatus,
              };
            } else {
              // Extend kept entry to latest stop time with kept entry's metadata
              const start = new Date(olderEntry.start);  // Always use earliest start
              const stop = new Date(currentEntry.stop!);
              const newDuration = Math.floor(
                (stop.getTime() - start.getTime()) / 1000
              );
              return {
                ...entryToKeep,  // Use entryToKeep's metadata (description, project, tags)
                start: olderEntry.start,  // Always use earliest start
                stop: currentEntry.stop!,
                duration: newDuration,
                syncStatus:
                  currentIsTempId || olderIsTempId
                    ? ("pending" as SyncStatus)
                    : e.syncStatus,
              };
            }
          }
          return e;
        });

      return updatedEntries;
    });

    if (selectedEntryIsBeingDeleted) {
      selectedCellEntryIdRef.current = entryToKeepSelectionId;
      const destinationRowIndex = timeEntries
        .filter(entry => entry.id !== entryToDelete.id)
        .findIndex(entry => entry.id === entryToKeep.id);
      setSelectedCell(current => current && destinationRowIndex >= 0
        ? { ...current, rowIndex: destinationRowIndex }
        : current);
    }

    const restoreCombine = () => {
      const keepId = resolveEntryId(entryToKeep.id);
      const deletedId = resolveEntryId(entryToDelete.id);
      setTimeEntries(entries => {
        const restored = entries.map(entry => entry.id === keepId ? {
          ...entry,
          start: entryToKeep.start,
          stop: entryToKeep.stop,
          duration: entryToKeep.duration,
          syncStatus: entryToKeep.syncStatus,
        } : entry);
        if (!restored.some(entry => entry.id === deletedId)) {
          restored.push({ ...entryToDelete, id: deletedId });
        }
        return restored.sort((a, b) => new Date(b.start).getTime() - new Date(a.start).getTime());
      });
      if (
        selectedEntryIsBeingDeleted &&
        selectedCellEntryIdRef.current === resolveEntryId(entryToKeepSelectionId)
      ) {
        selectedCellEntryIdRef.current = resolveEntryId(selectedCellIdBeforeCombine!);
        const sourceRowIndex = originalEntries.findIndex(entry => entry.id === entryToDelete.id);
        setSelectedCell(current => current && sourceRowIndex >= 0
          ? { ...current, rowIndex: sourceRowIndex }
          : current);
      }
      releaseCombine();
      setIsReverseCombineSingle(false);
    };

    const rollbackCombine = protectRollback([currentEntry.id, olderEntry.id], restoreCombine);

    const combineRequestId = crypto.randomUUID();
    const executeCombine = async (finalCurrentId: number, finalOlderId: number) => {
      const response = await apiFetch("/api/time-entries/combine", {
        method: "POST",
        headers: {
          "x-deeplog-request-id": combineRequestId,
          "Content-Type": "application/json",
          "x-toggl-session-token": localStorage.getItem("toggl_session_token") || "",
        },
        body: JSON.stringify({
          currentEntryId: finalCurrentId,
          olderEntryId: finalOlderId,
          reverse: isReverseCombineSingle,
        }),
      });
      if (!response.ok) throw saveResponseError(response);
      const data = await response.json();
      for(const id of data.deletedEntryIds??(data.deletedEntryId?[data.deletedEntryId]:[])) {
        syncQueue.registerIdMapping(id,data.updatedEntry.id); entryMutations.redirect(id,data.updatedEntry.id);
      }
      releaseCombine();
      toast.success(data.message || "Entries combined successfully");
      setIsReverseCombineSingle(false);
    };

    let undone = false;
    let submitted = false;
    const performCombine = async () => {
      submitted = true;
      clearTimeout(timeoutId);
      // Once the write starts, the destructive server operation cannot be
      // cancelled. Remove Undo along with the pending toast at that boundary.
      toast.dismiss(toastId);

      // Creation may have finished during the undo window. Resolve IDs again
      // so we don't enqueue work after that entry's queue was already flushed.
      const finalCurrentId = resolveEntryId(currentEntry.id);
      const finalOlderId = resolveEntryId(olderEntry.id);
      const pendingId = syncQueue.isTempId(finalCurrentId) ? finalCurrentId
        : syncQueue.isTempId(finalOlderId) ? finalOlderId : null;
      if (pendingId !== null) {
        const operation: QueuedOperation = {
          type: "COMBINE",
          tempId: pendingId,
          payload: { currentEntryId: finalCurrentId, olderEntryId: finalOlderId },
          retryCount: 0,
          timestamp: Date.now(),
          execute: realId => executeCombine(
            finalCurrentId === pendingId ? realId : finalCurrentId,
            finalOlderId === pendingId ? realId : finalOlderId
          ),
        };
        await new Promise<void>((resolve, reject) => {
          operation.onBlocked = reject;
          const execute = operation.execute;
          operation.execute = async id => {
            try { await execute(id); resolve(); } catch (error) { reject(error); throw error; }
          };
          syncQueue.queueOperation(operation);
        });
        toast("Combine queued", {
          description: "Changes will sync once entry is created",
          duration: 2000,
        });
        return;
      }
      await executeCombine(finalCurrentId, finalOlderId);
    };
    descriptionDrafts?.commit(currentEntry.id);
    descriptionDrafts?.commit(olderEntry.id);
    const operation = entryMutations.reserve([currentEntry.id, olderEntry.id], performCombine, undefined, { kind: "combine", onRejected: () => rollbackCombine() });
    const submitNow = () => {
      if (undone || submitted) return;
      void operation.run().catch(() => {});
    };
    const toastId = toast("Combined entries", {
      duration: Infinity,
      submitAction: submitNow,
      action: {
        label: "Undo (⌘Z)",
        onClick: () => {
          if (undone || submitted || !operation.cancel()) return;
          undone = true;
          clearTimeout(timeoutId);
          rollbackCombine();
          toast.dismiss(toastId);
          toast("Combine undone", { duration: 2000 });
        },
      },
    });
    const timeoutId = setTimeout(submitNow, toastDuration);
    void operation.completion.catch(error => {
      clearTimeout(timeoutId);
      toast.dismiss(toastId);
      console.error("Failed to combine time entries:", error);
      if (!(error instanceof TogglRateLimitError)) toast.error("Combine failed. Dependent changes were stopped; refresh before trying again.");
    });

  }, [entryToCombine, getCurrentEntries, descriptionDrafts, toastDuration, isReverseCombineSingle, protectEntryTransition, protectRollback, setTimeEntries]);

  const startNewTimeEntry = React.useCallback(
    (
      description: string = "",
      projectName: string = "No Project",
      projectColor: string = "#6b7280",
      tags: string[] = [],
      stopTime?: string,
      focusDescription: boolean = true,
      startOverride?: string,
      onSaved?: () => void,
      beforeQueue?: (entry:TimeEntry,requestId:string)=>(()=>void)|void,
      sharePair?:string
    ) => {
      console.log("========== START NEW TIME ENTRY ==========");
      // A response from a sync that started before this mutation must never
      // replace the optimistic entry with its older server snapshot.
      beginClientMutation();

      let originalEntries: TimeEntry[] = [];
      let newEntry: TimeEntry | null = null;
      const runningEntries = stopTime === undefined
        ? timeEntriesRef.current.filter(isRunningTimeEntry) : [];
      const runningEntry = runningEntries[0] ?? null;

      // Generate a monotonic temp ID so two starts in the same millisecond
      // cannot collapse onto the same optimistic row.
      const saveRequestId = crypto.randomUUID();
      const timeBasedTempId = -Date.now();
      const tempId = Math.min(timeBasedTempId, lastStartTempIdRef.current - 1);
      lastStartTempIdRef.current = tempId;

      // Create timestamp once at the start
      const now = startOverride ?? stopTime ?? new Date().toISOString();
      const isRunning = stopTime === undefined;

      // Get project_id from projectName
      const project = projects.find((p) => p.name === projectName);
      const project_id = project ? project.id : null;

      // Convert tag names to tag IDs
      const tag_ids = tags
        .map((tagName) => {
          const tag = availableTags.find((t) => t.name === tagName);
          return tag ? tag.id : null;
        })
        .filter((id): id is number => id !== null);

      const queuedEntry:TimeEntry={
        id:tempId,tempId,description,project_id,project_name:projectName,project_color:projectColor,
        start:now,stop:isRunning?"":stopTime||now,
        duration:isRunning?-1:Math.max(0,Math.floor((Date.parse(stopTime??now)-Date.parse(now))/1000)),tags,tag_ids,
      };
      // A caller can require a durable recovery copy before any optimistic
      // state, transition lease or delayed request is installed.
      const releaseRecovery=beforeQueue?.(queuedEntry,saveRequestId);
      const clearSharePreview = sharePair ? previewSharedStart(sharePair, tempId) : undefined;
      pendingCreateEntryIdsRef.current.set(tempId,saveRequestId);
      auditTimer("create-requested", tempId, { temporary: true, running: isRunning });
      recordSyncDiagnostic({event:"timeline.create-preview",entryId:tempId,fields:{running:isRunning,hasStartOverride:startOverride!==undefined}});
      const releaseTransition=protectEntryTransition([tempId,...runningEntries.map(entry=>entry.id)]);
      setTimeEntries((currentEntries)=>{
        originalEntries=[...currentEntries];newEntry=queuedEntry;

        // Repair every locally-running row before introducing the new
        // canonical timer. Stopping only the first row lets stale duplicates
        // survive every subsequent start.
        const updatedEntries =
          isRunning && runningEntries.length > 0
            ? currentEntries.map((entry) =>
                isRunningTimeEntry(entry)
                  ? stopTimeEntryAt(entry, now)
                  : entry
              )
            : currentEntries;

        const nextEntries = enforceSingleRunningTimeEntry(
          [newEntry, ...updatedEntries],
          isRunning ? tempId : undefined
        );
        timeEntriesRef.current = nextEntries;
        return nextEntries;
      });

      // Protect the optimistic entry from resyncs before its POST begins.
      setEntrySyncStatus((prev) => {
        const next = new Map(prev);
        next.set(tempId, "pending");
        entrySyncStatusRef.current = next;
        return next;
      });

      // Select the new entry for immediate editing (description cell)
      // In fullscreen: cellIndex 2 (Date, Project, Description)
      // In normal mode: cellIndex 1 (Date, Description)
      if (focusDescription) {
        setSelectedCell({ rowIndex: 0, cellIndex: isFullscreen ? 2 : 1 });
      }

      // Capture the layout before queueing. Desktop edits made during Undo
      // belong in the POST even if the viewport changes before dispatch.
      const mobileStart = isRunning && isMobileTrackingLayout();
      const historyKey = mobileStart ? mobileHistoryKey(bulkAccount) : "";
      const sessionToken = localStorage.getItem("toggl_session_token");
      let createdEntryId: number | null = null;
      let confirmedStart: TimeEntry | undefined;
      let confirmedPrevious: TimeEntry | undefined;
      let independentStart = false;

      const apiCall = async () => {
        try {
          const executeStartRequest = async () => {
            // Read the draft only when the queued POST can begin. A later
            // timer or description edit may have changed it while waiting.
            const latestEntry =
              timeEntriesRef.current.find((entry) => entry.id === tempId) ??
              newEntry;
            if (!latestEntry) {
              throw new Error("Pending time entry is no longer available");
            }

            pendingCreateEntryIdsRef.current.delete(tempId);

            // Encrypt description if E2EE is enabled and unlocked
            let finalDescription = latestEntry.description;

            if (encryption.isE2EEEnabled && !isEncryptedDescription(finalDescription)) {
              const sessionKey=encryption.getSessionKey();
              if(!encryption.isUnlocked || !sessionKey)throw new Error("Unlock encryption before saving this timer.");
              const protectedValue=localProtections(`${browserTrackingBackend()}:${descriptionDraftsRef.current?.account}`)
                .find(row=>row.entryId===tempId && row.writer===syncWriter() && row.state==="active" && !row.queuedWrite)?.value;
              const wire=protectedValue?.description;
              finalDescription=wire && isEncryptedDescription(wire) && decryptDescription(wire,sessionKey,tempId)===finalDescription
                ? wire : encryptDescription(finalDescription,sessionKey,tempId);
              encryption.markEntryEncrypted(tempId);
            }

            const previousId = runningEntry
              ? syncQueueRef.current.getRealId(runningEntry.id) ?? runningEntry.id : undefined;
            // A failed predecessor is still a local draft. This is a new
            // create, never a retry. Require an idle provider under the server lock.
            independentStart = browserTrackingBackend() === "toggl" && previousId !== undefined && previousId < 0;
            recordSyncDiagnostic({ event: "timeline.create-request", entryId: tempId, requestId: saveRequestId });
            const response = await apiFetch("/api/time-entries", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "x-deeplog-request-id": saveRequestId,
                "x-deeplog-client-entry": String(tempId),
                "x-toggl-session-token": sessionToken || "",
              },
              body: JSON.stringify({
                description: finalDescription,
                start: mobileStart && browserTrackingBackend() === "deeplog" ? now : latestEntry.start,
                ...(isRunning && browserTrackingBackend() === "deeplog" ? {_deeplog_action:"start"} : independentStart ? {_deeplog_require_idle:true} : previousId !== undefined ? {previous_entry_id:previousId} : {}),
                ...(!(mobileStart && browserTrackingBackend() === "deeplog") && latestEntry.stop && { stop: latestEntry.stop }),
                ...projectSelection(latestEntry.project_name, projectsRef.current),
                tag_ids: latestEntry.tags
                  .map((tagName) => {
                    const tag = availableTagsRef.current.find(
                      (t) => t.name === tagName
                    );
                    return tag ? tag.id : null;
                  })
                  .filter((id): id is number => id !== null),
              }),
            }, sharePair);

            if (!response.ok) {
              console.error("Entry save rejected", {status:response.status});
              recordSyncDiagnostic({ event: "timeline.create-failed", entryId: tempId, fields: { status: response.status } });
              throw saveResponseError(response);
            }

            const created = await response.json();
            const confirmed=created?.createdEntry??created;
            if(!Number.isSafeInteger(confirmed?.id)||confirmed.id<=0||!confirmed.start)throw new Error("Timer creation was not confirmed.");
            if (sharePair) {
              const pair = readPair();
              if (pair?.pair === sharePair && pair.connected) await saveForBoth(sharePair, confirmed.id);
              else toast.error("Timer saved for you only. Sharing disconnected.");
            }
            recordSyncDiagnostic({ event: "timeline.create-response", entryId: confirmed.id,requestId:saveRequestId,
              fields: { temporaryId: tempId, status: response.status, running: isRunningTimeEntry(confirmed) } });
            // Use the wire description so encrypted activities stay encrypted at rest.
            if (historyKey) updateMobileStart(historyKey, confirmed.id, {
              description: finalDescription,
              projectId: latestEntry.project_id,
              tagIds: latestEntry.tag_ids ?? [],
            });
            return { createResult: created, latestEntry };
          };

          // Multiple Undo toasts may expire together. Serialize their starts
          // so the next request observes and stops the timer created by the
          // preceding request instead of both reading the same old current ID.
          const finishStartWait = traceSaveStage("timer.start-queue", {entryId: tempId});
          const queuedStart = startRequestChainRef.current
            .catch(() => undefined)
            .then(() => { finishStartWait(); return executeStartRequest(); });
          startRequestChainRef.current = queuedStart.then(
            () => undefined,
            () => undefined
          );

          const { createResult, latestEntry } = await queuedStart;
          const createdEntry = createResult.createdEntry ?? createResult;
          const stoppedEntry = createResult.stoppedEntry ?? null;
          createdEntryId = createdEntry.id;
          confirmedStart = createdEntry;
          confirmedPrevious = stoppedEntry;

          // Register ID mapping for the sync queue
          if (createdEntryId) {
            const realId = createdEntryId; // Assign to const for TypeScript
            const syncQueue = syncQueueRef.current;

            syncQueue.registerIdMapping(tempId, realId);
            entryMutations.identify(tempId, realId);

            // Editor registrations are keyed by entry ID. Reconcile them at
            // the same time as the optimistic entry so a temp ID can never
            // remain in the sets and keep global shortcuts disabled forever.
            remapRowEditorEntry(activeEditorEntryIdsRef.current, tempId, realId);

            // Swap temp ID with real ID in encrypted entries tracking
            encryption.swapEncryptedEntryId(tempId, realId);

            // Replace the temp ID while preserving optimistic edits. If an
            // older code path or response removed the temp row, restore it
            // instead of allowing the successful creation to remain hidden.
            setTimeEntries((prev) => {
              const tempEntry = prev.find((entry) => entry.id === tempId);
              // A refresh can deliver this ID before the POST resolves. Keep
              // the draft, its live edits and its editor key in that case.
              const rows = tempEntry ? prev.filter(entry => entry.id !== realId) : prev;
              let reconciledEntries = rows.map((entry) => {
                if (stoppedEntry && entry.id === stoppedEntry.id &&
                    (isRunningTimeEntry(entry) || Date.parse(entry.stop || "") === Date.parse(now))) {
                  const stoppedVersion = stopTimeEntryAt(
                    entry,
                    stoppedEntry.stop || createdEntry.start || latestEntry.start
                  );
                  return {
                    ...stoppedVersion,
                    duration:
                      typeof stoppedEntry.duration === "number" &&
                      stoppedEntry.duration >= 0
                        ? stoppedEntry.duration
                        : stoppedVersion.duration,
                  };
                }

                if (entry.id === tempId) {
                  return {
                    ...entry,
                    id: realId,
                    tempId,
                    ...(!entry.stop && createdEntry.stop ? {stop:createdEntry.stop,duration:createdEntry.duration} : {}),
                    syncStatus: "syncing" as SyncStatus,
                  } as TimeEntry;
                }

                return entry;
              });

              if (!tempEntry && !prev.some((entry) => entry.id === realId)) {
                const restoredEntry: TimeEntry = {
                  id: realId,
                  tempId,
                  description: latestEntry.description,
                  project_id:
                    createdEntry.project_id ?? latestEntry.project_id,
                  project_name: latestEntry.project_name,
                  project_color: latestEntry.project_color,
                  start: createdEntry.start ?? latestEntry.start,
                  stop: createdEntry.stop ?? latestEntry.stop,
                  duration: createdEntry.duration ?? latestEntry.duration,
                  tags: createdEntry.tags ?? latestEntry.tags,
                  tag_ids: createdEntry.tag_ids ?? latestEntry.tag_ids,
                  syncStatus: "syncing",
                };

                reconciledEntries = [restoredEntry, ...reconciledEntries];
              }

              const normalizedEntries = enforceSingleRunningTimeEntry(
                reconciledEntries
              );
              timeEntriesRef.current = normalizedEntries;
              return normalizedEntries;
            });

            // Move sync status from temp ID to real ID
            setEntrySyncStatus((prev) => {
              const newMap = new Map(prev);
              const tempStatus = newMap.get(tempId);
              newMap.delete(tempId);
              if (tempStatus) {
                newMap.set(realId, "syncing");
              }
              entrySyncStatusRef.current = newMap;
              return newMap;
            });

            // Move retry function from temp ID to real ID (if exists)
            const tempRetryFn = entryRetryFunctions.current.get(tempId);
            if (tempRetryFn) {
              entryRetryFunctions.current.delete(tempId);
              entryRetryFunctions.current.set(realId, tempRetryFn);
            }

            // Both sides are persisted. Invalidate stale refreshes before releasing their lease.
            releaseTransition();

            // Flush any queued operations for this entry
            const finishFlush = traceSaveStage("timer.followup-queue", {entryId: realId});
            let results;
            try { results = await syncQueue.flushOperations(tempId, realId); finishFlush(); }
            catch (error) { finishFlush("failed"); throw error; }

            const pendingCommitCallbacks =
              pendingCreateCommitCallbacksRef.current.get(tempId);
            pendingCommitCallbacks?.forEach((commit) => commit());
            pendingCreateCommitCallbacksRef.current.delete(tempId);

            const allSucceeded = results.every((r) => r.success);

            // Update final sync status based on results
            setEntrySyncStatus((prev) => {
              const newMap = new Map(prev);
              newMap.set(realId, allSucceeded ? "synced" : "error");
              return newMap;
            });

            // Never clear a failed or newer write with an older success timeout.
            if(allSucceeded)setTimeout(() => {
              setEntrySyncStatus((prev) => {
                if(prev.get(realId)!=="synced")return prev;
                const newMap = new Map(prev);
                newMap.delete(realId);
                return newMap;
              });
            }, 2000);
          }
        } catch (error) {
          console.error("Failed to create time entry:", error);
          throw error;
        } finally {
          clearSharePreview?.();
        }
      };

      const undoAction = () => {
        clearSharePreview?.();
        releaseTransition();
        pendingCreateEntryIdsRef.current.delete(tempId);
        pendingCreateCommitCallbacksRef.current.delete(tempId);
        try{releaseRecovery?.();}catch{toast.error("Timer undo could not update local recovery. Review pending timers.");}
        setTimeEntries(originalEntries);
        setEntrySyncStatus((prev) => {
          const next = new Map(prev);
          next.delete(tempId);
          entrySyncStatusRef.current = next;
          return next;
        });

        // If the API call succeeded, delete the created entry
        if (createdEntryId) {
          apiFetch(`/api/time-entries/${createdEntryId}`, {
            method: "DELETE",
            headers: {
              "x-toggl-session-token": sessionToken || "",
            },
          }).catch((error) => {
            console.error("Failed to undo time entry creation:", error);
          });
        }
      };

      if(onSaved){
        const callbacks=pendingCreateCommitCallbacksRef.current.get(tempId)??new Set<() => void>();
        callbacks.add(onSaved);
        pendingCreateCommitCallbacksRef.current.set(tempId,callbacks);
      }
      queueEntryMutation(
        isRunning ? (runningEntry ? "Stopped previous timer and started new one" : "New time entry started") : "Time entry added",
        tempId,
        undoAction,
        apiCall,
        undefined,
        "create",
        [...runningEntries.map(entry => entry.id),...(isRunning?[CURRENT_TIMER_RESOURCE]:[])],
        // Delay shared starts on mobile too. A compensating DELETE cannot
        // safely reverse a switch on the partner's timeline.
        isRunning && !sharePair ? async () => {
          if (!confirmedStart) throw new Error("Wait for the timer to finish saving.");
          const id = confirmedStart.id;
          const current = timeEntriesRef.current.find(row => row.id === id);
          if (!current || current.stop || current.description !== description ||
              current.project_id !== queuedEntry.project_id || JSON.stringify(current.tag_ids) !== JSON.stringify(queuedEntry.tag_ids))
            throw new Error("This timer changed. Refresh before undoing.");
          const previousId = !independentStart && runningEntry && (syncQueueRef.current.getRealId(runningEntry.id) ?? runningEntry.id);
          if (confirmedPrevious && confirmedPrevious.id !== previousId)
            throw new Error("The previous timer changed. Refresh before undoing.");
          const previous = confirmedPrevious ?? (runningEntry && previousId
            ? { id: previousId, start: runningEntry.start, stop: confirmedStart.start } : null);
          await undoStart({ id, start: confirmedStart.start, stop: confirmedStart.stop || null },
            previous && { id: previous.id, start: previous.start, stop: previous.stop || null }, sessionToken || "");
          updateMobileStart(historyKey, id);
          releaseRecovery?.();
          setTimeEntries(rows => rows.filter(row => row.id !== id).map(row =>
            row.id === previousId ? { ...row, stop: "", duration: -1 } : row));
        } : undefined
      );
    },
    [
      bulkAccount,
      projects,
      availableTags,
      queueEntryMutation,
      encryption,
      isFullscreen,
      beginClientMutation,
      protectEntryTransition,
      setTimeEntries,
      timeEntriesRef,
    ]
  );

  const handleCopyAndStartEntry = React.useCallback(
    (entry: TimeEntry, minutesAgo?: number) => {
      entry = getCurrentEntries().find(current => current.id === entry.id || current.tempId === entry.id) ?? entry;
      // Decrypt description if it's encrypted (due to React.memo caching stale entry objects)
      let description = entry.description;

      if (
        encryption.isE2EEEnabled &&
        encryption.isUnlocked &&
        encryption.isEntryEncrypted(entry.id)
      ) {
        const sessionKey = encryption.getSessionKey();
        if (sessionKey) {
          try {
            description = decryptDescription(
              entry.description,
              sessionKey,
              entry.id
            );
          } catch (error) {
            console.error("[E2EE] Failed to decrypt entry description:", error);
          }
        }
      }

      const prompt = isMobileTrackingLayout() && isRunningTimeEntry(entry) &&
        minutesAgo !== undefined && minutesAgo > 0 && minutesAgo <= 10080;
      startNewTimeEntry(
        prompt ? "" : description,
        entry.project_name || "No Project",
        entry.project_color || "#6b7280",
        entry.tags || [],
        undefined,
        minutesAgo === undefined,
        minutesAgo === undefined ? undefined : new Date(Date.now() - (Number.isFinite(minutesAgo) && minutesAgo >= 0 && minutesAgo <= 10080 ? minutesAgo : 0) * 60000).toISOString(),
        undefined,
        prompt ? created => setDescriptionPrompt(created.id) : undefined
      );
    },
    [startNewTimeEntry, encryption, getCurrentEntries]
  );

  const startFromRow = useRowStart(handleCopyAndStartEntry);

  const handleStopTimer = React.useCallback(async (entry: TimeEntry, onUndo?: () => void) => {
    auditTimer("stop-requested", entry.id, { temporary: entry.id < 0 });
    beginClientMutation();
    entry = getCurrentEntries().find(current => current.id === entry.id || current.tempId === entry.id) ?? entry;
    const now = new Date();
    const start = new Date(entry.start);
    const durationInSeconds = Math.floor(
      (now.getTime() - start.getTime()) / 1000
    );
    const stop = now.toISOString();

    // An unsaved local timer has no server identity yet. Stop the saved current
    // timer independently and retain the local segment as a completed draft.
    if (entry.id < 0 && !startingTimers.current.has(entry.id) && !entry.recoverySaving && browserTrackingBackend() === "deeplog") {
      const original = entry;
      setTimeEntries(previous => previous.map(row => row.id === original.id ? {...row,stop,duration:durationInSeconds} : row));
      try {
        const response = await entryMutations.run([entry.id,CURRENT_TIMER_RESOURCE],()=>apiFetch("/api/time-entries/actions", {
          method:"POST", headers:{"Content-Type":"application/json","x-toggl-session-token":localStorage.getItem("toggl_session_token") || ""},
          body:JSON.stringify({stop}),
        }));
        if (!response.ok) throw new Error("Stop could not be saved.");
        toast("Timer stopped. Earlier local changes remain available for review.");
        return true;
      } catch {
        setTimeEntries(previous => previous.map(row => row.id === original.id && row.stop === stop ? original : row));
        toast.error("Stop could not be confirmed. Your local timer is retained; try again.");
        return false;
      }
    }

    const wasQueued = handleUpdateWithQueue(
      entry.id,
      { stop },
      "STOP",
      () => ({ stop, duration: durationInSeconds }),
      (realId, sessionToken) =>
        apiFetch(`/api/time-entries/${realId}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "x-toggl-session-token": sessionToken,
          },
          body: JSON.stringify({ stop, ...(browserTrackingBackend() === "deeplog" ? {_deeplog_action:"stop"} : {}) }),
        })
    );

    if (wasQueued) return true;

    const original = entry;
    setTimeEntries(previous => previous.map(row => row.id === original.id ? { ...row, stop, duration: durationInSeconds } : row));
    queueEntryMutation("Timer stopped", entry.id,
      () => { setTimeEntries(previous => previous.map(row => row.id === original.id ? original : row)); onUndo?.(); },
      async () => {
        const response = await apiFetch(`/api/time-entries/${syncQueueRef.current.getRealId(original.id) ?? original.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "x-toggl-session-token": localStorage.getItem("toggl_session_token") || "" },
          body: JSON.stringify({ stop, ...(browserTrackingBackend() === "deeplog" ? {_deeplog_action:"stop"} : {}) }),
        });
        if (!response.ok) throw saveResponseError(response);
      },undefined,"stop",[CURRENT_TIMER_RESOURCE],
      reverseTimes([original], [{ ...original, stop, duration: durationInSeconds }], [original.id], onUndo));
    return true;
  }, [reverseTimes, handleUpdateWithQueue, getCurrentEntries, setTimeEntries, beginClientMutation, queueEntryMutation]);

  // Add a ref to track last fetch time for global debouncing
  const lastFetchTimeRef = React.useRef(0);
  const timelineSnapshotRef = React.useRef<{ scope: string; id: string } | null>(null);
  const protectedTrackingEntryIds = React.useCallback(() => new Set<number>([
    ...entrySyncStatusRef.current.keys(), ...pendingEntryMutationsRef.current.keys(),
    ...pendingCreateEntryIdsRef.current.keys(), ...protectedEntryIdsRef.current.keys(),
    ...Object.values(activeEditorEntryIdsRef.current).flatMap(ids => [...ids.keys()]),
    ...[...(descriptionDraftsRef.current?.drafts.values() ?? [])].filter(draft => draft.status !== "synced").map(draft => draft.entryId),
    ...timeEntriesRef.current.filter(entry => bulkStoreRef.current?.isLocked(entry.id)).map(entry => entry.id),
  ]), [timeEntriesRef]);
  const FETCH_DEBOUNCE_DELAY = 1000; // 1 second minimum between fetches

  const handleCancelSync = React.useCallback(() => {
    const controller = activeSyncAbortControllerRef.current;
    if (!controller) return false;

    activeSyncAbortControllerRef.current = null;
    controller.abort();
    contextBusyRef.current = false;
    setContextBusy(false);
    setSyncStatus("synced");
    setLoading(false);
    setIsLoadingMore(false);
    return true;
  }, []);

  React.useEffect(() => () => {
    activeSyncAbortControllerRef.current?.abort();
    contextBusyRef.current = false;
  }, []);

  const loadSpecialData = React.useCallback(async (reset: boolean, direction: "older" | "newer" = "older") => {
    if (contextBusyRef.current || (searchMode && !appliedSearch)) return;
    if (reset && bulkStoreRef.current?.hasUnsettled()) { toast.info("Finish or undo pending bulk edits before reloading."); return; }
    if (reset && [...entrySyncStatusRef.current.values()].some(status => status === "pending" || status === "syncing" || status === "error")) {
      toast("Finish, undo, or retry pending changes before reloading."); return;
    }
    contextBusyRef.current = true;
    setContextBusy(true);
    if (reset) setLoading(true);
    const controller = new AbortController();
    activeSyncAbortControllerRef.current?.abort();
    activeSyncAbortControllerRef.current = controller;
    const generation = clientMutationGenerationRef.current;
    const visibleRow = (id: string | number) => Array.from(
      tableRef.current?.querySelectorAll<HTMLElement>(`[data-entry-id="${id}"]`) ?? []
    ).find(element => element.offsetParent !== null);
    try {
      setSyncStatus("syncing");
      const edge = direction === "newer" ? timeEntriesRef.current[0] : timeEntriesRef.current.at(-1);
      const pageIndex = reset ? firstSearchPage.current - 1 : currentPageRef.current + 1;
      const url = searchMode
        ? `/api/time-entries/search?${searchParamsForEntries(appliedSearch!, pageIndex)}`
        : `/api/time-entries/context?${new URLSearchParams({ entry: reset ? contextId! : String(edge?.id ?? contextId), direction: reset ? "around" : direction })}`;
      const response = await apiFetch(url, { headers: { "x-toggl-session-token": localStorage.getItem("toggl_session_token") || "" }, signal: controller.signal, cache: "no-store" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "Could not load entries");
      }
      const page = await response.json();
      if (controller.signal.aborted || generation !== clientMutationGenerationRef.current) return;
      const data = searchMode && appliedSearch?.hasTD ? filterLongDescriptionPage(page) : page;
      const baseline = response.headers.get("x-deeplog-tracking-revision");
      if (reset && TRACKING_PUSH_ENABLED && baseline && /^\d{1,18}$/.test(baseline)) { trackingRevisionRef.current = baseline; setNativeTracking(true); }
      const anchorElement = !reset && direction === "newer" && edge ? visibleRow(edge.id) : null;
      const anchorTop = anchorElement?.getBoundingClientRect().top;
      const previousEntries = timeEntriesRef.current;
      setTimeEntries(current => {
        if (reset) return data.timeEntries;
        const byId = new Map(current.map(entry => [entry.id, entry]));
        for (const entry of data.timeEntries as TimeEntry[]) if (!byId.has(entry.id)) byId.set(entry.id, entry);
        return [...byId.values()].sort(compareEntryOrder);
      });
      if (!reset) {
        const nextEntries = timeEntriesRef.current;
        setSelectedRows(current => {
          const ids = new Set([...current].map(index => previousEntries[index]?.id));
          return new Set(nextEntries.flatMap((entry, index) => ids.has(entry.id) ? [index] : []));
        });
        setSelectedCell(current => {
          if (!current) return null;
          const id = previousEntries[current.rowIndex]?.id;
          const rowIndex = nextEntries.findIndex(entry => entry.id === id);
          return rowIndex >= 0 ? { ...current, rowIndex } : null;
        });
      }
      if (searchMode) {
        currentPageRef.current = pageIndex;
        if (reset) searchPageByEntry.current.clear();
        for (const entry of data.timeEntries as TimeEntry[]) {
          searchPageByEntry.current.set(String(entry.id), pageIndex + 1);
        }
        setSearchPage(pageIndex + 1);
        const total = Number.isSafeInteger(data.pagination.total) && data.pagination.total >= 0
          ? data.pagination.total : reset ? null : searchTotalRef.current;
        searchTotalRef.current = total;
        setSearchTotal(total);
        setHasMore(total !== null ? (data.pagination.page + 1) * data.pagination.limit < total : data.pagination.hasMore);
      } else {
        if (reset || direction === "older") setHasMore(data.hasOlder);
        if (reset || direction === "newer") setHasNewerContext(data.hasNewer);
        if (reset) {
          const index = (data.timeEntries as TimeEntry[]).findIndex(entry => String(entry.id) === contextId);
          setSelectedCell(index >= 0 ? { rowIndex: index, cellIndex: isFullscreen ? 2 : 1 } : null);
          requestAnimationFrame(() => visibleRow(contextId!)?.scrollIntoView({ block: "center" }));
        }
        if (anchorElement && anchorTop !== undefined) requestAnimationFrame(() => {
          const container = tableRef.current;
          if (container && anchorElement.isConnected) container.scrollTop += anchorElement.getBoundingClientRect().top - anchorTop;
        });
      }
      specialInitializedRef.current = true;
      window.dispatchEvent(new Event("deeplog-timeline-ready"));
      if (typeof data.profileTimeZone === "string") setProfileTimeZone(data.profileTimeZone);
      setSyncStatus("synced");
      setLastSyncTime(new Date());
    } catch (error) {
      if (controller.signal.aborted) return;
      if (reset) { setHasMore(false); setHasNewerContext(false); }
      setSyncStatus(error instanceof Error && error.message.includes("Session expired") ? "session_expired" : "error");
      if (!(error instanceof TogglRateLimitError)) toast.error(error instanceof Error ? error.message : "Could not load entries");
      if (!reset) throw error;
    } finally {
      if (activeSyncAbortControllerRef.current === controller) {
        activeSyncAbortControllerRef.current = null;
        contextBusyRef.current = false;
        setContextBusy(false);
        setLoading(false);
      }
    }
  }, [searchMode, appliedSearch, contextId, isFullscreen, setTimeEntries, timeEntriesRef, setProfileTimeZone]);

  React.useEffect(() => {
    const controller = new AbortController();
    let fresh = false;
    const optionsScope = trackerCacheScope();
    void optionsScope.then(async scope => {
      const cached = await readTrackerCache<{ account: string; projects?: Project[]; tags?: Tag[] }>(scope, "options");
      if (controller.signal.aborted || fresh || !cached?.account) return;
      setBulkAccount(cached.account);
      setSearchReady(true);
      if (cached.projects) { setProjects(cached.projects); projectsRef.current = cached.projects; }
      if (cached.tags) { setAvailableTags(cached.tags); availableTagsRef.current = cached.tags; }
    });
    void apiFetch(searchOpen || contextId ? "/api/time-entries/search/options" : "/api/time-entries/search/options?account_only=1", {
      headers: { "x-toggl-session-token": localStorage.getItem("toggl_session_token") || "" }, signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error("Could not load projects and tags. Reload to retry.");
      const data = await response.json();
      if (controller.signal.aborted) return;
      fresh = true;
      void writeTrackerCache(await optionsScope, "options", data);
      if (controller.signal.aborted) return;
      setBulkAccount(data.account ?? "");
      if (searchOpen && data.account && allowSearchRecall.current) {
        const recent = recallEntrySearch(sessionStorage, data.account);
        setRecalledSearch(recent);
        if (recent) setSearchDate(getDateRangeFromSearchParams(new URLSearchParams({ from: recent.from, to: recent.to }), timeZone) ?? undefined);
      }
      setSearchReady(true);
      if (searchOpen || contextId) {
        setProjects(data.projects); projectsRef.current = data.projects;
        setAvailableTags(data.tags); availableTagsRef.current = data.tags;
        setProfileTimeZone(data.profileTimeZone);
      }
    }).catch(error => { if (!controller.signal.aborted) { setSearchReady(true); if (!(error instanceof TogglRateLimitError)) toast.error(error.message); } });
    return () => controller.abort();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchOpen, contextId, setProfileTimeZone]);

  const fromDate = date?.fromValue ?? (date?.from && format(date.from, "yyyy-MM-dd"));
  const toDate = date?.toValue ?? (date?.to && format(date.to, "yyyy-MM-dd"));
  const snapshotScope = JSON.stringify([fromDate, toDate, timeZone]);
  const timelineCacheScope = React.useRef<string | null>(null);
  const cacheWarningShown = React.useRef(false);
  const checkCacheWrite = React.useCallback((saved: boolean) => {
    if (!saved && !cacheWarningShown.current) {
      cacheWarningShown.current = true;
      toast.error("Could not save history for offline use. Keep this window open.");
    }
  }, []);

  const fetchData = React.useCallback(
    async (
      showLoadingState = true,
      resetData = true,
      rangeChanged = false
    ) => {
      if (resetData && bulkStoreRef.current?.hasUnsettled()) { if (showLoadingState) toast.info("Finish or undo pending bulk edits before reloading."); return; }
      if (specialMode) {
        if (!showLoadingState && resetData) return;
        await loadSpecialData(resetData);
        return;
      }
      if (!fromDate || !toDate) return;

      // Focus/visibility refreshes must not keep aborting a slow initial load.
      // Explicit reloads and date changes may still supersede it.
      if (!showLoadingState && activeSyncAbortControllerRef.current) return;

      // Global debouncing to prevent rapid consecutive fetches
      // BUT: allow Load More calls (resetData=false) to always go through
      const now = Date.now();
      if (
        now - lastFetchTimeRef.current < FETCH_DEBOUNCE_DELAY &&
        !showLoadingState &&
        resetData // Only debounce background refreshes, not pagination
      ) {
        return; // Skip if we're doing a background fetch and recently fetched
      }
      lastFetchTimeRef.current = now;
      if (refreshTimingRef.current) reportRefreshTiming(refreshTimingRef.current, "superseded");
      const refreshTiming = startRefreshTiming();
      refreshTimingRef.current = refreshTiming;

      // Only one data sync should own the result state. Starting a newer one
      // invalidates the older request and prevents it from applying stale data.
      activeSyncAbortControllerRef.current?.abort();
      const syncAbortController = new AbortController();
      activeSyncAbortControllerRef.current = syncAbortController;
      const historyKey = mobileHistoryKey(recoveryAccount.current);
      const mutationGenerationAtStart = clientMutationGenerationRef.current;

      // Only show main loading state for initial loads, not infinite scroll
      if (showLoadingState && resetData) setLoading(true);
      const nativeCursor = !resetData && nativeTracking && nativePaginationCursorRef.current
        ? `&before_start=${encodeURIComponent(nativePaginationCursorRef.current.start)}&before_id=${nativePaginationCursorRef.current.id}` : "";
      const snapshot = !resetData && timelineSnapshotRef.current?.scope === snapshotScope ? timelineSnapshotRef.current.id : undefined;

      // Get credentials from localStorage
      const sessionToken = localStorage.getItem("toggl_session_token");

      try {
        const cacheScope = await trackerCacheScope();
        const cold = resetData && (rangeChanged || !timeEntriesRef.current.length);
        const cached = cold ? await restoreTimeline(cacheScope, fromDate, toDate, timeZone) : null;
        if (syncAbortController.signal.aborted || activeSyncAbortControllerRef.current !== syncAbortController ||
            localStorage.getItem("toggl_session_token") !== sessionToken) return;
        timelineCacheScope.current = cacheScope;
        if (cached && clientMutationGenerationRef.current === mutationGenerationAtStart &&
            !protectedTrackingEntryIds().size && (rangeChanged || !timeEntriesRef.current.length)) {
          currentPageRef.current = cached.loadedPage;
          setTimeEntries(cached.timeEntries);
          setProjects(cached.projects);
          setAvailableTags(cached.tags ?? []);
          setHasMore(cached.pagination.hasMore);
          setLoading(false);
        }
        const retainedPage = currentPageRef.current;
        const { page: pageToFetch, limit } = timelineRequest(retainedPage, resetData);

        recordSyncDiagnostic({ event: "timeline.refresh-start", requestId: refreshTiming.requestId,
          fields: { from: fromDate, to: toDate, timeZone, resetData, showLoadingState,
            preservePagination: resetData && retainedPage > 0, rolling: isRollingDateRange, generation: mutationGenerationAtStart,
            localCount: timeEntriesRef.current.length, page: retainedPage } });

        setSyncStatus("syncing");
        const response = await apiFetch(
          `/api/time-entries?from_date=${encodeURIComponent(fromDate)}&to_date=${encodeURIComponent(toDate)}&timezone=${encodeURIComponent(timeZone)}&page=${pageToFetch}&limit=${limit}&sync_nonce=${now}${nativeCursor}${snapshot ? `&snapshot=${encodeURIComponent(snapshot)}` : ""}`,
          {
            cache: "no-store",
            headers: {
              "x-toggl-session-token": sessionToken || "",
              "x-deeplog-refresh-id": refreshTiming.requestId,
            },
            signal: syncAbortController.signal,
          }
        );

        refreshTiming.response = performance.now();
        refreshTiming.status = response.status;
        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          if (response.status === 401 || errorData.isSessionExpired) {
            setSyncStatus("session_expired");
            throw new Error("Session expired");
          }
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data = await response.json();
        refreshTiming.decoded = performance.now();
        recordSyncDiagnostic({ event: "timeline.refresh-response", requestId: refreshTiming.requestId,
          fields: { status: response.status, serverCount: Array.isArray(data.timeEntries) ? data.timeEntries.length : -1,
            serverRunning: Array.isArray(data.timeEntries) ? data.timeEntries.filter(isRunningTimeEntry).length : -1,
            validShape: !!(data.timeEntries && data.projects && data.pagination),
            protectedCount: entrySyncStatusRef.current.size, generation: clientMutationGenerationRef.current } });

        if (!(resetData ? completeRefresh(data, limit) : validTimeline(data))) {
          throw new Error("Incomplete timeline response");
        }
        if (localStorage.getItem("toggl_session_token") !== sessionToken) return;
        if (typeof data.profileTimeZone === "string") {
          setProfileTimeZone(data.profileTimeZone);
        }
        const receivedRevision = typeof data.revision === "string" ? data.revision : response.headers.get("x-deeplog-tracking-revision");

        if (typeof data.revision === "string" && trackingRevisionRef.current !== null && BigInt(data.revision) < BigInt(trackingRevisionRef.current)) return;
        if (
          syncAbortController.signal.aborted ||
          activeSyncAbortControllerRef.current !== syncAbortController ||
          clientMutationGenerationRef.current !== mutationGenerationAtStart
        ) {
          recordSyncDiagnostic({ event: "timeline.refresh-ignored", requestId: refreshTiming.requestId,
            fields: { aborted: syncAbortController.signal.aborted,
              replaced: activeSyncAbortControllerRef.current !== syncAbortController,
              mutationChanged: clientMutationGenerationRef.current !== mutationGenerationAtStart } });
          reportRefreshTiming(refreshTiming, "superseded");
          return;
        }

        if (TRACKING_PUSH_ENABLED && receivedRevision && /^\d{1,18}$/.test(receivedRevision)) {
          const last = data.timeEntries.at(-1);
          if (last) nativePaginationCursorRef.current = { start: last.start, id: last.id };
        }
        if (TRACKING_PUSH_ENABLED && resetData && receivedRevision && /^\d{1,18}$/.test(receivedRevision)) {
          trackingRevisionRef.current = receivedRevision;
          deferredTrackingChanges.current.clear();
          const protectedIds = protectedTrackingEntryIds();
          for (const entry of timeEntriesRef.current) if (protectedIds.has(entry.id)) {
            deferredTrackingChanges.current.set(entry.id, data.timeEntries.find((row: TimeEntry) => row.id === entry.id) ?? null);
          }
          setNativeTracking(true);
        }
        timelineSnapshotRef.current = typeof data.snapshot === "string" ? { scope: snapshotScope, id: data.snapshot } : null;

        // State transitions below are synchronous; attach their originating request.
        timelineTransitionContext.current = { source: resetData ? "refresh" : "pagination", requestId: refreshTiming.requestId,
          serverEntryIds: Array.isArray(data.timeEntries) ? data.timeEntries.map((entry: TimeEntry) => entry.id) : undefined };
        if (cacheScope) {
          void saveTimelinePage(cacheScope, snapshotScope, data, pageToFetch,
            resetData ? retainedPage : pageToFetch).then(checkCacheWrite);
        }
        const transitionEntryIds = new Set(
          Array.from(protectedEntryIdsRef.current.keys(), id =>
            syncQueueRef.current.getRealId(id) ?? id
          )
        );
        // Protected IDs absent locally are optimistic deletions. Suppress
        // their stale server rows for both refreshes and pagination.
        const localEntryIds = new Set(timeEntriesRef.current.map(entry => entry.id));
        data.timeEntries = data.timeEntries.filter((entry: TimeEntry) =>
          !deletedEntryIdsRef.current.has(entry.id) && (!transitionEntryIds.has(entry.id) || localEntryIds.has(entry.id))
        );
        if (resetData) {
          // Update recent timers cache with new entries
          updateRecentTimersCache(data.timeEntries);
          refreshMobileStarts(historyKey, data.timeEntries);

          // Reconcile server data without discarding optimistic mutations.
          // Pending/syncing entries may not exist in Toggl's response yet,
          // while errored/recently-synced entries still represent the local
          // version the user expects to see.
          setTimeEntries((prevEntries) => {
            const protectedEntryIds = new Set(
              [...entrySyncStatusRef.current.keys(), ...transitionEntryIds, ...protectedTrackingEntryIds()]
            );

            if (protectedEntryIds.size === 0) {
              const normalizedEntries = enforceSingleRunningTimeEntry(
                data.timeEntries as TimeEntry[]
              );
              timeEntriesRef.current = normalizedEntries;
              return normalizedEntries;
            }

            const protectedEntries = prevEntries.filter((entry) =>
              protectedEntryIds.has(entry.id)
            );

            const serverEntryIds = new Set(
              data.timeEntries.map((e: TimeEntry) => e.id)
            );
            const mergedEntries = [
              ...data.timeEntries.map((serverEntry: TimeEntry) => {
                const protectedVersion = protectedEntries.find(
                  (e) => e.id === serverEntry.id
                );
                return protectedVersion || serverEntry;
              }),
              ...protectedEntries.filter(
                (entry) => !serverEntryIds.has(entry.id)
              ),
            ];

            // Missing optimistic entries are added locally, so restore the
            // table's normal newest-first ordering after reconciliation.
            const sortedEntries = mergedEntries.sort(
              (a, b) =>
                new Date(b.start).getTime() - new Date(a.start).getTime()
            );
            const normalizedEntries = enforceSingleRunningTimeEntry(
              sortedEntries
            );
            timeEntriesRef.current = normalizedEntries;
            return normalizedEntries;
          });
          setNewlyLoadedEntries(new Set()); // Clear new entries on reset
          currentPageRef.current = retainedPage;
          // Set tags from the response - only update if they actually changed
          if (data.tags) {
            setAvailableTags((currentTags) => {
              if (JSON.stringify(currentTags) === JSON.stringify(data.tags)) {
                return currentTags; // Keep same reference
              }
              return data.tags;
            });
          }
        } else {
          // Filter out duplicates by ID to prevent React key conflicts
          setTimeEntries((prev) => {
            const existingIds = new Set(
              prev.map((entry: TimeEntry) => entry.id)
            );
            const newEntries = data.timeEntries.filter(
              (entry: TimeEntry) => !existingIds.has(entry.id)
            );

            // Track newly loaded entry IDs
            const newEntryIds = new Set<number>(
              newEntries.map((entry: TimeEntry) => entry.id)
            );
            setNewlyLoadedEntries(newEntryIds);

            // Clear the highlighting after 3 seconds
            setTimeout(() => {
              setNewlyLoadedEntries(new Set());
            }, 3000);

            const normalizedEntries = enforceSingleRunningTimeEntry([
              ...prev,
              ...newEntries,
            ]);
            timeEntriesRef.current = normalizedEntries;
            return normalizedEntries;
          });
          currentPageRef.current = pageToFetch;
        }

        // Only update projects if they actually changed
        setProjects((currentProjects) => {
          if (
            JSON.stringify(currentProjects) === JSON.stringify(data.projects)
          ) {
            return currentProjects; // Keep same reference
          }
          return data.projects;
        });

        setHasMore(data.pagination.hasMore);
        window.dispatchEvent(new Event("deeplog-timeline-ready"));
        refreshTiming.ready = true;
        setSyncStatus("synced");
        setLastSyncTime(new Date());
      } catch (error) {
        recordSyncDiagnostic({ event: "timeline.refresh-error", requestId: refreshTiming.requestId,
          fields: { aborted: syncAbortController.signal.aborted, status: refreshTiming.status,
            superseded: activeSyncAbortControllerRef.current !== syncAbortController } });
        reportRefreshTiming(refreshTiming, syncAbortController.signal.aborted ? "aborted" : "failed");
        const wasAborted =
          syncAbortController.signal.aborted ||
          (error instanceof Error && error.name === "AbortError");
        if (wasAborted) {
          if (activeSyncAbortControllerRef.current === syncAbortController) {
            activeSyncAbortControllerRef.current = null;
            setSyncStatus("synced");
          }
          return;
        }

        // Ignore failures from a request that was superseded by a newer sync.
        if (activeSyncAbortControllerRef.current !== syncAbortController) {
          return;
        }

        console.error("API Error:", error);

        // Set appropriate sync status based on error
        if (
          error instanceof Error &&
          error.message.includes("Session expired")
        ) {
          setSyncStatus("session_expired");
        } else if (!navigator.onLine) {
          setSyncStatus("offline");
        } else {
          setSyncStatus("error");
        }

        // Only show toast for initial load, not for infinite scroll loads
        // And debounce error toasts to prevent spam
        if (resetData && !(error instanceof TogglRateLimitError)) {
          const now = Date.now();
          if (now - lastErrorToastRef.current > 5000) {
            // Max one error toast per 5 seconds
            if (
              error instanceof Error &&
              error.message.includes("Session expired")
            ) {
              toast.error("Session expired. Please reauthenticate.");
            } else {
              toast.error("Failed to fetch data.");
            }
            lastErrorToastRef.current = now;
          }
        }
        // For infinite scroll loads, just throw the error to be handled by the hook
        if (!resetData) {
          throw error;
        }
      } finally {
        timelineTransitionContext.current = {};
        if (!refreshTiming.ready && !refreshTiming.sent) reportRefreshTiming(refreshTiming, "failed");
        const isCurrentRequest =
          activeSyncAbortControllerRef.current === syncAbortController;
        if (isCurrentRequest) {
          activeSyncAbortControllerRef.current = null;
        }
        if (
          showLoadingState &&
          resetData &&
          (isCurrentRequest || activeSyncAbortControllerRef.current === null)
        ) {
          setLoading(false);
        }
      }
    },
    [fromDate, toDate, snapshotScope, checkCacheWrite, timeZone, setProfileTimeZone, setTimeEntries, timeEntriesRef, specialMode, loadSpecialData, isRollingDateRange, protectedTrackingEntryIds, nativeTracking]
  );

  // Load more function for infinite scrolling
  const loadMore = React.useCallback(async () => {
    if (!hasMore || loading || isLoadingMore || (searchMode && searchNeedsRefresh)) return;

    setIsLoadingMore(true);
    try { await fetchData(false, false); } finally { setIsLoadingMore(false); }
  }, [hasMore, loading, isLoadingMore, fetchData, searchMode, searchNeedsRefresh]);

  // Optimized activateCell using React.useCallback to prevent recreation
  const activateCell = React.useCallback(
    (rowIndex: number, cellIndex: number) => {
      // Use a ref to get the latest timeEntries without causing re-creation
      const entry = timeEntriesRef.current[rowIndex];
      if (!entry) return;

      if (window.matchMedia("(max-width: 767px)").matches) {
        const card = tableRef.current?.querySelector(`[data-entry-id="${entry.id}"] [data-testid="mobile-entry-card"]`);
        const field = cellIndex === 3 ? "tags" : cellIndex === 4 ? "time" : cellIndex === 5 ? "duration"
          : cellIndex === (isFullscreen ? 1 : 2) ? "project" : "entry";
        if (cellIndex === 6) {
          card?.dispatchEvent(new CustomEvent("deeplog-mobile-edit", { detail: "entry" }));
        } else if (cellIndex >= 1) {
          card?.dispatchEvent(new CustomEvent("deeplog-mobile-edit", { detail: field }));
        }
        return;
      }

      const editors = [
        null,
        isFullscreen ? "project-selector" : "expandable-description",
        isFullscreen ? "expandable-description" : "project-selector",
        "tag-selector",
        "time-editor",
        "duration-editor",
        "actions-menu",
      ];
      const editor = editors[cellIndex];
      if (!editor) return;
      tableRef.current?.querySelector<HTMLElement>(
        `tr[data-entry-id="${entry.id}"].md\\:table-row [data-testid="${editor}"]`
      )?.click();
    },
    [isFullscreen, timeEntriesRef] // Need isFullscreen to determine column mapping
  );

  const navigateFromDescription = React.useCallback(
    (entryId: number, rowIndex: number) => {
      if (isFullscreen) {
        setSelectedCell({ rowIndex, cellIndex: 3 });
        activateCell(rowIndex, 3);
        return;
      }

      setSelectedCell({ rowIndex, cellIndex: 2 });
      openProject(entryId);
    },
    [activateCell, isFullscreen, openProject]
  );

  // Keep the callback stable for memoized rows. Only activate a destination
  // that actually committed, after the previous editor has unmounted.
  const committedCell = React.useRef(selectedCell);
  const pendingTab = React.useRef<SelectedCell>(null);
  React.useLayoutEffect(() => {
    committedCell.current = selectedCell;
    const target = pendingTab.current;
    pendingTab.current = null;
    if (target && target === selectedCell) {
      activateCell(target.rowIndex, target.cellIndex);
    }
  }, [selectedCell, activateCell]);

  const navigateToNextCell = React.useCallback(
    (wrapToSameRow = false) => {
      const current = committedCell.current;
      if (!current) return;
      const { rowIndex, cellIndex } = current;
      if (cellIndex < 6) {
        const next = { rowIndex, cellIndex: cellIndex + 1 };
        if (next.cellIndex >= 1 && next.cellIndex <= 5) pendingTab.current = next;
        setSelectedCell(next);
      } else if (wrapToSameRow) {
        setSelectedCell({ rowIndex, cellIndex: -1 });
      } else if (rowIndex + 1 < timeEntriesRef.current.length) {
        setSelectedCell({ rowIndex: rowIndex + 1, cellIndex: -1 });
      }
    },
    [timeEntriesRef]
  );

  const navigateToPrevCell = React.useCallback(() => {
    setSelectedCell((currentSelectedCell) => {
      if (!currentSelectedCell) return null;

      // cellIndex -1 = checkbox, 0 = date, 1+ = editable cells
      if (currentSelectedCell.cellIndex > -1) {
        const prevCellIndex = currentSelectedCell.cellIndex - 1;
        return {
          ...currentSelectedCell,
          cellIndex: prevCellIndex,
        };
      } else if (currentSelectedCell.cellIndex === -1) {
        // At checkbox, wrap to previous row's last cell
        if (currentSelectedCell.rowIndex > 0) {
          return {
            rowIndex: currentSelectedCell.rowIndex - 1,
            cellIndex: 6, // Move to last cell of previous row
          };
        }
      }

      return currentSelectedCell; // No change if at the beginning
    });
  }, []);

  const navigateToAdjacentRow = React.useCallback(
    (direction: "up" | "down" | "left" | "right") => {
      setSelectedCell((currentSelectedCell) => {
        if (!currentSelectedCell) return null;

        const rowOffset =
          direction === "down" ? 1 : direction === "up" ? -1 : 0;
        const cellOffset =
          direction === "right" ? 1 : direction === "left" ? -1 : 0;
        const targetRowIndex = currentSelectedCell.rowIndex + rowOffset;
        const targetCellIndex = currentSelectedCell.cellIndex + cellOffset;
        if (
          targetRowIndex < 0 ||
          targetRowIndex >= timeEntriesRef.current.length ||
          targetCellIndex < -1 ||
          targetCellIndex > 6
        ) {
          return currentSelectedCell;
        }

        const targetCell = {
          rowIndex: targetRowIndex,
          cellIndex: targetCellIndex,
        };

        const navigationRecord = {
          origin: { ...currentSelectedCell },
          target: targetCell,
          toastId: getLatestUndoToastId(),
        };
        submitNavigationHistoryRef.current.push(navigationRecord);
        if (submitNavigationHistoryRef.current.length > 100) {
          submitNavigationHistoryRef.current.shift();
        }

        // Optimistic state updaters can register their toast at the end of the
        // event. Capture that final ID so position history follows the exact
        // undo action instead of an unrelated older toast.
        setTimeout(() => {
          navigationRecord.toastId = getLatestUndoToastId();
        }, 0);

        // Let the current editor commit and close before opening its neighbor.
        setTimeout(() => {
          activateCell(targetCell.rowIndex, targetCell.cellIndex);
        }, 0);

        return targetCell;
      });
    },
    [activateCell, timeEntriesRef]
  );

  React.useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  React.useEffect(() => {
    availableTagsRef.current = availableTags;
  }, [availableTags]);

  useTimelineRange(specialMode || !fromDate || !toDate ? null : snapshotScope, currentPageRef, (changed) => {
    if (changed) {
      trackingRevisionRef.current = null;
      nativePaginationCursorRef.current = null;
      timelineSnapshotRef.current = null;
      deferredTrackingChanges.current.clear();
      setHasMore(true);
    }
    void fetchData(changed || currentPageRef.current === 0, true, changed);
  });

  React.useEffect(() => {
    if (!specialMode) return;
    currentPageRef.current = 0;
    if (searchMode && !appliedSearch) { setHasMore(false); return; }
    setHasMore(true);
    void loadSpecialData(true);
    // Only a submitted query or a new context target resets this view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedSearch, searchMode, specialMode, contextId]);

  // Update URL query params when date range changes
  React.useEffect(() => {
    if (!specialMode && !isRollingDateRange && date?.from && date?.to) {
      const params = new URLSearchParams(window.location.search);
      const fromStr = date.fromValue ?? format(date.from, "yyyy-MM-dd");
      const toStr = date.toValue ?? format(date.to, "yyyy-MM-dd");

      params.set("from", fromStr);
      params.set("to", toStr);

      const newUrl = `${window.location.pathname}?${params.toString()}${window.location.hash}`;
      if (newUrl !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        window.history.replaceState({}, "", newUrl);
      }
    }
  }, [date, isRollingDateRange, specialMode]);

  // A phone can suspend after saving to Toggl but before clearing its backup.
  // Recheck the timeline once per new remote snapshot, using the focus guards.
  const remoteTogglRevision = browserTrackingBackend() === "toggl"
    ? deviceProtections.remoteVersions
        .filter(row => row.device !== deviceProtections.device)
        .map(row => row.id + ":" + row.version).sort().join(",")
    : "";
  const refreshedRemoteRevision = React.useRef("");
  // Refresh data when tab becomes visible or window gains focus (with debouncing)
  React.useEffect(() => {
    // Track if this is the initial mount
    let isMounted = false;
    let lastFetchTime = 0;
    const DEBOUNCE_DELAY = 3000; // Minimum 3 seconds between visibility/focus fetches

    // Wait a bit after mount before enabling auto-refresh
    if (!remoteTogglRevision) refreshedRemoteRevision.current = "";
    const mountTimer = setTimeout(() => {
      isMounted = true;
      if (remoteTogglRevision && refreshedRemoteRevision.current !== remoteTogglRevision &&
          document.visibilityState === "visible" && navigator.onLine) {
        debouncedFetch();
      }
    }, 2000);

    const debouncedFetch = () => {
      if (!isMounted || specialMode || nativeTracking) return; // Search membership and centered context stay stable while editing

      // Check live registrations before rolling the date range as well as
      // fetching. Either can replace rows and discard an open editor's draft.
      // Refs also cover focus events before the editing state has rendered.
      if (
        Object.values(activeEditorEntryIdsRef.current).some(
          (entryIds) => entryIds.size > 0
        ) ||
        isEditingCell ||
        isProjectSelectorOpen ||
        isTagSelectorOpen ||
        isActionsMenuOpen ||
        isTimeEditorOpen
      ) {
        return;
      }

      if (isRollingDateRange) {
        const nextDate = getDefaultDateRange(timeZone);
        if (!dateRangesMatch(date, nextDate)) {
          // Updating the range triggers the normal date-change fetch. Avoid
          // first issuing a request with yesterday's stale query parameters.
          setDate(nextDate);
          return;
        }
      }

      // Don't sync if there's an active toast to prevent accidental data loss
      const toastActive = hasActiveToast();
      if (toastActive) {
        return;
      }

      // Don't sync if any entries are currently syncing, pending, or recently synced
      const hasActiveSync = Array.from(entrySyncStatusRef.current.values()).some(
        (status) => status === "syncing" || status === "pending" || status === "synced"
      );
      if (hasActiveSync || protectedEntryIdsRef.current.size > 0) {
        return;
      }

      const now = Date.now();
      if (now - lastFetchTime < DEBOUNCE_DELAY) {
        return; // Skip if we fetched recently
      }
      lastFetchTime = now;

      if (date?.from && date?.to) {
        refreshedRemoteRevision.current = remoteTogglRevision;
        // Silently refresh every page currently loaded so auto-sync does not
        // collapse the expanded result set back to the first page.
        void fetchData(false, true);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        debouncedFetch();
      }
    };

    const handleFocus = () => {
      debouncedFetch();
    };

    const handleOnline = () => { isMounted = true; lastFetchTime = 0; debouncedFetch(); };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("online", handleOnline);

    return () => {
      clearTimeout(mountTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("online", handleOnline);
    };
  }, [
    fetchData,
    specialMode,
    date,
    isRollingDateRange,
    timeZone,
    isEditingCell,
    isProjectSelectorOpen,
    isTagSelectorOpen,
    isActionsMenuOpen,
    isTimeEditorOpen,
    nativeTracking,
    remoteTogglRevision,
  ]);

  // Memoize expensive calculations
  const keyboardNavigationData = React.useMemo(
    () => ({
      currentEntriesLength: timeEntries.length,
      maxCellIndex: 6, // 7 columns: date, description, project, tags, time, duration, actions
    }),
    [timeEntries.length]
  );

  // Handlers for pinning/unpinning entries
  const handlePinEntry = React.useCallback(
    (entry: TimeEntry) => {
      const pinnedEntry: PinnedEntry = {
        id: entry.id.toString(),
        description: entry.description,
        project_name: entry.project_name,
        project_color: entry.project_color,
        tags: entry.tags,
      };
      pinEntry(pinnedEntry);
    },
    [pinEntry]
  );

  const handleUnpinEntry = React.useCallback(
    (id: string) => {
      unpinEntry(id);
    },
    [unpinEntry]
  );

  const handleStartTimerFromPinned = React.useCallback(
    (entry: PinnedEntry) => {
      // Decrypt the description if it's encrypted (since startNewTimeEntry expects plaintext)
      let description = entry.description;
      const entryId = parseInt(entry.id, 10);

      if (
        encryption.isE2EEEnabled &&
        encryption.isUnlocked &&
        encryption.isEntryEncrypted(entryId)
      ) {
        const sessionKey = encryption.getSessionKey();
        if (sessionKey) {
          try {
            description = decryptDescription(
              entry.description,
              sessionKey,
              entryId
            );
          } catch (error) {
            console.error(
              "[E2EE] Failed to decrypt pinned entry description:",
              error
            );
          }
        }
      }

      startNewTimeEntry(
        description,
        entry.project_name,
        entry.project_color,
        entry.tags
      );
    },
    [startNewTimeEntry, encryption]
  );

  // Stable functions for keyboard navigation
  const handleNewTimer = React.useCallback(() => {
    startNewTimeEntry();
  }, [startNewTimeEntry]);

  const handleNewStoppedEntry = React.useCallback(() => {
    const now = new Date().toISOString();
    startNewTimeEntry("", "No Project", "#6b7280", [], now);
  }, [startNewTimeEntry]);

  // Stable callbacks for pinned entries container
  const handlePinnedNewTimer = React.useCallback(() => {
    setShowPinnedEntriesValue(false);
    handleNewTimer();
  }, [setShowPinnedEntriesValue, handleNewTimer]);

  const handlePinnedNewEntry = React.useCallback(() => {
    setShowPinnedEntriesValue(false);
    handleNewStoppedEntry();
  }, [setShowPinnedEntriesValue, handleNewStoppedEntry]);

  const handleNewEntryClick = React.useCallback(() => {
    // If already showing pinned entries, create empty timer
    if (showPinnedEntriesRef.current) {
      setShowPinnedEntriesValue(false);
      handleNewTimer();
      return;
    }

    // If we have pinned entries, show them
    if (pinnedEntries.length > 0) {
      setShowPinnedEntriesValue(true);

      // Auto-hide after 3 seconds
      setTimeout(() => {
        setShowPinnedEntriesValue(false);
      }, 3000);
      return;
    }

    // No pinned entries, just create new timer
    handleNewTimer();
  }, [pinnedEntries.length, handleNewTimer, setShowPinnedEntriesValue]);

  const handleRefreshData = React.useCallback(() => {
    if (date?.from && date?.to) {
      // Replace the current data while retaining the number of pages already
      // loaded. The next Load More request will continue from that boundary.
      void fetchData(false, true);
    }
  }, [date, fetchData]);

  React.useEffect(() => {
    return deepLogFrontendHost().subscribeRefreshShortcut?.(() => {
      // A host reload must never tear down an editor or discard an undo.
      if (isEditingCell || isProjectSelectorOpen || isTagSelectorOpen ||
          isTimeEditorOpen || isActionsMenuOpen || searchBulkOpen || bulkHistoryOpen ||
          bulkStoreRef.current?.hasUnsettled() ||
          Object.values(activeEditorEntryIdsRef.current).some(ids => ids.size > 0)) {
        toast.info("Finish editing before refreshing.");
        return;
      }
      if (hasActiveToast()) return;
      if (isRollingDateRange && !specialMode) {
        const current = getDefaultDateRange(timeZone);
        if (!dateRangesMatch(date, current)) {
          setDate(current); // The date change triggers its own fetch.
          return;
        }
      }
      handleRefreshData();
    });
  }, [isEditingCell, isProjectSelectorOpen, isTagSelectorOpen, isTimeEditorOpen,
    isActionsMenuOpen, searchBulkOpen, bulkHistoryOpen, isRollingDateRange,
    specialMode, timeZone, date, handleRefreshData]);

  const handleSummarizeEntry = React.useCallback(
    async (entry: TimeEntry) => {
      if (entry.id < 0) {
        toast.info("Sync this new entry before generating a summary");
        return;
      }

      const entryStatus = entrySyncStatusRef.current.get(entry.id);
      if (entryStatus === "pending" || entryStatus === "syncing") {
        toast.info("Finish syncing this entry before generating a summary");
        return;
      }
      if (entryAiSummaryStatus.get(entry.id) === "processing") {
        toast.info("A summary is already being generated for this entry");
        return;
      }

      const sessionToken = localStorage.getItem("toggl_session_token");
      if (!sessionToken) {
        toast.error("Toggl session is missing");
        return;
      }

      const startDate = new Date(entry.start);
      const endDate = entry.stop ? new Date(entry.stop) : new Date();
      if (
        Number.isNaN(startDate.getTime()) ||
        Number.isNaN(endDate.getTime()) ||
        endDate <= startDate
      ) {
        toast.error("This entry does not have a valid time range");
        return;
      }

      setEntryAiSummaryStatus((current) =>
        new Map(current).set(entry.id, "processing")
      );
      const toastId = toast.loading("Generating recall summary...");

      try {
        const response = await apiFetch(
          "/api/cron/summarize-time-entries",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-toggl-session-token": sessionToken,
            },
            body: JSON.stringify({
              entryId: entry.id,
              startDate: startDate.toISOString(),
              endDate: endDate.toISOString(),
            }),
          }
        );
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(data.error || data.details || "Summary request failed");
        }

        const result = data.results?.find(
          (candidate: { entryId?: number }) => candidate.entryId === entry.id
        );
        if (result?.status !== "summarized" || !result.entry) {
          const reason = result?.reason;
          const message =
            reason === "no_overlapping_transcript"
              ? "No overlapping archive transcript was found"
              : reason === "already_summarized"
                ? "This entry already has a summary"
                : reason === "encrypted_description"
                  ? "Encrypted descriptions cannot be summarized on the server"
                  : reason === "description_limit"
                    ? "The description is too long to append a summary"
                    : result?.error || "Summary could not be generated";
          throw new Error(message);
        }

        setTimeEntries((currentEntries) =>
          currentEntries.map((currentEntry) =>
            currentEntry.id === entry.id
              ? {
                  ...currentEntry,
                  description:
                    typeof result.entry.description === "string"
                      ? result.entry.description
                      : currentEntry.description,
                }
              : currentEntry
          )
        );
        setEntryAiSummaryStatus((current) =>
          new Map(current).set(entry.id, "updated")
        );
        toast.success("Recall summary added", { id: toastId });
        window.setTimeout(() => {
          setEntryAiSummaryStatus((current) => {
            const next = new Map(current);
            if (next.get(entry.id) === "updated") next.delete(entry.id);
            return next;
          });
        }, 4000);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Summary request failed";
        setEntryAiSummaryStatus((current) =>
          new Map(current).set(entry.id, "error")
        );
        if (error instanceof TogglRateLimitError) toast.dismiss(toastId);
        else toast.error(message, { id: toastId });
        window.setTimeout(() => {
          setEntryAiSummaryStatus((current) => {
            const next = new Map(current);
            if (next.get(entry.id) === "error") next.delete(entry.id);
            return next;
          });
        }, 5000);
      }
    },
    [entryAiSummaryStatus, setTimeEntries]
  );

  const handleDeleteSelected = React.useCallback(() => {
    if (selectedCell) {
      const entry = timeEntries[selectedCell.rowIndex];
      if (entry) {
        handleDelete(entry);
      }
    }
  }, [selectedCell, timeEntries, handleDelete]);

  const handleDeleteSelectedWithConfirmation = React.useCallback(() => {
    const entry = getSelectedCellEntry();
    if (entry) {
      setEntryToDelete(entry);
      deleteDialogOpenRef.current = true;
      setDeleteDialogOpen(true);
    }
  }, [getSelectedCellEntry]);

  const handleDeleteWithConfirmation = React.useCallback((entry: TimeEntry) => {
    setEntryToDelete(entry);
    deleteDialogOpenRef.current = true;
    setDeleteDialogOpen(true);
  }, []);

  const handleConfirmDelete = React.useCallback((confirmation?: string) => {
    if (entryToDelete) {
      handleDelete(entryToDelete,confirmation);
      // Don't clear selectedCell - handleDelete now maintains it
      setEntryToDelete(null);
    }
  }, [entryToDelete, handleDelete]);

  React.useEffect(() => {
    const refresh = () => { setSyncStatus("syncing"); void fetchData(false); };
    window.addEventListener("deeplog-shared-refreshed", refresh);
    return () => window.removeEventListener("deeplog-shared-refreshed", refresh);
  }, [fetchData]);

  const handleReauthenticate = React.useCallback(() => {
    if (readPair()?.connected && browserTrackingBackend() === "toggl") {
      window.dispatchEvent(new Event("deeplog-shared-session"));
      return;
    }
    // Clear the session token and redirect to login
    localStorage.removeItem("toggl_session_token");
    window.location.reload(); // This will trigger the welcome form
  }, []);

  const handleRetrySync = React.useCallback(async (entryId: number) => {
    const syncQueue = syncQueueRef.current;

    // Check if this entry has queued operations that failed
    if (syncQueue.hasPendingOperations(entryId)) {
      setEntrySyncStatus((prev) => {
        const next = new Map(prev);
        next.set(entryId, "syncing");
        return next;
      });

      try {
        const results = await syncQueue.retryFailedOperations(entryId);
        const allSucceeded = results.every((r) => r.success);

        setEntrySyncStatus((prev) => {
          const next = new Map(prev);
          next.set(entryId, allSucceeded ? "synced" : "error");
          return next;
        });

        if (allSucceeded) {
          toast.success("Operations synced successfully");
          // Clear synced status after 2 seconds
          setTimeout(() => {
            setEntrySyncStatus((prev) => {
              const next = new Map(prev);
              next.delete(entryId);
              return next;
            });
          }, 2000);
        } else {
          toast.error("Some operations failed to sync");
        }
      } catch (error) {
        console.error("Retry failed:", error);
        setEntrySyncStatus((prev) => {
          const next = new Map(prev);
          next.set(entryId, "error");
          return next;
        });
        if (!(error instanceof TogglRateLimitError)) toast.error("Retry failed. Please try again.");
      }

      return;
    }

    // Get the stored retry function (existing logic)
    const retryFn = entryRetryFunctions.current.get(entryId);

    if (!retryFn) {
      console.warn(`No retry function found for entry ${entryId}`);
      // Clear error status if no retry function
      setEntrySyncStatus((prev) => {
        const next = new Map(prev);
        next.delete(entryId);
        return next;
      });
      return;
    }

    // Mark as syncing
    setEntrySyncStatus((prev) => {
      const next = new Map(prev);
      next.set(entryId, "syncing");
      return next;
    });

    try {
      // Retry the API call
      await retryFn();

      // Mark as synced and clear retry function
      setEntrySyncStatus((prev) => {
        const next = new Map(prev);
        next.set(entryId, "synced");
        return next;
      });
      entryRetryFunctions.current.delete(entryId);

      // Clear synced status after 2 seconds
      setTimeout(() => {
        setEntrySyncStatus((prev) => {
          const next = new Map(prev);
          next.delete(entryId);
          return next;
        });
      }, 2000);
    } catch (error) {
      console.error("Retry failed:", error);
      const errorMessage =
        error instanceof Error && error.message
          ? error.message
          : "Retry failed. Please try again.";

      // Mark as error again
      setEntrySyncStatus((prev) => {
        const next = new Map(prev);
        next.set(entryId, "error");
        return next;
      });

      if (!(error instanceof TogglRateLimitError)) toast.error(errorMessage);
    }
  }, []);

  // Stable cell selection callback
  const handleSelectCell = React.useCallback(
    (rowIndex: number, cellIndex: number) => {
      setSelectedCell({ rowIndex, cellIndex });
    },
    []
  );

  // Handle checkbox toggle for multi-select
  // Without shift: toggle individual row (add/remove from set)
  // With shift: extend selection to create contiguous range
  const handleCheckboxToggle = React.useCallback(
    (rowIndex: number, shiftKey: boolean = false) => {
      const currentRows = selectedRowsRef.current;
      const isSelected = currentRows.has(rowIndex);

      if (shiftKey && currentRows.size > 0) {
        // Shift+click: create contiguous range from last selected to this row
        const sortedRows = Array.from(currentRows).sort((a, b) => a - b);
        const lastSelected = sortedRows[sortedRows.length - 1];
        const start = Math.min(lastSelected, rowIndex);
        const end = Math.max(lastSelected, rowIndex);

        const newRows = new Set(currentRows);
        for (let i = start; i <= end; i++) {
          newRows.add(i);
        }
        setSelectedRows(newRows);
      } else {
        // Normal click: toggle individual row
        const newRows = new Set(currentRows);
        if (isSelected) {
          newRows.delete(rowIndex);
        } else {
          newRows.add(rowIndex);
        }
        setSelectedRows(newRows);
      }
    },
    [] // No dependencies - uses ref to read current value
  );

  // Hover handlers for checkbox visibility
  const handleRowMouseEnter = React.useCallback((rowIndex: number) => {
    // Only set hover if no rows are selected (checkboxes aren't already visible)
    if (selectedRowsRef.current.size === 0) {
      setHoveredRowIndex(rowIndex);
    }
  }, []);

  const handleRowMouseLeave = React.useCallback(() => {
    // Only clear hover if no rows are selected
    if (selectedRowsRef.current.size === 0) {
      setHoveredRowIndex(null);
    }
  }, []);

  // Select all rows
  const handleSelectAll = React.useCallback(() => {
    if (decryptedEntries.length > 0) {
      const allRows = new Set<number>();
      for (let i = 0; i < decryptedEntries.length; i++) {
        allRows.add(i);
      }
      setSelectedRows(allRows);
    }
  }, [decryptedEntries.length]);

  // Select all the way up from current position
  const handleSelectAllUp = React.useCallback(() => {
    const currentRow = selectedCell?.rowIndex ?? 0;
    if (decryptedEntries.length > 0) {
      const rows = new Set<number>();
      for (let i = 0; i <= currentRow; i++) {
        rows.add(i);
      }
      setSelectedRows(rows);
    }
  }, [selectedCell, decryptedEntries.length]);

  // Select all the way down from current position
  const handleSelectAllDown = React.useCallback(() => {
    const currentRow = selectedCell?.rowIndex ?? 0;
    if (decryptedEntries.length > 0) {
      const rows = new Set<number>();
      for (let i = currentRow; i < decryptedEntries.length; i++) {
        rows.add(i);
      }
      setSelectedRows(rows);
    }
  }, [selectedCell, decryptedEntries.length]);

  // Keyboard navigation
  const awaitingPinnedNumberRef = React.useRef(false);
  const pinnedTimeoutIdRef = React.useRef<NodeJS.Timeout | null>(null);

  // Escape cancels an active data sync before dialogs or editors consume it.
  // With no active sync, Escape continues through the existing UI handlers.
  React.useEffect(() => {
    const handleSyncCancelKeyDown = (e: KeyboardEvent) => {
      if (deepLogFrontendHost().isActive?.() === false) return;
      if (e.key === "Escape" && handleCancelSync()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    document.addEventListener("keydown", handleSyncCancelKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleSyncCancelKeyDown, true);
    };
  }, [handleCancelSync]);

  // Opening Retrace is independent of table navigation and row editing.
  // Capture before editors/menus can consume the event, after shortcut remapping
  // at window capture. Keep the current editor and its unsaved changes intact.
  React.useEffect(() => {
    const handleRetraceKeyDown = (e: KeyboardEvent) => {
      if (deepLogFrontendHost().isActive?.() === false) return;
      if (
        e.defaultPrevented || e.isComposing ||
        document.documentElement.hasAttribute("data-settings-open") ||
        e.key.toLowerCase() !== "p" ||
        !(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey ||
        !selectedCell
      ) return;

      const target = e.target as HTMLElement | null;
      const inRow = target?.closest?.('[data-entry-id], [data-row-editor-content="true"]');
      // Other page inputs and dialogs do not operate on the selected entry.
      if (!inRow && target?.closest?.('input, textarea, [contenteditable="true"], [role="textbox"], [role="dialog"]')) return;

      const entry = getSelectedCellEntry();
      if (!entry) return;
      e.preventDefault();
      e.stopPropagation();
      const startTimestamp = new Date(entry.start).getTime();
      window.location.href = (deepLogFrontendHost().timelineUrl?.(startTimestamp) ?? `retrace://timeline?t=${startTimestamp}`);
    };

    document.addEventListener("keydown", handleRetraceKeyDown, true);
    return () => document.removeEventListener("keydown", handleRetraceKeyDown, true);
  }, [selectedCell, getSelectedCellEntry]);

  // Capture before row editors, while preserving unsaved edits and selection.
  React.useEffect(() => {
    const handleAnalyticsKeyDown = (e: KeyboardEvent) => {
      if (deepLogFrontendHost().isActive?.() === false) return;
      if (e.defaultPrevented || e.isComposing || e.repeat ||
          document.documentElement.hasAttribute("data-settings-open") ||
          document.documentElement.hasAttribute("data-shortcut-recording") ||
          e.code !== "KeyP" || !(e.ctrlKey || e.metaKey) || !e.shiftKey || !e.altKey || !selectedCell) return;
      const target = e.target as HTMLElement | null;
      const inRow = target?.closest?.('[data-entry-id], [data-row-editor-content="true"]');
      if (!inRow && target?.closest?.('input, textarea, [contenteditable="true"], [role="textbox"], [role="dialog"]')) return;
      const entry = getSelectedCellEntry();
      if (!entry) return;
      e.preventDefault();
      e.stopPropagation();
      void openBbAnalytics(entry).catch(error => toast.error(error instanceof Error ? error.message : "Could not open BB analytics."));
    };
    document.addEventListener("keydown", handleAnalyticsKeyDown, true);
    return () => document.removeEventListener("keydown", handleAnalyticsKeyDown, true);
  }, [selectedCell, getSelectedCellEntry]);

  // Toast actions may submit from anywhere, but text editors own text undo.
  React.useEffect(() => {
    const handleToastActionKeyDown = (e: KeyboardEvent) => {
      if (deepLogFrontendHost().isActive?.() === false) return;
      if ((e.target as HTMLElement | null)?.closest?.('[data-mobile-entry-form], [data-mobile-timer-drawer]')) return;
      if (
        e.key === "Enter" &&
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        triggerToastSubmit(e)
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (
        e.key.toLowerCase() === "z" &&
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey
      ) {
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (
          activeEditorEntryIdsRef.current.description.size > 0 ||
          activeEditorEntryIdsRef.current.duration.size > 0 ||
          target?.closest('input, textarea, [contenteditable="true"], [role="textbox"]')
        ) return;

        const undoResult = triggerUndo();
        if (!undoResult) return;

        e.preventDefault();
        e.stopPropagation();

        const navigationHistory = submitNavigationHistoryRef.current;
        const navigationIndex = navigationHistory.findLastIndex(
          (navigation) => navigation.toastId === undoResult.toastId
        );

        if (navigationIndex !== -1) {
          const [navigation] = navigationHistory.splice(navigationIndex, 1);
          const isStillAtNavigationTarget =
            selectedCell?.rowIndex === navigation.target.rowIndex &&
            selectedCell.cellIndex === navigation.target.cellIndex;

          if (isStillAtNavigationTarget) {
            setSelectedCell(navigation.origin);
            setTimeout(() => {
              activateCell(
                navigation.origin.rowIndex,
                navigation.origin.cellIndex
              );
            }, 0);
          }
        }
      }
    };

    document.addEventListener("keydown", handleToastActionKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleToastActionKeyDown, true);
    };
  }, [activateCell, selectedCell]);

  React.useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (deepLogFrontendHost().isActive?.() === false) return;
      if (e.defaultPrevented || e.isComposing) return;
      // Toolbar controls and dialogs retain native focus; entry cells keep grid navigation.
      const nativeTarget = e.target instanceof HTMLElement ? e.target : null;
      if (nativeTarget?.closest('[role="dialog"], [role="menu"]') ||
          (nativeTarget?.closest('button, a, summary, [role="button"]') && !nativeTarget.closest('tr[data-entry-id]'))) return;
      // Held arrows must keep moving the selector and cancel native scrolling.
      // Continue suppressing repeats for actions such as deleting or starting timers.
      if (e.repeat && !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
      // Mobile drawers may have focus on a button or heading, rather than an input.
      if (window.matchMedia("(max-width: 767px)").matches &&
          document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
      if (document.documentElement.hasAttribute("data-settings-open") || searchBulkOpen || bulkHistoryOpen) return;
      if ((e.target as HTMLElement | null)?.closest?.("[data-entry-search-controls]")) return;
      // Log ALL 'c' key presses to debug Option+C with comprehensive event properties
      if (e.key.toLowerCase() === 'c' || e.code === 'KeyC') {
        console.log('[Global KeyDown] Key event detected:', {
          key: e.key,
          code: e.code,
          keyCode: e.keyCode,
          which: e.which,
          altKey: e.altKey,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          shiftKey: e.shiftKey,
          charCode: 'charCode' in e ? (e as KeyboardEvent & { charCode: number }).charCode : undefined,
          type: e.type,
          isTrusted: e.isTrusted
        });
      }

      // Don't handle shortcuts if user is typing in an input/textarea OR editing a cell
      const activeElement = document.activeElement;
      const isInInput =
        activeElement?.tagName === "INPUT" ||
        activeElement?.tagName === "TEXTAREA" ||
        activeElement?.tagName === "SELECT" ||
        (activeElement as HTMLElement)?.contentEditable === "true" ||
        activeElement?.getAttribute("role") === "textbox";

      // If we're editing a cell, any selector is open, or actions menu is open, don't handle global navigation
      // Exception: allow action shortcuts (d, x, c, s, p) to work when actions menu is open
      // Note: 'p' with Cmd/Ctrl is NOT an action shortcut (it's for Pendant/Retrace navigation)
      const isActionShortcut = ["d", "x", "c", "ç", "s", "p"].includes(
        e.key.toLowerCase()
      ) && !(e.metaKey || e.ctrlKey);

      // Cmd/Ctrl+Enter unmounts the description editor immediately, while the
      // parent editing flag can remain true until React flushes the effect.
      // If Tab lands in that gap, treat it as navigation from the description
      // instead of letting the browser move focus to the page body.
      const descriptionCellIndex = isFullscreen ? 2 : 1;
      const selectedDescriptionEntry =
        selectedCell?.cellIndex === descriptionCellIndex
          ? timeEntriesRef.current[selectedCell.rowIndex]
          : undefined;
      const isTabLeavingJustClosedDescription =
        e.key === "Tab" &&
        isEditingCell &&
        selectedDescriptionEntry?.id ===
          justClosedDescriptionEntryIdRef.current;

      if (e.key.toLowerCase() === 'c' || e.code === 'KeyC') {
        console.log('[Global KeyDown] After checks - isInInput:', isInInput, 'isEditingCell:', isEditingCell, 'isActionShortcut:', isActionShortcut, 'will return:', (isEditingCell || isProjectSelectorOpen || isTagSelectorOpen || isTimeEditorOpen || (isActionsMenuOpen && !isActionShortcut)));
      }

      if (
        (isEditingCell && !isTabLeavingJustClosedDescription) ||
        isProjectSelectorOpen ||
        isTagSelectorOpen ||
        isTimeEditorOpen ||
        (isActionsMenuOpen && !isActionShortcut)
      )
        return;

      // Handle 'n' key - show pinned entries if available, otherwise create new timer
      if (e.key.toLowerCase() === "n" && !isInInput) {
        e.preventDefault();

        // If already showing pinned entries, create new timer
        if (awaitingPinnedNumberRef.current) {
          awaitingPinnedNumberRef.current = false;
          setShowPinnedEntriesValue(false);
          if (pinnedTimeoutIdRef.current)
            clearTimeout(pinnedTimeoutIdRef.current);
          handleNewTimer();
          return;
        }

        // If we have pinned entries, show them and wait for action
        if (pinnedEntries.length > 0) {
          awaitingPinnedNumberRef.current = true;
          setShowPinnedEntriesValue(true);

          // Clear any existing timeout
          if (pinnedTimeoutIdRef.current)
            clearTimeout(pinnedTimeoutIdRef.current);

          // Reset after 3 seconds if no action is taken
          pinnedTimeoutIdRef.current = setTimeout(() => {
            awaitingPinnedNumberRef.current = false;
            setShowPinnedEntriesValue(false);
          }, 3000);
          return;
        }

        // No pinned entries, just create new timer
        handleNewTimer();
        return;
      }

      // Handle 'e' key - create new stopped entry
      if (e.key.toLowerCase() === "e" && !isInInput) {
        e.preventDefault();

        // If showing pinned entries, close them first
        if (awaitingPinnedNumberRef.current) {
          awaitingPinnedNumberRef.current = false;
          setShowPinnedEntriesValue(false);
          if (pinnedTimeoutIdRef.current)
            clearTimeout(pinnedTimeoutIdRef.current);
        }

        handleNewStoppedEntry();
        return;
      }

      // If waiting for a number after 'n'
      if (awaitingPinnedNumberRef.current && !isInInput) {
        const num = parseInt(e.key);
        if (!isNaN(num) && num >= 1 && num <= 9) {
          e.preventDefault();
          awaitingPinnedNumberRef.current = false;
          setShowPinnedEntriesValue(false);
          if (pinnedTimeoutIdRef.current)
            clearTimeout(pinnedTimeoutIdRef.current);

          const index = num - 1;
          if (index < pinnedEntries.length) {
            handleStartTimerFromPinned(pinnedEntries[index]);
          } else {
            toast.error(`No pinned entry at position ${num}`);
          }
          return;
        }
      }

      // Only handle plain 'r' for refresh, allow Cmd+R/Ctrl+R for browser refresh
      // Block refresh if there's an active toast to prevent accidental data loss
      if (
        e.key.toLowerCase() === "r" &&
        !isInInput &&
        !e.ctrlKey &&
        !e.metaKey
      ) {
        const toastActive = hasActiveToast();
        if (toastActive) {
          // Don't refresh while toast is showing
          return;
        }
        e.preventDefault();
        handleRefreshData();
        return;
      }

      if (e.key === "Backspace" && (e.metaKey || e.ctrlKey) && !isInInput) {
        e.preventDefault();
        handleDeleteSelectedWithConfirmation();
        return;
      }

      if (
        e.key.toLowerCase() === "z" &&
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        !e.defaultPrevented &&
        !isInInput &&
        activeEditorEntryIdsRef.current.description.size === 0 &&
        activeEditorEntryIdsRef.current.duration.size === 0 &&
        triggerUndo()
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (
        e.key.toLowerCase() === "f" &&
        !isInInput &&
        !e.metaKey &&
        !e.ctrlKey
      ) {
        e.preventDefault();
        handleFullscreenToggle();
        return;
      }

      // Cmd+Option+R: Reset date range to last 7 days
      // Note: Use e.code instead of e.key because Cmd+Option+R produces '®' on Mac
      if (
        e.code === "KeyR" &&
        e.altKey &&
        (e.metaKey || e.ctrlKey) &&
        !isInInput
      ) {
        e.preventDefault();
        e.stopPropagation();
        if (bulk.store.hasUnsettled()) { setBulkHistoryOpen(true); return; }
        router.push('/');
        return;
      }

      // Cmd+A: Prevent select all when not in input
      if (
        e.key.toLowerCase() === "a" &&
        (e.metaKey || e.ctrlKey) &&
        !isInInput
      ) {
        e.preventDefault();
        return;
      }

      // Option+P: Generate a recall summary for the focused time entry.
      // Use e.code because macOS may report Option+P as the "π" character.
      if (
        e.code === "KeyP" &&
        e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !isInInput &&
        selectedCell
      ) {
        e.preventDefault();
        e.stopPropagation();
        const entry = getSelectedCellEntry();
        if (entry) void handleSummarizeEntry(entry);
        return;
      }

      // Option+Shift+P: Open Retrace dashboard with the selected entry's time range.
      // Use e.code because Option+Shift+P can produce a special character on macOS.
      if (
        e.code === "KeyP" &&
        e.altKey &&
        e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !isInInput &&
        selectedCell
      ) {
        e.preventDefault();
        e.stopPropagation();
        const entry = getSelectedCellEntry();
        if (entry) {
          const start = encodeURIComponent(entry.start);
          const end = encodeURIComponent(entry.stop || new Date().toISOString());
          window.location.href = (deepLogFrontendHost().dashboardUrl?.(start, end) ?? `retrace://dashboard?start=${start}&end=${end}`);
        }
        return;
      }

      // Cmd+P: Open DeepLog archive in new tab with selected entry's time range
      if (
        e.code === "KeyP" &&
        (e.metaKey || e.ctrlKey) &&
        !e.shiftKey &&
        !e.altKey &&
        !isInInput &&
        selectedCell
      ) {
        e.preventDefault();
        e.stopPropagation();
        const entry = getSelectedCellEntry();
        if (entry) {
          const endDateObj = entry.stop ? new Date(entry.stop) : new Date();

          // Check if start and end are on the same day
          const sameDay = formatDateInTimeZone(entry.start, timeZone) === formatDateInTimeZone(endDateObj, timeZone);

          let query: string;
          if (sameDay) {
            // Format: "2025-11-04 from 3:48am to 3:49am"
            const dateStr = formatDateInTimeZone(entry.start, timeZone);
            const startTimeStr = formatTimeInTimeZone(entry.start, timeZone, { compact: true });
            const endTimeStr = formatTimeInTimeZone(endDateObj, timeZone, { compact: true });
            query = `${dateStr} from ${startTimeStr} to ${endTimeStr}`;
          } else {
            // Format: "2025-11-02 11:25am to 2025-11-03 1:35pm"
            const startFormatted = formatDateTimeInTimeZone(entry.start, timeZone);
            const endFormatted = formatDateTimeInTimeZone(endDateObj, timeZone);
            query = `${startFormatted} to ${endFormatted}`;
          }

          openPendant(`/pendant?${new URLSearchParams({ q: query, from: new Date(entry.start).toISOString(), to: endDateObj.toISOString() })}`);
        }
        return;
      }

      // Cmd+Period: Refocus selector to a row within current viewport (middle)
      if (e.key === "." && (e.metaKey || e.ctrlKey) && !isInInput) {
        e.preventDefault();

        const container = tableRef.current;
        if (!container || timeEntries.length === 0) return;

        // Find the row closest to the middle of the viewport
        const containerRect = container.getBoundingClientRect();
        const viewportMiddle = containerRect.top + containerRect.height / 2;
        const rows = container.querySelectorAll("[data-entry-id]");

        let targetEntryId: number | undefined;
        let closestDistance = Infinity;

        for (let i = 0; i < rows.length; i++) {
          const row = rows[i] as HTMLElement;
          const rowRect = row.getBoundingClientRect();

          // Check if row is visible in viewport
          const isVisible =
            rowRect.bottom > containerRect.top &&
            rowRect.top < containerRect.bottom;

          if (isVisible) {
            // Calculate distance from row center to viewport middle
            const rowCenter = rowRect.top + rowRect.height / 2;
            const distance = Math.abs(rowCenter - viewportMiddle);

            if (distance < closestDistance) {
              closestDistance = distance;
              targetEntryId = Number(row.dataset.entryId);
            }
          }
        }

        // An open mobile drawer can keep two DOM rows for one entry.
        const targetRowIndex = timeEntries.findIndex(entry => entry.id === targetEntryId);
        if (targetRowIndex < 0) return;
        setSelectedCell({
          rowIndex: targetRowIndex,
          cellIndex: selectedCell?.cellIndex ?? 0,
        });
        return;
      }

      // Option+Number: Jump to specific column (before isInInput check)
      if (
        e.altKey &&
        /^Digit[1-6]$/.test(e.code) &&
        selectedCell &&
        !isInInput
      ) {
        e.preventDefault();
        const targetColumn = Number.parseInt(e.code.replace("Digit", ""));
        setSelectedCell({
          ...selectedCell,
          cellIndex: targetColumn,
        });
        return;
      }

      // Navigation shortcuts (only when not in input)
      if (isInInput) {
        return;
      }

      // Don't handle navigation keys if any dialog is open
      // Exception: allow action shortcuts (d, x, c, s, p) to work even when dialogs are open
      const anyDialogOpen =
        deleteDialogOpen ||
        splitDialogOpen ||
        combineDialogOpen ||
        multiSelectMenuOpen ||
        deleteDialogOpenRef.current ||
        splitDialogOpenRef.current ||
        combineDialogOpenRef.current;

      if (anyDialogOpen && !isActionShortcut) {
        return;
      }

      // Normalize key to lowercase for case-insensitive comparison
      const key = e.altKey && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();
      if (key === "u") {
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || selectedRows.size > 1) return;
        const entry = selectedRows.size === 1 ? timeEntries[[...selectedRows][0]] : selectedCell && getSelectedCellEntry();
        const pair = readVisiblePair();
        if (!entry || entry.recoverySaving || !pair?.connected || entry.id <= 0) return;
        e.preventDefault();
        if (bulk.store.isLocked(entry.id)) { setBulkHistoryOpen(true); return; }
        void toggleEntrySharing(pair, entry.id);
        return;
      }
      if (["enter", "d", "t", "p", "c", "ç", "s", "x"].includes(key)) {
        const ids = selectedRows.size ? [...selectedRows].map(index => timeEntries[index]?.id) : selectedCell ? [timeEntries[selectedCell.rowIndex]?.id] : [];
        if (ids.some(id => id !== undefined && bulk.store.isLocked(id))) { e.preventDefault(); setBulkHistoryOpen(true); return; }
      }

      // Helper function for Shift+Down selection (used by arrowdown and j)
      const handleShiftDownSelection = () => {
        const currentRow = selectedCell?.rowIndex ?? 0;
        const maxRow = keyboardNavigationData.currentEntriesLength - 1;

        setSelectedRows((prevRows) => {
          const newRows = new Set(prevRows);
          const lastDirection = lastSelectionDirectionRef.current;

          console.log("🔽 SHIFT+DOWN:");
          console.log("  Current Row:", currentRow);
          console.log("  Last Direction:", lastDirection);
          console.log("  Selected Cell:", selectedCell);
          console.log(
            "  Rows BEFORE:",
            Array.from(prevRows).sort((a, b) => a - b)
          );
          console.log("  newRows.size BEFORE logic:", newRows.size);

          // If no selection, start with current row
          if (newRows.size === 0 && selectedCell) {
            console.log("  🆕 No selection, adding current row:", currentRow);
            newRows.add(currentRow);
          }

          console.log("  newRows.size AFTER initial check:", newRows.size);
          console.log("  Current row in newRows?", newRows.has(currentRow));

          // Ensure current row is in selection (important when changing direction)
          if (!newRows.has(currentRow) && selectedCell) {
            console.log(
              "  🔧 Current row not in selection, adding it:",
              currentRow
            );
            newRows.add(currentRow);
          }

          // Move down and add next row
          if (currentRow < maxRow) {
            const nextRow = currentRow + 1;

            // If direction changed from up to down, we need to handle unwinding
            if (lastDirection === "up") {
              // Only deselect current row if there are multiple rows selected (unwinding)
              // If only one row is selected, keep it as the anchor point
              console.log(
                "  🔍 Checking direction change - newRows.size:",
                newRows.size
              );
              if (newRows.size > 1) {
                console.log(
                  "  ⚠️ Direction changed! Multiple rows selected, deleting current row:",
                  currentRow
                );
                newRows.delete(currentRow);
              } else {
                console.log(
                  "  ⚠️ Direction changed! Single row selected, keeping as anchor:",
                  currentRow
                );
              }
            }

            // If continuing down and next row is already selected, deselect current row
            if (lastDirection === "down" && newRows.has(nextRow)) {
              console.log(
                "  ↩️ Continuing down, next row already selected. Deleting current row:",
                currentRow
              );
              newRows.delete(currentRow);
            }

            console.log("  ➕ Adding next row:", nextRow);
            newRows.add(nextRow);
            // Update selectedCell to the new row
            setSelectedCell({
              rowIndex: nextRow,
              cellIndex: selectedCell?.cellIndex ?? -1,
            });
          }

          // Update direction
          if (currentRow < maxRow) {
            lastSelectionDirectionRef.current = "down";
          }

          console.log(
            "  Rows AFTER:",
            Array.from(newRows).sort((a, b) => a - b)
          );
          console.log("  New Direction:", lastSelectionDirectionRef.current);
          return newRows;
        });
      };

      // Helper function for Shift+Up selection (used by arrowup and k)
      const handleShiftUpSelection = () => {
        const currentRow = selectedCell?.rowIndex ?? 0;

        setSelectedRows((prevRows) => {
          const newRows = new Set(prevRows);
          const lastDirection = lastSelectionDirectionRef.current;

          console.log("🔼 SHIFT+UP:");
          console.log("  Current Row:", currentRow);
          console.log("  Last Direction:", lastDirection);
          console.log(
            "  Rows BEFORE:",
            Array.from(prevRows).sort((a, b) => a - b)
          );

          // If no selection, start with current row
          if (newRows.size === 0 && selectedCell) {
            console.log("  🆕 No selection, adding current row:", currentRow);
            newRows.add(currentRow);
          }

          // Ensure current row is in selection (important when changing direction)
          if (!newRows.has(currentRow) && selectedCell) {
            console.log(
              "  🔧 Current row not in selection, adding it:",
              currentRow
            );
            newRows.add(currentRow);
          }

          // Move up and add next row
          if (currentRow > 0) {
            const nextRow = currentRow - 1;

            // If direction changed from down to up, we need to handle unwinding
            if (lastDirection === "down") {
              // Only deselect current row if there are multiple rows selected (unwinding)
              // If only one row is selected, keep it as the anchor point
              console.log(
                "  🔍 Checking direction change - newRows.size:",
                newRows.size
              );
              if (newRows.size > 1) {
                console.log(
                  "  ⚠️ Direction changed! Multiple rows selected, deleting current row:",
                  currentRow
                );
                newRows.delete(currentRow);
              } else {
                console.log(
                  "  ⚠️ Direction changed! Single row selected, keeping as anchor:",
                  currentRow
                );
              }
            }

            // If continuing up and next row is already selected, deselect current row
            if (lastDirection === "up" && newRows.has(nextRow)) {
              console.log(
                "  ↩️ Continuing up, next row already selected. Deleting current row:",
                currentRow
              );
              newRows.delete(currentRow);
            }

            console.log("  ➕ Adding next row:", nextRow);
            newRows.add(nextRow);
            // Update selectedCell to the new row
            setSelectedCell({
              rowIndex: nextRow,
              cellIndex: selectedCell?.cellIndex ?? -1,
            });
          }

          // Update direction
          if (currentRow > 0) {
            lastSelectionDirectionRef.current = "up";
          }

          console.log(
            "  Rows AFTER:",
            Array.from(newRows).sort((a, b) => a - b)
          );
          console.log("  New Direction:", lastSelectionDirectionRef.current);
          return newRows;
        });
      };

      switch (key) {
        case "escape":
          e.preventDefault();
          e.stopPropagation();

          // If showing pinned entries, hide them
          if (showPinnedEntriesRef.current) {
            awaitingPinnedNumberRef.current = false;
            setShowPinnedEntriesValue(false);
            if (pinnedTimeoutIdRef.current)
              clearTimeout(pinnedTimeoutIdRef.current);
            return;
          }

          // Clear multi-select if active
          if (selectedRows.size > 0) {
            setSelectedRows(new Set());
            lastSelectionDirectionRef.current = null; // Reset direction state
            return;
          }

          // DO NOT REMOVE: Uncomment to clear selection on Escape
          // if (
          //   !isActionsMenuOpen &&
          //   !isProjectSelectorOpen &&
          //   !isTagSelectorOpen
          // ) {
          //   setSelectedCell(null);
          // }
          break;

        case "enter":
          // Modified Enter is reserved for editor/toast submit shortcuts. Once
          // those handlers finish, don't let repeated presses reopen the cell.
          if (e.metaKey || e.ctrlKey || e.altKey) {
            break;
          }

          e.preventDefault();
          if (selectedCell) {
            // If checkbox is selected, toggle it
            if (selectedCell.cellIndex === -1) {
              handleCheckboxToggle(selectedCell.rowIndex, e.shiftKey);
            } else {
              activateCell(selectedCell.rowIndex, selectedCell.cellIndex);
            }
          } else if (keyboardNavigationData.currentEntriesLength > 0) {
            // If no cell selected, select checkbox of first row
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          }
          break;

        case "tab":
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          } else if (selectedCell) {
            if (e.shiftKey) {
              // Shift+Tab or Option+Shift+Tab: Move backward
              if (selectedCell.cellIndex > -1) {
                setSelectedCell({
                  ...selectedCell,
                  cellIndex: selectedCell.cellIndex - 1,
                });
              } else if (selectedCell.cellIndex === -1) {
                // At first editable cell
                if (e.altKey) {
                  // Option+Shift+Tab: wrap to last cell of same row
                  setSelectedCell({
                    ...selectedCell,
                    cellIndex: keyboardNavigationData.maxCellIndex,
                  });
                } else if (selectedCell.rowIndex > 0) {
                  // Shift+Tab: wrap to last cell (actions) of previous row
                  setSelectedCell({
                    rowIndex: selectedCell.rowIndex - 1,
                    cellIndex: keyboardNavigationData.maxCellIndex,
                  });
                } else {
                  // At first row, wrap to last cell of same row
                  setSelectedCell({
                    ...selectedCell,
                    cellIndex: keyboardNavigationData.maxCellIndex,
                  });
                }
              }
            } else {
              // Tab or Option+Tab: Move forward
              const descriptionCellIndex = isFullscreen ? 2 : 1;
              if (
                !e.altKey &&
                !isFullscreen &&
                selectedCell.cellIndex === descriptionCellIndex
              ) {
                const entry = timeEntriesRef.current[selectedCell.rowIndex];
                if (entry) {
                  justClosedDescriptionEntryIdRef.current = null;
                  setSelectedCell({
                    rowIndex: selectedCell.rowIndex,
                    cellIndex: 2,
                  });
                  openProject(entry.id);
                  break;
                }
              }
              navigateToNextCell(e.altKey);
            }
          }
          break;

        case "arrowdown":
          if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
            // Cmd+Shift+Down: Select all the way down
            e.preventDefault();
            handleSelectAllDown();
            break;
          }
          if (e.shiftKey) {
            e.preventDefault();
            handleShiftDownSelection();
            break;
          }
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          } else if (
            selectedCell &&
            selectedCell.rowIndex <
              keyboardNavigationData.currentEntriesLength - 1
          ) {
            setSelectedCell({
              ...selectedCell,
              rowIndex: selectedCell.rowIndex + 1,
            });
          }
          break;

        case "arrowup":
          if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
            e.preventDefault();
            handleSelectAllUp();
            break;
          }
          if (e.shiftKey && !e.metaKey && !e.ctrlKey) {
            e.preventDefault();
            handleShiftUpSelection();
            break;
          }
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            setSelectedCell({
              rowIndex: keyboardNavigationData.currentEntriesLength - 1,
              cellIndex: -1,
            });
          } else if (selectedCell && selectedCell.rowIndex > 0) {
            setSelectedCell({
              ...selectedCell,
              rowIndex: selectedCell.rowIndex - 1,
            });
          }
          break;

        case "k":
          if ((e.metaKey || e.ctrlKey) && selectedRows.size > 0) {
            e.preventDefault();
            setMultiSelectMenuOpen(true);
            break;
          }
          if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
            e.preventDefault();
            handleSelectAllUp();
            break;
          }
          if (e.shiftKey) {
            e.preventDefault();
            handleShiftUpSelection();
            break;
          }
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            setSelectedCell({
              rowIndex: keyboardNavigationData.currentEntriesLength - 1,
              cellIndex: -1,
            });
          } else if (selectedCell && selectedCell.rowIndex > 0) {
            setSelectedCell({
              ...selectedCell,
              rowIndex: selectedCell.rowIndex - 1,
            });
          }
          break;

        case "j":
          if ((e.metaKey || e.ctrlKey) && e.shiftKey) {
            e.preventDefault();
            handleSelectAllDown();
            break;
          }
          if (e.shiftKey) {
            e.preventDefault();
            handleShiftDownSelection();
            break;
          }
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          } else if (
            selectedCell &&
            selectedCell.rowIndex <
              keyboardNavigationData.currentEntriesLength - 1
          ) {
            setSelectedCell({
              ...selectedCell,
              rowIndex: selectedCell.rowIndex + 1,
            });
          }
          break;

        case "arrowleft":
          e.preventDefault();
          if (selectedCell && selectedCell.cellIndex > -1) {
            setSelectedCell({
              ...selectedCell,
              cellIndex: selectedCell.cellIndex - 1,
            });
          }
          break;

        case "l":
          e.preventDefault();
          if (selectedCell && selectedCell.cellIndex > -1) {
            setSelectedCell({
              ...selectedCell,
              cellIndex: selectedCell.cellIndex - 1,
            });
          }
          break;

        case "arrowright":
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            // Start at checkbox (-1)
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          } else if (
            selectedCell &&
            selectedCell.cellIndex < keyboardNavigationData.maxCellIndex
          ) {
            setSelectedCell({
              ...selectedCell,
              cellIndex: selectedCell.cellIndex + 1,
            });
          }
          break;

        case ";":
          e.preventDefault();
          if (
            !selectedCell &&
            keyboardNavigationData.currentEntriesLength > 0
          ) {
            // Start at checkbox (-1)
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          } else if (
            selectedCell &&
            selectedCell.cellIndex < keyboardNavigationData.maxCellIndex
          ) {
            setSelectedCell({
              ...selectedCell,
              cellIndex: selectedCell.cellIndex + 1,
            });
          }
          break;

        case "home":
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) {
            setSelectedCell({ rowIndex: 0, cellIndex: -1 });
          } else if (selectedCell) {
            setSelectedCell({ ...selectedCell, cellIndex: -1 });
          }
          break;

        case "end":
          e.preventDefault();
          if (e.ctrlKey || e.metaKey) {
            setSelectedCell({
              rowIndex: keyboardNavigationData.currentEntriesLength - 1,
              cellIndex: keyboardNavigationData.maxCellIndex,
            });
          } else if (selectedCell) {
            setSelectedCell({
              ...selectedCell,
              cellIndex: keyboardNavigationData.maxCellIndex,
            });
          }
          break;

        case "a":
          if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            e.preventDefault();
            handleSelectAll();
            break;
          }
          break;

        case "d":
          e.preventDefault();
          if (selectedRows.size > 0) {
            // Multi-select delete
            handleDeleteSelectedClick();
          } else {
            handleDeleteSelectedWithConfirmation();
          }
          break;

        case "t":
          e.preventDefault();
          if (selectedRows.size > 0) {
            // Add common tag to selected entries
            handleAddTagClick();
          }
          break;

        case "c":
        case "ç":  // Safari produces 'ç' when Option+C is pressed on macOS
          e.preventDefault();
          if (searchMode) break;
          const isReverse = e.altKey || e.key === "ç";  // Detect reverse mode from altKey OR special character
          if (selectedRows.size > 1) {
            // Combine all selected entries (Option+C for reverse mode)
            handleCombineClick(isReverse);
          } else if (selectedCell) {
            // Single entry combine (Option+C for reverse mode)
            const entry = getSelectedCellEntry();
            if (entry) {
              if (isReverse) {
                handleCombineReverse(entry);
              } else {
                handleCombine(entry);
              }
            }
          }
          break;

        case "s":
          e.preventDefault();
          if (selectedCell) {
            const entry = getSelectedCellEntry();
            if (entry) {
              // Check if Alt/Option key is pressed
              if (e.altKey) {
                // Stop timer if it's running
                if (isRunningTimeEntry(entry)) {
                  handleStopTimer(entry);
                }
              } else {
                // Start new entry (copy and start)
                handleCopyAndStartEntry(entry);
              }
            }
          }
          break;

        case "p":
          e.preventDefault();
          if (selectedRows.size > 0) {
            // Set project for all selected entries
            handleSetProjectClick();
          } else if (selectedCell) {
            const entry = getSelectedCellEntry();
            if (entry) {
              const entryId = entry.id.toString();
              if (isPinned(entryId)) {
                handleUnpinEntry(entryId);
              } else {
                handlePinEntry(entry);
              }
            }
          }
          break;

        case "x":
          e.preventDefault();
          // Don't allow split if split dialog is already open
          if (splitDialogOpen || splitDialogOpenRef.current) {
            break;
          }
          if (selectedCell) {
            const entry = getSelectedCellEntry();
            if (entry) {
              handleSplit(entry);
            }
          }
          break;
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (pinnedTimeoutIdRef.current) clearTimeout(pinnedTimeoutIdRef.current);
    };
  }, [
    // Essential dependencies only - remove functions that don't need to be in deps
    selectedCell,
    selectedRows,
    keyboardNavigationData.currentEntriesLength,
    keyboardNavigationData.maxCellIndex,
    isEditingCell,
    isProjectSelectorOpen,
    isTagSelectorOpen,
    isActionsMenuOpen,
    isTimeEditorOpen,
    isFullscreen,
    router,
    pinnedEntries,
    timeEntries,
    deleteDialogOpen,
    splitDialogOpen,
    combineDialogOpen,
    decryptedEntries,
    isPinned,
    // Stable callback functions
    activateCell,
    navigateToNextCell,
    openProject,
    handleNewTimer,
    handleNewStoppedEntry,
    handleRefreshData,
    handleSummarizeEntry,
    handleDeleteSelected,
    handleDeleteSelectedWithConfirmation,
    handleDeleteSelectedClick,
    handleAddTagClick,
    handleSetProjectClick,
    handleStartTimerFromPinned,
    handleSplit,
    handleCombine,
    handleCombineReverse,
    handleCopyAndStartEntry,
    handleStopTimer,
    handleFullscreenToggle,
    handlePinEntry,
    handleUnpinEntry,
    handleSelectAll,
    handleSelectAllUp,
    handleSelectAllDown,
    handleCheckboxToggle,
    handleCombineClick,
    getSelectedCellEntry,
    multiSelectMenuOpen,
    searchBulkOpen,
    bulkHistoryOpen,
    bulk.store,
    searchMode,
    setShowPinnedEntriesValue,
    timeZone,
    timeEntriesRef,
  ]);

  // Clear selection if selected cell is out of bounds after data changes
  React.useEffect(() => {
    if (selectedCell && selectedCell.rowIndex >= timeEntries.length) {
      setSelectedCell(null);
    }
  }, [selectedCell, timeEntries.length]);

  const contextEntryIds = React.useMemo(
    () => parseContextEntryIds(searchParams.get("highlight")),
    [searchParams]
  );
  const contextLinkKey = !searchMode && contextEntryIds.length
    ? [searchParams.get("from"), searchParams.get("to"), ...contextEntryIds].join("|")
    : null;
  const contextLinkApplied = React.useRef<string | null>(null);
  const contextLinkSource = React.useRef<{ key: string; entries: TimeEntry[]; changingRange: boolean } | null>(null);
  React.useEffect(() => {
    if (!contextLinkKey) { contextLinkApplied.current = null; contextLinkSource.current = null; return; }
    if (contextLinkApplied.current === contextLinkKey) return;
    const requestedRange = getDateRangeFromSearchParams(searchParams, timeZone);
    if (!requestedRange) return;
    if (contextLinkSource.current?.key !== contextLinkKey) {
      contextLinkSource.current = { key: contextLinkKey, entries: timeEntries, changingRange: !dateRangesMatch(date, requestedRange) };
    }
    if (!dateRangesMatch(date, requestedRange) || loading || isLoadingMore) return;
    if (timeEntries.length === 0) return;
    const indices = contextEntryIds.map(id => decryptedEntries.findIndex(entry => entry.id === id));
    if (contextEntryIds.some(id => timeEntries.some(entry => entry.id === id) && !decryptedEntries.some(entry => entry.id === id))) return;
    const missing = indices.some(index => index < 0);
    if (missing && contextLinkSource.current.changingRange && contextLinkSource.current.entries === timeEntries) return;
    if (missing && hasMore) { void loadMore().catch(() => { contextLinkApplied.current = contextLinkKey; toast.error("Could not load all linked entries. Refresh to retry."); }); return; }
    const visibleIndices = indices.filter(index => index >= 0);
    if (visibleIndices.length) {
      setSelectedRows(new Set(visibleIndices));
      setSelectedCell({ rowIndex: visibleIndices[0], cellIndex: isFullscreen ? 2 : 1 });
      const firstId = decryptedEntries[visibleIndices[0]].id;
      requestAnimationFrame(() => {
        const row = Array.from(document.querySelectorAll<HTMLElement>(`[data-entry-id="${firstId}"]`)).find(element => element.offsetParent !== null);
        row?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }
    if (missing) toast("Some linked entries are no longer in this time range.", { id: "linked-entry-context-missing" });
    contextLinkApplied.current = contextLinkKey;
  }, [contextLinkKey, contextEntryIds, searchParams, timeZone, date, timeEntries, decryptedEntries, loading, isLoadingMore, hasMore, loadMore, isFullscreen]);

  const [descriptionReviewTarget, setDescriptionReviewTarget] = React.useState<{
    id: number; start?: string; deleted?: boolean; previousEntries?: TimeEntry[];
  } | null>(null);
  React.useEffect(() => {
    const navigate = (event: Event) => {
      const { id, start, deleted } = (event as CustomEvent<{ id: number; start?: string; deleted?: boolean }>).detail;
      const visible = timeEntriesRef.current.some(entry => entry.id === id);
      if (!visible && (!start || !Number.isFinite(Date.parse(start)))) return;
      event.preventDefault(); // Acknowledge that the timeline can show context.
      setDescriptionReviewTarget({ id, start, deleted, previousEntries: visible ? undefined : timeEntriesRef.current });
      if (!visible && start) {
        const day = formatDateInTimeZone(start, timeZone);
        const targetDate = new Date(`${day}T12:00:00`);
        handleDateChange({ from: targetDate, to: targetDate });
      }
    };
    window.addEventListener("deeplog-description-navigate", navigate);
    return () => window.removeEventListener("deeplog-description-navigate", navigate);
  }, [timeZone, handleDateChange, timeEntriesRef]);

  React.useEffect(() => {
    if (descriptionReviewTarget === null || loading || isLoadingMore) return;
    if (descriptionReviewTarget.previousEntries === timeEntries) return;
    let rowIndex = timeEntries.findIndex(entry => entry.id === descriptionReviewTarget.id);
    if (rowIndex < 0) {
      if (hasMore) { void loadMore(); return; }
      if (descriptionReviewTarget.deleted && descriptionReviewTarget.start && timeEntries.length) {
        const targetTime = Date.parse(descriptionReviewTarget.start);
        rowIndex = timeEntries.reduce((closest, entry, index) =>
          Math.abs(Date.parse(entry.start) - targetTime) < Math.abs(Date.parse(timeEntries[closest].start) - targetTime) ? index : closest, 0);
        toast(`Entry ${descriptionReviewTarget.id} is unavailable. Showing a nearby entry from its original day; this is a different entry.`, { id: "description-deleted-context" });
      } else {
        toast(descriptionReviewTarget.deleted ? "This entry ID is unavailable. Showing its original day; no other entries are available." : "This entry is not present in the timeline for its original day.", { id: "description-missing-context" });
        setDescriptionReviewTarget(null);
        return;
      }
    }
    setSelectedCell({ rowIndex, cellIndex: isFullscreen ? 2 : 1 });
    const targetId = timeEntries[rowIndex].id;
    requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>(`[data-entry-id="${targetId}"]`)).find(element => element.offsetParent !== null);
      row?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    setDescriptionReviewTarget(null);
  }, [descriptionReviewTarget, timeEntries, loading, isLoadingMore, hasMore, loadMore, isFullscreen]);

  // Scroll selected cell into view when it moves past viewport
  React.useEffect(() => {
    if (selectedCell && timeEntries.length > 0) {
      const entry = timeEntries[selectedCell.rowIndex];
      if (!entry) return;

      // Use requestAnimationFrame to ensure DOM is updated
      requestAnimationFrame(() => {
        // Query for all matching rows and find the visible one
        const rowElements = document.querySelectorAll(
          `[data-entry-id="${entry.id}"]`
        );

        let rowElement: HTMLElement | null = null;
        for (const el of Array.from(rowElements)) {
          const htmlEl = el as HTMLElement;
          // Check if element is actually visible (not display: none)
          if (htmlEl.offsetParent !== null) {
            rowElement = htmlEl;
            break;
          }
        }

        if (rowElement && tableRef.current) {
          const container = tableRef.current;
          const rowRect = rowElement.getBoundingClientRect();
          const containerRect = container.getBoundingClientRect();

          // Vertical scrolling - only when row is outside viewport
          const isAboveViewport = rowRect.bottom < containerRect.top;
          const isBelowViewport = rowRect.top > containerRect.bottom;

          if (isAboveViewport || isBelowViewport) {
            // Calculate target scroll position with some padding for better UX
            const rowOffsetTop = rowElement.offsetTop;
            const containerHeight = container.clientHeight;
            const padding = 50; // Small padding to keep row nicely visible

            let targetScrollTop;

            if (isAboveViewport) {
              // Scroll up: position row near top with padding
              targetScrollTop = rowOffsetTop - padding;
            } else {
              // Scroll down: position row near bottom with padding
              targetScrollTop =
                rowOffsetTop -
                containerHeight +
                rowElement.offsetHeight +
                padding;
            }

            // Ensure we don't scroll beyond bounds
            targetScrollTop = Math.max(
              0,
              Math.min(
                targetScrollTop,
                container.scrollHeight - containerHeight
              )
            );

            // Smooth scroll to target position
            container.scrollTo({
              top: targetScrollTop,
              behavior: "smooth",
            });
          }
        }
      });
    }
  }, [selectedCell, timeEntries]);

  // Update selected cell to follow manual scroll
  React.useEffect(() => {
    if (!tableRef.current || timeEntries.length === 0) return;

    const container = tableRef.current;
    let scrollTimeout: NodeJS.Timeout;

    const handleScroll = () => {
      // Debounce the scroll handler
      clearTimeout(scrollTimeout);
      scrollTimeout = setTimeout(() => {
        setSelectedCell((current) => {
          if (!current) return current;

          const containerRect = container.getBoundingClientRect();

          // Check if current selected row is out of view
          const currentEntry = timeEntries[current.rowIndex];
          if (!currentEntry) return current;

          const rowElements = document.querySelectorAll(
            `[data-entry-id="${currentEntry.id}"]`
          );

          let currentRowElement: HTMLElement | null = null;
          for (const el of Array.from(rowElements)) {
            const htmlEl = el as HTMLElement;
            if (htmlEl.offsetParent !== null) {
              currentRowElement = htmlEl;
              break;
            }
          }

          if (!currentRowElement) return current;

          const rowRect = currentRowElement.getBoundingClientRect();
          const isAboveViewport = rowRect.bottom < containerRect.top;
          const isBelowViewport = rowRect.top > containerRect.bottom;

          // If current selection is still in view, don't change anything
          if (!isAboveViewport && !isBelowViewport) {
            return current;
          }

          // Current selection is out of view, find the nearest visible row
          let targetRow: number | null = null;

          for (let index = 0; index < timeEntries.length; index++) {
            const entry = timeEntries[index];
            const rowElements = document.querySelectorAll(
              `[data-entry-id="${entry.id}"]`
            );

            let rowElement: HTMLElement | null = null;
            for (const el of Array.from(rowElements)) {
              const htmlEl = el as HTMLElement;
              if (htmlEl.offsetParent !== null) {
                rowElement = htmlEl;
                break;
              }
            }

            if (rowElement) {
              const rect = rowElement.getBoundingClientRect();
              const isVisible =
                rect.bottom >= containerRect.top &&
                rect.top <= containerRect.bottom;

              if (isVisible) {
                if (isAboveViewport) {
                  // Scrolling down: selector went above viewport, move to first visible row
                  targetRow = index;
                  break;
                } else if (isBelowViewport) {
                  // Scrolling up: selector went below viewport, keep updating to find last visible row
                  targetRow = index;
                }
              }
            }
          }

          if (targetRow !== null) {
            return {
              rowIndex: targetRow,
              cellIndex: current.cellIndex,
            };
          }

          return current;
        });
      }, 150); // 150ms debounce
    };

    container.addEventListener("scroll", handleScroll);

    return () => {
      clearTimeout(scrollTimeout);
      container.removeEventListener("scroll", handleScroll);
    };
  }, [timeEntries]);

  const applySearchEdits = (changes: SearchEntryEdit[]) => {
    try {
      if (changes.some(change => readPair()?.entries.includes(change.id)))
        throw new Error("Shared entries cannot be bulk edited. Remove them from the selection first.");
      if (!bulkAccount) throw new Error("Preparing bulk editing. Please try again in a moment.");
      const raw = timeEntriesRef.current;
      const plan = changes.map(change => {
        const original = raw.find(entry => entry.id === change.id);
        if (!original) throw new Error("A selected entry is no longer loaded. Review the selection first.");
        const draft = descriptionDrafts?.drafts.get(change.id);
        const status = entrySyncStatusRef.current.get(change.id);
        if (pendingEntryMutationsRef.current.has(change.id) || pendingCreateEntryIdsRef.current.has(change.id) || (draft && draft.status !== "synced") || status === "pending" || status === "syncing" || status === "error" || protectedEntryIdsRef.current.has(change.id)
          || Object.values(activeEditorEntryIdsRef.current).some(ids => ids.has(change.id))) throw new Error("Finish syncing or editing the selected entries before applying a bulk edit.");
        const patch: BulkPatch = {};
        if (change.description !== undefined) {
          let text = change.description;
          if (encryption.isE2EEEnabled || (original.description?.split(":").length === 3)) {
            const key = encryption.getSessionKey();
            if (!encryption.isUnlocked || !key) throw new Error("Unlock encryption before changing descriptions.");
            text = encryptDescription(text, key, change.id);
          }
          if (text.length > 3000) throw new Error("A description exceeds Toggl's 3000-character limit.");
          patch.description = text;
        }
        if (change.tags !== undefined) {
          patch.tags = [...new Set(change.tags)];
          patch.tag_ids = patch.tags.map(name => {
            const known = availableTagsRef.current.find(tag => tag.name === name)?.id;
            const oldIndex = original.tags.indexOf(name);
            const id = known ?? (oldIndex >= 0 ? Number(original.tag_ids[oldIndex]) : null);
            if (!id || !Number.isSafeInteger(id)) throw new Error("A selected tag is no longer available. Review your tags first.");
            return id;
          });
        }
        if (change.project_id !== undefined) {
          const project = projectsRef.current.find(project => project.id === change.project_id);
          if (change.project_id !== null && !project) throw new Error("The selected project is no longer available.");
          patch.project_id = change.project_id;
          patch.project_name = project?.name ?? "";
          patch.project_color = project?.color ?? "#6b7280";
        }
        const before = { ...original, project_id: original.project_id ?? null };
        return { before, patch, delete: !!change.delete };
      }).filter(change => change.delete || Object.entries(change.patch).some(([key, value]) => JSON.stringify(change.before[key as keyof TimeEntry]) !== JSON.stringify(value)));
      if (!plan.length) throw new Error("The selected entries already have these values.");
      beginClientMutation();
      bulk.stage(changes.some(change => change.delete) ? "Delete entries" : changes.some(change => change.description !== undefined) ? "Change descriptions" : changes.some(change => change.tags !== undefined) ? "Change tags" : "Change projects", plan);
      setSelectedRows(new Set());
      lastSelectionDirectionRef.current = null;
      setSearchNeedsRefresh(true);
      return true;
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not stage this bulk edit."); return false; }
  };
  stageBulkRef.current = applySearchEdits;
  const restoreBulk = (batch: string, entry?: number) => {
    try { beginClientMutation(); bulk.restore(batch, entry); setSearchNeedsRefresh(true); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not restore these entries."); }
  };
  const retryEntry = React.useCallback((id: number) => {
    if (bulk.store.isLocked(id)) setBulkHistoryOpen(true); else handleRetrySync(id);
  }, [bulk.store, handleRetrySync]);
  const newerScroll = useInfiniteScroll(() => loadSpecialData(false, "newer"), { enabled: !!contextId && !searchMode && contextScrollEnabled && specialInitializedRef.current && hasNewerContext && !loading && !contextBusy, rootMargin: "0px" });
  const olderScroll = useInfiniteScroll(loadMore, { enabled: specialMode && (!contextId || contextScrollEnabled) && specialInitializedRef.current && hasMore && !loading && !contextBusy && (!searchMode || !searchNeedsRefresh), rootMargin: "0px" });
  const handleSearchToggle = React.useCallback(() => {
    if (bulk.store.hasUnsettled()) { setBulkHistoryOpen(true); return; }
    if (searchOpen && appliedSearch && (pendingEntryMutationsRef.current.size || pendingCreateEntryIdsRef.current.size || [...(descriptionDrafts?.drafts.values() ?? [])].some(draft => draft.status !== "synced") || [...entrySyncStatusRef.current.values()].some(status => status === "pending" || status === "syncing" || status === "error"))) {
      toast.info("Finish, undo, or retry pending edits before closing search. Your results are retained."); return;
    }
    if (searchOpen) {
      if (appliedSearch) { activeSyncAbortControllerRef.current?.abort(); setSelectedRows(new Set()); setSelectedCell(null); }
      contextBusyRef.current = false;
      setContextBusy(false);
      specialInitializedRef.current = false;
      searchPageByEntry.current.clear();
      setAppliedSearch(null);
      setSearchNeedsRefresh(false);
      setSearchTotal(null); searchTotalRef.current = null;
    } else { allowSearchRecall.current = true; setSearchReady(false); setSearchDate(date); }
    setSearchOpen(open => !open);
  }, [bulk.store, searchOpen, appliedSearch, descriptionDrafts, date]);
  const initialSearch: EntrySearch = {
    text: "", match: "phrase", projects: [], tags: [],
    from: date?.from ? formatDateInTimeZone(date.from, timeZone) : formatDateInTimeZone(subDays(new Date(), 29), timeZone), to: date?.to ? formatDateInTimeZone(date.to, timeZone) : formatDateInTimeZone(new Date(), timeZone),
  };

  const applyTrackingChanges = (data: TrackingChanges) => {
    if (!TRACKING_PUSH_ENABLED) return;
    setNativeTracking(true);
    const protectedIds = protectedTrackingEntryIds();
    const existing = timeEntriesRef.current;
    if (!specialMode && timelineCacheScope.current && (data.timeEntries.length || data.removed.length || data.projects || data.tags)) {
      void saveTimelineChanges(timelineCacheScope.current, snapshotScope, data).then(checkCacheWrite);
    }
    const changes = specialMode ? { ...data, timeEntries: data.timeEntries.filter(entry => existing.some(row => row.id === entry.id)) } : data;
    if (specialMode && (data.timeEntries.length || data.removed.length)) setSearchNeedsRefresh(true);
    const oldest = hasMoreRef.current && existing.length ? Math.min(...existing.map(entry => Date.parse(entry.start))) : undefined;
    let next = mergeTrackingChanges(existing, changes, deferredTrackingChanges.current, protectedIds, oldest, entrySyncStatusRef.current);
    if (data.projects || data.tags) next = next.map(entry => {
      if (protectedIds.has(entry.id)) return entry;
      const project = data.projects?.find(project => project.id === entry.project_id);
      return { ...entry, ...(project ? { project_name: project.name, project_color: project.color } : {}),
        ...(data.tags ? { tags: entry.tag_ids.flatMap(id => data.tags!.filter(tag => tag.id === id).map(tag => tag.name)) } : {}) };
    });
    if (JSON.stringify(next) !== JSON.stringify(existing)) {
      // Preserve cell/row selection by identity when a foreign entry is inserted.
      const ids = new Set([...selectedRows].map(index => existing[index]?.id));
      setSelectedRows(new Set(next.flatMap((entry,index) => ids.has(entry.id) ? [index] : [])));
      setSelectedCell(cell => { if (!cell) return null; const index = next.findIndex(entry => entry.id === existing[cell.rowIndex]?.id); return index < 0 ? null : { ...cell, rowIndex: index }; });
      timelineTransitionContext.current = { source: "refresh" };
      setTimeEntries(next);
    }
    if (data.projects) { setProjects(data.projects); projectsRef.current = data.projects; }
    if (data.tags) { setAvailableTags(data.tags); availableTagsRef.current = data.tags; }
    window.dispatchEvent(new CustomEvent("deeplog-tracking-current", { detail: { entry: data.current, revision: data.currentRevision ?? data.revision, generation: clientMutationGenerationRef.current } }));
    setLastSyncTime(new Date());
  };
  const trackingFreshness = useTrackingChanges({
    enabled: TRACKING_PUSH_ENABLED && trackingRevisionRef.current !== null && (nativeTracking || browserTrackingBackend() === "deeplog"), account: bulkAccount,
    from: date?.fromValue ?? (date?.from ? format(date.from, "yyyy-MM-dd") : undefined),
    to: date?.toValue ?? (date?.to ? format(date.to, "yyyy-MM-dd") : undefined), timeZone,
    generation: clientMutationGenerationRef, revision: trackingRevisionRef,
    apply: applyTrackingChanges, reset: () => { void fetchData(false, true); }, checked: () => { trackingReconcileBarrier.current = false; setLastSyncTime(new Date()); },
  });
  // Reconcile deferred rows when local protection ends, without another read.
  React.useEffect(() => {
    if (!nativeTracking || trackingReconcileBarrier.current || !deferredTrackingChanges.current.size) return;
    const current = timeEntriesRef.current;
    const next = mergeTrackingChanges(current, { timeEntries: [], removed: [] }, deferredTrackingChanges.current, protectedTrackingEntryIds(), undefined, entrySyncStatusRef.current);
    if (JSON.stringify(current) !== JSON.stringify(next)) setTimeEntries(next);
  });
  React.useEffect(() => {
    if (!nativeTracking) return;
    if (trackingFreshness === "error" || trackingFreshness === "offline") setSyncStatus(trackingFreshness);
    else if (trackingFreshness === "current") setSyncStatus("synced");
  }, [nativeTracking, trackingFreshness]);
  const hasPendingTimer = new Set([
    ...[...entrySyncStatus].filter(([,status]) => status !== "synced").map(([id]) => id),
    ...pendingCreateEntryIdsRef.current.keys(),
    ...[...(descriptionDrafts?.drafts.values() ?? [])].filter(draft => draft.status !== "synced").map(draft => draft.entryId),
  ]);
  const mobileTimer = useMobileCurrentEntry(decryptedEntries, projects, availableTags, clientMutationGenerationRef, bulkAccount, nativeTracking, hasPendingTimer);
  const toolbarDate = searchOpen ? searchDate ?? date : date;
  const searchRange = toolbarDate?.from && toolbarDate.to ? {
    from: format(toolbarDate.from, "yyyy-MM-dd"), to: format(toolbarDate.to, "yyyy-MM-dd"),
  } : { from: initialSearch.from, to: initialSearch.to };
  const submitSearch = (search: EntrySearch, page = 1) => {
    if (bulk.store.hasUnsettled()) { toast.info("Finish or undo pending bulk edits before searching again. Your results are retained."); return false; }
    const unsettledDescriptions = [...(descriptionDrafts?.drafts.values() ?? [])].some(draft => draft.status !== "synced");
    if (pendingEntryMutationsRef.current.size || pendingCreateEntryIdsRef.current.size || unsettledDescriptions || [...entrySyncStatusRef.current.values()].some(status => status === "pending" || status === "syncing" || status === "error")) {
      toast("Finish, undo, or retry pending changes before searching again."); return false;
    }
    handleCancelSync();
    setSearchNeedsRefresh(false);
    searchTotalRef.current = null; setSearchTotal(null);
    setLoading(true);
    setSyncStatus("syncing");
    setSelectedRows(new Set()); setSelectedCell(null); setTimeEntries([]);
    specialInitializedRef.current = false;
    allowSearchRecall.current = false;
    searchPageByEntry.current.clear();
    firstSearchPage.current = page;
    setSearchPage(page);
    if (tableRef.current) tableRef.current.scrollTop = 0;
    rememberEntrySearch(sessionStorage, bulkAccount, search);
    setAppliedSearch({ ...search });
    return true;
  };
  const handleToolbarDateChange = (range: DateRange | undefined) => {
    if (!searchOpen) return handleDateChange(range);
    if (appliedSearch && range?.from && range.to) {
      const from = format(range.from, "yyyy-MM-dd");
      const to = format(range.to, "yyyy-MM-dd");
      if ((from !== appliedSearch.from || to !== appliedSearch.to) &&
          !submitSearch({ ...appliedSearch, from, to })) return false;
    }
    setSearchDate(range);
    return true;
  };
  const currentEditorRef = React.useRef<MobileEntryCardHandle>(null);
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  useTimelineToolbar(tableRef, toolbarRef);
  useCompactTrackerKeyboard({
    root: tableRef,
    delegateEntryActions: true,
    onAction: (id, action) => {
      const rowIndex = decryptedEntries.findIndex(entry => entry.id === id);
      const entry = decryptedEntries[rowIndex] ?? (mobileCurrent?.id === id ? mobileCurrent : undefined);
      if (!entry || entry.recoverySaving) return;
      if (bulk.store.isLocked(id)) { setBulkHistoryOpen(true); return; }
      if (action === "toggle-sharing") {
        const pair = readVisiblePair();
        if (pair?.connected) void toggleEntrySharing(pair, id);
        return;
      }
      // The dock remains actionable when the current timer is outside the loaded range.
      const entries = rowIndex >= 0 ? decryptedEntries : [entry, ...decryptedEntries].sort((a, b) => Date.parse(b.start) - Date.parse(a.start));
      if (rowIndex < 0) { setSelectedRows(new Set()); setTimeEntries(entries); }
      setSelectedCell({ rowIndex: entries.findIndex(candidate => candidate.id === id), cellIndex: isFullscreen ? 2 : 1 });
      if (action === "start") handleCopyAndStartEntry(entry);
      else if (action === "delete") handleDeleteWithConfirmation(entry);
      else if (action === "split") handleSplit(entry);
      else if (action === "combine" && !searchMode) handleCombine(entry, entries);
      else if (action === "combine-reverse" && !searchMode) handleCombineReverse(entry, entries);
      else if (action === "pin") { if (isPinned(String(id))) handleUnpinEntry(String(id)); else handlePinEntry(entry); }
      else if (action === "select") {
        const index = entries.findIndex(candidate => candidate.id === id);
        if (rowIndex < 0) setSelectedRows(new Set([index]));
        else handleCheckboxToggle(index, false);
      }
    },
    onStop: () => {
      const current = mobileCurrent;
      if (!current) return;
      if (bulk.store.isLocked(current.id)) { setBulkHistoryOpen(true); return; }
      mobileTimer.clear();
      void handleStopTimer(current, () => mobileTimer.restore(current)).then(stopped => {
        if (!stopped) mobileTimer.restore(current);
      });
    },
  });
  const previousRange = appliedSearch && !hasMore && !loading && specialInitializedRef.current
    ? previousSearchRange(appliedSearch) : null;
  const searchControls = !searchOpen ? null : !searchReady ? <div role="status" className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-border/60 bg-muted/20 px-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Loading search filters…</div> : <EntrySearchControls compact={!mobileTimer.isMobile} hideDate={!contextId} dateRange={searchRange} initial={appliedSearch ?? recalledSearch ?? initialSearch} projects={projects} tags={availableTags} busy={loading || contextBusy} encrypted={encryption.isE2EEEnabled} onSearch={submitSearch} onDateChange={(from, to) =>
    handleToolbarDateChange({ from: parse(from, "yyyy-MM-dd", new Date()), to: parse(to, "yyyy-MM-dd", new Date()) })
  } />;

  const combinePreview = entryToCombine
    ? getCombineEntryPair(decryptedEntries, entryToCombine.id, isReverseCombineSingle)
    : null;

  // Handle encryption lock/unlock
  const handleLockEncryption = React.useCallback(() => {
    encryption.lockE2EE();
    toast.success("Encryption locked");
  }, [encryption]);

  const handleUnlockEncryption = React.useCallback(() => {
    setPinError("");
    setPinDialogOpen(true);
  }, []);

  const handlePinSuccess = React.useCallback(
    (pin: string) => {
      const result = encryption.unlockE2EE(pin);
      if (result.success) {
        toast.success("Encryption unlocked");
        setPinDialogOpen(false);
        setPinError("");
      } else {
        setPinError(result.error || "Failed to unlock");
      }
    },
    [encryption]
  );

  let mobileCurrent = mobileTimer.current;
  if (mobileCurrent && deletedEntryIdsRef.current.has(mobileCurrent.id)) mobileCurrent = null;
  if (mobileCurrent && encryption.isE2EEEnabled && (nativeTracking || browserTrackingBackend() === "deeplog" || !decryptedEntries.some(entry => entry.id === mobileCurrent?.id)) && mobileCurrent.description.split(":").length === 3) {
    const key = encryption.getSessionKey();
    try { mobileCurrent = {...mobileCurrent, description: key ? decryptDescription(mobileCurrent.description, key, mobileCurrent.id) : "Encrypted entry"}; }
    catch { if(encryption.isEntryEncrypted(mobileCurrent.id)) mobileCurrent = {...mobileCurrent, description:"Encrypted entry"}; }
  }
  if(mobileCurrent && encryption.isE2EEEnabled && !encryption.isUnlocked) mobileCurrent = {...mobileCurrent,description:"Encrypted activity"};
  const mobileToday = () => {
    if (searchOpen) handleSearchToggle();
    const day = parse(formatDateInTimeZone(new Date(), timeZone), "yyyy-MM-dd", new Date());
    handleDateChange({from: day, to: day});
  };

  // Recovered local copies remain visible in history and count as unsaved after reload.
  useTrackerPerformance(tableRef,timeEntries.length);
  useTrackerRender("tracker",{entries:timeEntries,selection:selectedCell,hover:hoveredRowIndex,drafts:descriptionDrafts?.drafts,sync:entrySyncStatus,protections:deviceProtections.versions,projects,tags:availableTags,layout:isFullscreen,editor:isEditingCell});
  const { displayStatuses } = deviceProtections;
  const localSaves = useLocalSaves(
    deviceProtections.error ? [] : deviceProtections.versions, deviceProtections.device,
    displayStatuses, descriptionDrafts?.drafts, deviceProtections.unavailable,
  );
  const statuses = [...displayStatuses.values()];
  const failedEntry = [...displayStatuses].find(([id, status]) => status === "error" && !localSaves.ids.has(id))?.[0];
  const timelineCopies = timelineRecoveries(
    [...deviceProtections.versions, ...deviceProtections.remoteVersions],
    deviceProtections.device, browserTrackingBackend(),
  );
  const recoveredTimers = timelineCopies.some(row => !localSaves.copies.has(row.id) && !["pending","syncing"].includes(displayStatuses.get(row.entryId) ?? ""));
  const syncActivity: SyncActivity = recoveredTimers ? "review" : failedEntry !== undefined ? "failed"
    : displayStatuses !== entrySyncStatus ? "checking"
    : localSaves.ids.size ? "local" : statuses.includes("syncing") ? "saving"
    : statuses.includes("pending") ? "pending" : null;
  const syncActivityAction = recoveredTimers ? () => {
    const row = tableRef.current?.querySelector<HTMLElement>(window.matchMedia("(min-width: 768px)").matches?"[data-desktop-pending-timer-row]":"[data-mobile-pending-timer-row]");
    row?.scrollIntoView({block:"center",behavior:"smooth"});
    row?.querySelector<HTMLButtonElement>("button")?.focus({preventScroll:true});
  } : failedEntry !== undefined ? () => retryEntry(failedEntry) : null;

  React.useEffect(() => {
    if (!searchOpen || !mobileTimer.isMobile) return;
    const frame = requestAnimationFrame(() => tableRef.current?.querySelector("[data-entry-search-controls]")?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [searchOpen, mobileTimer.isMobile]);

  React.useEffect(()=>{
    const refresh=()=>{void fetchData(false);};
    window.addEventListener("deeplog-protection-resolved",refresh);
    window.addEventListener("deeplog-timers-reconciled",refresh);
    return()=>{window.removeEventListener("deeplog-protection-resolved",refresh);window.removeEventListener("deeplog-timers-reconciled",refresh);};
  },[fetchData]);

  // No need to show unlock dialog - it auto-unlocks from localStorage

  return (
    <TrackingFreshnessContext.Provider value={nativeTracking ? { state: trackingFreshness, checkedAt: lastSyncTime } : null}>
    <LocalSavesContext.Provider value={localSaves}>
    <SyncActivityContext.Provider value={syncActivity}>
    <SyncActivityActionContext.Provider value={syncActivityAction}>
    <EntryViewContext.Provider value={entryView}>
    <TooltipProvider delayDuration={0}>
      <TimelineViewport specialMode={specialMode} isFullscreen={isFullscreen}
        ref={tableRef}
        onScrollEnd={searchMode ? event => {
          // Keep the read position separate from the next API page to append.
          const viewport = event.currentTarget;
          if (loading || currentPageRef.current + 1 <= firstSearchPage.current) return;
          if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1) {
            setSearchPage(currentPageRef.current + 1);
            return;
          }
          const rect = viewport.getBoundingClientRect();
          const row = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            ?.closest<HTMLElement>("[data-entry-id]");
          const page = row && viewport.contains(row) && searchPageByEntry.current.get(row.dataset.entryId!);
          if (page) setSearchPage(page);
        } : undefined}
        onWheel={() => { if (contextId) setContextScrollEnabled(true); }}
        onTouchMove={() => { if (contextId) setContextScrollEnabled(true); }}
        onKeyDown={event => { if (contextId && ["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) setContextScrollEnabled(true); }}
      >
        {mobileTimer.isMobile && mobileCurrent && <MobileEntryCard
          key={`current-editor-${syncQueueRef.current.entryKey(mobileCurrent)}`}
          promptDescription={descriptionPrompt === mobileCurrent.id}
          ref={currentEditorRef} hideTrigger entry={mobileCurrent} previousEntries={decryptedEntries}
          projects={projects} tags={availableTags} timeZone={timeZone}
          selected={false} selectionMode={false} descriptionLocked={encryption.isE2EEEnabled && !encryption.isUnlocked}
          onSelect={() => {}} actions={null} status={null}
          onDescription={handleDescriptionSave(mobileCurrent.id)} onProject={handleProjectChange(mobileCurrent.id)}
          onTags={handleTagsChange(mobileCurrent.id)} onTime={handleTimeChange(mobileCurrent.id)} onDuration={handleDurationChange(mobileCurrent.id)}
          onStart={minutes => handleCopyAndStartEntry(mobileCurrent, minutes)} onStop={() => void handleStopTimer(mobileCurrent)}
          onEditing={(field, open, instance) => {
            if (field === "time") handleTimeEditorChange(mobileCurrent.id, open, instance);
            else if (field === "project") handleProjectEditorChange(mobileCurrent.id, open, instance);
            else if (field === "tags") handleTagEditorChange(mobileCurrent.id, open, instance);
            else handleDescriptionOrDurationEditorChange(mobileCurrent.id, open, field === "entry" ? "description" : field, instance);
          }}
        />}
        {mobileTimer.isMobile && <MobileTimeTracker decode={descriptionDrafts?.decode} current={mobileCurrent} checking={mobileTimer.checking} onRetryCurrent={mobileTimer.retry} searchOpen={searchOpen} entries={decryptedEntries} projects={projects} tags={availableTags} account={bulkAccount} persistDraft={!encryption.isE2EEEnabled} locked={encryption.isE2EEEnabled && !encryption.isUnlocked} unavailable={mobileTimer.unavailable} onToday={mobileToday} onEditCurrent={() => {
            if (!mobileCurrent) return;
            if (bulk.store.isLocked(mobileCurrent.id)) { setBulkHistoryOpen(true); return; }
            // The current timer remains editable when filtering or recovery hides its history row.
            if (!timeEntriesRef.current.some(entry => entry.id === mobileCurrent.id))
              setTimeEntries(entries => [mobileCurrent, ...entries]);
            currentEditorRef.current?.open(encryption.isE2EEEnabled && !encryption.isUnlocked ? "time" : "entry");
          }}
          onContinueCurrent={minutes => {
            if (!mobileCurrent) return;
            if (bulk.store.hasUnsettled()) { toast.info("Finish or undo pending bulk edits before starting a timer."); return; }
            handleCopyAndStartEntry(mobileCurrent, minutes);
          }}
          onSplitCurrent={() => {
            if (!mobileCurrent) return;
            if (!timeEntriesRef.current.some(entry => entry.id === mobileCurrent.id))
              setTimeEntries(entries => [mobileCurrent, ...entries]);
            handleSplit(mobileCurrent);
          }}
          onCombineCurrent={() => { if (mobileCurrent) handleCombine(mobileCurrent); }}
          onStart={input => {
            if (bulk.store.hasUnsettled() || (searchOpen && (pendingEntryMutationsRef.current.size || pendingCreateEntryIdsRef.current.size || [...(descriptionDrafts?.drafts.values() ?? [])].some(draft => draft.status !== "synced")))) {
              toast.info("Finish or undo pending edits before starting a timer from search."); return false;
            }
            const project = projects.find(project => project.id === input.projectId);
            if(input.projectId !== null && !project){toast.info("Choose an active project before continuing this activity.");return false;}
            const stop = input.minutes === null ? undefined : new Date().toISOString();
            const start = stop ? new Date(Date.parse(stop) - input.minutes! * 60000).toISOString() : undefined;
            mobileToday();
            const preserve=(queued:TimeEntry,requestId:string)=>{
              let protectedDescription=queued.description;
              if(encryption.isE2EEEnabled&&!isEncryptedDescription(protectedDescription)){
                const secret=encryption.getSessionKey();
                if(!secret||!encryption.isUnlocked)throw Error("Unlock encryption before starting a timer.");
                protectedDescription=encryptDescription(protectedDescription,secret,queued.id);
              }
              const namespace=`${browserTrackingBackend()}:${bulkAccount}`;
              const protectedRow=captureProtection(namespace,queued.id,entryVersion({...queued,description:protectedDescription}),null,undefined,requestId);
              return ()=>{const latest=localProtections(namespace).find(row=>row.id===protectedRow.id&&row.state==="active");if(latest)resolveLocal(namespace,latest);};
            };
            startNewTimeEntry(input.description, project?.name ?? "No Project", project?.color ?? "#6b7280", availableTags.filter(tag => input.tagIds.includes(tag.id)).map(tag => tag.name), stop, false, start,undefined,preserve,input.pair);
            return true;
          }} onStop={async entry => { if(bulk.store.isLocked(entry.id)){setBulkHistoryOpen(true);return false;} mobileTimer.clear(); const stopped = await handleStopTimer(entry, () => mobileTimer.restore(entry)); if(!stopped) mobileTimer.restore(entry); return stopped; }} />}
        {(!!contextId || bulk.batches.length > 0) && <div className="flex flex-wrap items-center justify-end gap-3 pt-4 text-sm">
          {!!contextId && (searchOpen ? <div className="mr-auto min-w-0 flex-1">{searchControls}</div> : <span className="mr-auto text-xs text-muted-foreground">Entry context</span>)}
          {bulk.batches.length > 0 && <Button variant="ghost" size="sm" className="ml-auto h-8 text-xs font-normal text-muted-foreground" onClick={() => setBulkHistoryOpen(true)}>Bulk history{bulk.store.hasUnsettled() ? " · pending" : ""}</Button>}
          {(searchOpen || specialMode) && <div className="flex items-center gap-2">
            {!searchOpen && <SyncStatusBadge status={syncStatus} lastSyncTime={lastSyncTime} onReauthenticate={handleReauthenticate} onRetry={() => void fetchData(true, true)} onCancelSync={handleCancelSync} />}
            <EncryptionStatus isE2EEEnabled={encryption.isE2EEEnabled} isUnlocked={encryption.isUnlocked} onLock={handleLockEncryption} onUnlock={handleUnlockEncryption} />
            <TimelineSearchButton active={searchOpen} onClick={handleSearchToggle} />
            {mobileTimer.isMobile && mobileSettings}
            <Tooltip><TooltipTrigger asChild><Button variant="outline" size="icon" aria-label="View Analytics" className="h-8 w-8 rounded-full border-border/40 shadow-none" onClick={() => window.open("https://track.toggl.com/reports/", "_blank")}><BarChart3 className="h-3.5 w-3.5" /></Button></TooltipTrigger><TooltipContent>View Analytics</TooltipContent></Tooltip>
            <Tooltip><TooltipTrigger asChild>
              <Button variant="outline" size="icon" aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"} className="h-8 w-8 rounded-full border-border/40 shadow-none transition-colors hover:border-border" onClick={handleFullscreenToggle}>{isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}</Button>
            </TooltipTrigger><TooltipContent>{isFullscreen ? "Exit fullscreen" : "Fullscreen"}</TooltipContent></Tooltip>
            {contextId && <Tooltip><TooltipTrigger asChild>
              <Button variant="outline" size="icon" aria-label="Reload context" className="h-8 w-8 rounded-full border-border/40 shadow-none transition-colors hover:border-border" disabled={contextBusy} onClick={() => void loadSpecialData(true)}><RotateCcw className={cn("h-3.5 w-3.5", contextBusy && "animate-spin")} /></Button>
            </TooltipTrigger><TooltipContent>Reload context</TooltipContent></Tooltip>}
          </div>}
        </div>}
        {searchMode && appliedSearch && !loading && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">Page {searchPage}</span>
            <span className="tabular-nums">{searchTotal !== null && searchTotal > timeEntries.length ? `${timeEntries.length} of ${searchTotal} results` : `${timeEntries.length} ${timeEntries.length === 1 ? "result" : "results"}${hasMore ? " loaded" : ""}`}</span>
            {!!selectedRows.size && <><span className="h-3 w-px bg-border/60" /><span className="font-medium text-foreground">{selectedRows.size} selected</span></>}
          </div>
          {timeEntries.length > 0 && <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground" aria-label={`Select all ${timeEntries.length} loaded results`} onClick={() => setSelectedRows(new Set(timeEntries.map((_, index) => index)))}>Select all</Button>
            {!!selectedRows.size && <>
              <Button variant="ghost" size="sm" className="h-7 rounded-md px-2 text-xs font-normal text-muted-foreground" onClick={() => setSelectedRows(new Set())}>Clear</Button>
              <Button variant="outline" size="sm" className="ml-1 h-8 gap-2 rounded-lg border-border/60 px-3 text-xs font-normal shadow-none" onClick={() => setSearchBulkOpen(true)}>Bulk edit<span className="hidden text-[10px] text-muted-foreground sm:inline">⌘K</span></Button>
            </>}
          </div>}
        </div>}
        {searchMode && searchNeedsRefresh && <p className="text-xs text-muted-foreground">Search again after your edits sync to refresh matches and load more.</p>}
        {!specialMode && <MemoizedPinnedEntries
          show={showPinnedEntries}
          pinnedEntries={decryptedPinnedEntries}
          onUnpin={handleUnpinEntry}
          onStartTimer={handleStartTimerFromPinned}
          onNewTimer={handlePinnedNewTimer}
          onNewEntry={handlePinnedNewEntry}
        />}
        <TimelineToolbar ref={toolbarRef}>
          {selectedRows.size > 0 && !searchMode && !searchOpen ? (
            <>
              {/* Desktop selected bar */}
              <div
                className={cn(
                  "hidden md:flex sticky top-0 z-10 justify-center items-center gap-4 mt-3 bg-background/95 backdrop-blur-sm border-b",
                  isFullscreen ? "-mx-4 px-4" : "-mx-6 px-6"
                )}
                style={{ minHeight: "36px" }}
              >
                <div className="flex items-center gap-2 mb-3">
                  <span className="text-sm text-muted-foreground">
                    {selectedRows.size} selected
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setMultiSelectMenuOpen(true)}
                    className="h-9"
                  >
                    Actions (⌘K)
                  </Button>
                </div>
              </div>
              {/* Mobile selected bar */}
              <div className="md:hidden flex justify-center items-center gap-4 mt-6 py-3 bg-background/95 backdrop-blur-sm border-b">
                <div className="flex items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    {selectedRows.size} selected
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setMultiSelectMenuOpen(true)}
                    className="h-9"
                  >
                    Actions (⌘K)
                  </Button>
                </div>
              </div>
            </>
          ) : !contextId ? (
            <TimelineControls mobile={mobileTimer.isMobile} mobileSettings={mobileSettings}
                exactRangeLabel={searchOpen && !dateRangesMatch(toolbarDate, date) ? undefined : exactRangeLabel}
                exactRangeTitle={exactRangeTitle}
                date={toolbarDate}
                setDate={handleToolbarDateChange}
                onResetDate={searchOpen ? () => handleToolbarDateChange(getDefaultDateRange(timeZone)) : mobileTimer.isMobile ? () => handleDateChange(getDefaultDateRange(timeZone)) : undefined}
                syncStatus={syncStatus}
                lastSyncTime={lastSyncTime}
                handleReauthenticate={handleReauthenticate}
                fetchData={handleRefreshData}
                handleCancelSync={handleCancelSync}
                encryption={encryption}
                handleLockEncryption={handleLockEncryption}
                handleUnlockEncryption={handleUnlockEncryption}
                isFullscreen={isFullscreen}
                isTransitioning={isTransitioning}
                handleFullscreenToggle={handleFullscreenToggle}
                handleNewEntryClick={handleNewEntryClick}
                handleSearchClick={handleSearchToggle}
                searchOpen={searchOpen}
                searchControls={searchControls}
            />
          ) : null}
        </TimelineToolbar>
        {appliedSearch && firstSearchPage.current > 1 && !loading && <div className="flex justify-center">
          <Button variant="outline" size="sm" disabled={contextBusy}
            onClick={() => submitSearch(appliedSearch, firstSearchPage.current - 1)}>
            Load page {firstSearchPage.current - 1}
          </Button>
        </div>}
        {!!contextId && !searchMode && hasNewerContext && <div ref={newerScroll.ref} className="flex justify-center">
          <Button variant="ghost" className="h-8 rounded-lg text-xs font-normal text-muted-foreground" disabled={loading || contextBusy} onClick={() => { newerScroll.clearError(); void loadSpecialData(false, "newer").catch(() => {}); }}>Load newer entries</Button>
        </div>}
        {searchMode && appliedSearch && !loading && !timeEntries.length && <p className="py-6 text-center text-sm text-muted-foreground">{!appliedSearch ? "Choose your filters and search past entries." : hasMore ? "No matches in the entries checked so far. Load more to continue searching." : "No entries match these filters."}</p>}
        {loading && !timeEntries.length && !timelineCopies.length ? (
          <div className="flex items-center justify-center py-20">
            <div className="flex flex-col items-center space-y-4">
              <div className="w-8 h-8 border-4 border-primary/30 border-t-primary rounded-full animate-spin" />
              <p className="text-muted-foreground animate-pulse">
                Loading time entries...
              </p>
            </div>
          </div>
        ) : searchMode && !appliedSearch ? null : (
          <TimelineCard isFullscreen={isFullscreen} isTransitioning={isTransitioning}>
            <PendingTimerVersions onApply={previewTimerRecovery} sync={deviceProtections} liveIds={displayStatuses} loadedEntries={decryptedEntries} projects={projects} tags={availableTags} timeZone={timeZone} onRestored={(id) => { releaseDeviceProtection(id); void fetchData(false); }}>
            {(renderLocal,recoveryVersions,hiddenRecoveryEntries) => <TimelineGrid isFullscreen={isFullscreen} selectedRows={selectedRows}
              decryptedEntriesLength={decryptedEntries.length} setSelectedRows={setSelectedRows}
              lastSelectionDirectionRef={lastSelectionDirectionRef}>
                {timerHistoryRows(decryptedEntries, recoveryVersions, displayStatuses, deviceProtections.device,hiddenRecoveryEntries).map(historyRow => {
                  if (historyRow.kind === "local") {
                    return <React.Fragment key={`local:${historyRow.version.id}`}>{renderLocal(historyRow.version,{fullscreen:isFullscreen})}</React.Fragment>;
                  }
                  const {entry,index:rowIndex} = historyRow;
                  // Calculate adjacent entries for snap functionality
                  // Entries are sorted newest-first (descending chronologically)
                  // rowIndex - 1 = newer entry (happened after current) = next chronologically
                  // rowIndex + 1 = older entry (happened before current) = previous chronologically
                  const prevEntry =
                    !searchMode && rowIndex < decryptedEntries.length - 1
                      ? decryptedEntries[rowIndex + 1]
                      : null;
                  const nextEntry =
                    !searchMode && rowIndex > 0 ? decryptedEntries[rowIndex - 1] : null;

                  const rowKey = syncQueueRef.current.entryKey(entry);
                  return (
                    <React.Fragment key={rowKey}>
                    <TimeDraftProvider rowKey={rowKey}
                      previousKey={prevEntry ? syncQueueRef.current.entryKey(prevEntry) : undefined}
                      nextKey={nextEntry ? syncQueueRef.current.entryKey(nextEntry) : undefined}>
                    {descriptionDrafts?.drafts.get(entry.id)?.status!=="conflict"&&<MemoizedTableRow
                      entry={entry}
                      timeZone={timeZone}
                      rowIndex={rowIndex}
                      rowKey={rowKey}
                      mobileLayout={mobileTimer.isMobile}
                      locateRow={locateRow}
                      previousEntries={searchMode ? undefined : decryptedEntries.slice(rowIndex + 1, rowIndex + 2)}
                      prevEntryEnd={prevEntry?.stop || null}
                      nextEntryStart={nextEntry?.start || null}
                      selectedCell={selectedCell}
                      selectedRows={selectedRows}
                      hoveredRowIndex={hoveredRowIndex}
                      onSelectCell={handleSelectCell}
                      onCheckboxToggle={handleCheckboxToggle}
                      onRowMouseEnter={handleRowMouseEnter}
                      onRowMouseLeave={handleRowMouseLeave}
                      onDescriptionSave={handleDescriptionSave}
                      onProjectChange={handleProjectChange}
                      onTagsChange={handleTagsChange}
                      onBulkEntryUpdate={handleBulkEntryUpdate}
                      onBulkEntryUpdateByRowIndex={
                        handleBulkEntryUpdateByRowIndex
                      }
                      onTimeChange={handleTimeChange}
                      onTimeChangeWithForcePush={handleTimeChangeWithForcePush}
                      onDurationChange={handleDurationChange}
                      onDurationChangeWithStartTimeAdjustment={
                        handleDurationChangeWithStartTimeAdjustment
                      }
                      onDurationChangeWithForcePush={
                        handleDurationChangeWithForcePush
                      }
                      onDurationChangeWithStartTimeAdjustmentAndForcePush={
                        handleDurationChangeWithStartTimeAdjustmentAndForcePush
                      }
                      onDelete={handleDeleteWithConfirmation}
                      onPin={handlePinEntry}
                      onUnpin={handleUnpinEntry}
                      onSplit={handleSplit}
                      onCombine={handleCombine}
                      onCombineReverse={handleCombineReverse}
                      onStartEntry={startFromRow}
                      onStopTimer={handleStopTimer}
                      promptDescription={descriptionPrompt === entry.id && !isRunningTimeEntry(entry)}
                      mobileStartsLocked={encryption.isE2EEEnabled && !encryption.isUnlocked}
                      isPinned={isPinned(entry.id.toString())}
                      projects={projects}
                      availableTags={availableTags}
                      onProjectCreated={handleProjectCreated}
                      onTagCreated={handleTagCreated}
                      setIsEditingCell={handleDescriptionOrDurationEditorChange}
                      setIsProjectSelectorOpen={handleProjectEditorChange}
                      setIsTagSelectorOpen={handleTagEditorChange}
                      setIsActionsMenuOpen={setIsActionsMenuOpen}
                      setIsTimeEditorOpen={handleTimeEditorChange}
                      navigateToNextCell={navigateToNextCell}
                      navigateToPrevCell={navigateToPrevCell}
                      navigateToAdjacentRow={navigateToAdjacentRow}
                      navigateFromDescription={navigateFromDescription}
                      registerProjectSelector={registerProjectSelector}
                      isNewlyLoaded={newlyLoadedEntries.has(entry.id)}
                      syncStatus={entry.bulkLocked ? entry.syncStatus : displayStatuses.get(entry.id)??entry.syncStatus}
                      aiSummaryStatus={entryAiSummaryStatus.get(entry.id)}
                      onRetrySync={retryEntry}
                      isFullscreen={isFullscreen}
                    />}
                    </TimeDraftProvider>
                    <EntrySaveFeedbackRow entry={entry} projects={projects} tags={availableTags} timeZone={timeZone} fullscreen={isFullscreen} entryId={entry.id} onRetry={()=>retryEntry(entry.id)} onRefresh={()=>void fetchData(false)} onReconnect={handleReauthenticate} onReview={async()=>{
                      await deviceProtections.checkSync();
                      requestAnimationFrame(()=>tableRef.current?.querySelector<HTMLElement>(`[data-pending-entry-id="${entry.id}"]`)?.scrollIntoView({block:"center",behavior:"smooth"}));
                    }}/></React.Fragment>
                  );
                })}
                {hasMore && <LoadOlderEntries specialMode={specialMode} isLoadingMore={isLoadingMore}
                  disabled={loading || isLoadingMore || (searchMode && searchNeedsRefresh)}
                  onClick={() => { olderScroll.clearError(); void loadMore().catch(() => {}); }} />}
            </TimelineGrid>}
            </PendingTimerVersions>
          </TimelineCard>
        )}

        {specialMode && hasMore && <div ref={olderScroll.ref} className="h-3" aria-hidden="true" />}
        <TimelineCount count={timeEntries.length} searchMode={searchMode} hasMore={hasMore} />
        {previousRange && <div className="flex flex-col items-center gap-2 py-3">
          <span className="text-xs text-muted-foreground">Page {currentPageRef.current + 1}</span>
          <Button variant="outline" className="h-auto whitespace-normal text-center" disabled={contextBusy || isLoadingMore}
            onClick={() => handleToolbarDateChange({
              from: parse(previousRange.from, "yyyy-MM-dd", new Date()),
              to: parse(previousRange.to, "yyyy-MM-dd", new Date()),
            })}>
            Previous date range · {previousRange.from} to {previousRange.to}
          </Button>
        </div>}

        <DeleteConfirmationDialog
          open={deleteDialogOpen}
          onOpenChange={(open) => {
            setDeleteDialogOpen(open);
            if (!open) {
              deleteDialogOpenRef.current = false;
              setEntryToDelete(null);
            }
          }}
          entry={entryToDelete}
          onConfirm={handleConfirmDelete}
        />
        <DeleteMultipleConfirmationDialog
          open={deleteMultipleDialogOpen}
          onOpenChange={(open) => {
            setDeleteMultipleDialogOpen(open);
            if (!open) {
              setEntriesToDelete([]);
            }
          }}
          entries={entriesToDelete}
          onConfirm={handleConfirmDeleteMultiple}
        />
        <AddTagConfirmationDialog
          open={addTagDialogOpen}
          onOpenChange={(open) => {
            setAddTagDialogOpen(open);
            if (!open) {
              setEntriesToTag([]);
            }
          }}
          entries={entriesToTag}
          availableTags={availableTags}
          onConfirm={handleConfirmAddTags}
          onTagCreated={handleTagCreated}
        />
        <SetProjectConfirmationDialog
          open={setProjectDialogOpen}
          onOpenChange={(open) => {
            setSetProjectDialogOpen(open);
            if (!open) {
              setEntriesToSetProject([]);
            }
          }}
          entries={entriesToSetProject}
          projects={projects}
          onConfirm={handleConfirmSetProject}
          onProjectCreated={handleProjectCreated}
        />

        <CombineConfirmationDialog
          open={combineMultipleDialogOpen}
          onOpenChange={(open) => {
            setCombineMultipleDialogOpen(open);
            if (!open) {
              setEntriesToCombineMultiple([]);
              setIsReverseCombine(false);
            }
          }}
          entries={entriesToCombineMultiple}
          onConfirm={handleConfirmCombineMultiple}
          reverse={isReverseCombine}
        />

        <SplitEntryDialog
          open={splitDialogOpen}
          onOpenChange={(open) => {
            splitDialogOpenRef.current = open;
            setSplitDialogOpen(open);
          }}
          onConfirm={handleConfirmSplit}
          entryDuration={entryToSplit ? (Date.parse(entryToSplit.stop || new Date().toISOString()) - Date.parse(entryToSplit.start)) / 60000 : undefined}
          entryDescription={entryToSplit?.description}
          entryProjectName={entryToSplit?.project_name}
          entryProjectColor={entryToSplit?.project_color}
        />
        <CombineEntryDialog
          open={combineDialogOpen}
          onOpenChange={(open) => {
            combineDialogOpenRef.current = open;
            setCombineDialogOpen(open);
            // Don't reset isReverseCombineSingle here - it will be reset after the operation completes
          }}
          currentEntry={combinePreview?.newer ?? null}
          previousEntry={combinePreview?.older ?? null}
          onConfirm={handleConfirmCombine}
          reverse={isReverseCombineSingle}
          onDirectionChange={reverse => { if (entryToCombine) { if (reverse) handleCombineReverse(entryToCombine); else handleCombine(entryToCombine); } }}
          canCombineUp={!!entryToCombine && !!getCombineEntryPair(decryptedEntries, entryToCombine.id, true)}
          canCombineDown={!!entryToCombine && !!getCombineEntryPair(decryptedEntries, entryToCombine.id)}
        />
        <PinDialog
          open={pinDialogOpen}
          onOpenChange={setPinDialogOpen}
          mode="verify"
          onSuccess={handlePinSuccess}
          error={pinError}
          lockoutTimeRemaining={
            encryption.isLockedOut()
              ? encryption.getLockoutTimeRemaining()
              : undefined
          }
        />

        {selectedRows.size > 1 && <div className="fixed bottom-5 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-full border border-border/20 bg-foreground px-4 py-2.5 text-background shadow-xl">
          <span className="whitespace-nowrap text-xs tabular-nums">{selectedRows.size} selected</span>
          <Button size="sm" className="h-8 rounded-full bg-background text-foreground hover:bg-background/90" onClick={() => setSearchBulkOpen(true)}>Bulk edit</Button>
          {bulk.batches.length > 0 && <Button variant="ghost" size="sm" className="h-8 rounded-full text-background hover:bg-background/10 hover:text-background" onClick={() => setBulkHistoryOpen(true)}>Review edits</Button>}
        </div>}
        <BulkTransactionHistory open={bulkHistoryOpen} onOpenChange={setBulkHistoryOpen} batches={bulk.batches} store={bulk.store} restore={restoreBulk}
          description={(text, id) => descriptionDrafts?.decode(text, id) ?? text} />
        <SearchBulkEditDialog open={searchBulkOpen} onOpenChange={setSearchBulkOpen}
          entries={decryptedEntries.filter((_, index) => selectedRows.has(index))} projects={projects} tags={availableTags}
          descriptionsLocked={encryption.isE2EEEnabled && !encryption.isUnlocked} onApply={applySearchEdits} />
        {/* Multi-select menu dialog */}
        <Dialog
          open={multiSelectMenuOpen}
          onOpenChange={setMultiSelectMenuOpen}
        >
          <DialogContent className={searchMode ? "rounded-2xl border-border/60 p-6 sm:max-w-sm" : undefined}>
            <DialogHeader>
              <DialogTitle>{searchMode ? "Selected entries" : "Multi-Select Actions"}</DialogTitle>
              <DialogDescription>
                {selectedRows.size > 0
                  ? `${selectedRows.size} entries selected`
                  : "No entries selected"}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 py-4">
              {searchMode && <Button variant="outline" className="w-full" onClick={() => { setMultiSelectMenuOpen(false); setSearchBulkOpen(true); }}>Edit selected entries</Button>}
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => {
                  handleDeleteSelectedClick();
                  setMultiSelectMenuOpen(false);
                }}
              >
                <span>{searchMode ? "Delete selected entries" : "🗑️ Delete Selected"}</span>
                <span className="text-xs text-muted-foreground ml-auto pl-4">
                  D
                </span>
              </Button>
              {!searchMode && <>
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => {
                  handleAddTagClick();
                  setMultiSelectMenuOpen(false);
                }}
              >
                <span>🏷️ Add Common Tag</span>
                <span className="text-xs text-muted-foreground ml-auto pl-4">
                  T
                </span>
              </Button>
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => {
                  handleSetProjectClick();
                  setMultiSelectMenuOpen(false);
                }}
              >
                <span>📕 Set Project</span>
                <span className="text-xs text-muted-foreground ml-auto pl-4">
                  P
                </span>
              </Button>
              <Button
                variant="outline"
                className="w-full justify-between"
                onClick={() => {
                  handleCombineClick();
                  setMultiSelectMenuOpen(false);
                }}
                disabled={selectedRows.size < 2}
              >
                <span>📚 Combine All</span>
                <span className="text-xs text-muted-foreground ml-auto pl-4">
                  C
                </span>
              </Button>
              </>}
            </div>
          </DialogContent>
        </Dialog>
      </TimelineViewport>
    </TooltipProvider>
    </EntryViewContext.Provider>
    </SyncActivityActionContext.Provider>
    </SyncActivityContext.Provider>
    </LocalSavesContext.Provider>
    </TrackingFreshnessContext.Provider>
  );
}

// No session, local drafts, mutation queue, owner shortcuts or recovery effects in a viewer.
// The same rows and toolbar consume inert callbacks when TrackerEditing is off.
const ignore = () => {};
const noEdit = () => ignore;
const noSelection = new Set<number>();
const inactiveRow = {
  selectedCell: null, selectedRows: noSelection, hoveredRowIndex: null,
  locateRow: () => undefined, onSelectCell: ignore, onCheckboxToggle: ignore,
  onRowMouseEnter: ignore, onRowMouseLeave: ignore, onDescriptionSave: noEdit,
  onProjectChange: noEdit, onTagsChange: noEdit, onBulkEntryUpdate: noEdit,
  onBulkEntryUpdateByRowIndex: noEdit, onTimeChange: noEdit, onTimeChangeWithForcePush: noEdit,
  onDurationChange: noEdit, onDurationChangeWithStartTimeAdjustment: noEdit,
  onDurationChangeWithForcePush: noEdit, onDurationChangeWithStartTimeAdjustmentAndForcePush: noEdit,
  onDelete: ignore, onPin: ignore, onUnpin: ignore, onSplit: ignore, onCombine: ignore,
  onCombineReverse: ignore, onStartEntry: ignore, onStopTimer: ignore, isPinned: false,
  onProjectCreated: ignore, onTagCreated: ignore, setIsEditingCell: ignore,
  setIsProjectSelectorOpen: ignore, setIsTagSelectorOpen: ignore, setIsActionsMenuOpen: ignore,
  setIsTimeEditorOpen: ignore, navigateToNextCell: ignore, navigateToPrevCell: ignore,
  navigateToAdjacentRow: ignore, navigateFromDescription: ignore, registerProjectSelector: noEdit,
  isNewlyLoaded: false, onRetrySync: ignore,
};

function ViewerController({ entries, projects, tags, timeZone, date, setDate, reset, loadMore, loading, error,
  onFullscreenChange }: ViewerTimeline & { onFullscreenChange: (full: boolean) => void }) {
  const [mobile, setMobile] = React.useState(isMobileTrackingLayout);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [searchOpen, setSearchOpen] = React.useState(false);
  const [search, setSearch] = React.useState<EntrySearch>();
  const direction = React.useRef<"up" | "down" | null>(null);
  const toggleFullscreen = React.useCallback(() => {
    setFullscreen(!fullscreen);
    onFullscreenChange(!fullscreen);
  }, [fullscreen, onFullscreenChange]);
  React.useEffect(() => {
    const resize = () => setMobile(isMobileTrackingLayout());
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest("input,textarea,[contenteditable=true],[role=dialog]"))) return;
      if (event.key === "f" || (event.key === "Escape" && fullscreen)) toggleFullscreen();
    };
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", key);
    };
  }, [fullscreen, toggleFullscreen]);
  const range = { from: format(date.from!, "yyyy-MM-dd"), to: format(date.to!, "yyyy-MM-dd") };
  const visible = entries.filter(entry => !(mobile && isRunningTimeEntry(entry)) &&
    (!searchOpen || !search || matchesEntrySearch(entry, search)));
  const current = entries.find(isRunningTimeEntry);
  return <TooltipProvider delayDuration={0}>
    <TimelineViewport specialMode={searchOpen && !!search} isFullscreen={fullscreen}>
      {mobile && <MobileTimerDock current={current ?? null} projects={projects} />}
      <TimelineToolbar>
        <TimelineControls mobile={mobile} date={date} setDate={setDate} onResetDate={reset}
          lastSyncTime={undefined} handleReauthenticate={ignore} fetchData={ignore} handleCancelSync={ignore}
          encryption={{ isE2EEEnabled: false, isUnlocked: false }} handleLockEncryption={ignore}
          handleUnlockEncryption={ignore} handleNewEntryClick={ignore} isFullscreen={fullscreen}
          isTransitioning={false} handleFullscreenToggle={toggleFullscreen}
          handleSearchClick={() => setSearchOpen(open => !open)} searchOpen={searchOpen}
          searchControls={searchOpen && <EntrySearchControls compact={!mobile} hideDate dateRange={range}
            initial={search ?? { ...range, text: "", match: "phrase", projects: [], tags: [] }}
            projects={projects} tags={tags} busy={false} encrypted={false} onSearch={setSearch} />} />
      </TimelineToolbar>
      {error && <p role="alert">{error}</p>}
      <TimelineCard isFullscreen={fullscreen}>
        <TimelineGrid isFullscreen={fullscreen} selectedRows={noSelection} setSelectedRows={ignore}
          lastSelectionDirectionRef={direction} decryptedEntriesLength={visible.length}>
          {visible.map((entry, index) => <MemoizedTableRow key={entry.id} {...inactiveRow}
            entry={entry} rowKey={entry.id} rowIndex={index} timeZone={timeZone} projects={projects}
            availableTags={tags} isFullscreen={fullscreen} mobileLayout={mobile} />)}
          <LoadOlderEntries specialMode={searchOpen && !!search} isLoadingMore={loading} onClick={loadMore} />
        </TimelineGrid>
      </TimelineCard>
      <TimelineCount count={visible.length} searchMode={searchOpen && !!search} hasMore />
    </TimelineViewport>
  </TooltipProvider>;
}
