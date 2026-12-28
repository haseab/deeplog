import { togglFetch } from "@/lib/toggl-fetch";
import { intervalsOverlap } from "@/lib/timezone";
import type { SessionApiSetup, transformAnalyticsData } from "./session-utils";
import { TrackingError } from "@/lib/tracking/runtime";

type Rows = ReturnType<typeof transformAnalyticsData>;

// Analytics can lag a write or synthesize a stop from a duration. Re-read
// only affected rows, through the same account and rate-limited transport.
export async function recheckTimeline(
  request: Request,
  session: Pick<SessionApiSetup, "workspaceId" | "userId" | "sessionToken">,
  rows: Rows,
  projects: { id: number; name: string; color: string }[],
  currentId: number | null,
  range: { start: Date; endExclusive: Date },
) {
  const ids = new Set((request.headers.get("x-deeplog-recheck") ?? "")
    .split(",", 6).map(Number).filter(id => Number.isSafeInteger(id) && id > 0));
  const checked: number[] = [];
  const matched: number[] = [];
  for (const id of ids) {
    const index = rows.findIndex(row => row.id === id);
    const entry = rows[index];
    if (id === currentId) {
      // The caller has already replaced this row with the current v9 entry.
      checked.push(id);
      matched.push(id);
      continue;
    }
    const response = await togglFetch(`https://track.toggl.com/api/v9/me/time_entries/${id}`, {
      cache: "no-store", signal: request.signal,
      headers: { Authorization: `Bearer ${session.sessionToken}` },
    });
    if (response.status === 404) {
      if (entry) rows.splice(index, 1);
      else matched.push(id);
      checked.push(id);
      continue;
    }
    if (response.status === 401) throw new TrackingError("Session expired", 401);
    if (!response.ok) continue;
    const saved = await response.json();
    if (saved?.id !== id || (saved.workspace_id ?? saved.wid) !== session.workspaceId ||
        (saved.user_id ?? saved.uid) !== session.userId ||
        !Number.isFinite(Date.parse(saved.start)) || !Number.isFinite(Date.parse(saved.stop)) ||
        !Number.isFinite(saved.duration) || saved.duration < 0) {
      // A change of current timer between reads requires a fresh snapshot.
      continue;
    }
    checked.push(id);
    if (entry && Date.parse(entry.start) === Date.parse(saved.start) &&
        entry.stop && Date.parse(entry.stop) === Date.parse(saved.stop)) matched.push(id);
    if (entry) rows.splice(index, 1);
    if (!intervalsOverlap(saved.start, saved.stop, range.start, range.endExclusive)) continue;
    const project = projects.find(p => p.id === saved.project_id);
    rows.push({
      id, start: saved.start, stop: saved.stop, duration: saved.duration,
      description: saved.description ?? "", project_id: saved.project_id,
      project_name: project?.name ?? "", project_color: project?.color ?? "#6b7280",
      tags: saved.tags ?? [], tag_ids: saved.tag_ids ?? [], _timezoneAmbiguous: false,
    });
  }
  return checked.length ? new Headers({
    "x-deeplog-checked": checked.join(","),
    "x-deeplog-matched": matched.join(","),
  }) : new Headers();
}
