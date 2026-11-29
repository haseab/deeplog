"use client";

import * as React from "react";
import { Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { useDescriptionDrafts } from "@/contexts/description-drafts-context";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
import {
  formatDateInTimeZone,
  formatTimeInTimeZone,
  getZonedParts,
  wallTimeToUtcCandidates,
} from "@/lib/timezone";
import type { TimeEntry, Project, Tag } from "@/types";

type Field = "description" | "time" | "duration" | "project" | "tags";
type Props = {
  entry: TimeEntry;
  projects: Project[];
  tags: Tag[];
  timeZone: string;
  selected: boolean;
  selectionMode: boolean;
  descriptionLocked: boolean;
  onSelect: () => void;
  onDescription: (text: string, notify?: boolean, undo?: string) => void;
  onTime: (start: string, stop: string | null) => void;
  onDuration: (seconds: number) => void;
  onProject: (name: string) => void;
  onTags: (names: string[]) => void;
  onStart: () => void;
  onStop: () => void;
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

export const MobileEntryCard = React.forwardRef<{ open: () => void }, Props>(
  function MobileEntryCard(
    {
      entry,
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
      onProject,
      onTags,
      onStart,
      onStop,
      onEditing,
      actions,
      status,
    },
    ref,
  ) {
    const drafts = useDescriptionDrafts();
    const text =
      drafts?.getDescription(entry.id, entry.description || "") ?? entry.description ?? "";
    const [field, setField] = React.useState<Field | null>(null);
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
    const title = React.useRef<HTMLHeadingElement>(null),
      trigger = React.useRef<HTMLElement | null>(null);
    const instance = React.useId();
    const editingRef = React.useRef(onEditing);
    editingRef.current = onEditing;
    const zone = React.useRef(timeZone);
    const show = (next: Field) => {
      if (entry.bulkLocked || (descriptionLocked && next === "description")) return;
      trigger.current = document.activeElement as HTMLElement;
      baseline.current = text;
      zone.current = timeZone;
      setDescription(text);
      setStart(localValue(entry.start, timeZone));
      setStop(entry.stop ? localValue(entry.stop, timeZone) : "");
      setStartChoice("");
      setStopChoice("");
      setProject(entry.project_name || "No Project");
      setTagNames(entry.tags || []);
      setDuration(
        durationText(
          isRunningTimeEntry(entry)
            ? (Date.now() - Date.parse(entry.start)) / 1000
            : entry.duration,
        ),
      );
      setError("");
      setField(next);
    };
    React.useImperativeHandle(ref, () => ({ open: () => show("project") }));
    React.useEffect(() => {
      if (!field) return;
      editingRef.current(field, true, instance);
      return () => editingRef.current(field, false, instance);
    }, [field, instance]);
    const [viewport, setViewport] = React.useState<
      { maxHeight: number; bottom: number } | undefined
    >();
    React.useEffect(() => {
      const view = window.visualViewport;
      if (!field || !view) return;
      const update = () =>
        setViewport({
          maxHeight: Math.max(180, view.height - 12),
          bottom: Math.max(0, window.innerHeight - view.height - view.offsetTop),
        });
      update();
      view.addEventListener("resize", update);
      view.addEventListener("scroll", update);
      return () => {
        view.removeEventListener("resize", update);
        view.removeEventListener("scroll", update);
      };
    }, [field]);
    const save = (event: React.FormEvent) => {
      event.preventDefault();
      if (entry.bulkLocked || (field === "description" && descriptionLocked)) return;
      try {
        if (field === "description" && description !== baseline.current)
          onDescription(description, true, baseline.current);
        if (field === "time") {
          const a = resolveTime(start, zone.current, entry.start, startChoice);
          const b = stop ? resolveTime(stop, zone.current, entry.stop, stopChoice) : null;
          if (b && Date.parse(b) < Date.parse(a))
            throw Error("End time must be at or after start time.");
          if (a !== entry.start || (b ?? "") !== (entry.stop ?? "")) onTime(a, b);
        }
        if (field === "duration") {
          const match = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(duration.trim());
          if (!match) throw Error("Enter a duration as hours:minutes:seconds, such as 1:30:00.");
          const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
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
          onDuration(seconds);
        }
        if (field === "project" && project !== (entry.project_name || "No Project"))
          onProject(project);
        if (field === "tags") onTags(tagNames);
        setField(null);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not save changes.");
      }
    };
    const timeField = (
      label: string,
      value: string,
      set: (v: string) => void,
      choice: string,
      choose: (v: string) => void,
    ) => {
      const options = candidates(value, zone.current);
      return (
        <label className="block space-y-2 text-sm font-medium">
          <span>{label}</span>
          <input
            name={label === "Start" ? "start" : "stop"}
            aria-label={label}
            type="datetime-local"
            step="1"
            required={label === "Start"}
            value={value}
            onChange={(e) => {
              set(e.target.value);
              choose("");
            }}
            className="min-h-12 w-full min-w-0 max-w-full rounded-xl border bg-background px-3 text-base"
          />
          {options.length > 1 && (
            <select
              aria-label={`${label} UTC offset`}
              value={choice}
              onChange={(e) => choose(e.target.value)}
              className="min-h-12 w-full rounded-xl border bg-background px-3 text-base"
            >
              <option value="">Keep original offset, or choose</option>
              {options.map((d) => (
                <option key={d.toISOString()} value={d.toISOString()}>
                  {new Intl.DateTimeFormat("en-US", {
                    timeZone: zone.current,
                    timeZoneName: "longOffset",
                    hour: "2-digit",
                    minute: "2-digit",
                  }).format(d)}
                </option>
              ))}
            </select>
          )}
        </label>
      );
    };
    const running = isRunningTimeEntry(entry);
    const fieldTitle =
      field === "description"
        ? "Edit description"
        : field === "duration"
          ? "Edit duration"
          : field === "project"
            ? "Choose project"
            : field === "tags"
              ? "Choose tags"
              : "Edit times";
    return (
      <>
        <div className="flex gap-1 py-2" data-testid="mobile-entry-card">
          <button
            type="button"
            className="flex h-11 w-8 shrink-0 items-center justify-center rounded-lg"
            data-entry-selection
            aria-label={selected ? "Deselect entry" : "Select entry"}
            aria-pressed={selected}
            onClick={onSelect}
          >
            {selectionMode ? (
              <span
                className={`grid h-5 w-5 place-items-center rounded border ${selected ? "bg-primary text-primary-foreground" : "border-muted-foreground"}`}
              >
                {selected ? "✓" : ""}
              </span>
            ) : (
              <span
                className="h-3 w-3 rounded-full"
                style={{ backgroundColor: entry.project_color || "#6b7280" }}
              />
            )}
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => show("project")}
                  className="min-h-11 max-w-full truncate text-left text-base font-semibold"
                  style={{ color: entry.project_color || undefined }}
                >
                  {entry.project_name || "No Project"}
                </button>
                <button
                  type="button"
                  disabled={descriptionLocked}
                  onClick={() => show("description")}
                  aria-label="Edit description"
                  className="block min-h-11 w-full whitespace-pre-wrap break-words py-1 text-left text-base leading-relaxed disabled:opacity-60"
                >
                  <span className="line-clamp-3">{text || "No description"}</span>
                </button>
              </div>
              <div className="flex w-[7rem] shrink-0 flex-col items-end">
                <button
                  type="button"
                  onClick={() => show("duration")}
                  aria-label="Edit duration"
                  className="min-h-11 font-mono text-lg tabular-nums"
                >
                  <EntryDuration entry={entry} />
                </button>
                <button
                  type="button"
                  onClick={() => show("time")}
                  aria-label="Edit times"
                  className="min-h-11 text-right text-xs tabular-nums text-muted-foreground"
                >
                  {formatTimeInTimeZone(entry.start, timeZone, { compact: true })}
                  <br />
                  {entry.stop
                    ? formatTimeInTimeZone(entry.stop, timeZone, { compact: true })
                    : "Running"}
                </button>
              </div>
            </div>
            <div className="mt-1 flex min-h-11 items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => show("tags")}
                className="min-h-11 min-w-0 truncate text-left text-xs text-muted-foreground"
              >
                {entry.tags?.length ? entry.tags.join(" · ") : "Add tags"}
              </button>
              <div className="flex shrink-0 items-center gap-1">
                {status}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={!!entry.bulkLocked || (descriptionLocked && !running)}
                  className="h-11 w-11 rounded-full"
                  aria-label={running ? "Stop this timer" : "Continue this activity"}
                  onClick={running ? onStop : onStart}
                >
                  {running ? (
                    <Square className="h-4 w-4 fill-current" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                </Button>
                {actions}
              </div>
            </div>
          </div>
        </div>
        <Dialog
          open={field !== null}
          onOpenChange={(open) => {
            if (!open) setField(null);
          }}
        >
          <DialogContent
            aria-modal="true"
            data-mobile-entry-drawer
            style={viewport}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              title.current?.focus();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              trigger.current?.focus();
            }}
            className="data-[state=open]:animate-none data-[state=closed]:animate-none left-0 top-auto bottom-0 w-full max-w-none translate-x-0 translate-y-0 rounded-t-3xl border-x-0 border-b-0 p-0 max-h-[92dvh] overflow-y-auto [&>button]:right-3 [&>button]:top-3 [&>button]:grid [&>button]:h-11 [&>button]:w-11 [&>button]:place-items-center"
          >
            <div
              className="mx-auto mt-3 h-1 w-10 rounded-full bg-muted-foreground/30"
              aria-hidden="true"
            />
            <DialogHeader className="px-5 pt-1 text-left">
              <DialogTitle ref={title} tabIndex={-1} className="outline-none">
                {fieldTitle}
              </DialogTitle>
              <DialogDescription>
                {field === "description"
                  ? "Save when you’re finished. Cancel leaves the entry unchanged."
                  : field === "time"
                    ? `Times shown in ${zone.current}. Leave End empty for a running timer.`
                    : field === "duration"
                      ? running
                        ? "Adjusts the start time while this timer keeps running."
                        : "Keeps the start time and adjusts the end time."
                      : "Choose the details for this entry."}
              </DialogDescription>
            </DialogHeader>
            <form
              onSubmit={save}
              className="space-y-4 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
            >
              {field === "description" && (
                <textarea
                  name="description"
                  aria-label="Activity description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={8}
                  className="block min-h-48 w-full resize-y rounded-xl border bg-background p-3 text-base leading-relaxed"
                />
              )}
              {field === "time" && (
                <>
                  {timeField("Start", start, setStart, startChoice, setStartChoice)}
                  {timeField("End", stop, setStop, stopChoice, setStopChoice)}
                </>
              )}
              {field === "duration" && (
                <label className="block space-y-2 text-sm font-medium">
                  <span>Hours:minutes:seconds</span>
                  <input
                    name="duration"
                    aria-label="Duration"
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    placeholder="1:30:00"
                    className="h-14 w-full rounded-xl border bg-background px-3 font-mono text-xl"
                  />
                </label>
              )}
              {field === "project" && (
                <select
                  name="project"
                  aria-label="Project"
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                  className="h-14 w-full rounded-xl border bg-background px-3 text-base"
                >
                  <option>No Project</option>
                  {entry.project_name &&
                    entry.project_name !== "No Project" &&
                    !projects.some((p) => p.name === entry.project_name) && (
                      <option>{entry.project_name}</option>
                    )}
                  {projects.map((p) => (
                    <option key={p.id}>{p.name}</option>
                  ))}
                </select>
              )}
              {field === "tags" && (
                <div className="max-h-64 overflow-y-auto">
                  {[...new Set([...tags.map((t) => t.name), ...(entry.tags || [])])].map((name) => (
                    <label key={name} className="flex min-h-12 items-center gap-3">
                      <input
                        type="checkbox"
                        name="tags"
                        value={name}
                        checked={tagNames.includes(name)}
                        onChange={(e) =>
                          setTagNames((v) =>
                            e.target.checked ? [...v, name] : v.filter((n) => n !== name),
                          )
                        }
                        className="h-5 w-5"
                      />
                      {name}
                    </label>
                  ))}
                </div>
              )}
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <div className="sticky bottom-0 grid grid-cols-2 gap-3 bg-background pt-3">
                <Button
                  type="button"
                  variant="outline"
                  className="h-12 rounded-xl"
                  onClick={() => setField(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={!!entry.bulkLocked || (field === "description" && descriptionLocked)}
                  className="h-12 rounded-xl"
                >
                  Save changes
                </Button>
              </div>
            </form>
          </DialogContent>
        </Dialog>
      </>
    );
  },
);
