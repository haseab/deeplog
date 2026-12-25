"use client";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { MoreVertical, Pin } from "lucide-react";
import * as React from "react";
import { usePair } from "./together";
import { syncSharedEntry, toggleEntrySharing } from "@/lib/together";
import { EntryViewContext } from "./entry-view-context";
interface ActionsMenuProps {
  entryId?: number;
  onPin?: () => void;
  onUnpin?: () => void;
  isPinned?: boolean;
  onSplit?: () => void;
  onCombine?: () => void;
  onCombineReverse?: () => void;
  onStartEntry?: () => void;
  onStopTimer?: () => void;
  onDelete?: () => void;
  onOpenChange?: (isOpen: boolean) => void;
  onNavigateNext?: () => void;
  isSelected?: boolean;
  isRunning?: boolean;
  "data-testid"?: string;
}

export function ActionsMenu({
  entryId,
  onPin,
  onUnpin,
  isPinned = false,
  onSplit,
  onCombine,
  onCombineReverse,
  onStartEntry,
  onStopTimer,
  onDelete,
  onOpenChange,
  onNavigateNext,
  isSelected = false,
  isRunning = false,
  "data-testid": dataTestId,
}: ActionsMenuProps) {
  const { search } = React.useContext(EntryViewContext);
  const [isOpen, setIsOpen] = React.useState(false);
  const [isPersistent, setIsPersistent] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const hoverTimeoutRef = React.useRef<NodeJS.Timeout | null>(null);

  const pair=usePair();
  // Menu options array for easier navigation
  const syncing = !!entryId && pair?.pendingSync?.includes(entryId);
  const menuOptions = [
    ...(pair?.connected && entryId && entryId > 0 ? [
      { label: pair.entries.includes(entryId) ? "Unlink entry" : pair.detached?.includes(entryId) ? "Reconnect" : "Share it", action: () => void toggleEntrySharing(pair, entryId), shortcut: "U" },
      ...(pair.entries.includes(entryId) ? [
        { label: syncing ? "Sync pending…" : "Sync shared entry", disabled: syncing, action: () => syncSharedEntry(pair, entryId), shortcut: "" },
      ] : []),
    ] : []),
    ...(search && entryId && entryId > 0 ? [{ label: "↗ Open in timeline", action: () => window.open(`/?context=${entryId}`, "_blank", "noopener,noreferrer"), shortcut: "" }] : []),
    { label: "🗑️ Delete", action: onDelete || (() => {}), isDestructive: true, shortcut: "D" },
    { label: "✂️ Split", action: onSplit || (() => {}), shortcut: "X" },
    ...(!search ? [
      { label: "🔗 Combine into older row", action: onCombine || (() => {}), shortcut: "C" },
      { label: "🔗 Combine into newer row", action: onCombineReverse || (() => {}), shortcut: "⌥C" },
    ] : []),
    isPinned
      ? { label: "📌 Unpin", action: onUnpin || (() => {}), shortcut: "P" }
      : { label: "📌 Pin", action: onPin || (() => {}), shortcut: "P" },
    isRunning
      ? { label: "⏹ Stop", action: onStopTimer || (() => {}), shortcut: "⌥S" }
      : { label: "▶︎ Start", action: onStartEntry || (() => {}), shortcut: "S" },
  ];

  // Notify parent of open state changes
  React.useEffect(() => {
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);
    if (open) {
      // Focus the menu content when opening and reset highlighted index
      setHighlightedIndex(0);
      setTimeout(() => {
        menuRef.current?.focus();
      }, 100);
    } else {
      // Reset any state when closing (similar to ProjectSelector)
      setHighlightedIndex(0);
      setIsPersistent(false);
    }
  };

  const handleTriggerClick = (e: React.MouseEvent) => {
    e.preventDefault();
    // If already open (from hover), make it persistent and keep it open
    if (isOpen) {
      setIsPersistent(true);
    } else {
      // If closed, open it as persistent
      setIsPersistent(true);
      setIsOpen(true);
    }
  };

  const handleTriggerHover = () => {
    // Clear any pending close timeout
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }

    // Open on hover if not already persistent
    if (!isPersistent) {
      setIsOpen(true);
    }
  };

  const handleTriggerLeave = () => {
    // Only close on hover leave if not persistent
    if (!isPersistent) {
      hoverTimeoutRef.current = setTimeout(() => {
        setIsOpen(false);
      }, 200);
    }
  };

  const handleContentHover = () => {
    // Clear close timeout when hovering over content
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
  };

  const handleContentLeave = () => {
    // Close when leaving content if not persistent
    if (!isPersistent) {
      hoverTimeoutRef.current = setTimeout(() => {
        setIsOpen(false);
      }, 200);
    }
  };

  const handleAction = (action: () => void) => {
    action();
    setIsPersistent(false);
    setIsOpen(false); // Close menu after action
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) return;

    if (e.key.toLowerCase() === "u" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
        !e.repeat && !e.nativeEvent.isComposing && pair?.connected && entryId && entryId > 0) {
      e.preventDefault();
      e.stopPropagation();
      handleAction(() => void toggleEntrySharing(pair, entryId));
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlightedIndex((prev) =>
          prev < menuOptions.length - 1 ? prev + 1 : prev
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : prev));
        break;
      case "Enter":
        e.preventDefault();
        if (menuOptions[highlightedIndex] && !menuOptions[highlightedIndex].disabled) {
          handleAction(menuOptions[highlightedIndex].action);
        }
        break;
      case "Escape":
        console.log("🔵 ActionsMenu escape pressed");
        e.preventDefault();
        e.stopPropagation();
        console.log("🔵 ActionsMenu escape - setting isOpen to false");
        setIsPersistent(false);
        setIsOpen(false);
        break;
      case "Tab":
        e.preventDefault();
        e.stopPropagation();
        // Close menu and move to next cell
        setIsOpen(false);
        setTimeout(() => {
          onNavigateNext?.();
        }, 100);
        break;
    }
  };

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className={cn(
            "h-8 w-auto gap-1.5 p-0 !px-0 transition-all duration-200 hover:bg-accent/60 hover:scale-110 active:scale-95 focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 focus-visible:ring-offset-0 opacity-100",
            isSelected && "bg-accent/20 ring-1 ring-accent/30"
          )}
          data-testid={dataTestId}
          onClick={handleTriggerClick}
          onMouseEnter={handleTriggerHover}
          onMouseLeave={handleTriggerLeave}
        >
          <span className="sr-only">Open menu</span>
          {isPinned && (
            <span
              className="inline-flex text-amber-500 dark:text-amber-400"
              title="Pinned entry"
            >
              <Pin className="h-3.5 w-3.5 rotate-45 fill-current" aria-hidden="true" />
              <span className="sr-only">Pinned entry</span>
            </span>
          )}
          <MoreVertical className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="left"
        sideOffset={0}
        className="w-40 p-1 focus:outline-none focus:ring-0 focus-visible:ring-0"
        onMouseEnter={handleContentHover}
        onMouseLeave={handleContentLeave}
      >
        <div
          ref={menuRef}
          className="flex flex-col focus:outline-none focus:ring-0 focus-visible:ring-0"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
        >
          {menuOptions.map((option, index) => (
            <button
              key={option.label}
              disabled={option.disabled}
              onClick={() => handleAction(option.action)}
              onMouseEnter={() => setHighlightedIndex(index)}
              className={cn(
                "px-3 py-2 text-sm text-left transition-colors duration-150 rounded-md cursor-pointer focus:outline-none focus:ring-0 focus-visible:ring-0 flex items-center justify-between gap-3",
                "hover:bg-accent/60 hover:text-accent-foreground",
                option.isDestructive && "text-destructive",
                index === highlightedIndex &&
                  "bg-gray-200 dark:bg-gray-700 text-foreground"
              )}
            >
              <span>{option.label}</span>
              <span className="text-xs text-muted-foreground">{option.shortcut}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
