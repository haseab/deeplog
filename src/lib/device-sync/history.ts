import type { TimeEntry } from "@/types";
import type { ProtectedVersion } from "./model";
export type TimerHistoryRow = {kind:"saved";entry:TimeEntry;index:number} | {kind:"local";version:ProtectedVersion};
/** Render recovered copies without installing stale drafts as authoritative timers. */
export function timerHistoryRows(entries: TimeEntry[], versions: ProtectedVersion[], live: Map<number,string>, device?:string): TimerHistoryRow[] {
  const recovered = Array.from(new Map(versions.map(row=>[row.id,row])).values()).filter(row => row.state === "active" && ((device&&row.device!==device)||!["pending","syncing"].includes(live.get(row.entryId) ?? "")));
  const rows:TimerHistoryRow[] = entries.map((entry,index) => ({kind:"saved" as const,entry,index}));
  rows.push(...recovered.map(version => ({kind:"local" as const,version})));
  return rows.sort((a,b) => {
    const start = (row:TimerHistoryRow) => row.kind === "saved" ? Date.parse(row.entry.start) : Date.parse(entries.find(entry=>entry.id===row.version.entryId)?.start ?? (row.version.value ?? row.version.base)?.start ?? "");
    return (start(b) || 0) - (start(a) || 0) || (a.kind==="local"?-1:0)-(b.kind==="local"?-1:0);
  });
}
