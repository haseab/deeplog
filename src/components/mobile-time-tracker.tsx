"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { Play, Square, Plus, Clock3, ChevronRight, Timer, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import type { TimeEntry, Project, Tag } from "@/types";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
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
  onStart: (input: MobileTimerInput, onSaved?: () => void) => boolean;
  onStop: (entry: TimeEntry) => Promise<boolean>;
  onToday: () => void;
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
    <span className={compact ? "font-mono text-xl font-medium tabular-nums" : "font-mono text-4xl font-medium tracking-tight tabular-nums"}>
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
  onStart,
  onStop,
  onToday,
}: Props) {
  const [open, setOpen] = React.useState(false),
    [manual, setManual] = React.useState(false),
    [busy, setBusy] = React.useState(false);
  const [description, setDescription] = React.useState(""),
    [projectId, setProjectId] = React.useState<number | null>(null),
    [tagIds, setTagIds] = React.useState<number[]>([]),
    [minutes, setMinutes] = React.useState("30");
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
  const titleRef = React.useRef<HTMLHeadingElement>(null);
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
  const recent = React.useMemo(() => {
    const seen = new Set<string>();
    return entries
      .filter((entry) => {
        if (isRunningTimeEntry(entry) || entry.bulkLocked || !entry.description.trim())
          return false;
        const key = JSON.stringify([entry.description, entry.project_id, entry.tag_ids]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 5);
  }, [entries]);
  const [viewport, setViewport] = React.useState<{ maxHeight: number; bottom: number } | null>(
    null,
  );
  React.useEffect(() => {
    if (!open || !window.visualViewport) return;
    const view = window.visualViewport;
    const update = () =>
      setViewport({
        maxHeight: Math.max(180, view.height - 16),
        bottom: Math.max(0, window.innerHeight - view.height - view.offsetTop),
      });
    update();
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update);
    return () => {
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update);
    };
  }, [open]);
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
      <div className={current ? "hidden" : "rounded-2xl border border-border/70 bg-gradient-to-br from-primary/[0.07] via-card to-card p-5 shadow-sm"}>
        <div className="mb-3 flex items-center justify-between">
          <span className="flex items-center gap-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            {current ? (
              <>
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                Tracking now
              </>
            ) : (
              <>
                <Timer className="h-4 w-4" />
                Make time count
              </>
            )}
          </span>
          <Button variant="ghost" className="h-11 px-3 text-sm" onClick={onToday}>
            Today <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        </div>
        {current ? (
          <>
            <RunningClock start={current.start} />
            <p className="mt-3 line-clamp-3 break-words text-base font-medium leading-relaxed">
              {current.description || "Untitled activity"}
            </p>
            <div className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: current.project_color }}
              />
              <span className="min-w-0 truncate">{current.project_name || "No Project"}</span>
            </div>
          </>
        ) : (
          <>
            <h2 className="text-2xl font-semibold tracking-tight">What are you working on?</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Start something new, or pick up where you left off.
            </p>
          </>
        )}
        {unavailable && (
          <p role="status" className="mt-3 text-xs text-amber-600 dark:text-amber-400">
            Couldn’t check the current timer. Your saved entries are still here.
          </p>
        )}
        {!account && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            Loading your workspace…
          </p>
        )}
        {locked && (
          <p className="mt-3 text-sm text-muted-foreground">
            Unlock encrypted descriptions to start a timer.
          </p>
        )}
      </div>
      {!locked && recent.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 px-1 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            Pick up again
          </h3>
          <div className="space-y-2">
            {recent.slice(0, 3).map((entry) => (
              <button
                key={entry.id}
                type="button"
                disabled={locked || !account || busy}
                onClick={() =>
                  start({
                    description: entry.description,
                    projectId: entry.project_id,
                    tagIds: entry.tag_ids ?? [],
                    minutes: null,
                  })
                }
                className="flex min-h-16 w-full items-center gap-3 rounded-2xl border border-border/40 bg-muted/40 px-4 py-4 text-left transition-colors active:bg-accent disabled:opacity-50"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{entry.description}</span>
                  <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ backgroundColor: entry.project_color }}
                    />
                    {entry.project_name || "No Project"}
                  </span>
                </span>
                <Play className="h-4 w-4 shrink-0 text-primary" />
                <span className="sr-only">Continue {entry.description}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed inset-x-0 bottom-0 z-30 rounded-t-3xl border-t border-border/70 bg-background/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[0_-6px_24px_rgba(0,0,0,0.06)] backdrop-blur-xl"
            data-testid="mobile-timer-dock"
          >
            {current && <div className="mx-auto mb-3 flex max-w-2xl items-center gap-3 px-1">
              <div className="min-w-0 flex-1"><p className="truncate text-base font-semibold" style={{color: current.project_color}}>{current.project_name || "No Project"}</p><p className="truncate text-sm">{current.description || "Untitled activity"}</p></div>
              <div className="shrink-0 text-right"><span className="block text-[10px] uppercase tracking-widest text-muted-foreground">Tracking now</span><RunningClock start={current.start} compact/></div>
            </div>}
            <div className="mx-auto flex max-w-2xl gap-3">
              {current ? (
                <>
                  <Button
                    disabled={busy}
                    onClick={() => void stop()}
                    className="h-14 flex-1 gap-2 rounded-xl bg-foreground text-background hover:bg-foreground/90"
                  >
                    <Square className="h-4 w-4 fill-current" />
                    {busy ? "Stopping…" : "Stop timer"}
                  </Button>
                  <Button
                    disabled={locked || !account || busy}
                    variant="outline"
                    className="h-14 gap-2 rounded-xl px-5"
                    onClick={() => {
                      setManual(false);
                      setOpen(true);
                    }}
                  >
                    <Plus className="h-5 w-5" />
                    New
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    disabled={locked || !account || busy}
                    className="h-14 flex-1 gap-2 rounded-xl text-base"
                    onClick={() => {
                      setManual(false);
                      setOpen(true);
                    }}
                  >
                    <Play className="h-5 w-5 fill-current" />
                    Start timer
                  </Button>
                  <Button
                    disabled={locked || !account || busy}
                    variant="outline"
                    className="h-14 gap-2 rounded-xl px-4"
                    aria-label="Add past time"
                    onClick={() => {
                      setManual(true);
                      setOpen(true);
                    }}
                  >
                    <Clock3 className="h-5 w-5" />
                    <span>Add time</span>
                  </Button>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
            aria-modal="true"
          style={viewport ?? undefined}
          className="mobile-tracker-sheet data-[state=open]:animate-none data-[state=closed]:animate-none [&>button]:grid [&>button]:h-11 [&>button]:w-11 [&>button]:place-items-center [&>button]:rounded-full [&>button]:right-2 [&>button]:top-2 left-0 top-auto bottom-0 w-full max-w-none translate-x-0 translate-y-0 rounded-t-3xl border-x-0 border-b-0 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] max-h-[90dvh] overflow-y-auto"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            titleRef.current?.focus();
          }}
        >
          <DialogHeader className="text-left">
            <DialogTitle ref={titleRef} tabIndex={-1} className="outline-none">
              {manual ? "Add past time" : "Start a timer"}
            </DialogTitle>
            <DialogDescription>
              {current && !manual
                ? "Starting a new timer stops the current one."
                : manual
                  ? "Log time you’ve already spent. Your running timer stays on."
                  : "Give this moment a little context."}
            </DialogDescription>
          </DialogHeader>
          <div
            className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
            role="group"
            aria-label="Entry type"
          >
            <Button
              type="button"
              variant={!manual ? "secondary" : "ghost"}
              className="h-11 rounded-lg"
              aria-pressed={!manual}
              onClick={() => setManual(false)}
            >
              Timer
            </Button>
            <Button
              type="button"
              variant={manual ? "secondary" : "ghost"}
              className="h-11 rounded-lg"
              aria-pressed={manual}
              onClick={() => setManual(true)}
            >
              Past time
            </Button>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (
                manual &&
                (!Number.isFinite(Number(minutes)) ||
                  Number(minutes) <= 0 ||
                  Number(minutes) > 10080)
              )
                return;
              start(
                { description, projectId, tagIds, minutes: manual ? Number(minutes) : null },
                true,
              );
            }}
            className="space-y-4"
          >
            <label className="block space-y-2 text-sm font-medium">
              <span>What are you working on?</span>
              <textarea
                name="description"
                aria-label="Activity description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={3}
                placeholder="Describe your activity…"
                className="w-full resize-none rounded-xl border bg-background p-3 text-base font-normal outline-none focus:ring-2 focus:ring-ring"
              />
            </label>
            <label className="block space-y-2 text-sm font-medium">
              <span>Project</span>
              <select
                name="project"
                aria-label="Timer project"
                value={projectId ?? ""}
                onChange={(event) =>
                  setProjectId(event.target.value ? Number(event.target.value) : null)
                }
                className="h-12 w-full rounded-xl border bg-background px-3 text-base font-normal"
              >
                <option value="">No Project</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            {manual && (
              <label className="block space-y-2 text-sm font-medium">
                <span>Minutes, ending now</span>
                <input
                  name="minutes"
                  aria-label="Minutes to add"
                  type="number"
                  inputMode="decimal"
                  min="0.1"
                  max="10080"
                  step="any"
                  required
                  value={minutes}
                  onChange={(event) => setMinutes(event.target.value)}
                  className="h-12 w-full rounded-xl border bg-background px-3 text-base"
                />
              </label>
            )}
            {tags.length > 0 && (
              <details className="rounded-xl border p-3">
                <summary className="min-h-6 cursor-pointer text-sm font-medium">
                  Tags {tagIds.length > 0 && `· ${tagIds.length} selected`}
                </summary>
                <div className="mt-2 max-h-40 overflow-y-auto">
                  {tags.map((tag) => (
                    <label key={tag.id} className="flex min-h-11 items-center gap-3 text-sm">
                      <input
                        type="checkbox"
                        name="tags"
                        value={tag.id}
                        checked={tagIds.includes(tag.id)}
                        onChange={() =>
                          setTagIds((values) =>
                            values.includes(tag.id)
                              ? values.filter((id) => id !== tag.id)
                              : [...values, tag.id],
                          )
                        }
                        className="h-5 w-5 accent-primary"
                      />
                      {tag.name}
                    </label>
                  ))}
                </div>
              </details>
            )}
            <Button type="submit" className="h-14 w-full gap-2 rounded-xl text-base">
              {manual ? <Check className="h-5 w-5" /> : <Play className="h-5 w-5 fill-current" />}
              {manual ? "Save time" : current ? "Switch timer" : "Start timer"}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
