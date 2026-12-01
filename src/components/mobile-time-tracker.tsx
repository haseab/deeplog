"use client";
import * as React from "react";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";
import { useMobileInputScroll } from "@/hooks/use-mobile-input-scroll";
import { MobileDrawerContent } from "@/components/ui/mobile-drawer";
import { useMobileDrawerViewport } from "@/hooks/use-mobile-drawer-viewport";
import { createPortal } from "react-dom";
import { Play, Square, Plus, Clock3, Check, Folder, Tags } from "lucide-react";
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
import { mobileTimerSuggestions } from "@/lib/mobile-timer-suggestions";
import type { RecentTimerEntry } from "@/lib/recent-timers-cache";
export type MobileTimerInput = {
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
  persistDraft: boolean;
  locked: boolean;
  unavailable: boolean;
  searchOpen?: boolean;
  checking?: boolean;
  onRetryCurrent?: () => void;
  onStart: (input: MobileTimerInput, onSaved?: () => void) => boolean;
  onStop: (entry: TimeEntry) => Promise<boolean>;
  onToday: () => void;
  onEditCurrent?: () => void;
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
    <span className={compact ? "font-mono text-sm font-medium tabular-nums" : "font-mono text-4xl font-medium tracking-tight tabular-nums"}>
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
  persistDraft,
  locked,
  unavailable,
  checking = false,
  onRetryCurrent,
  onStart,
  onStop,
  onEditCurrent,
}: Props) {
  const [open, setOpen] = React.useState(false),
    [manual, setManual] = React.useState(false),
    [busy, setBusy] = React.useState(false);
  const [description, setDescription] = React.useState(""),
    [projectId, setProjectId] = React.useState<number | null>(null),
    [tagIds, setTagIds] = React.useState<number[]>([]),
    [minutes, setMinutes] = React.useState("30m");
  const [error, setError] = React.useState("");
  const key = account ? "deeplog.mobile-draft.v1:" + account : null;
  const mounted = React.useRef(true);
  const latestDraft = React.useRef({ key, description, projectId, tagIds, open });
  latestDraft.current = { key, description, projectId, tagIds, open };
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const launchReset = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(
    () => () => {
      if (launchReset.current) clearTimeout(launchReset.current);
    },
    [],
  );
  const descriptionRef = React.useRef<HTMLTextAreaElement>(null);
  useMobileInputScroll(descriptionRef, description);
  const [caret, setCaret] = React.useState(0);
  const [picker, setPicker] = React.useState<"project" | "tags" | null>(null);
  const [highlighted, setHighlighted] = React.useState(0);
  React.useEffect(() => { if (open) { setPicker(null); setCaret(descriptionRef.current?.selectionStart ?? 0); setHighlighted(0); } }, [open]);
  const { completion, suggestions } = React.useMemo(
    () => open && !locked ? mobileTimerSuggestions(description, caret, entries) : { completion: null, suggestions: [] },
    [description, caret, entries, open, locked],
  );
  const selectSuggestion = (suggestion: RecentTimerEntry) => {
    if (!completion) return;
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
    stopping = React.useRef(false),
    launching = React.useRef(false);
  React.useEffect(() => {
    if (loadedKey.current === key) {
      if (!persistDraft && key) {
        try {
          localStorage.removeItem(key);
        } catch {}
      }
      return;
    }
    loadedKey.current = null;
    skipSave.current = true;
    let draft;
    try {
      draft = key && persistDraft ? JSON.parse(localStorage.getItem(key) ?? "null") : null;
    } catch {}
    setDescription(typeof draft?.description === "string" ? draft.description : "");
    setProjectId(Number.isSafeInteger(draft?.projectId) ? draft.projectId : null);
    setTagIds(Array.isArray(draft?.tagIds) ? draft.tagIds.filter(Number.isSafeInteger) : []);
    if (typeof draft?.minutes === "string") setMinutes(draft.minutes);
    loadedKey.current = key;
  }, [key, persistDraft]);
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
  const viewport = useMobileDrawerViewport(open);
  const start = (input: MobileTimerInput, clearDraft = false) => {
    if (launching.current || locked || !account) return;
    launching.current = true;
    const completed = () => {
      const latest = latestDraft.current;
      const matches =
        latest.key === key &&
        latest.description === input.description &&
        latest.projectId === input.projectId &&
        JSON.stringify(latest.tagIds) === JSON.stringify(input.tagIds);
      if (matches && !latest.open && mounted.current) {
        setDescription("");
        setProjectId(null);
        setTagIds([]);
      }
      if (key) {
        try {
          const cached = JSON.parse(localStorage.getItem(key) ?? "null");
          if (
            cached?.description === input.description &&
            cached?.projectId === input.projectId &&
            JSON.stringify(cached?.tagIds) === JSON.stringify(input.tagIds)
          )
            localStorage.removeItem(key);
        } catch {}
      }
    };
    if ((clearDraft ? onStart(input, completed) : onStart(input)) === false) {
      launching.current = false;
      return;
    }
    setOpen(false);
    launchReset.current = setTimeout(() => {
      launching.current = false;
    }, 700);
  };
  const stop = async () => {
    if (!current || stopping.current) return;
    stopping.current = true;
    setBusy(true);
    try {
      await onStop(current);
    } finally {
      stopping.current = false;
      setBusy(false);
    }
  };
  return (
    <section className="md:hidden" aria-label="Mobile time tracking">
      {typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-x-2 bottom-[max(0.5rem,env(safe-area-inset-bottom))] z-30 mx-auto max-w-2xl rounded-2xl border border-border/70 bg-background/90 px-3 py-2 shadow-lg backdrop-blur-xl"
            data-testid="mobile-timer-dock"
          >
            <div className="mx-auto flex max-w-2xl items-center gap-2">
              {current && <button type="button" aria-label="Edit running timer" onClick={onEditCurrent} className="min-h-11 min-w-0 flex-1 pr-1 text-left"><p className="truncate text-sm font-medium">{current.description || "Untitled activity"}</p><div className="flex items-center gap-2 text-xs text-muted-foreground"><span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" /><RunningClock start={current.start} compact /></div></button>}
              {current ? (
                <>
                  <Button
                    disabled={locked || !account || busy}
                    variant="ghost"
                    size="sm"
                    className="h-8 shrink-0 gap-1 rounded-lg px-2"
                    onClick={() => {
                      setManual(false);
                      setOpen(true);
                    }}
                  >
                    <Plus className="size-3.5" />
                    New
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => void stop()}
                    size="icon"
                    aria-label={busy ? "Stopping timer" : "Stop timer"}
                    title="Stop timer"
                    className="size-8 shrink-0 rounded-lg bg-foreground p-0 text-background hover:bg-foreground/90"
                  >
                    <Square className="size-3 fill-current" />
                  </Button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{checking ? "Checking timer…" : "No timer running"}</span>
                  <Button
                    aria-label={checking ? unavailable ? "Retry timer check" : "Checking timer…" : "Start timer"}
                    disabled={locked || !account || busy || (checking && !unavailable)}
                    className="h-8 gap-1 rounded-lg px-2 text-xs"
                    onClick={() => {
                      if (checking) { onRetryCurrent?.(); return; }
                      setManual(false);
                      setOpen(true);
                    }}
                  >
                    <Play className="h-5 w-5 fill-current" />
                    {checking ? unavailable ? "Retry" : "…" : "New"}
                  </Button>
                  <Button
                    disabled={locked || !account || busy}
                    variant="outline"
                    className="size-8 rounded-lg p-0"
                    aria-label="Add past time"
                    onClick={() => {
                      setManual(true);
                      setOpen(true);
                    }}
                  >
                    <Clock3 className="h-5 w-5" />

                  </Button>
                </>
              )}
            </div>
          </div>,
          deepLogFrontendHost().getPortalContainer?.() ?? document.body,
        )}
      <Dialog open={open} onOpenChange={setOpen}>
        <MobileDrawerContent data-keyboard-composer open={open} onDismiss={() => setOpen(false)}
            aria-modal="true"
          style={viewport ? { height: Math.min(Number(viewport.height), manual ? 420 : 360), maxHeight: viewport.maxHeight, bottom: viewport.bottom } : { height: manual ? 420 : 360 }}
          className="mobile-tracker-sheet max-h-[90dvh] overflow-hidden px-3 pt-0 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            descriptionRef.current?.focus({ preventScroll: true });
          }}
        >
          <DialogHeader className="shrink-0 pb-2 pr-11 text-left">
            <DialogTitle className="text-base">{manual ? "Add past time" : "New timer"}</DialogTitle>
            <DialogDescription className="sr-only">{current && !manual ? "Starting a new timer stops the current one." : "Describe your activity or choose a suggestion."}</DialogDescription>
          </DialogHeader>
          <form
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
                { description, projectId, tagIds, minutes: manual ? seconds! / 60 : null },
                true,
              );
            }}
            className="flex min-h-0 flex-1 flex-col gap-2"
          >
            <textarea
              ref={descriptionRef}
              name="description"
              aria-label="Activity description"
              aria-autocomplete="list"
              aria-controls={!picker && suggestions.length ? "mobile-timer-suggestions" : undefined}
              value={description}
              onChange={(event) => { setDescription(event.target.value); setCaret(event.target.selectionStart); setHighlighted(0); }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onKeyDown={event => {
                if (picker || !suggestions.length || event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlighted(index => (index + (event.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
                } else if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault(); selectSuggestion(suggestions[Math.min(highlighted, suggestions.length - 1)]);
                }
              }}
              rows={2}
              placeholder="What are you working on?"
              className="max-h-20 min-h-14 w-full shrink-0 resize-none rounded-xl border bg-background px-3 py-2 text-base outline-none focus:ring-2 focus:ring-ring"
            />
            <div className="flex shrink-0 items-center gap-1">
              <Button type="button" variant="ghost" size="sm" aria-label="Choose project" onPointerDown={event => event.preventDefault()} aria-expanded={picker === "project"} onClick={() => setPicker(picker === "project" ? null : "project")} className="min-w-0 max-w-[60%] gap-1 px-2"><Folder className="size-3.5" /><span className="truncate">{projects.find(p => p.id === projectId)?.name || "Project"}</span></Button>
              <Button type="button" variant="ghost" size="sm" aria-label="Choose tags" onPointerDown={event => event.preventDefault()} aria-expanded={picker === "tags"} onClick={() => setPicker(picker === "tags" ? null : "tags")} className="gap-1 px-2"><Tags className="size-3.5" />Tags{tagIds.length ? ` · ${tagIds.length}` : ""}</Button>
              <Button type="button" variant="ghost" size="sm" aria-label={manual ? "Timer" : "Past time"} aria-pressed={manual} onClick={() => setManual(!manual)} className="ml-auto px-2 text-xs">{manual ? "Timer" : "Past time"}</Button>
            </div>
            <div data-mobile-timer-choices className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
              {picker === "project" ? <MobileProjectChoices projects={projects} value={projects.find(p => p.id === projectId)?.name || "No Project"} onChange={name => { setProjectId(projects.find(p => p.name === name)?.id ?? null); setPicker(null); descriptionRef.current?.focus({ preventScroll: true }); }} />
                : picker === "tags" ? <><div className="flex items-center justify-between"><span className="text-xs text-muted-foreground">Choose tags</span><Button type="button" variant="ghost" size="sm" onClick={() => { setPicker(null); descriptionRef.current?.focus({ preventScroll: true }); }}>Done</Button></div><MobileTagChoices names={tags.map(t => t.name)} value={tags.filter(t => tagIds.includes(t.id)).map(t => t.name)} onChange={names => setTagIds(tags.filter(t => names.includes(t.name)).map(t => t.id))} /></>
                : <>
                  <p className="px-2 py-1 text-xs text-muted-foreground">{completion?.section === "item" ? "Description items" : completion?.section === "context" ? "Contexts" : description.trim() ? "Suggestions" : "Frequently used"}</p>
                  <div id="mobile-timer-suggestions" role="group" aria-label="Activity suggestions">
                    {suggestions.map((suggestion, index) => <button key={JSON.stringify([suggestion.description, suggestion.projectId, suggestion.tagIds])} type="button" onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} onClick={() => selectSuggestion(suggestion)} className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left ${index === highlighted ? "bg-accent/60" : "hover:bg-accent/40"}`}>
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm">{suggestion.description}</span>{(completion?.section === "activity" || (completion?.section === "context" && projects.some(project => project.id === suggestion.projectId))) && <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: projects.find(p => p.id === suggestion.projectId)?.color || "#6b7280" }}/><span className="truncate">{projects.find(p => p.id === suggestion.projectId)?.name || "No Project"}</span></span>}</span>
                    </button>)}
                    {!suggestions.length && <p className="px-2 py-2 text-xs text-muted-foreground">{description.trim() ? "New activity. Ready to start." : "Type an activity to get started."}</p>}
                  </div>
                </>}
              {manual && <label className="mt-2 block space-y-1 text-sm"><span>Duration · ending now</span><input name="duration" aria-label="Duration" type="text" required value={minutes} onFocus={e => e.currentTarget.select()} onChange={e => setMinutes(e.target.value)} placeholder="30m or 1h 15m" className="h-10 w-full rounded-lg border bg-background px-3 text-base" /></label>}
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <Button type="submit" disabled={!manual && checking} className="h-9 w-full shrink-0 gap-2 rounded-lg text-sm">
              {manual ? <Check className="h-5 w-5" /> : <Play className="h-5 w-5 fill-current" />}
              {manual ? "Add entry" : current ? "Switch timer" : "Start timer"}
            </Button>
          </form>
        </MobileDrawerContent>
      </Dialog>
    </section>
  );
}
