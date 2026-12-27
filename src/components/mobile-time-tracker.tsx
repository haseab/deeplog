"use client";

import { SharedSaveMenu, useSharedEntry } from "./together";
import { useTrackerEditing } from "./tracker-editing";
import * as React from "react";
import { MOBILE_CREATE_EVENT } from "@/hooks/use-compact-tracker-keyboard";
import { useSuggestionPages } from "@/hooks/use-suggestion-pages";
import {browserTrackingBackend} from "@/lib/tracking-backend";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { MobileEntryDescription, MobileEntryToolbar, MobileEntryPanelButton } from "./mobile-entry-fields";
import { MobileEntrySwipe } from "./mobile-entry-swipe";
import { MobileDrawerContent } from "@/components/ui/mobile-drawer";
import { useMobileDrawerViewport } from "@/hooks/use-mobile-drawer-viewport";
import { createPortal } from "react-dom";
import { Play, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { TimeEntry, Project, Tag } from "@/types";
import { parseHumanDuration } from "@/lib/human-duration";
import { MobileProjectChoices, MobileTagChoices } from "./mobile-entry-pickers";
import { frequentMobileTimers, mobileHistoryKey } from "@/lib/mobile-recent-timers";
import { descriptionCompletion } from "@/lib/description-sections";
import { mobileTimerSuggestions, recordMobileSuggestion } from "@/lib/mobile-timer-suggestions";
import { useRecentTimerRevision } from "@/hooks/use-recent-timer-revision";
import { MobileTimerLabel } from "./mobile-timer-label";
import type { RecentTimerEntry } from "@/lib/recent-timers-cache";
export type MobileTimerInput = {
  pair?:string;
  description: string;
  projectId: number | null;
  tagIds: number[];
  minutes: number | null;
};
type Props = {
  current: TimeEntry | null;
  entries: TimeEntry[];
  projects: Project[];
  tags: Tag[];
  account: string;
  decode?: (text: string, id: number) => string;
  persistDraft: boolean;
  locked: boolean;
  unavailable: boolean;
  searchOpen?: boolean;
  checking?: boolean;
  onRetryCurrent?: () => void;
  onStart: (input: MobileTimerInput) => boolean;
  onStop: (entry: TimeEntry) => Promise<boolean>;
  onToday: () => void;
  onEditCurrent?: () => void;
  onContinueCurrent?: (minutesAgo: number) => void;
  onSplitCurrent?: () => void;
  onCombineCurrent?: () => void;
};
function elapsed(start: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(start)) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, "0"))
    .join(":");
}
function RunningClock({ start, compact = false }: { start: string; compact?: boolean }) {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className={compact ? "font-mono text-lg font-medium tabular-nums" : "font-mono text-4xl font-medium tracking-tight tabular-nums"}>
      {elapsed(start, now)}
    </span>
  );
}
export function MobileTimeTracker({
  current,
  entries,
  projects,
  tags,
  account,
  decode,
  persistDraft,
  locked,
  unavailable,
  checking = false,
  onRetryCurrent,
  onStart,
  onEditCurrent,
  onContinueCurrent,
  onSplitCurrent,
  onCombineCurrent,
}: Props) {
  const [open, setOpen] = React.useState(false),
    [manual, setManual] = React.useState(false);
  const [description, setDescription] = React.useState(""),
    [projectId, setProjectId] = React.useState<number | null>(null),
    [tagIds, setTagIds] = React.useState<number[]>([]),
    [minutes, setMinutes] = React.useState("30m");
  const [error, setError] = React.useState("");
  const key = account ? `deeplog.mobile-draft.v2:${browserTrackingBackend()}:${account}` : null;
  const legacyKey = account ? "deeplog.mobile-draft.v1:" + account : null;
  const [legacyDraft,setLegacyDraft]=React.useState<{description:string;projectId:number|null;tagIds:number[];minutes?:string}|null>(null);
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const openComposer = React.useCallback((past: boolean) => {
    if (locked || !account) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    launching.current = false;
    setManual(past); setOpen(true);
  }, [locked, account]);
  React.useEffect(() => {
    const create = (event: Event) => openComposer((event as CustomEvent<{ manual: boolean }>).detail.manual);
    window.addEventListener(MOBILE_CREATE_EVENT, create);
    return () => window.removeEventListener(MOBILE_CREATE_EVENT, create);
  }, [openComposer]);
  const descriptionRef = React.useRef<HTMLTextAreaElement>(null);
  const [descriptionFocused, setDescriptionFocused] = React.useState(false);
  const [caret, setCaret] = React.useState(0);
  const [picker, setPicker] = React.useState<"project" | "tags" | null>(null);
  const [highlighted, setHighlighted] = React.useState(0);
  React.useEffect(() => { if (open) { setPicker(null); setCaret(descriptionRef.current?.selectionStart ?? 0); setHighlighted(0); } }, [open]);
  const recentRevision = useRecentTimerRevision();
  const historyKey = mobileHistoryKey(account);
  const mobileRecents = !manual && !description.trim();
  const mobileStarts = React.useMemo(() => {
    void recentRevision;
    return open && !locked && !manual
      ? frequentMobileTimers(historyKey, decode ?? (text => text), entries)
      : [];
  }, [open, locked, manual, historyKey, decode, entries, recentRevision]);
  const { completion, suggestions: allSuggestions } = React.useMemo(() => {
    void recentRevision;
    if (!open || !descriptionFocused || locked) return { completion: null, suggestions: [] };
    if (mobileRecents) return {
      completion: descriptionCompletion(description, caret),
      suggestions: mobileStarts,
    };
    return mobileTimerSuggestions(description, caret, entries, undefined, mobileStarts);
  }, [description, caret, entries, open, locked, recentRevision, descriptionFocused, mobileRecents, mobileStarts]);
  const { visible: suggestions, scrollRef, onScroll } = useSuggestionPages(allSuggestions, JSON.stringify([open, manual, historyKey, description, descriptionFocused, picker, completion?.section, completion?.from]), highlighted, setHighlighted);
  const selectSuggestion = (suggestion: RecentTimerEntry) => {
    if (!completion) return;
    recordMobileSuggestion(suggestion, completion.section);
    const sectionOnly = completion.section !== "activity";
    const next = sectionOnly
      ? description.slice(0, completion.from) + suggestion.description + description.slice(completion.to)
      : suggestion.description;
    const position = sectionOnly ? completion.from + suggestion.description.length : next.length;
    setDescription(next); setCaret(position); setHighlighted(0);
    if (!sectionOnly) { setProjectId(suggestion.projectId); setTagIds(suggestion.tagIds); }
    else if (completion.section === "context" && projects.some(project => project.id === suggestion.projectId)) setProjectId(suggestion.projectId);
    // Keep the keyboard and caret in the composer when selecting a touch suggestion.
    descriptionRef.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => descriptionRef.current?.setSelectionRange(position, position));
  };
  const loadedKey = React.useRef<string | null>(null),
    skipSave = React.useRef(true),
    launching = React.useRef(false);
  React.useEffect(() => {
    if (loadedKey.current === key) {
      if (!persistDraft && key) {
        try {
          localStorage.removeItem(key);
          if(legacyKey)localStorage.removeItem(legacyKey);
          setLegacyDraft(null);
        } catch {}
      }
      return;
    }
    loadedKey.current = null;
    skipSave.current = true;
    setLegacyDraft(null);
    let draft;
    try {
      draft = key && persistDraft ? JSON.parse(localStorage.getItem(key) ?? "null") : null;
    } catch {}
    setDescription(typeof draft?.description === "string" ? draft.description : "");
    setProjectId(Number.isSafeInteger(draft?.projectId) ? draft.projectId : null);
    setTagIds(Array.isArray(draft?.tagIds) ? draft.tagIds.filter(Number.isSafeInteger) : []);
    if (typeof draft?.minutes === "string") setMinutes(draft.minutes);
    if(persistDraft&&legacyKey){
      try{const older=JSON.parse(localStorage.getItem(legacyKey)??"null");
        if(typeof older?.description==="string"&&older.description)setLegacyDraft({description:older.description,projectId:Number.isSafeInteger(older.projectId)?older.projectId:null,tagIds:Array.isArray(older.tagIds)?older.tagIds.filter(Number.isSafeInteger):[],...(typeof older.minutes==="string"?{minutes:older.minutes}:{})});
      }catch{}
    }
    loadedKey.current = key;
  }, [key, legacyKey, persistDraft]);
  React.useEffect(() => {
    if (skipSave.current) {
      skipSave.current = false;
      return;
    }
    if (persistDraft && key && loadedKey.current === key) {
      try {
        localStorage.setItem(key, JSON.stringify({ description, projectId, tagIds, minutes }));
      } catch {
        /* Keep an in-memory draft if storage is unavailable. */
      }
    }
  }, [key, persistDraft, description, projectId, tagIds, minutes]);
  const viewport = useMobileDrawerViewport(open, true);
  const share=React.useRef<string|undefined>(undefined);
  const form=React.useRef<HTMLFormElement>(null);
  const start = (input: MobileTimerInput) => {
    if (launching.current || locked || !account) return;
    launching.current = true;
    try {
      if (onStart(input) === false) { launching.current = false; return; }
    } catch {
      launching.current = false;
      setError("The timer start could not be confirmed. Your draft is kept. Check the timer before trying again.");
      return;
    }
    // The accepted action now belongs to the timer queue and its recovery state.
    // Server acknowledgments must never own or clear a later composer draft.
    setDescription(""); setProjectId(null); setTagIds([]); setCaret(0); setHighlighted(0);
    if (key) { try { localStorage.removeItem(key); } catch {} }
    setOpen(false);
  };
  return (
    <section className="md:hidden" aria-label="Mobile time tracking">
      <MobileTimerDock {...{ current, projects, locked, account, checking, unavailable, onRetryCurrent,
        onEditCurrent, onContinueCurrent, onSplitCurrent, onCombineCurrent }} onCreate={() => openComposer(false)} />
      <Dialog open={open} onOpenChange={setOpen}>
        <MobileDrawerContent data-keyboard-composer data-mobile-timer-drawer open={open} onDismiss={() => setOpen(false)}
            aria-modal="true"
          style={viewport ?? { height: "100dvh" }}
          className="mobile-tracker-sheet min-h-0 overflow-hidden px-3 pt-0 pb-[var(--mobile-editor-footer-padding,max(0.5rem,env(safe-area-inset-bottom)))]"
          onCloseAutoFocus={event => { event.preventDefault(); if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true }); }}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            descriptionRef.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="shrink-0 pb-2 pr-11 text-left">
            <DialogTitle className="text-base">{manual ? "Add past time" : "New timer"}</DialogTitle>
            <DialogDescription className="sr-only">{current && !manual ? "Starting a new timer stops the current one." : "Describe your activity or choose a suggestion."}</DialogDescription>
          </DialogHeader>
          <form ref={form}
            onKeyDown={event => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault(); event.stopPropagation(); event.currentTarget.requestSubmit();
              }
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const seconds = parseHumanDuration(minutes);
              if (!manual && checking) { setError("Wait for the current timer check before starting a new timer."); return; }
              if (manual && (seconds === null || seconds <= 0 || seconds > 604800)) {
                setError("Enter a duration above zero and up to 7 days, such as 30m or 1h 15m.");
                return;
              }
              setError("");
              start(
                { ...(share.current?{pair:share.current}:{}),description, projectId, tagIds, minutes: manual ? seconds! / 60 : null },
              );
            }}
            className="flex min-h-0 flex-1 flex-col gap-2"
          >
            {legacyDraft&&!description&&projectId===null&&!tagIds.length&&<div className="flex shrink-0 flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-label="Older saved draft">
              <span>Older saved draft available</span>
              <button type="button" className="text-primary hover:underline" onClick={()=>{
                setDescription(legacyDraft.description);setProjectId(legacyDraft.projectId);setTagIds(legacyDraft.tagIds);if(legacyDraft.minutes)setMinutes(legacyDraft.minutes);
                try{if(key){localStorage.setItem(key,JSON.stringify(legacyDraft));if(legacyKey)localStorage.removeItem(legacyKey);}}catch{}
                setLegacyDraft(null);descriptionRef.current?.focus({preventScroll:true});
              }}>Resume saved draft</button>
              <button type="button" className="hover:underline" onClick={()=>{try{if(legacyKey)localStorage.removeItem(legacyKey);}catch{}setLegacyDraft(null);}}>Discard old draft</button>
            </div>}
            <MobileEntryDescription
              inputRef={descriptionRef}
              aria-controls={!picker && suggestions.length ? "mobile-timer-suggestions" : undefined}
              value={description}
              onValueChange={next => { setDescription(next); setCaret(next.length); setHighlighted(0); }}
              onClear={() => { setDescription(""); setCaret(0); setHighlighted(0); }}
              onChange={(event) => { setDescription(event.target.value); setCaret(event.target.selectionStart); setHighlighted(0); }}
              onFocus={() => setDescriptionFocused(true)}
              onBlur={() => setDescriptionFocused(false)}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onKeyDown={event => {
                if (picker || !suggestions.length || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlighted(index => (index + (event.key === "ArrowDown" ? 1 : -1) + allSuggestions.length) % allSuggestions.length);
                } else if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault(); selectSuggestion(suggestions[Math.min(highlighted, suggestions.length - 1)]);
                }
              }}
              placeholder="What are you working on?"
            />
            <MobileEntryToolbar project={projects.find(project => project.id === projectId)} tagCount={tagIds.length} projectOpen={picker === "project"} tagsOpen={picker === "tags"} onProject={() => setPicker(picker === "project" ? null : "project")} onTags={() => setPicker(picker === "tags" ? null : "tags")}>
              <MobileEntryPanelButton active={manual && !picker} aria-label={manual ? "Timer" : "Past time"} onClick={() => setManual(!manual)}>{manual ? "Timer" : "Past time"}</MobileEntryPanelButton>
            </MobileEntryToolbar>
            <div ref={scrollRef} onScroll={!picker && descriptionFocused ? onScroll : undefined} data-mobile-timer-choices className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {picker === "project" ? <MobileProjectChoices projects={projects} value={projects.find(p => p.id === projectId)?.name || "No Project"} onChange={name => { setProjectId(projects.find(p => p.name === name)?.id ?? null); setPicker(null); descriptionRef.current?.focus({ preventScroll: true }); }} />
                : picker === "tags" ? <><div className="flex items-center justify-between"><span className="text-xs text-muted-foreground">Choose tags</span><Button type="button" variant="ghost" size="sm" onClick={() => { setPicker(null); descriptionRef.current?.focus({ preventScroll: true }); }}>Done</Button></div><MobileTagChoices names={tags.map(t => t.name)} value={tags.filter(t => tagIds.includes(t.id)).map(t => t.name)} onChange={names => setTagIds(tags.filter(t => names.includes(t.name)).map(t => t.id))} /></>
                : !descriptionFocused ? <p className="px-2 py-2 text-xs text-muted-foreground">Tap the description to see suggestions.</p> : <>
                  <p className="px-2 py-1 text-xs text-muted-foreground">{completion?.section === "item" ? "Description items" : completion?.section === "context" ? "Contexts" : description.trim() ? "Suggestions" : mobileRecents ? "Frequently used on mobile" : "Frequently used"}</p>
                  <div id="mobile-timer-suggestions" role="group" aria-label="Activity suggestions">
                    {suggestions.map((suggestion, index) => <button data-suggestion-index={index} key={JSON.stringify([suggestion.description, suggestion.projectId, suggestion.tagIds])} type="button" onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={() => selectSuggestion(suggestion)} className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${index === highlighted ? "bg-accent/60" : "hover:bg-accent/40"}`}>
                      <MobileTimerLabel suggestion={suggestion} section={completion?.section} projects={projects} tags={tags} /></button>)}
                    {!suggestions.length && <p className="px-2 py-2 text-xs text-muted-foreground">{description.trim() ? "New activity. Ready to start." : mobileRecents ? "Type to search all timers or start a new activity." : "Type an activity to get started."}</p>}
                  </div>
                </>}
              {manual && <label className="mt-2 block space-y-1 text-sm"><span>Duration · ending now</span><input name="duration" aria-label="Duration" type="text" required value={minutes} onFocus={e => e.currentTarget.select()} onChange={e => setMinutes(e.target.value)} placeholder="30m or 1h 15m" className="h-10 w-full rounded-lg border bg-background px-3 text-base" /></label>}
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex shrink-0 gap-2">
            <Button type="submit" disabled={!manual && checking} className="h-11 flex-1 gap-2 rounded-lg text-sm">
              {manual ? <Check className="h-5 w-5" /> : <Play className="h-5 w-5 fill-current" />}
              {manual ? "Add entry" : current ? "Switch timer" : "Start timer"}
            </Button>
            <SharedSaveMenu disabled={!manual&&checking} onSave={id=>{
              share.current=id;
              try{form.current?.requestSubmit();}finally{share.current=undefined;}
            }}/>
            </div>
          </form>
        </MobileDrawerContent>
      </Dialog>
    </section>
  );
}

export function MobileTimerDock({ current, projects, locked, account, checking, unavailable,
  onRetryCurrent, onEditCurrent, onContinueCurrent, onSplitCurrent, onCombineCurrent, onCreate,
}: Pick<Props, "current" | "projects"> & Partial<Pick<Props, "locked" | "account" | "checking" |
  "unavailable" | "onRetryCurrent" | "onEditCurrent" | "onContinueCurrent" | "onSplitCurrent" | "onCombineCurrent">>
  & { onCreate?: () => void }) {
  const editable = useTrackerEditing();
  const shared = useSharedEntry(current?.id ?? null);
  const currentProject = projects.find(project => project.id === current?.project_id);
  const currentProjectName = current?.project_name || currentProject?.name || (current?.project_id != null ? "Project" : "No Project");
  const currentProjectColor = current?.project_color || currentProject?.color || "#6b7280";
  const dockControls = (
            <div data-shared-entry={shared || undefined} className="mx-auto flex min-h-24 max-w-2xl items-center gap-3 px-3 py-2">
              {current && <button type="button" disabled={!editable} aria-label={editable ? "Edit running timer" : "Running timer"} data-mobile-current-entry-id={current.id} aria-keyshortcuts="0 Enter s d x c Alt+c Alt+s p" onKeyDown={event => {
                if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
                  event.preventDefault(); event.stopPropagation(); onEditCurrent?.();
                }
              }} onClick={onEditCurrent} title={editable ? "Current timer · 0, then Enter to edit" : undefined} className="rounded-lg focus-visible:outline-none flex min-h-20 min-w-0 flex-1 items-center gap-3 text-left">
                <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: currentProjectColor }}/>
                <div className="min-w-0 flex-1 text-base font-medium leading-6">
                  <p data-testid="current-timer-project" className="truncate" style={{ color: currentProjectColor }}>{currentProjectName}</p>
                  <p className="line-clamp-2 break-words">{current.description || "Untitled activity"}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                  <RunningClock start={current.start} compact />
                </div>
              </button>}
              {!current && <span className="min-w-0 flex-1 truncate text-base text-muted-foreground">{checking ? "Checking timer…" : "No timer running"}</span>}
              {editable && <Button
                aria-label={current ? "New timer" : checking ? unavailable ? "Retry timer check" : "Checking timer…" : "Start timer"}
                disabled={locked || !account || (!current && checking && !unavailable)}
                className="size-11 shrink-0 rounded-full bg-foreground p-0 text-background hover:bg-foreground/90"
                onClick={() => {
                  if (!current && checking && unavailable) { onRetryCurrent?.(); return; }
                  onCreate?.();
                }}
              >
                <Play aria-hidden="true" className="size-4 fill-current" />
              </Button>}
            </div>
  );
  return typeof document === "undefined" ? null :
        createPortal(
          <div
            className="mobile-timer-focus-surface fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mx-auto max-w-2xl rounded-2xl border border-border/70 bg-background dark:bg-black overflow-hidden shadow-lg backdrop-blur-xl"
            data-testid="mobile-timer-dock"
          >
            {current && editable ? <MobileEntrySwipe surfaceClassName="bg-background dark:bg-black" key={current.tempId ?? current.id} disabled={locked || !account || !!current.bulkLocked || !onContinueCurrent} onStart={minutes => onContinueCurrent?.(minutes)} onSplit={onSplitCurrent} onCombine={onCombineCurrent}>{dockControls}</MobileEntrySwipe> : dockControls}
          </div>,
          deepLogFrontendHost().getPortalContainer?.() ?? document.body,
        );
}
