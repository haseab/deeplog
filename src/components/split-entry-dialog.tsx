"use client";

import { EntryActionContent } from "./ui/entry-action-content";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import * as React from "react";

interface SplitEntryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (offsetMinutes: number, isReverse?: boolean) => void;
  entryDuration?: number;
  entryDescription?: string;
  entryProjectName?: string;
  entryProjectColor?: string;
}

export function SplitEntryDialog({
  open,
  onOpenChange,
  onConfirm,
  entryDuration,
  entryDescription,
  entryProjectName,
  entryProjectColor,
}: SplitEntryDialogProps) {
  const [offsetMinutes, setOffsetMinutes] = React.useState("5");
  const [fromStart, setFromStart] = React.useState(true);
  const [error, setError] = React.useState("");
  const minutesInput = React.useRef<HTMLInputElement>(null);
  const confirmationHandledRef = React.useRef(false);

  React.useEffect(() => {
    if (open) { confirmationHandledRef.current = false; setFromStart(true); }
  }, [open]);

  const handleInputFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    // Select all text when input receives focus
    e.target.select();
  };

  const preserveMinutesFocus = (event: React.PointerEvent<HTMLButtonElement>) => {
    // Keep the existing input session alive, so changing direction does not
    // dismiss the mobile keyboard or reset the selection.
    if (document.activeElement === minutesInput.current) event.preventDefault();
  };

  const negative = offsetMinutes.startsWith("-");
  const toggleSign = () => {
    const next = negative ? offsetMinutes.slice(1) : "-" + offsetMinutes;
    setOffsetMinutes(next);
    setError("");
    // Typing after toggling replaces the default minutes but keeps the sign.
    minutesInput.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => {
      const input = minutesInput.current;
      if (input && input.value === next) input.setSelectionRange(negative ? 0 : 1, next.length);
    });
  };

  const handleConfirm = (splitFromStart = fromStart) => {
    // Closing animations leave the input mounted and focused. Lock this
    // opening synchronously so repeated keys/clicks cannot create another split.
    if (!open || confirmationHandledRef.current) return;

    const minutes = Number(offsetMinutes);

    if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(offsetMinutes) || !Number.isFinite(minutes) || minutes === 0) {
      setError("Enter a positive or negative number of minutes");
      return;
    }
    if (minutes > 0 && entryDuration !== undefined && minutes >= entryDuration) {
      setError("Enter minutes within the entry’s duration");
      return;
    }

    confirmationHandledRef.current = true;
    onConfirm(minutes, splitFromStart);
    onOpenChange(false);
    setOffsetMinutes("5");
    setError("");
  };

  const handleOpenChange = (newOpen: boolean) => {
    if (!newOpen) {
      confirmationHandledRef.current = true;
      setOffsetMinutes("5");
      setError("");
    }
    onOpenChange(newOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <EntryActionContent animated={false} open={open} onDismiss={() => handleOpenChange(false)} mobileMaxHeight={520} onOpenAutoFocus={event => { event.preventDefault(); minutesInput.current?.focus({ preventScroll: true }); }} footer={
        <DialogFooter className="gap-3 sm:gap-0">
          <Button
            className="h-11 sm:h-9"
            variant="outline"
            onClick={() => handleOpenChange(false)}
          >
            Cancel
          </Button>
          <Button className="h-11 sm:h-9" onClick={() => handleConfirm()}>
            Split Entry
          </Button>
        </DialogFooter>
      } className="sm:max-w-[425px]">
        <DialogHeader className="pr-10 text-left">
          <DialogTitle>Split Time Entry</DialogTitle>
          <DialogDescription>
            {negative
              ? "Negative minutes create a new entry after this one, leaving the original unchanged."
              : "Split this entry without starting a timer. Choose an offset from its beginning or end."}
          </DialogDescription>
        </DialogHeader>
        
        {(entryDescription || entryProjectName) && (
          <div className="space-y-1 min-w-0">
            <span className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase block">
              Entry to Split
            </span>
            <div className="rounded-md bg-blue-50 dark:bg-blue-900/10 p-2.5 border border-blue-200 dark:border-blue-800 min-w-0">
              {entryDescription && (
                <p className="text-sm font-medium text-gray-900 dark:text-gray-100 break-words line-clamp-3 overflow-hidden text-ellipsis">
                  {entryDescription}
                </p>
              )}
              {entryProjectName && (
                <div className="flex items-center gap-1.5 mt-1 min-w-0">
                  <div
                    className="w-2 h-2 rounded-sm flex-shrink-0"
                    style={{ backgroundColor: entryProjectColor || "#6b7280" }}
                  />
                  <p className="text-xs text-gray-600 dark:text-gray-400 truncate">
                    {entryProjectName || "No Project"}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
        <div role="group" aria-label="Split direction" className="flex gap-2">
          <Button type="button" variant={fromStart ? "default" : "outline"} aria-pressed={fromStart} className="h-11 flex-1" onPointerDown={preserveMinutesFocus} onClick={() => setFromStart(true)}>From beginning</Button>
          <Button type="button" variant={!fromStart ? "default" : "outline"} aria-pressed={!fromStart} className="h-11 flex-1" onPointerDown={preserveMinutesFocus} onClick={() => setFromStart(false)}>From end</Button>
        </div>
        <div className="grid gap-4 py-1">
          <div className="grid grid-cols-4 items-center gap-4">
            <Label htmlFor="offsetMinutes" className="text-right">
              Minutes
            </Label>
            <div className="relative col-span-3">
              <Input
                ref={minutesInput}
                id="offsetMinutes"
                type="text"
                inputMode="numeric"
                value={offsetMinutes}
                onChange={(e) => {
                  setOffsetMinutes(e.target.value.replace(/^−/, "-"));
                  setError("");
                }}
                onFocus={handleInputFocus}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!e.repeat) handleConfirm(e.altKey ? !fromStart : fromStart);
                  }
                }}
                className="pr-12"
                autoFocus
              />
              <button
                type="button"
                aria-label="Negative minutes"
                aria-pressed={negative}
                className="absolute inset-y-0 right-0 w-11 rounded-r-md border-l text-lg text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground"
                onPointerDown={preserveMinutesFocus}
                onClick={toggleSign}
              >
                ±
              </button>
            </div>
          </div>
          {error && (
            <p className="text-sm text-destructive text-center">{error}</p>
          )}
        </div>

      </EntryActionContent>
    </Dialog>
  );
}
