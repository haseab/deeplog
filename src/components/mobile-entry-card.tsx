"use client";

import { TimeBoundary } from "./time-boundary";
import { SharedSaveMenu,usePair } from "./together";
import { saveForBoth, toggleEntrySharing, unlinkEntry } from "@/lib/together";
import { hasSelectedText, useTrackerEditing } from "./tracker-editing";

import * as React from "react";
import { Keyboard, ChevronDown } from "lucide-react";
import { flushSync } from "react-dom";
import { MobileTimeControls } from "./mobile-time-controls";
import { MobileEntryComposer } from "./mobile-entry-composer";
import { useEntryOpenTiming } from "@/lib/entry-open-timing";
import { useEntryPressFeedback } from "@/hooks/use-entry-press-feedback";
import { MobileEntrySwipe } from "./mobile-entry-swipe";
import { MobileDrawerContent } from "@/components/ui/mobile-drawer";
import { useMobileDrawerViewport } from "@/hooks/use-mobile-drawer-viewport";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useDescriptionDrafts } from "@/contexts/description-drafts-context";
import { humanDuration, parseHumanDuration } from "@/lib/human-duration";
import { MobileProjectChoices, MobileTagChoices } from "./mobile-entry-pickers";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
import {
  formatDateInTimeZone,
  formatTimeInTimeZone,
  getZonedParts,
  wallTimeToUtcCandidates,
} from "@/lib/timezone";
import type { TimeEntry, Project, Tag } from "@/types";

type Field = "entry" | "description" | "time" | "duration" | "project" | "tags";
export type MobileEntryCardHandle = { open: (field?: Field) => void };
type Props = {
  hideTrigger?: boolean;
  promptDescription?: boolean;
  entry: TimeEntry;
  previousEntries?: TimeEntry[];
  nextEntryStart?: string | null;
  projects: Project[];
  tags: Tag[];
  timeZone: string;
  selected: boolean;
  selectionMode: boolean;
  descriptionLocked: boolean;
  onSelect: () => void;
  onDescription: (text: string, notify?: boolean, undo?: string) => void;
  onTime: (start: string, stop: string | null) => void;
  onTimeSnap?: (start: string, stop: string | null, direction: "both") => void;
  onDuration: (seconds: number) => void;
  onProject: (name: string) => void;
  onTags: (names: string[]) => void;
  onStart: (minutesAgo?: number) => void;
  onStop: () => void;
  onSplit?: () => void;
  onCombine?: () => void;
  onEditing: (field: Field, open: boolean, instance: string) => void;
  actions: React.ReactNode;
  status: React.ReactNode;
};
function durationText(seconds: number) {
  const n = Math.max(0, Math.floor(seconds));
  return `${Math.floor(n / 3600)}:${String(Math.floor(n / 60) % 60).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
}
function localValue(instant: string, zone: string) {
  const p = getZonedParts(instant, zone);
  return `${formatDateInTimeZone(instant, zone)}T${[p.hour, p.minute, p.second].map((n) => String(n).padStart(2, "0")).join(":")}`;
}
function candidates(value: string, zone: string) {
  const [date, time] = value.split("T");
  return wallTimeToUtcCandidates(date ?? "", time ?? "", zone);
}
function resolveTime(value: string, zone: string, original: string, choice: string) {
  const options = candidates(value, zone);
  const selected = options.find((d) => d.toISOString() === choice);
  if (selected) return selected.toISOString();
  const unchanged = options.find((d) => d.getTime() === Date.parse(original));
  if (unchanged) return original;
  if (!options.length) throw Error("This local time does not exist. Choose another time.");
  if (options.length > 1) throw Error("This time occurs twice. Choose its UTC offset below.");
  return options[0].toISOString();
}
function EntryDuration({ entry }: { entry: TimeEntry }) {
  const [now, setNow] = React.useState(Date.now);
  const running = isRunningTimeEntry(entry);
  React.useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return <>{durationText(running ? (now - Date.parse(entry.start)) / 1000 : entry.duration)}</>;
}

export const MobileEntryCard = React.forwardRef<MobileEntryCardHandle, Props>(
  function MobileEntryCard(
    {
      entry,
      hideTrigger = false,
      promptDescription = false,
      previousEntries = [], nextEntryStart,
      projects,
      tags,
      timeZone,
      selected,
      selectionMode,
      descriptionLocked,
      onSelect,
      onDescription,
      onTime,
      onDuration,
      onTimeSnap,
      onProject,
      onTags,
      onStart,
      onSplit,
      onCombine,
      onEditing,
      status,
    },
    ref,
  ) {
    const drafts = useDescriptionDrafts();
    const timing = useEntryOpenTiming();
    const { dismiss: dismissTiming } = timing;
    const press = useEntryPressFeedback(timing.feedback);
    const { clear: clearPress } = press;
    React.useEffect(() => { if (timing.report) clearPress(); }, [timing.report, clearPress]);
    const editable = useTrackerEditing();
    const [expanded, setExpanded] = React.useState(false);
    const text =
      drafts?.getDescription(entry.id, entry.description || "") ?? entry.description ?? "";
    const [field, setField] = React.useState<Field | null>(null);
    // Rows need no modal providers until their first interaction. Keep them
    // mounted afterwards so Radix can finish the existing exit/focus lifecycle.
    const [hasOpened, setHasOpened] = React.useState(false);
    const lastField = React.useRef<Field>("entry");
    if (field !== null) lastField.current = field;
    const displayedField = field ?? lastField.current;
    const [description, setDescription] = React.useState("");
    const [start, setStart] = React.useState(""),
      [stop, setStop] = React.useState("");
    const [startChoice, setStartChoice] = React.useState(""),
      [stopChoice, setStopChoice] = React.useState("");
    const [duration, setDuration] = React.useState(""),
      [project, setProject] = React.useState("");
    const [tagNames, setTagNames] = React.useState<string[]>([]),
      [error, setError] = React.useState("");
    const baseline = React.useRef(text);
    const originalTimes = React.useRef({ start: entry.start, stop: entry.stop || "", duration: entry.duration });
    const initialDuration = React.useRef("");
    const [inputFocused, setInputFocused] = React.useState(false);
    const [detailsRequest, requestDetails] = React.useReducer(value => value + 1, 0);
    const descriptionInput = React.useRef<HTMLTextAreaElement>(null);
    const title = React.useRef<HTMLHeadingElement>(null),
      trigger = React.useRef<HTMLElement | null>(null);
    const instance = React.useId();
    const editingRef = React.useRef(onEditing);
    editingRef.current = onEditing;
    const zone = React.useRef(timeZone);
    const show = (next: Field, blank = false) => {
      if (entry.bulkLocked || (descriptionLocked && (next === "description" || next === "entry"))) return;
      trigger.current = document.activeElement as HTMLElement;
      baseline.current = text;
      setInputFocused(false);
      setNow(Date.now());
      zone.current = timeZone;
      setDescription(blank ? "" : text);
      setStart(localValue(entry.start, timeZone));
      setStop(entry.stop ? localValue(entry.stop, timeZone) : "");
      setStartChoice("");
      setStopChoice("");
      setProject(entry.project_name || "No Project");
      setTagNames(entry.tags || []);
      const initialSeconds = isRunningTimeEntry(entry) ? (Date.now() - Date.parse(entry.start)) / 1000 : entry.duration;
      setDuration(
        humanDuration(
          initialSeconds,
        ),
      );
      originalTimes.current = { start: entry.start, stop: entry.stop || "", duration: initialSeconds };
      initialDuration.current = humanDuration(initialSeconds);
      setError("");
      setHasOpened(true);
      setField(next);
      timing.ready();
    };
    React.useImperativeHandle(ref, () => ({ open: (next = "project") => {
      if (next === "entry" || next === "description") {
        flushSync(() => show(next));
        const input = descriptionInput.current;
        input?.focus({ preventScroll: true });
        input?.setSelectionRange(input.value.length, input.value.length);
      } else show(next);
    } }));
    const cardRef = React.useRef<HTMLDivElement>(null);
    const showRef = React.useRef(show);
    showRef.current = show;
    React.useLayoutEffect(() => {
      // Keep the saved description as the undo baseline for a split segment.
      if (promptDescription) showRef.current("description", true);
    }, [promptDescription]);
    React.useEffect(() => {
      if (!editable) return;
      const card = cardRef.current;
      const edit = (event: Event) => {
        const next = (event as CustomEvent).detail;
        if (["entry", "description", "time", "duration", "project", "tags"].includes(next))
          showRef.current(next);
      };
      card?.addEventListener("deeplog-mobile-edit", edit);
      return () => card?.removeEventListener("deeplog-mobile-edit", edit);
    }, [editable]);
    React.useEffect(() => {
      if (!field) return;
      editingRef.current(field, true, instance);
      return () => editingRef.current(field, false, instance);
    }, [field, instance]);
    React.useEffect(() => { if (field === null) dismissTiming(); }, [field, dismissTiming]);
    const viewport = useMobileDrawerViewport(field !== null, true);
    const pair=usePair();
    const [unlinking, setUnlinking] = React.useState(false);
    const save = (event: { preventDefault: () => void }, snap = false, share?:string) => {
      event.preventDefault();
      if (unlinking || entry.bulkLocked || ((field === "description" || field === "entry") && descriptionLocked)) return;
      try {
        let sharedStart=entry.start;
        let sharedStop:string|null=entry.stop??null;
        const editsEntry = field === "entry" || field === "description";
        if ((editsEntry || field === "time" || field === "duration") && parseHumanDuration(duration) === null) throw Error("Enter a valid duration.");
        const changedTimes = start !== localValue(entry.start, zone.current) || stop !== (entry.stop ? localValue(entry.stop, zone.current) : "");
        if (snap) {
          let a = resolveTime(start, zone.current, entry.start, startChoice);
          let b = stop ? resolveTime(stop, zone.current, entry.stop, stopChoice) : null;
          if (!changedTimes && duration !== initialDuration.current) {
            const seconds = parseHumanDuration(duration);
            if (seconds === null) throw Error("Enter a valid duration.");
            if (isRunningTimeEntry(entry)) a = new Date(Date.now() - seconds * 1000).toISOString();
            else b = new Date(Date.parse(a) + seconds * 1000).toISOString();
          }
          if (b && Date.parse(b) < Date.parse(a)) throw Error("End time must be at or after start time.");
          sharedStart=a;sharedStop=b;
          if (onTimeSnap) onTimeSnap(a, b, "both"); else onTime(a, b);
        }
        if (!snap && (field === "time" || (editsEntry && changedTimes))) {
          const a = resolveTime(start, zone.current, entry.start, startChoice);
          const b = stop ? resolveTime(stop, zone.current, entry.stop, stopChoice) : null;
          if (b && Date.parse(b) < Date.parse(a))
            throw Error("End time must be at or after start time.");
          sharedStart=a;sharedStop=b;
          if (a !== entry.start || (b ?? "") !== (entry.stop ?? "")) onTime(a, b);
        }
        if (!snap && (field === "duration" || (editsEntry && !changedTimes))) {
          const seconds = parseHumanDuration(duration);
          if (seconds === null) throw Error("Enter a duration such as 30m, 1h 15m or 1:30:00. Bare numbers are minutes.");
          if (
            !Number.isSafeInteger(seconds) ||
            !Number.isFinite(
              new Date(
                isRunningTimeEntry(entry)
                  ? Date.now() - seconds * 1000
                  : Date.parse(entry.start) + seconds * 1000,
              ).getTime(),
            )
          )
            throw Error("Enter a valid duration.");
          if (field === "duration" || duration !== initialDuration.current) {
            if(isRunningTimeEntry(entry))sharedStart=new Date(Date.now()-seconds*1000).toISOString();
            else sharedStop=new Date(Date.parse(entry.start)+seconds*1000).toISOString();
            onDuration(seconds);
          }
        }
        if ((field === "description" || field === "entry" || field === "time") && description !== baseline.current)
          onDescription(description, true, baseline.current);
        if ((field === "project" || editsEntry || field === "time") && project !== (entry.project_name || "No Project"))
          onProject(project);
        if ((field === "tags" || editsEntry || field === "time") && JSON.stringify(tagNames) !== JSON.stringify(entry.tags || [])) onTags(tagNames);
        if (share && !pair?.entries.includes(entry.id)) {
          const projectChanged = project !== (entry.project_name || "No Project");
          void saveForBoth(share, entry.id, {
            description, start: sharedStart, stop: sharedStop,
            ...(JSON.stringify(tagNames) !== JSON.stringify(entry.tags || []) && {
              tag_ids: tags.filter(tag => tagNames.includes(tag.name)).map(tag => tag.id),
            }),
            ...(projectChanged && { project_id: projects.find(p => p.name === project)?.id ?? null }),
          });
        }
        setField(null);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not save changes.");
      }
    };
    const offsetField = (label: string, value: string, choice: string, choose: (value: string) => void) => {
      const options = candidates(value, zone.current);
      if (options.length <= 1) return null;
      return <select aria-label={`${label} UTC offset`} value={choice} onChange={event=>choose(event.target.value)} className="h-11 w-full rounded-xl border bg-background px-3 text-sm">
        <option value="">Choose UTC offset for this repeated time</option>
        {options.map(option=><option key={option.toISOString()} value={option.toISOString()}>{new Intl.DateTimeFormat("en-US",{timeZone:zone.current,timeZoneName:"longOffset",hour:"2-digit",minute:"2-digit"}).format(option)}</option>)}
      </select>;
    };
    const running = isRunningTimeEntry(entry);
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
      if (field === null || !running || stop) return;
      setNow(Date.now());
      const timer = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(timer);
    }, [field, running, stop]);
    let displayedDuration = parseHumanDuration(duration) ?? 0;
    if (running && !stop && start) {
      try { displayedDuration = Math.max(0, Math.floor((now - Date.parse(resolveTime(start, zone.current, entry.start, startChoice))) / 1000)); }
      catch { /* Keep the last valid duration during a partial date edit. */ }
    }
    const fieldTitle =
      displayedField === "entry" ? "Edit entry" : displayedField === "description"
        ? "Edit description"
        : displayedField === "duration"
          ? "Edit duration"
          : displayedField === "project"
            ? "Choose project"
            : displayedField === "tags"
              ? "Choose tags"
              : "Edit times";
    const compactEditor = displayedField === "entry" || displayedField === "description";
    const updateRange = (a: string, b: string) => {
      setStart(a); setStop(b); setStartChoice(""); setStopChoice("");
      try {
        const seconds = ((b ? Date.parse(resolveTime(b, zone.current, entry.stop, "")) : Date.now()) - Date.parse(resolveTime(a, zone.current, entry.start, ""))) / 1000;
        if (seconds >= 0) setDuration(humanDuration(Math.floor(seconds)));
      } catch { /* The exact-time controls retain explicit DST disambiguation. */ }
    };
    const adjustDuration = (seconds: number) => {
      setDuration(humanDuration(Math.floor(seconds)));
      try {
        if (running && !stop) { setStart(localValue(new Date(Date.now() - seconds * 1000).toISOString(), zone.current)); setStartChoice(""); }
        else { setStop(localValue(new Date(Date.parse(resolveTime(start, zone.current, entry.start, startChoice)) + seconds * 1000).toISOString(), zone.current)); setStopChoice(""); }
      } catch (cause) { setError(cause instanceof Error ? cause.message : "Choose a valid start time."); }
    };
    const shiftRange = (seconds: number) => {
      try {
        const a = resolveTime(start, zone.current, entry.start, startChoice), b = stop ? resolveTime(stop, zone.current, entry.stop, stopChoice) : new Date(now).toISOString();
        updateRange(localValue(new Date(Date.parse(a)+seconds*1000).toISOString(),zone.current),localValue(new Date(Date.parse(b)+seconds*1000).toISOString(),zone.current));
      } catch (cause) { setError(cause instanceof Error ? cause.message : "Choose valid times."); }
    };
    const originalStart = localValue(originalTimes.current.start, zone.current);
    const originalEnd = originalTimes.current.stop ? localValue(originalTimes.current.stop, zone.current) : localValue(new Date(now).toISOString(), zone.current);
    const timesChanged = start !== originalStart || stop !== (originalTimes.current.stop ? originalEnd : "") || !!startChoice || !!stopChoice;
    const resetTimes = () => {
      setStart(originalStart);
      setStop(originalTimes.current.stop ? originalEnd : "");
      setStartChoice(""); setStopChoice("");
      setDuration(humanDuration(originalTimes.current.duration));
      setNow(Date.now()); setError("");
    };
    const originalDuration = originalTimes.current.stop ? Math.floor(originalTimes.current.duration)
      : Math.max(0, Math.floor((now - Date.parse(originalTimes.current.start)) / 1000));
    const previousContext = previousEntries.length ? <aside aria-label="Previous entry">
      <p className="mb-2 text-xs font-medium text-muted-foreground">Previous entry</p>
      {previousEntries.slice(0, 1).map(previous => {
        const startDay = formatDateInTimeZone(previous.start, zone.current);
        const endDay = previous.stop ? formatDateInTimeZone(previous.stop, zone.current) : startDay;
        const showDate = startDay !== start.split("T")[0] || startDay !== endDay;
        const date = (instant: string) => new Intl.DateTimeFormat("en", { timeZone: zone.current, month: "short", day: "numeric" }).format(new Date(instant));
        return <div key={previous.id} className="rounded-xl border border-border/60 bg-muted/20 px-3 py-3">
          <div className="flex min-h-14 items-center gap-3">
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full" style={{backgroundColor:previous.project_color || "#6b7280"}}/>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold leading-5" style={{color:previous.project_color || undefined}}>{previous.project_name || "No Project"}</p>
              <p className="mt-1 line-clamp-2 break-words text-sm leading-5">{descriptionLocked ? "Locked description" : previous.description || "No description"}</p>
            </div>
            <div className="shrink-0 text-right">
              <p className="font-mono text-sm tabular-nums">{durationText(((previous.stop ? Date.parse(previous.stop) : now) - Date.parse(previous.start)) / 1000)}</p>
              <p className="mt-1 whitespace-nowrap text-xs tabular-nums text-muted-foreground"><time dateTime={previous.start}>{localValue(previous.start, zone.current).slice(11)}</time><span aria-label="to"> – </span>{previous.stop ? <time dateTime={previous.stop}>{localValue(previous.stop, zone.current).slice(11)}</time> : <span className="text-emerald-500">Running</span>}</p>
            </div>
          </div>
          {showDate && <p className="mt-2 pl-5 text-[10px] text-muted-foreground">{date(previous.start)}{startDay !== endDay && previous.stop ? ` → ${date(previous.stop)}` : ""}</p>}
        </div>;
      })}
    </aside> : undefined;
    const detailFields = <>
              {["entry", "time", "duration", "description"].includes(displayedField) && <>
                <MobileTimeControls original={{start:originalStart,end:originalEnd,duration:originalDuration}} changed={timesChanged} onReset={resetTimes} beforeStart={previousContext} start={start} end={stop || localValue(new Date(now).toISOString(),zone.current)} running={running && !stop} duration={displayedDuration} onStart={value=>updateRange(value,stop)} onEnd={value=>updateRange(start,value)} onDuration={adjustDuration} onShift={shiftRange} onRange={updateRange} startExtra={offsetField("Start",start,startChoice,setStartChoice)} endExtra={offsetField("End",stop,stopChoice,setStopChoice)}/>
              </>}
              {displayedField === "project" && <MobileProjectChoices projects={projects} value={project} onChange={name => { if (name !== (entry.project_name || "No Project")) onProject(name); setField(null); }} />}
              {displayedField === "tags" && <details open={displayedField === "tags" ? true : undefined} className="rounded-xl border p-3"><summary className="min-h-11 cursor-pointer text-sm font-medium">Tags · {tagNames.length} selected</summary><MobileTagChoices names={[...tags.map(t => t.name), ...(entry.tags || [])]} value={tagNames} onChange={setTagNames} /></details>}
    </>;
    return (
      <>
        {!hideTrigger && <MobileEntrySwipe actions={editable ? undefined : false} disabled={!editable || selectionMode || descriptionLocked || !!entry.bulkLocked || running} onStart={onStart} onSplit={onSplit} onCombine={onCombine}>
        <div ref={cardRef} className="mobile-entry-focus-surface flex items-center gap-2 px-2" data-testid="mobile-entry-card">
          {selectionMode && <button type="button" className="grid h-12 w-11 shrink-0 place-items-center rounded-lg" data-entry-selection aria-label={selected ? "Deselect entry" : "Select entry"} aria-pressed={selected} onClick={onSelect}><span className={`grid h-5 w-5 place-items-center rounded border ${selected ? "bg-primary text-primary-foreground" : "border-muted-foreground"}`}>{selected ? "✓" : ""}</span></button>}
          <button type="button" aria-expanded={editable ? undefined : expanded} data-mobile-entry-id={running ? undefined : entry.id} aria-keyshortcuts={editable ? "Alt+1 Alt+2 Alt+3 Alt+4 Alt+5" : undefined} onKeyDown={event => {
            if (!editable) return;
            if (event.defaultPrevented || event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.shiftKey || !event.altKey) return;
            const fields: Record<string, Field> = { Digit1: "description", Digit2: "project", Digit3: "tags", Digit4: "time", Digit5: "duration" };
            const field = fields[event.code];
            if (field) { event.preventDefault(); show(field); }
          }} aria-label={editable ? "Edit entry" : undefined} aria-disabled={!!entry.bulkLocked} onPointerDownCapture={event => {
            if (!editable || entry.bulkLocked || event.currentTarget.closest('[data-mobile-entry-swipe][data-open="true"]')) return;
            press.begin(event); timing.pointerDown(event);
          }} onPointerLeave={event => { if (event.pointerType === "mouse") { press.cancel(); timing.pointerCancel(); } }} onPointerUpCapture={timing.pointerUp} onPointerMoveCapture={event => { press.move(event); timing.pointerMove(event); }} onPointerCancelCapture={() => { press.cancel(); timing.pointerCancel(); }} onClick={event => {
            if (!editable) {
              if (expanded && event.detail !== 0 && hasSelectedText(event.currentTarget)) return;
              setExpanded(value => !value);
              return;
            }
            if (entry.bulkLocked || (event.detail !== 0 && press.isCancelled())) return;
            timing.click(event);
            press.activate(() => {
              // Mount and focus within the tap so iOS can request the keyboard.
              flushSync(() => show(descriptionLocked ? "time" : "entry"));
              const input = descriptionInput.current;
              input?.focus({ preventScroll: true });
              input?.setSelectionRange(input.value.length, input.value.length);
            }, event.detail === 0);
          }} className="mobile-entry-trigger flex min-h-[88px] min-w-0 flex-1 items-center gap-3 rounded-lg py-3 text-left focus-visible:outline-none">
            {!selectionMode && <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: entry.project_color || "#6b7280" }} />}
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-base font-semibold leading-6" style={{ color: entry.project_color || undefined }}>{entry.project_name || "No Project"}</span>
                {!expanded && entry.tags.length > 0 && (
                  <span className="flex max-w-[55%] shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                    <span className="truncate">{entry.tags[0]}</span>
                    {entry.tags.length > 1 && <span className="shrink-0">+{entry.tags.length - 1}</span>}
                  </span>
                )}
              </span>
              <span className={expanded ? "mobile-expanded-description mt-1 block whitespace-pre-wrap break-words text-base leading-6" : "mt-1 line-clamp-2 whitespace-normal break-words text-base leading-6"}>{text || "No description"}</span>
              {expanded && <span className="mt-1 block text-xs text-muted-foreground">{formatDateInTimeZone(entry.start, timeZone)} · {entry.tags.join(", ") || "No tags"}</span>}
            </span>
            <span className="shrink-0 self-center text-right">
              <span className="block font-mono text-base tabular-nums"><EntryDuration entry={entry} /></span>
              <span className="mt-1 block text-xs leading-5 text-muted-foreground"><TimeBoundary earlier={previousEntries[0]?.stop} later={entry.start}>{formatTimeInTimeZone(entry.start, timeZone, { compact: true })}</TimeBoundary>{entry.stop ? <>{" – "}<TimeBoundary earlier={entry.stop} later={nextEntryStart}>{formatTimeInTimeZone(entry.stop, timeZone, { compact: true })}</TimeBoundary></> : " · Running"}</span>
            </span>
          </button>
          {status}
        </div>
        </MobileEntrySwipe>}
        {hasOpened && <Dialog
          open={field !== null}
          onOpenChange={(open) => {
            if (!open) { timing.dismiss(); setField(null); }
          }}
        >
          <MobileDrawerContent open={field !== null} onDismiss={() => { timing.dismiss(); setField(null); }}
            aria-modal="true"
            data-keyboard-composer={compactEditor || undefined}
            data-mobile-entry-drawer
            style={viewport}
            onOpenAutoFocus={(e) => {
              timing.mounted();
              press.clear();
              e.preventDefault();
              if (compactEditor) {
                // The dock activates a hidden history row. Its portal may mount
                // after the synchronous click focus attempt, so focus again at
                // the dialog's actual mount boundary.
                const input = descriptionInput.current;
                input?.focus({ preventScroll: true });
                input?.setSelectionRange(input.value.length, input.value.length);
              } else title.current?.focus({ preventScroll: true });
              timing.focused(title.current?.closest<HTMLElement>("[data-mobile-entry-drawer]") ?? null);
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              trigger.current?.focus();
            }}
            className="left-0 top-auto bottom-0 w-full max-w-none translate-x-0 translate-y-0 rounded-none border-0 p-0 max-h-none flex min-h-0 flex-col gap-0 overflow-hidden [&>[data-mobile-drawer-handle]]:h-6 [&>button[aria-label=Close]]:top-6 [&>button[aria-label=Close]]:h-9 [&>button[aria-label=Close]]:w-9"
          >
            <DialogHeader className="shrink-0 px-3 py-1 pr-12 text-left">
              <div className="flex min-h-8 items-center justify-between gap-2">
                <DialogTitle ref={node => { title.current = node; if (node) timing.mounted(); }} tabIndex={-1} className="text-base outline-none">{fieldTitle}</DialogTitle>
              </div>
              <DialogDescription className="sr-only">Edit this entry, then save or cancel. Times shown in {zone.current}.</DialogDescription>
            </DialogHeader>

            <form
              onSubmit={event => save(event, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "snap")}
              onKeyDown={event => { if(event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing){event.preventDefault();event.stopPropagation();save(event);} }}
              className="flex min-h-0 flex-1 flex-col overflow-hidden"
              data-mobile-entry-form
              onFocusCapture={event => setInputFocused(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)}
              onBlurCapture={event => setInputFocused((event.relatedTarget instanceof HTMLInputElement || event.relatedTarget instanceof HTMLTextAreaElement) && event.currentTarget.contains(event.relatedTarget))}
            >
              <div className={compactEditor ? "flex min-h-0 flex-1 flex-col px-3 pb-2" : "min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4"} data-mobile-entry-fields>
                {compactEditor ? <MobileEntryComposer inputRef={descriptionInput} detailsRequest={detailsRequest} description={description} onDescription={setDescription} project={project} onProject={setProject} tagNames={tagNames} onTags={setTagNames} projects={projects} tags={tags} entry={entry}>{detailFields}</MobileEntryComposer> : detailFields}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              </div>
              {displayedField !== "project" && <div className="grid shrink-0 grid-cols-3 gap-2 border-t bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]" data-mobile-entry-footer style={{ paddingBottom: "var(--mobile-editor-footer-padding, 8px)", ...(pair?.connected&&!pair.entries.includes(entry.id)?{gridTemplateColumns:"1fr 1fr auto auto"}:{}) }}>
                <Button
                  type="button"
                  onPointerDown={event => event.preventDefault()}
                  variant="outline"
                  aria-label={inputFocused ? "Hide keyboard" : "Cancel"}
                  title={inputFocused ? "Hide keyboard" : "Cancel"}
                  className="h-11 rounded-lg px-2 text-xs"
                  onClick={() => { if (!inputFocused) { timing.dismiss(); setField(null); return; } const focused = title.current?.ownerDocument.activeElement; if (focused instanceof HTMLElement && title.current?.closest("[data-mobile-entry-drawer]")?.contains(focused)) focused.blur(); if (!descriptionLocked) setField("entry"); requestDetails(); }}
                >
                  {inputFocused ? <span aria-hidden="true" className="flex flex-col items-center"><Keyboard className="size-4"/><ChevronDown className="-mt-1 size-3"/></span> : "Cancel"}
                </Button>
                <Button
                  type="submit"
                  onPointerDown={event => event.preventDefault()}
                  disabled={unlinking || !!entry.bulkLocked || (displayedField === "description" && descriptionLocked)}
                  className="h-11 rounded-lg px-2 text-xs"
                >
                  Save
                </Button>
                <Button type="submit" onPointerDown={event => event.preventDefault()} name="saveMode" value="snap" variant="outline" disabled={unlinking || !!entry.bulkLocked || ((displayedField === "entry" || displayedField === "description") && descriptionLocked)} className="h-11 rounded-lg px-2 text-xs">Save &amp; snap</Button>
                {pair?.entries.includes(entry.id)?<div className="col-span-3 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  Shared · Saves update both
                  <Button type="button" variant="link" className="h-11 px-2 text-xs"
                    disabled={unlinking} onClick={async () => {
                      setUnlinking(true);
                      try { await unlinkEntry(pair.pair, entry.id); }
                      finally { setUnlinking(false); }
                    }}>{unlinking ? "Unlinking…" : "Unlink entry"}</Button>
                </div>:pair?.connected && pair.detached?.includes(entry.id) ?
                  <Button type="button" variant="link" className="col-span-full h-11 text-xs"
                    disabled={unlinking || !!entry.bulkLocked} onClick={async () => {
                      setUnlinking(true);
                      try { await toggleEntrySharing(pair, entry.id); }
                      finally { setUnlinking(false); }
                    }}>Reconnect · Keep both versions</Button>
                :<>
                  <SharedSaveMenu snap disabled={entry.id<=0||!!entry.bulkLocked||descriptionLocked} onSave={(id,snap)=>save({preventDefault(){}},snap,id)}/>
                  {pair?.connected && entry.id > 0 && !descriptionLocked && localStorage.getItem("e2ee_enabled") !== "true" &&
                    <div className="col-span-full flex items-center justify-center gap-2 text-xs text-muted-foreground">
                      <Button type="button" variant="link" className="h-11 px-2 text-xs" disabled={!!entry.bulkLocked}
                        onClick={() => save({preventDefault(){}}, false, pair.pair)}>Share it</Button>
                    </div>}
                </>}
              </div>}
            </form>
          </MobileDrawerContent>
        </Dialog>}
      </>
    );
  },
);
