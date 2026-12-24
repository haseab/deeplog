"use client";

import { EntryActionContent } from "./ui/entry-action-content";
import { SharedCombineNotice } from "./together";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { TimeEntry } from "@/types";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
import { AlertTriangle, ArrowDown, Plus } from "lucide-react";
import { format } from "date-fns";
import * as React from "react";

interface CombineEntryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentEntry: TimeEntry | null;
  previousEntry: TimeEntry | null;
  onConfirm: () => void;
  reverse?: boolean;
  onDirectionChange?: (reverse: boolean) => void;
  canCombineUp?: boolean;
  canCombineDown?: boolean;
}

export function CombineEntryDialog({
  open,
  onOpenChange,
  currentEntry,
  previousEntry,
  onConfirm,
  reverse = false,
  onDirectionChange,
  canCombineUp = true,
  canCombineDown = true,
}: CombineEntryDialogProps) {
  const combineButtonRef = React.useRef<HTMLButtonElement>(null);
  const cancelButtonRef = React.useRef<HTMLButtonElement>(null);

  React.useLayoutEffect(() => {
    if (open) combineButtonRef.current?.focus({ preventScroll: true });
  }, [open, reverse]);

  if (!currentEntry || !previousEntry) return null;

  const isCurrentEntryRunning = isRunningTimeEntry(currentEntry);

  // Determine which entry's metadata to keep based on reverse mode
  const entryToKeep = reverse ? currentEntry : previousEntry;
  const entryToDelete = reverse ? previousEntry : currentEntry;

  const formatTime = (dateStr: string) => {
    try {
      return format(new Date(dateStr), "h:mm a");
    } catch {
      return dateStr;
    }
  };

  const handleConfirm = () => {
    onConfirm();
    onOpenChange(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      // Switch focus between buttons
      if (document.activeElement === combineButtonRef.current) {
        cancelButtonRef.current?.focus();
      } else {
        combineButtonRef.current?.focus();
      }
    } else if (e.key === "Enter" || e.key === "Escape") {
      e.stopPropagation();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <EntryActionContent animated={false} open={open} onOpenAutoFocus={event => {
        if (!combineButtonRef.current) return;
        event.preventDefault();
        combineButtonRef.current.focus({ preventScroll: true });
      }} onDismiss={() => onOpenChange(false)} mobileMaxHeight={640} footer={
        <DialogFooter className="gap-3 sm:gap-0">
          <Button
            ref={cancelButtonRef}
            className="h-11 sm:h-9"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            ref={combineButtonRef}
            className="h-11 sm:h-9"
            variant="destructive"
            onClick={handleConfirm}
          >
            Combine Entries
          </Button>
        </DialogFooter>
      } className="sm:max-w-[440px] max-h-[85dvh] overflow-y-auto" onKeyDown={handleKeyDown}>
        <DialogHeader className="pr-10 text-left">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-orange-100 dark:bg-orange-900/20">
              <AlertTriangle className="h-5 w-5 text-orange-600 dark:text-orange-400" />
            </div>
            <DialogTitle className="text-left">Combine Time Entries</DialogTitle>
          </div>
          <DialogDescription className="text-left pt-2">
            {reverse
              ? "This will fold the selected row into the newer row above, keeping the newer row’s details."
              : "This will fold the selected row into the older row below, keeping the older row’s details."}
          </DialogDescription>
          <SharedCombineNotice keep={entryToKeep.id} remove={entryToDelete.id} />
        </DialogHeader>

        {onDirectionChange && <div role="group" aria-label="Combine direction" className="flex gap-2">
          <Button type="button" className="h-11 flex-1" variant={reverse ? "default" : "outline"} aria-pressed={reverse} disabled={!canCombineUp} onClick={() => onDirectionChange(true)}>Above</Button>
          <Button type="button" className="h-11 flex-1" variant={!reverse ? "default" : "outline"} aria-pressed={!reverse} disabled={!canCombineDown} onClick={() => onDirectionChange(false)}>Below</Button>
        </div>}
        <div className="flex items-start gap-2 min-w-0">
          {/* Step 1: Entry to be extended */}
          <div className="flex-1 min-w-0 space-y-1">
            <span className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase block">
              Extend
            </span>
            <div className="rounded-md bg-blue-50 dark:bg-blue-900/10 p-2.5 border border-blue-200 dark:border-blue-800 min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                {entryToKeep.description || "(no description)"}
              </p>
              <div className="flex items-center gap-1.5 mt-1 min-w-0">
                <div
                  className="w-2 h-2 rounded-sm flex-shrink-0"
                  style={{ backgroundColor: entryToKeep.project_color || "#6b7280" }}
                />
                <p className="text-xs text-gray-600 dark:text-gray-400 truncate">
                  {entryToKeep.project_name || "No Project"}
                </p>
              </div>
              <p className="text-xs text-gray-600 dark:text-gray-400 mt-1 truncate">
                {formatTime(entryToKeep.start)} → {entryToKeep.stop ? formatTime(entryToKeep.stop) : "Running"}
              </p>
            </div>
          </div>

          {/* Plus icon */}
          <div className="flex items-center pt-6">
            <Plus className="h-4 w-4 text-gray-400 flex-shrink-0" />
          </div>

          {/* Step 2: Entry to be deleted */}
          <div className="flex-1 min-w-0 space-y-1">
            <span className="text-xs font-bold text-red-600 dark:text-red-400 uppercase block">
              Delete
            </span>
            <div className="rounded-md bg-red-50 dark:bg-red-900/10 p-2.5 border border-red-200 dark:border-red-800 min-w-0">
              <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                {entryToDelete.description || "(no description)"}
              </p>
              <div className="flex items-center gap-1.5 mt-1 min-w-0">
                <div
                  className="w-2 h-2 rounded-sm flex-shrink-0"
                  style={{ backgroundColor: entryToDelete.project_color || "#6b7280" }}
                />
                <p className="text-xs text-gray-600 dark:text-gray-400 truncate">
                  {entryToDelete.project_name || "No Project"}
                </p>
              </div>
              <p className="text-xs text-gray-600 dark:text-gray-400 mt-1 truncate">
                {formatTime(entryToDelete.start)} → {entryToDelete.stop ? formatTime(entryToDelete.stop) : "Running"}
              </p>
            </div>
          </div>
        </div>

        {/* Arrow down */}
        <div className="flex items-center justify-center -my-1">
          <ArrowDown className="h-4 w-4 text-gray-400" />
        </div>

        {/* Result */}
        <div className="space-y-1 min-w-0">
          <span className="text-xs font-bold text-green-600 dark:text-green-400 uppercase block">
            Result
          </span>
          <div className="rounded-md bg-green-50 dark:bg-green-900/10 p-2.5 border border-green-200 dark:border-green-800 min-w-0">
            <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
              {entryToKeep.description || "(no description)"}
            </p>
            <div className="flex items-center gap-1.5 mt-1 min-w-0">
              <div
                className="w-2 h-2 rounded-sm flex-shrink-0"
                style={{ backgroundColor: entryToKeep.project_color || "#6b7280" }}
              />
              <p className="text-xs text-gray-600 dark:text-gray-400 truncate">
                {entryToKeep.project_name || "No Project"}
              </p>
            </div>
            <p className="text-xs text-gray-600 dark:text-gray-400 mt-1 truncate">
              {formatTime(previousEntry.start)} → {isCurrentEntryRunning ? "Running" : formatTime(currentEntry.stop!)}
            </p>
          </div>
        </div>


      </EntryActionContent>
    </Dialog>
  );
}
