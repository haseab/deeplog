import { ownsRestoredCopy } from "./edit-owner";
import { apiFetch } from "../api-fetch";
import { entryMutations } from "../entry-mutations";
import { entrySaveFeedback } from "../save-feedback";
import { browserTrackingBackend } from "../tracking-backend";
import { isFailedEdit, localProtections, resolveLocal, syncDevice, syncWriter } from "./local";
import { validVersion, type ProtectedVersion } from "./model";
import { readTimerResponse } from "./response";
import { changedFields, savedIntent } from "./saved-version";
import { protectionNamespace, sharedProtections } from "./transport";

// The native PATCH endpoint checks the original values of touched fields under
// the row lock. Direct provider writes cannot make that guarantee.
function eligible(row: ProtectedVersion) {
  return row.state === "active" && row.entryId > 0 && row.base?.id === row.entryId &&
    row.value?.id === row.entryId && row.device === syncDevice() &&
    !row.queuedWrite && !row.action && !row.dispatched && !row.creationUncertain && !row.protectionInvalid;
}

export function canCheckEdit(namespace: string, row: ProtectedVersion) {
  return eligible(row) && (row.writer === syncWriter() || isFailedEdit(namespace, row) || ownsRestoredCopy(namespace, row));
}

export async function reconcileEdit(namespace: string, row: ProtectedVersion, stillFailed: () => boolean, signal: AbortSignal, requestId?:string) {
  if (!namespace.startsWith("deeplog:") || !canCheckEdit(namespace, row) || !row.base || !row.value) return false;
  const { base, value, entryId } = row;
  const token = localStorage.getItem("toggl_session_token");
  const current = () => {
    if (signal.aborted || !stillFailed() || browserTrackingBackend() !== "deeplog" || protectionNamespace() !== namespace ||
        localStorage.getItem("toggl_session_token") !== token ||
        sharedProtections().some(peer => peer.entryId === entryId && peer.id !== row.id)) return;
    const peers = localProtections(namespace).filter(peer => peer.entryId === entryId && peer.state === "active");
    if (peers.length === 1 && peers[0].id === row.id && peers[0].writer === row.writer && eligible(peers[0])) return peers[0];
  };
  const unchanged = () => {
    const latest = current();
    return !!latest && latest.version === row.version && canCheckEdit(namespace, latest);
  };
  if (!unchanged()) return false;
  const url = `/api/time-entries/${entryId}`;
  const headers = { "x-toggl-session-token": token ?? "" };
  const response = await apiFetch(url, { headers, cache: "no-store", signal });
  if (!response.ok) return false;
  const saved: unknown = await readTimerResponse(response, "Saved timer");
  if (!validVersion(saved) || saved.id !== entryId || !unchanged()) return false;
  if (savedIntent(base, value, saved)) {
    resolveLocal(namespace, row);
    return true;
  }

  const local = changedFields(base, value);
  const remote = changedFields(base, saved);
  const missing = changedFields(value, saved).filter(field => local.includes(field));
  if (!missing.length || missing.includes("time") || missing.some(field => remote.includes(field))) return false;
  const feedback = entrySaveFeedback(entryId);
  if (feedback?.phase === "sending" || feedback?.phase === "waiting" || feedback?.phase === "preparing" ||
      feedback?.code === "DEEPLOG_OLDER_EDIT" || (feedback?.retryAt ?? 0) > Date.now() ||
      (feedback?.status && feedback.status >= 400 && feedback.status < 500 && ![408,409].includes(feedback.status))) return false;
  const patch = Object.fromEntries(missing.map(field => [field, value[field as keyof typeof value]]));
  return entryMutations.run([entryId], async () => {
    if (!unchanged()) return false;
    const result = await apiFetch(url, {
      method: "PATCH", signal,
      headers: { ...headers, ...(requestId?{"x-deeplog-request-id":requestId}:{}), "Content-Type": "application/json", "x-deeplog-protection-id": row.id,
        "x-deeplog-protection-version": String(row.version) },
      body: JSON.stringify(patch),
    });
    if (!result.ok) return false;
    const confirmed: unknown = await readTimerResponse(result, "Timer save");
    const latest = current();
    // The acknowledgement can rebase the journal. Never retire a newer edit.
    if (!latest || !validVersion(confirmed) || !savedIntent(base, value, confirmed) ||
        !savedIntent(latest.base, latest.value, confirmed)) return false;
    resolveLocal(namespace, latest);
    return true;
  }, { kind: "recover" });
}
