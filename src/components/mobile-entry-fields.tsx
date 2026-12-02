"use client";

import * as React from "react";
import { ChevronDown, Tags } from "lucide-react";
import { useMobileInputScroll } from "@/hooks/use-mobile-input-scroll";
import { Button } from "./ui/button";
import { cn } from "@/lib/utils";
import type { Project } from "@/types";

type DescriptionProps = Omit<React.ComponentProps<"textarea">, "ref" | "value" | "rows" | "className"> & {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
};

/** One compact, growing description field for creating and editing entries. */
export function MobileEntryDescription({ inputRef, value, ...props }: DescriptionProps) {
  useMobileInputScroll(inputRef, value, true);
  return <textarea {...props} ref={inputRef} value={value} rows={1}
    name="description" aria-label="Activity description" aria-autocomplete="list"
    className="min-h-11 max-h-24 w-full shrink-0 resize-none overflow-y-auto rounded-xl border bg-background px-3 py-2.5 text-base leading-5 outline-none focus:ring-2 focus:ring-ring" />;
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
