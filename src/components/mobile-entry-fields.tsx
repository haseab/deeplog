"use client";

import { preserveInputFocus } from "./preserve-input-focus";

import { MobileDescriptionCounter } from "./mobile-description-counter";
import * as React from "react";
import { ChevronDown, Tags, X, Undo2, Redo2 } from "lucide-react";
import { useTextHistory } from "@/hooks/use-text-history";
import { useMobileInputScroll } from "@/hooks/use-mobile-input-scroll";
import { Button } from "./ui/button";
import { cn } from "@/lib/utils";
import type { Project } from "@/types";

type DescriptionProps = Omit<React.ComponentProps<"textarea">, "ref" | "value" | "rows" | "className"> & {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  onClear: () => void;
  onValueChange: (value: string) => void;
};

/** One compact, growing description field for creating and editing entries. */
export function MobileEntryDescription({ inputRef, value, onClear, onValueChange, onChange, onSelect, onClick, onPointerDown, onPointerUp, onPointerCancel, ...props }: DescriptionProps) {
  useMobileInputScroll(inputRef, value, true);
  const keepFocus = preserveInputFocus(inputRef);
  const history = useTextHistory(value, onValueChange, inputRef);
  const taps = React.useRef({ time: 0, x: 0, y: 0, count: 0, pending: 0 });
  const down = React.useRef<{ time: number; x: number; y: number } | null>(null);
  return <div className="relative w-full shrink-0" onKeyDownCapture={history.onKeyDown}>
    <MobileDescriptionCounter inputRef={inputRef} value={value} />
    <textarea {...props} ref={inputRef} value={value} rows={1}
      name="description" aria-label="Activity description" aria-autocomplete="list"
      onChange={event => { history.change(event.currentTarget); onChange?.(event); }}
      onSelect={event => { history.rememberSelection(); onSelect?.(event); }}
      onPointerDown={event => {
        onPointerDown?.(event);
        down.current = event.pointerType === "touch" ? { time: performance.now(), x: event.clientX, y: event.clientY } : null;
        taps.current.pending = 0;
      }}
      onPointerCancel={event => { down.current = null; taps.current.count = 0; onPointerCancel?.(event); }}
      onPointerUp={event => {
        onPointerUp?.(event);
        const press = down.current; down.current = null;
        if (!press) return;
        const now = performance.now();
        if (now - press.time > 350 || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) { taps.current.count = 0; return; }
        const last = taps.current;
        const count = now - last.time < 400 && Math.hypot(press.x - last.x, press.y - last.y) < 24 ? last.count % 3 + 1 : 1;
        taps.current = { time: now, x: press.x, y: press.y, count, pending: count };
      }}
      onClick={event => {
        onClick?.(event);
        const count = Math.max(event.detail, taps.current.pending); taps.current.pending = 0;
        if (event.defaultPrevented || count < 2) return;
        const input = event.currentTarget;
        const text = input.value;
        let start = input.selectionStart;
        let end = start;
        if (count >= 3) {
          start = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
          const nextBreak = text.indexOf("\n", end); end = nextBreak < 0 ? text.length : nextBreak;
        } else {
          const word = (char: string) => /[\p{L}\p{N}\p{M}_'’]/u.test(char);
          if (!word(text[start] || "") && start > 0 && word(text[start - 1])) start--;
          end = start;
          while (start > 0 && word(text[start - 1])) start--;
          while (end < text.length && word(text[end])) end++;
        }
        input.setSelectionRange(start, end);
      }}
      className="block min-h-11 max-h-24 w-full resize-none overflow-y-auto rounded-xl border bg-background pl-3 pr-12 py-2.5 text-base leading-5 outline-none focus:ring-1 focus:ring-inset focus:ring-foreground/80" />
    {value && <button type="button" aria-label="Clear description" title="Clear description"
      className="absolute right-0 top-0 flex size-11 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground"
      {...keepFocus}
      onClick={() => { history.rememberSelection(); onClear(); inputRef.current?.focus({ preventScroll: true }); }}><X aria-hidden="true" className="size-4"/></button>}
    {(history.canUndo || history.canRedo) && <div className="mt-1 flex justify-end gap-1" role="group" aria-label="Description edit history">
      <button type="button" aria-label="Undo description edit" title="Undo (⌘Z / Ctrl+Z)" disabled={!history.canUndo} {...keepFocus} onClick={history.undo} className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm text-foreground hover:bg-foreground/5 disabled:opacity-35"><Undo2 aria-hidden="true" className="size-4"/>Undo</button>
      <button type="button" aria-label="Redo description edit" title="Redo (⌘⇧Z / Ctrl+Shift+Z)" disabled={!history.canRedo} {...keepFocus} onClick={history.redo} className="flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm text-foreground hover:bg-foreground/5 disabled:opacity-35"><Redo2 aria-hidden="true" className="size-4"/>Redo</button>
    </div>}
  </div>;
}

/** Matching pills communicate the open panel rather than the assigned project. */
export function MobileEntryPanelButton({ active, className, ...props }: React.ComponentProps<typeof Button> & { active: boolean }) {
  return <Button {...props} type="button" variant="ghost" size="sm" aria-pressed={active}
    onPointerDown={event => event.preventDefault()}
    className={cn("h-11 gap-1.5 rounded-full border px-3", active
      ? "border-primary/60 bg-primary/15 text-foreground ring-1 ring-primary/30 hover:bg-primary/20 dark:hover:bg-primary/20"
      : "border-border/70 bg-transparent text-muted-foreground hover:bg-muted/50 dark:hover:bg-muted/50", className)} />;
}

type ToolbarProps = {
  project?: Pick<Project, "name" | "color">;
  tagCount: number;
  projectOpen: boolean;
  tagsOpen: boolean;
  onProject: () => void;
  onTags: () => void;
  children: React.ReactNode;
};

export function MobileEntryToolbar({ project, tagCount, projectOpen, tagsOpen, onProject, onTags, children }: ToolbarProps) {
  return <div className="flex shrink-0 items-center gap-2">
    <MobileEntryPanelButton active={projectOpen} aria-label="Choose project" aria-expanded={projectOpen} onClick={onProject} className="min-w-0 flex-1 shrink gap-2"><span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: project?.color || "#6b7280" }}/><span className="truncate">{project?.name || "Projects"}</span><ChevronDown className="size-3 shrink-0"/></MobileEntryPanelButton>
    <MobileEntryPanelButton active={tagsOpen} aria-label="Choose tags" aria-expanded={tagsOpen} onClick={onTags}><Tags className="size-3.5"/>Tags{tagCount ? ` · ${tagCount}` : ""}</MobileEntryPanelButton>
    {children}
  </div>;
}
