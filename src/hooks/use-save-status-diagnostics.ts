import { useEffect, useRef } from "react";
import { traceSaveStage } from "../lib/save-trace";
export function useSaveStatusDiagnostics(statuses: ReadonlyMap<number, string>) {
  const active = useRef(new Map<number, {status: string; finish: ReturnType<typeof traceSaveStage>}>());
  useEffect(() => {
    for (const [id, span] of active.current) if (statuses.get(id) !== span.status) {
      span.finish(statuses.get(id) ?? "cleared"); active.current.delete(id);
    }
    for (const [entryId, status] of statuses) if (!active.current.has(entryId)) {
      active.current.set(entryId, {status, finish: traceSaveStage(`row.status.${status}`, {entryId})});
    }
  }, [statuses]);
  useEffect(() => () => { for (const span of active.current.values()) span.finish("unmounted"); active.current.clear(); }, []);
}
