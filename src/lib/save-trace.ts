import { recordSyncDiagnostic } from "./sync-diagnostics";

type Details = { entryId?: number; requestId?: string; count?: number };
let sequence = 0;
/** Observe only. Timers emit two bounded warnings; they never settle or retry work. */
export function traceSaveStage(stage: string, details: Details = {}) {
  const started = Date.now();
  const traceId = `save-${++sequence}`;
  let finished = false;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const emit = (outcome: string, status?: number) => {
    try { recordSyncDiagnostic({ event: "save.trace", entryId: details.entryId, requestId: details.requestId,
      fields: { traceId, stage, outcome, elapsedMs: Math.max(0, Date.now() - started), count: details.count,
        status, visible: typeof document === "undefined" ? false : document.visibilityState === "visible",
        online: typeof navigator === "undefined" ? false : navigator.onLine } }); } catch { /* Diagnostics cannot affect work. */ }
  };
  emit("begin");
  if (typeof window !== "undefined") {
    for (const ms of [10000, 60000]) timers.push(setTimeout(() => { if (!finished) emit("still-waiting"); }, ms));
  }
  return (outcome = "complete", status?: number) => {
    if (finished) return;
    finished = true;
    timers.forEach(clearTimeout);
    emit(outcome, status);
  };
}
