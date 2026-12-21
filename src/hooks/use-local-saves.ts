import * as React from "react";
import type { DescriptionDraft } from "@/lib/description-sync";
import type { ProtectedVersion } from "@/lib/device-sync/model";
import { entrySaveFeedback, subscribeSaveFeedback } from "@/lib/save-feedback";
import { connectionLost, offlineWriteCount, subscribeOfflineWrites } from "@/lib/offline-writes";
import type { SyncStatus } from "@/types";

const empty = { ids: new Set<number>(), copies: new Set<string>() };
const subscribeConnection = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
};

function rejected(id: number) {
  const feedback = entrySaveFeedback(id);
  return feedback?.phase === "conflict" ||
    (feedback?.phase === "failed" && feedback.code !== "SAVE_UNCONFIRMED");
}

// Only copies read back from the journal or draft store qualify. Never
// acknowledge a write solely because it is waiting in the in-memory queue.
export function useLocalSaves(
  versions: ProtectedVersion[], device: string, statuses: Map<number, SyncStatus>,
  drafts: Map<number, DescriptionDraft> | undefined, unavailable: boolean,
) {
  const offline = React.useSyncExternalStore(subscribeConnection, () => !navigator.onLine, () => false);
  const waiting = React.useSyncExternalStore(subscribeOfflineWrites, offlineWriteCount, () => 0);
  const blocked = React.useSyncExternalStore(subscribeSaveFeedback, () =>
    versions.filter(row => rejected(row.entryId)).map(row => row.id).join(","), () => "");
  const pending = versions.length > 0 || !!drafts && [...drafts.values()].some(d => d.status !== "synced");
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    if (!pending) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 3000);
    return () => clearTimeout(timer);
  }, [pending]);

  return React.useMemo(() => {
    const ids = new Set<number>();
    const copies = new Set<string>();
    const excluded = new Set(blocked.split(","));
    const disconnected = offline || unavailable || waiting > 0;
    for (const row of versions) {
      if (row.device !== device || row.protectionInvalid || excluded.has(row.id)) continue;
      const status = statuses.get(row.entryId);
      if (disconnected || (slow && (status === "pending" || status === "syncing"))) {
        ids.add(row.entryId);
        copies.add(row.id);
      }
    }
    for (const draft of drafts?.values() ?? []) {
      if (draft.status === "synced") continue;
      const interrupted = draft.status === "error" && (draft.connectionLost ||
        (draft.connectionLost === undefined && connectionLost(new Error(draft.error))));
      if (draft.status === "conflict" || (draft.status === "error" && !interrupted)) {
        ids.delete(draft.entryId);
      } else if (interrupted || disconnected || slow) {
        ids.add(draft.entryId);
      }
    }
    return ids.size || copies.size ? { ids, copies } : empty;
  }, [versions, device, statuses, drafts, offline, unavailable, waiting, slow, blocked]);
}
