import { entryWriteOrder } from "../entry-operation-order";
import { auditTimer } from "../timer-audit";
import { browserTrackingBackend, TRACKING_BACKEND_HEADER } from "../tracking-backend";
import { localProtections, putProtection, resolveLocal, syncDevice } from "./local";
import {
  entryVersion,
  uuidPattern,
  validVersion,
  type SubmittedAction,
  type ProtectedVersion,
} from "./model";
import { matchesCreationReceipt, matchesSavedVersion } from "./saved-version";

function eligible(row: ProtectedVersion, action: SubmittedAction) {
  const value = row.value,
    body = action?.body;
  if (
    !value ||
    row.state !== "active" ||
    row.protectionInvalid ||
    !body ||
    action.protection !== row.id ||
    !uuidPattern.test(action.id) ||
    action.writer !== row.writer ||
    !uuidPattern.test(action.writer) ||
    !Number.isSafeInteger(action.sequence) ||
    action.sequence < 1
  )
    return false;
  if (body._deeplog_action === "stop")
    return (
      row.entryId > 0 &&
      !!body.stop &&
      body.stop === value.stop &&
      Object.keys(body).every((key) => ["_deeplog_action", "stop"].includes(key))
    );
  return (
    body._deeplog_action === "start" &&
    row.entryId < 0 &&
    row.createRequestId === action.id &&
    Object.keys(body).every((key) =>
      ["_deeplog_action", "start", "stop", "description", "project_id", "tag_ids"].includes(key),
    ) &&
    body.start === value.start &&
    (body.stop ?? null) === value.stop &&
    (body.description ?? "") === value.description &&
    (body.project_id ?? null) === value.project_id &&
    JSON.stringify(body.tag_ids ?? []) === JSON.stringify(value.tag_ids)
  );
}

export function rememberAction(namespace: string, row: ProtectedVersion, action: SubmittedAction) {
  if (namespace.startsWith("deeplog:") && eligible(row, action))
    putProtection(namespace, { ...row, action });
}
export function forgetAction(namespace: string, protection: string, id: string) {
  const row = localProtections(namespace).find((copy) => copy.id === protection);
  if (row?.action?.id === id) putProtection(namespace, { ...row, action: undefined });
}

export async function resumeActions(namespace: string, stillCurrent: () => boolean, confirmed: (row: ProtectedVersion) => boolean = () => true) {
  if (!namespace.startsWith("deeplog:") || !navigator.onLine) return;
  const token = localStorage.getItem("toggl_session_token");
  const ready = () =>
    stillCurrent() &&
    browserTrackingBackend() === "deeplog" &&
    token &&
    localStorage.getItem("toggl_session_token") === token;
  const pending = localProtections(namespace)
    .filter((row) => row.action && row.device === syncDevice())
    .sort((a, b) => a.action!.sequence - b.action!.sequence);
  let failure: unknown;
  for (const candidate of pending) {
    if (!ready()) return;
    await entryWriteOrder.run(namespace, async () => {
      const row = localProtections(namespace).find((copy) => copy.id === candidate.id);
      if (
        !ready() ||
        !row?.action ||
        row.action.id !== candidate.action?.id ||
        !confirmed(row) || !eligible(row, row.action)
      )
        return;
      const { id, writer, sequence, body } = row.action;
      const start = body._deeplog_action === "start";
      const url = start ? "/api/time-entries" : "/api/time-entries/" + row.entryId;
      auditTimer(
        "write-attempt",
        row.entryId,
        { native: true, resumed: true, protectionId: row.id },
        id,
      );
      const response = await fetch(url, {
        method: start ? "POST" : "PATCH",
        cache: "no-store",
        signal: AbortSignal.timeout(20000),
        headers: {
          "Content-Type": "application/json",
          "x-toggl-session-token": token!,
          [TRACKING_BACKEND_HEADER]: "deeplog",
          "x-deeplog-device-id": row.device,
          "x-deeplog-protection-id": row.id,
          "x-deeplog-request-id": id,
          "x-deeplog-writer-id": writer,
          "x-deeplog-operation-sequence": String(sequence),
        },
        body: JSON.stringify(body),
      });
      auditTimer("write-response", row.entryId, { status: response.status, resumed: true }, id);
      if (!ready()) return;
      if (!response.ok) {
        if ([400, 404, 409, 422].includes(response.status)) forgetAction(namespace, row.id, id);
        return;
      }
      const result = await response.json();
      const entry = start ? result?.createdEntry : result;
      if (!entry || !(entry.id > 0) || !validVersion(entryVersion(entry))) return;
      const latest = localProtections(namespace).find((copy) => copy.id === row.id);
      if (!ready() || latest?.action?.id !== id) return;
      // Receipt replay may describe an older state. Never install it as the
      // current timer, and never consume edits made after dispatch.
      if (
        eligible(latest, latest.action) &&
        latest.value &&
        (start ? matchesCreationReceipt(latest.value,entryVersion(entry),!body.stop)
          : matchesSavedVersion(latest.value,entryVersion(entry)))
      )
        resolveLocal(namespace, latest);
      else forgetAction(namespace, row.id, id);
      window.dispatchEvent(new Event("deeplog-timers-reconciled"));
    }).catch(error=>{failure??=error;});
  }
  if(failure)throw failure;
}
