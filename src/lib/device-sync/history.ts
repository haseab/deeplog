import type { TimeEntry } from "@/types";
import type { ProtectedVersion } from "./model";
import { runningBaseline } from "./local";
import { conflictGroups } from "./conflict-groups";
import { isRunningTimeEntry } from "@/lib/time-entry-state";
export type TimerHistoryRow = {kind:"saved";entry:TimeEntry;index:number} | {kind:"local";version:ProtectedVersion};
/** Render recovered copies without installing stale drafts as authoritative timers. */
export function timerHistoryRows(entries: TimeEntry[], versions: ProtectedVersion[], live: Map<number,string>, device?:string,hiddenEntries:ReadonlySet<number>=new Set()): TimerHistoryRow[] {
  const recovering = new Set(entries.filter(entry=>entry.recoverySaving).map(entry=>entry.id));
  const recovered = Array.from(new Map(versions.map(row=>[row.id,row])).values()).filter(row => row.state === "active" && !recovering.has(row.entryId) && ((device&&row.device!==device)||!["pending","syncing"].includes(live.get(row.entryId) ?? "")));
  // Stopped entries share a history position with their recovery comparison.
  // The authoritative running timer must remain visible alongside recovery.
  const groups = conflictGroups(recovered,runningBaseline()?.id);
  const recoveredIds = new Set(recovered.map(row=>row.entryId));
  const rows:TimerHistoryRow[] = entries.flatMap((entry,index) => hiddenEntries.has(entry.id) || (recoveredIds.has(entry.id) && !(entry.id > 0 && isRunningTimeEntry(entry))) ? [] : [{kind:"saved" as const,entry,index}]);
  rows.push(...groups.map(group => ({kind:"local" as const,version:group[0]})));
  return rows.sort((a,b) => {
    const start = (row:TimerHistoryRow) => row.kind === "saved" ? Date.parse(row.entry.start) : Date.parse(entries.find(entry=>entry.id===row.version.entryId)?.start ?? (row.version.value ?? row.version.base)?.start ?? "");
    return (start(b) || 0) - (start(a) || 0) || (a.kind==="local"?-1:0)-(b.kind==="local"?-1:0);
  });
}
