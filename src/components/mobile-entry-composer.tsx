"use client";
import * as React from "react";
import { useSuggestionPages } from "@/hooks/use-suggestion-pages";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "./ui/button";
import { MobileProjectChoices, MobileTagChoices } from "./mobile-entry-pickers";
import { MobileEntryDescription, MobileEntryToolbar, MobileEntryPanelButton } from "./mobile-entry-fields";
import { mobileTimerSuggestions, recordMobileSuggestion } from "@/lib/mobile-timer-suggestions";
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
  detailsRequest?: number;
};
export function MobileEntryComposer({ inputRef, description, onDescription, project, onProject, tagNames, onTags, projects, tags, entry, children, detailsRequest = 0 }: Props) {
  const recentRevision = useRecentTimerRevision();
  const selectedProject = projects.find(item => item.name === project);
  const suggestionProjectId = selectedProject?.id ?? (project === "No Project" ? null : entry.project_id);
  const [pane, setPane] = React.useState<"suggestions" | "project" | "tags" | "details">("suggestions");
  const [focused, setFocused] = React.useState(false);
  const choices = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (pane !== "details" || focused) return;
    const frame = requestAnimationFrame(() => {
      const body = choices.current;
      if (!body) return;
      const active = body.ownerDocument.activeElement;
      // A time field's own keyboard-scroll behavior takes priority.
      if (active instanceof HTMLElement && body.contains(active) && active.matches("input,textarea,select")) return;
      body.scrollTop = Math.max(0, body.scrollHeight - body.clientHeight);
    });
    return () => cancelAnimationFrame(frame);
  }, [pane, focused, detailsRequest]);
  const previousDetailsRequest = React.useRef(detailsRequest);
  React.useEffect(() => { if (previousDetailsRequest.current !== detailsRequest) { previousDetailsRequest.current = detailsRequest; setPane("details"); } }, [detailsRequest]);
  const [caret, setCaret] = React.useState(description.length);
  const [highlighted, setHighlighted] = React.useState(0);
  const listId = React.useId();
  // Commit the local editor and allow a paint before reading/ranking optional
  // history. A microtask or a single animation frame still blocks that paint.
  const [matches, setMatches] = React.useState<{
    description: string; caret: number; entry: TimeEntry; projectId: number | null;
    suggestions: RecentTimerEntry[];
  } | null>(null);
  React.useEffect(() => {
    if (!focused || pane !== "suggestions") return;
    let cancelled = false;
    let secondFrame = 0;
    let task: ReturnType<typeof setTimeout> | undefined;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        task = setTimeout(() => {
          if (cancelled) return;
          const result = mobileTimerSuggestions(description, caret, [entry], suggestionProjectId);
          React.startTransition(() => {
            if (!cancelled) setMatches({ description, caret, entry, projectId: suggestionProjectId, suggestions: result.suggestions });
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
  }, [description, caret, entry, recentRevision, focused, pane, suggestionProjectId]);
  const completion = descriptionCompletion(description, caret);
  // Never apply a suggestion computed for an older draft or selected entry.
  const allSuggestions = matches?.description === description && matches.caret === caret && matches.entry === entry && matches.projectId === suggestionProjectId
    ? matches.suggestions : [];
  const { visible: suggestions, scrollRef, onScroll } = useSuggestionPages(allSuggestions, JSON.stringify([description, suggestionProjectId, pane, focused, completion?.section, completion?.from]), highlighted, setHighlighted);
  const focus = () => inputRef.current?.focus({ preventScroll: true });
  const choose = (suggestion: RecentTimerEntry) => {
    if (!completion) return;
    recordMobileSuggestion(suggestion, completion.section);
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
  const toggle = (next: typeof pane) => { inputRef.current?.blur(); setFocused(false); setPane(pane === next ? "details" : next); };
  return <div className="flex min-h-0 flex-1 flex-col gap-2" data-mobile-entry-composer>
    <MobileEntryDescription inputRef={inputRef} aria-controls={focused && pane === "suggestions" ? listId : undefined} value={description}
      onValueChange={next => { onDescription(next); setCaret(next.length); setHighlighted(0); }}
      onClear={() => { onDescription(""); setCaret(0); setHighlighted(0); }}
      onChange={event => { onDescription(event.target.value); setCaret(event.target.selectionStart); setHighlighted(0); }}
      onFocus={() => { setFocused(true); setPane("suggestions"); }}
      onBlur={() => { setFocused(false); setPane(current => current === "suggestions" ? "details" : current); }}
      onSelect={event => setCaret(event.currentTarget.selectionStart)}
      onKeyDown={event => {
        if (event.metaKey || event.ctrlKey || event.altKey || !focused || pane !== "suggestions" || !suggestions.length || event.nativeEvent.isComposing) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setHighlighted(index => (index + (event.key === "ArrowDown" ? 1 : -1) + allSuggestions.length) % allSuggestions.length); }
        else if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); choose(suggestions[Math.min(highlighted, suggestions.length - 1)]); }
      }}
      />
    <MobileEntryToolbar project={selectedProject} tagCount={tagNames.length} projectOpen={pane === "project"} tagsOpen={pane === "tags"} onProject={() => toggle("project")} onTags={() => toggle("tags")}>
      <MobileEntryPanelButton active={pane === "details"} aria-label="Entry options" aria-expanded={pane === "details"} onClick={() => toggle("details")}><SlidersHorizontal className="size-3.5"/>Details</MobileEntryPanelButton>
    </MobileEntryToolbar>
    <div ref={element => { choices.current = element; scrollRef.current = element; }} onScroll={pane === "suggestions" && focused ? onScroll : undefined} className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-mobile-entry-choices>
      {pane === "project" ? <MobileProjectChoices projects={projects} value={project} onChange={name => { onProject(name); setPane("details"); }}/>
        : pane === "tags" ? <><div className="flex items-center justify-between"><span className="text-xs text-muted-foreground">Choose tags</span><Button type="button" variant="ghost" size="sm" onClick={() => { setPane("details"); }}>Done</Button></div><MobileTagChoices names={[...tags.map(tag => tag.name), ...tagNames]} value={tagNames} onChange={onTags}/></>
        : pane === "details" ? <div className="flex min-h-full flex-col">{children}</div>
        : <><p className="px-2 py-1 text-xs text-muted-foreground">{completion?.section === "item" ? "Description items" : completion?.section === "context" ? "Contexts" : description.trim() ? "Suggestions" : "Project descriptions"}</p>
          <div id={listId} role="group" aria-label="Description suggestions">{suggestions.map((suggestion, index) => <button data-suggestion-index={index} key={JSON.stringify([suggestion.description, suggestion.projectId, suggestion.tagIds])} type="button" onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={() => choose(suggestion)} className={`flex min-h-10 w-full items-center rounded-lg px-2 py-1 text-left ${index === highlighted ? "bg-accent/60" : "hover:bg-accent/40"}`}><span className="min-w-0 flex-1"><span className="block truncate text-sm">{suggestion.description}</span>{(completion?.section === "activity" || (completion?.section === "context" && projects.some(project => project.id === suggestion.projectId))) && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: projects.find(p => p.id === suggestion.projectId)?.color || "#6b7280" }}/><span className="truncate">{projects.find(p => p.id === suggestion.projectId)?.name || "No Project"}</span></span>}</span></button>)}
          {!suggestions.length && <p className="px-2 py-2 text-xs text-muted-foreground">Keep typing. This description can be saved as written.</p>}</div></>}
    </div>
  </div>;
}
