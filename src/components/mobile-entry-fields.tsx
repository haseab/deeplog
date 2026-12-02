"use client";

import * as React from "react";
import { ChevronDown, Tags } from "lucide-react";
import { useMobileInputScroll } from "@/hooks/use-mobile-input-scroll";
import { Button } from "./ui/button";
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
  return <div className="flex shrink-0 items-center gap-1">
    <Button type="button" variant="outline" size="sm" aria-label="Choose project" aria-expanded={projectOpen} onPointerDown={event => event.preventDefault()} onClick={onProject} className="min-w-0 max-w-[55%] gap-2 rounded-lg border-border/70 bg-muted/30 px-2.5 hover:bg-accent"><span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: project?.color || "#6b7280" }}/><span className="truncate">{project?.name || "Project"}</span><ChevronDown className="size-3 shrink-0 text-muted-foreground"/></Button>
    <Button type="button" variant="ghost" size="sm" aria-label="Choose tags" aria-expanded={tagsOpen} onPointerDown={event => event.preventDefault()} onClick={onTags} className="gap-1 px-2"><Tags className="size-3.5"/>Tags{tagCount ? ` · ${tagCount}` : ""}</Button>
    {children}
  </div>;
}
