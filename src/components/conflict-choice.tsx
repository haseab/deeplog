"use client";
import { Check, Loader2 } from "lucide-react";

/** One action per candidate, discoverable by pointer, keyboard and touch. */
export function ConflictChoice({ onChoose, busy, disabled, conflict = true, grouped = false, onDiscard }: {
  onChoose: () => void; busy?: boolean; disabled?: boolean; conflict?: boolean; grouped?: boolean; onDiscard?: () => void;
}) {
  const action = conflict ? "Keep this entry" : "Save entry";
  return <div className="inline-flex flex-col items-center"><button type="button" disabled={busy || disabled} onClick={onChoose}
    aria-label={action} title={action} className="conflict-choice inline-flex min-h-9 w-32 justify-center items-center gap-1.5 rounded-md px-2 text-xs font-medium text-amber-700 hover:bg-amber-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 dark:text-amber-400">
    {busy ? <Loader2 aria-hidden className="size-3.5 animate-spin" /> : <Check aria-hidden className="size-3.5 conflict-choice-check" />}
    <span className="conflict-choice-rest" aria-hidden>{busy ? "Saving…" : conflict ? grouped ? "Keep" : "Conflict" : "Save entry"}</span>
    {!busy && <span className="conflict-choice-action" aria-hidden>{action}</span>}
  </button>
    {onDiscard && <button type="button" disabled={busy || disabled} onClick={onDiscard} className="min-h-9 w-32 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50">Discard</button>}
  </div>;
}
