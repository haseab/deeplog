"use client";
import * as React from "react";
import { Tags, SlidersHorizontal, ChevronDown } from "lucide-react";
import { Button } from "./ui/button";
import { MobileProjectChoices, MobileTagChoices } from "./mobile-entry-pickers";
import { useMobileInputScroll } from "@/hooks/use-mobile-input-scroll";
import { mobileTimerSuggestions } from "@/lib/mobile-timer-suggestions";
import { descriptionCompletion } from "@/lib/description-sections";
import { useRecentTimerRevision } from "@/hooks/use-recent-timer-revision";
import type { RecentTimerEntry } from "@/lib/recent-timers-cache";
import type { Project, Tag, TimeEntry } from "@/types";

type Props = {
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  description: string; onDescription: (value: string) => void;
  project: string; onProject: (value: string) => void;
  tagNames: string[]; onTags: (value: string[]) => void;
  projects: Project[]; tags: Tag[]; entry: TimeEntry;
  children: React.ReactNode;
};
export function MobileEntryComposer({ inputRef, description, onDescription, project, onProject, tagNames, onTags, projects, tags, entry, children }: Props) {
  useMobileInputScroll(inputRef, description, true);
  const recentRevision = useRecentTimerRevision();
  const selectedProject = projects.find(item => item.name === project);
  const [pane, setPane] = React.useState<"suggestions" | "project" | "tags" | "details">("suggestions");
  const [caret, setCaret] = React.useState(description.length);
  const [highlighted, setHighlighted] = React.useState(0);
  const listId = React.useId();
  // Commit the local editor and allow a paint before reading/ranking optional
  // history. A microtask or a single animation frame still blocks that paint.
  const [matches, setMatches] = React.useState<{
    description: string; caret: number; entry: TimeEntry;
    suggestions: RecentTimerEntry[];
  } | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    let secondFrame = 0;
    let task: ReturnType<typeof setTimeout> | undefined;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        task = setTimeout(() => {
          if (cancelled) return;
          const result = mobileTimerSuggestions(description, caret, [entry]);
          React.startTransition(() => {
            if (!cancelled) setMatches({ description, caret, entry, suggestions: result.suggestions });
          });
        }, 0);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(firstFrame);
      cancelAnimationFrame(secondFrame);
      clearTimeout(task);
    };
  }, [description, caret, entry, recentRevision]);
  const completion = descriptionCompletion(description, caret);
  // Never apply a suggestion computed for an older draft or selected entry.
  const suggestions = matches?.description === description && matches.caret === caret && matches.entry === entry
    ? matches.suggestions : [];
  const focus = () => inputRef.current?.focus({ preventScroll: true });
  const choose = (suggestion: RecentTimerEntry) => {
    if (!completion) return;
    const sectionOnly = completion.section !== "activity";
    const next = sectionOnly ? description.slice(0, completion.from) + suggestion.description + description.slice(completion.to) : suggestion.description;
    const position = sectionOnly ? completion.from + suggestion.description.length : next.length;
    onDescription(next); setCaret(position); setHighlighted(0);
    if (!sectionOnly || (completion.section === "context" && suggestion.projectId !== null)) {
      const matched = projects.find(p => p.id === suggestion.projectId);
      if (suggestion.projectId === null) onProject("No Project");
      else if (matched) onProject(matched.name);
      if (!sectionOnly) onTags(tags.filter(tag => suggestion.tagIds.includes(tag.id)).map(tag => tag.name));
    }
    focus(); requestAnimationFrame(() => inputRef.current?.setSelectionRange(position, position));
  };
  const toggle = (next: typeof pane) => setPane(pane === next ? "suggestions" : next);
  return <div className="flex min-h-0 flex-1 flex-col gap-2" data-mobile-entry-composer>
    <textarea ref={inputRef} name="description" aria-label="Activity description" aria-autocomplete="list" aria-controls={pane === "suggestions" ? listId : undefined} value={description}
      onChange={event => { onDescription(event.target.value); setCaret(event.target.selectionStart); setHighlighted(0); }}
      onSelect={event => setCaret(event.currentTarget.selectionStart)}
      onKeyDown={event => {
        if (pane !== "suggestions" || !suggestions.length || event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setHighlighted(index => (index + (event.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length); }
        else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); choose(suggestions[Math.min(highlighted, suggestions.length - 1)]); }
      }}
      rows={1} className="min-h-10 max-h-[35%] w-full shrink-0 resize-none rounded-xl border bg-background px-3 py-2 text-base leading-5 outline-none focus:ring-2 focus:ring-ring" />
    <div className="flex shrink-0 items-center gap-1">
      <Button type="button" variant="outline" size="sm" aria-label="Choose project" aria-expanded={pane === "project"} onPointerDown={event => event.preventDefault()} onClick={() => toggle("project")} className="min-w-0 max-w-[55%] gap-2 rounded-lg border-border/70 bg-muted/30 px-2.5 hover:bg-accent"><span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: selectedProject?.color || "#6b7280" }}/><span className="truncate">{project === "No Project" ? "Project" : project}</span><ChevronDown className="size-3 shrink-0 text-muted-foreground"/></Button>
      <Button type="button" variant="ghost" size="sm" aria-label="Choose tags" aria-expanded={pane === "tags"} onPointerDown={event => event.preventDefault()} onClick={() => toggle("tags")} className="gap-1 px-2"><Tags className="size-3.5"/>Tags{tagNames.length ? ` · ${tagNames.length}` : ""}</Button>
      <Button type="button" variant="ghost" size="sm" aria-label="Entry options" aria-expanded={pane === "details"} onPointerDown={event => event.preventDefault()} onClick={() => toggle("details")} className="ml-auto gap-1 px-2"><SlidersHorizontal className="size-3.5"/>Details</Button>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-mobile-entry-choices>
      {pane === "project" ? <MobileProjectChoices projects={projects} value={project} onChange={name => { onProject(name); setPane("suggestions"); focus(); }}/>
        : pane === "tags" ? <><div className="flex items-center justify-between"><span className="text-xs text-muted-foreground">Choose tags</span><Button type="button" variant="ghost" size="sm" onClick={() => { setPane("suggestions"); focus(); }}>Done</Button></div><MobileTagChoices names={[...tags.map(tag => tag.name), ...tagNames]} value={tagNames} onChange={onTags}/></>
        : pane === "details" ? <div className="space-y-3">{children}</div>
        : <><p className="px-2 py-1 text-xs text-muted-foreground">{completion?.section === "item" ? "Description items" : completion?.section === "context" ? "Contexts" : description.trim() ? "Suggestions" : "Frequently used"}</p>
          <div id={listId} role="group" aria-label="Description suggestions">{suggestions.map((suggestion, index) => <button key={JSON.stringify([suggestion.description, suggestion.projectId, suggestion.tagIds])} type="button" onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={() => choose(suggestion)} className={`flex min-h-10 w-full items-center rounded-lg px-2 py-1 text-left ${index === highlighted ? "bg-accent/60" : "hover:bg-accent/40"}`}><span className="min-w-0 flex-1"><span className="block truncate text-sm">{suggestion.description}</span>{(completion?.section === "activity" || (completion?.section === "context" && projects.some(project => project.id === suggestion.projectId))) && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: projects.find(p => p.id === suggestion.projectId)?.color || "#6b7280" }}/><span className="truncate">{projects.find(p => p.id === suggestion.projectId)?.name || "No Project"}</span></span>}</span></button>)}
          {!suggestions.length && <p className="px-2 py-2 text-xs text-muted-foreground">Keep typing. This description can be saved as written.</p>}</div></>}
    </div>
  </div>;
}
