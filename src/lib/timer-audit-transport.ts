import { parseTimerAuditReport, type TimerAuditReport } from "./timer-audit-data";
let queue: TimerAuditReport[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
/** Bounded batching. Diagnostics never retry or participate in timer writes. */
export function reportTimerAudit(value: unknown) {
  try {
    const report=parseTimerAuditReport(value);
    if (!report || queue.length>=30) return;
    queue.push(report);
    timer ??= setTimeout(()=>{
      timer=undefined;
      const reports=queue; queue=[];
      try { void globalThis.fetch("/api/diagnostics/timers", {
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(reports),keepalive:true,
      }).catch(()=>{}); } catch { /* A broken transport is not an application error. */ }
    },100);
  } catch { /* Local IndexedDB retains events when remote reporting is unavailable. */ }
}
