import { syncDevice, syncWriter } from "./local";
import type { ProtectedVersion } from "./model";
import { snapshotContent } from "./snapshot";

// The journal is shared across tabs, including previews still inside Undo.
// Keep a live owner's drafts out of another tab's recovery pass.
const ownerKey = (writer: string) => "deeplog-edit-owner:" + writer;

export function observeEditOwner(signal: AbortSignal) {
  if (!navigator.locks) return;
  void navigator.locks.request(ownerKey(syncWriter()), { mode: "shared", signal }, async () => {
    if (!signal.aborted) await new Promise<void>(resolve => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }).catch(() => { /* Unmount cancels a pending lock request. */ });
}

// Capture this before the first publish. A later poll must never turn a
// newly staged edit into evidence that it survived a reload.
export function restoredCopies(rows: ProtectedVersion[]) {
  return new Map(rows.filter(row => row.state === "active" && row.device === syncDevice() &&
    row.writer && row.writer !== syncWriter() && row.sharedAcknowledged &&
    row.sharedContent === snapshotContent(row) && row.base?.stop && row.value?.stop &&
    !row.queuedWrite && !row.action && !row.createRequestId && !row.dispatched &&
    !row.creationUncertain && !row.protectionInvalid).map(row => [row.id, row]));
}

const recovering = new Map<string, ProtectedVersion>();
export function ownsRestoredCopy(namespace: string, row: ProtectedVersion) {
  const original = recovering.get(namespace + ":" + row.id);
  return !!original && original.writer === row.writer && original.version === row.version &&
    original.device === row.device && snapshotContent(original) === snapshotContent(row);
}

export async function recoverWithOwnerLock(namespace: string, original: ProtectedVersion,
  run: () => Promise<boolean>) {
  if (!original.writer || !navigator.locks || !namespace.startsWith("deeplog:")) return false;
  return navigator.locks.request(ownerKey(original.writer), { ifAvailable: true }, async lock => {
    if (!lock) return false;
    const key = namespace + ":" + original.id;
    recovering.set(key, original);
    try { return await run(); }
    finally { recovering.delete(key); }
  });
}
