import type { useEncryptionContext } from "@/contexts/encryption-context";
import type { DateRange } from "react-day-picker";
import type { Project, SelectedCell, Tag, TimeEntry } from "@/types";
import type React from "react";
import type { ProjectSelectorHandle } from "./project-selector";

// Memoized component prop types for time-tracker-table.tsx
// These interfaces define the props for memoized cell and row components

export interface MemoizedProjectCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  isFullscreen: boolean;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
  onProjectChange: (entryId: number) => (newProject: string) => void;
  projects: Project[];
  setIsProjectSelectorOpen: (entryId: number, open: boolean, instanceId?: string) => void;
  navigateToNextCell: () => void;
  navigateToPrevCell: () => void;
  navigateToAdjacentRow: (direction: "up" | "down" | "left" | "right") => void;
  onProjectCreated: (project: Project) => void;
  projectSelectorRef: React.RefObject<ProjectSelectorHandle | null>;
}

export interface MemoizedTagCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  isFullscreen: boolean;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
  onTagsChange: (entryId: number) => (newTags: string[]) => void;
  availableTags: Tag[];
  setIsTagSelectorOpen: (entryId: number, open: boolean, instanceId?: string) => void;
  navigateToNextCell: () => void;
  navigateToPrevCell: () => void;
  navigateToAdjacentRow: (direction: "up" | "down" | "left" | "right") => void;
  onTagCreated: (tag: Tag) => void;
}

export interface MemoizedDescriptionCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  isFullscreen: boolean;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
  onDescriptionSave: (entryId: number) => (newDescription: string, notify?: boolean, undoDescription?: string) => void;
  setIsEditingCell: (entryId: number, editing: boolean, editorType?: "description" | "duration", instanceId?: string) => void;
  navigateToNextCell: () => void;
  navigateToAdjacentRow: (direction: "up" | "down" | "left" | "right") => void;
  projects: Project[];
  availableTags: Tag[];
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
}

export interface MemoizedCheckboxCellProps {
  rowIndex: number;
  selectedCell: SelectedCell;
  selectedRows: Set<number>;
  shouldShowCheckbox: boolean;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
  onCheckboxToggle: (rowIndex: number, shiftKey: boolean) => void;
}

export interface MemoizedDateCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
  timeZone: string;
}

export interface MemoizedTimeCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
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
  setIsTimeEditorOpen: (entryId: number, open: boolean, instanceId?: string) => void;
  navigateToNextCell: () => void;
  navigateToAdjacentRow: (direction: "up" | "down" | "left" | "right") => void;
  navigateToPrevCell: () => void;
  prevEntryEnd?: string | null;
  nextEntryStart?: string | null;
  timeZone: string;
}

export interface MemoizedDurationCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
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
  setIsEditingCell: (entryId: number, editing: boolean, editorType?: "description" | "duration", instanceId?: string) => void;
  navigateToNextCell: () => void;
  navigateToPrevCell: () => void;
  navigateToAdjacentRow: (direction: "up" | "down" | "left" | "right") => void;
  prevEntryEnd?: string | null;
  nextEntryStart?: string | null;
}

export interface MemoizedActionsCellProps {
  entry: TimeEntry;
  rowIndex: number;
  selectedCell: SelectedCell;
  isPinned: boolean;
  onPin: (entry: TimeEntry) => void;
  onUnpin: (id: string) => void;
  onSplit: (entry: TimeEntry) => void;
  onCombine: (entry: TimeEntry) => void;
  onCombineReverse: (entry: TimeEntry) => void;
  onStartEntry: (entry: TimeEntry, minutesAgo?: number) => void;
  onStopTimer: (entry: TimeEntry) => void;
  onDelete: (entry: TimeEntry) => void;
  setIsActionsMenuOpen: (open: boolean) => void;
  navigateToNextCell: () => void;
  onSelectCell: (rowIndex: number, cellIndex: number) => void;
}

export interface MemoizedDatePickerRowProps {
  date: DateRange | undefined;
  exactRangeLabel?: string;
  exactRangeTitle?: string;
  setDate: (date: DateRange | undefined) => void;
  onResetDate?: () => void;
  syncStatus?:
    | "synced"
    | "syncing"
    | "error"
    | "session_expired"
    | "offline";
  lastSyncTime: Date | undefined;
  handleReauthenticate: () => void;
  fetchData: () => void;
  handleCancelSync: () => void;
  encryption: Pick<ReturnType<typeof useEncryptionContext>, "isE2EEEnabled" | "isUnlocked">;
  handleLockEncryption: () => void;
  handleUnlockEncryption: () => void;
  isFullscreen: boolean;
  isTransitioning: boolean;
  handleFullscreenToggle: () => void;
  handleNewEntryClick: () => void;
  handleSearchClick: () => void;
  searchControls?: React.ReactNode;
  searchOpen?: boolean;
}

export interface MemoizedMobileDatePickerRowProps {
  searchControls?: React.ReactNode;
  date: DateRange | undefined;
  exactRangeLabel?: string;
  exactRangeTitle?: string;
  setDate: (date: DateRange | undefined) => void;
  onResetDate?: () => void;
}

export interface MemoizedMobileButtonsRowProps {
  mobileSettings?: React.ReactNode;
  syncStatus?:
    | "synced"
    | "syncing"
    | "error"
    | "session_expired"
    | "offline";
  lastSyncTime: Date | undefined;
  handleReauthenticate: () => void;
  fetchData: () => void;
  handleCancelSync: () => void;
  encryption: Pick<ReturnType<typeof useEncryptionContext>, "isE2EEEnabled" | "isUnlocked">;
  handleLockEncryption: () => void;
  handleUnlockEncryption: () => void;
  isFullscreen: boolean;
  isTransitioning: boolean;
  handleFullscreenToggle: () => void;
  handleNewEntryClick: () => void;
  handleSearchClick: () => void;
  searchControls?: React.ReactNode;
  searchOpen?: boolean;
}

export interface MemoizedTableHeaderRowProps {
  isFullscreen: boolean;
  selectedRows: Set<number>;
  decryptedEntriesLength: number;
  setSelectedRows: (
    rows: Set<number> | ((prev: Set<number>) => Set<number>)
  ) => void;
  lastSelectionDirectionRef: React.MutableRefObject<"up" | "down" | null>;
}
