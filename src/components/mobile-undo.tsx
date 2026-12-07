"use client";
import * as React from "react";
import { Undo2 } from "lucide-react";
import { getLatestUndoToastId, subscribeUndo, triggerUndo } from "@/lib/toast";
export function MobileUndo() {
  const undo = React.useSyncExternalStore(subscribeUndo, getLatestUndoToastId, () => null);
  if (undo === null) return null;
  return <button type="button" aria-label="Undo last change" title="Undo last change (⌘Z / Ctrl+Z)" aria-keyshortcuts="Meta+Z Control+Z" onClick={() => triggerUndo()} className="flex h-8 shrink-0 items-center gap-1 rounded-lg border bg-background px-2 text-xs font-medium"><Undo2 className="size-3.5" />Undo</button>;
}
