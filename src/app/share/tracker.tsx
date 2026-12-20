"use client";

import { useMemo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import { TimeTrackerTable } from "@/components/time-tracker-table";
import { TrackerLayout } from "@/components/tracker-layout";
import { isEncryptedDescription } from "@/lib/ai-summary";
import { addCalendarDays } from "@/lib/timezone";
import type { Project, Tag, TimeEntry } from "@/types";

type Row = {
  start: string;
  stop: string | null;
  seconds: number | null;
  description: string;
  project: string | null;
  color: string | null;
  tags: string[];
};
export type Report = {
  from: string;
  to: string;
  zone: string;
  expires: string;
  rows: Row[];
};

// The viewer API deliberately omits private database IDs. Keep filter identities
// stable across refreshes and use only in-memory presentation IDs.
function adapt(rows: Row[], ids: Map<string, number>) {
  const projects = new Map<number, Project>();
  const tags = new Map<number, Tag>();
  function id(key: string) {
    if (!ids.has(key)) ids.set(key, ids.size + 1);
    return ids.get(key)!;
  }
  const occurrences = new Map<string, number>();
  const entries: TimeEntry[] = rows.map(row => {
    const position = occurrences.get(row.start) ?? 0;
    occurrences.set(row.start, position + 1);
    const project = row.project ? { id: id("p:" + row.project), name: row.project, color: row.color ?? "" } : null;
    if (project) projects.set(project.id, project);
    return {
      id: id("row:" + row.start + ":" + position), start: row.start, stop: row.stop ?? "", duration: row.stop ? row.seconds ?? 0 : -1,
      project_id: project?.id ?? null, project_name: project?.name ?? "", project_color: project?.color ?? "",
      description: isEncryptedDescription(row.description) ? "Encrypted description" : row.description,
      tags: row.tags, tag_ids: row.tags.map(name => {
        const tag = { id: id("t:" + name), name };
        tags.set(tag.id, tag);
        return tag.id;
      }),
    };
  });
  return { entries, projects: Array.from(projects.values()), tags: Array.from(tags.values()) };
}

export function Tracker({ report, navigate, onDenied }: { report: Report; navigate: (range: string) => void; onDenied: () => void }) {
  const [fullscreen, setFullscreen] = useState(false);
  const [error, setError] = useState("");
  const ids = useRef(new Map<string, number>());
  const [older, setOlder] = useState<Report[]>([]);
  const [loading, setLoading] = useState(false);
  const data = useMemo(() => adapt([...report.rows, ...older.flatMap(page => page.rows.filter(row => row.stop))], ids.current), [report.rows, older]);
  async function loadMore() {
    if (loading) return;
    const before = older.at(-1)?.from ?? report.from;
    const params = new URLSearchParams({ from: addCalendarDays(before, -7), to: addCalendarDays(before, -1) });
    setLoading(true);
    try {
      const response = await fetch("/api/viewer?" + params, { cache: "no-store" });
      if (response.status === 401) { onDenied(); return; }
      if (!response.ok) throw new Error();
      const page: Report = await response.json();
      setOlder(previous => [...previous, page]);
      setError("");
    } catch {
      setError("Could not load earlier entries. Try again.");
    } finally {
      setLoading(false);
    }
  }
  const date = useMemo(() => ({ from: parseISO(report.from), to: parseISO(report.to) }), [report.from, report.to]);
  function select(from: string, to: string) {
    if (addCalendarDays(from, 30) < to) {
      setError("Choose up to 31 days at a time.");
      return;
    }
    setError("");
    navigate("?" + new URLSearchParams({ from, to }));
  }
  return <TrackerLayout isFullscreen={fullscreen}>
    <TimeTrackerTable editable={false} onFullscreenChange={setFullscreen} timeline={{
      ...data, date, timeZone: report.zone, error,
      reset: () => { setError(""); setOlder([]); navigate(""); },
      setDate: range => {
        if (range?.from && range.to) select(format(range.from, "yyyy-MM-dd"), format(range.to, "yyyy-MM-dd"));
      },
      loadMore, loading,
    }} />
  </TrackerLayout>;
}
